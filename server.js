const express = require('express');
const http = require('http');
const { Server } = require("socket.io");
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// --- Game State ---
let gameState = {
    isSetup: false,
    config: {
        N: 0,
        title: "공정한 제비뽑기"
    },
    users: [], // { id: socket.id, sessionId: "uuid", name: "Name", slot: 0, submitted: false, value: null, online: true }
    slots: []  // Array of N items, index is slot number. null or user object.
};

// --- Helper Functions ---
function resetGame() {
    gameState = {
        isSetup: false,
        config: { N: 0, title: "공정한 제비뽑기" },
        users: [],
        slots: []
    };
    io.emit('game-reset');
}

function getPublicState() {
    return {
        isSetup: gameState.isSetup,
        config: gameState.config,
        slots: gameState.slots.map(u => {
            if (!u) return null;
            return {
                name: u.name,
                submitted: u.submitted,
                online: u.online
            };
        }),
        result: (gameState.isSetup && gameState.config.N > 0 && gameState.users.length === gameState.config.N && gameState.users.every(u => u.submitted)) ? calculateResult() : null
    };
}

function calculateResult() {
    const sum = gameState.users.reduce((acc, curr) => acc + (parseInt(curr.value) || 0), 0);
    const winnerSlot = sum % gameState.config.N;
    
    // Sort users by slot for display
    const sortedUsers = [...gameState.users].sort((a, b) => a.slot - b.slot);

    return {
        sum: sum,
        winnerSlot: winnerSlot,
        details: sortedUsers.map(u => ({ name: u.name, value: u.value, slot: u.slot }))
    };
}

function checkGameEnd() {
    if (gameState.users.length === gameState.config.N && gameState.users.every(u => u.submitted)) {
        io.emit('state-update', getPublicState());
    }
}


// --- Express Routes ---
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/secret-reset', (req, res) => {
    resetGame();
    res.redirect('/');
});


// --- Socket.io Logic ---
io.on('connection', (socket) => {
    // Send initial state
    socket.emit('state-update', getPublicState());

    socket.on('setup-game', (data) => {
        if (gameState.isSetup) return; // Already setup

        const n = parseInt(data.n);
        if (isNaN(n) || n < 1) return;

        gameState.config.N = n;
        gameState.config.title = data.title || "공정한 제비뽑기";
        gameState.slots = new Array(n).fill(null);
        gameState.isSetup = true;

        io.emit('state-update', getPublicState());
    });

    socket.on('join-game', (data) => {
        // data can be just name (string) or object { name, sessionId }
        const name = typeof data === 'object' ? data.name : data;
        const sessionId = typeof data === 'object' ? data.sessionId : null;

        if (!gameState.isSetup) return;
        
        // Reconnection Check (by Session ID)
        if (sessionId) {
            const existingUser = gameState.users.find(u => u.sessionId === sessionId);
            if (existingUser) {
                // Reconnect
                existingUser.id = socket.id;
                existingUser.online = true;
                socket.emit('joined', { slot: existingUser.slot, name: existingUser.name, restored: true });
                io.emit('state-update', getPublicState());
                return;
            }
        }

        // Fallback Reconnection Check (by Name)
        // If user refreshed (new session or lost session) but uses same name, recover the slot.
        // We only take over if the previous socket is offline (or we assume it's a replacement).
        // For robustness, we'll allow replacing even if 'online' flag is true (zombie connection).
        const existingUserByName = gameState.users.find(u => u.name === name);
        if (existingUserByName) {
            console.log(`Recovering slot ${existingUserByName.slot} for user ${name} by Name Check.`);
            existingUserByName.id = socket.id;
            existingUserByName.sessionId = sessionId; // Update to new session ID
            existingUserByName.online = true;
            socket.emit('joined', { slot: existingUserByName.slot, name: existingUserByName.name, restored: true });
            io.emit('state-update', getPublicState());
            return;
        }

        // New User Join - check duplications by socket id just in case
        const existingUserBySocket = gameState.users.find(u => u.id === socket.id);
        if (existingUserBySocket) return;

        // Check if full
        if (gameState.users.length >= gameState.config.N) {
            socket.emit('error-msg', '게임이 꽉 찼습니다.');
            return;
        }

        // Assign random empty slot
        const emptyIndices = gameState.slots
            .map((val, idx) => val === null ? idx : null)
            .filter(val => val !== null);
        
        if (emptyIndices.length === 0) return; 

        const randomIndex = Math.floor(Math.random() * emptyIndices.length);
        const assignedSlot = emptyIndices[randomIndex];

        const newUser = {
            id: socket.id,
            sessionId: sessionId, // Store the session ID
            name: name,
            slot: assignedSlot,
            submitted: false,
            value: null,
            online: true
        };

        gameState.users.push(newUser);
        gameState.slots[assignedSlot] = newUser;

        // Notify user of their own slot
        socket.emit('joined', { slot: assignedSlot, name: name });
        
        // Broadcast update
        io.emit('state-update', getPublicState());
    });

    socket.on('submit-secret', (data) => {
        let value, sessionId;
        
        // Handle both old (value only) and new (object) formats
        if (typeof data === 'object' && data !== null) {
            value = data.value;
            sessionId = data.sessionId;
        } else {
            value = data;
        }

        // Logic: Try to find user by Socket ID first, then by Session ID (fallback)
        let user = gameState.users.find(u => u.id === socket.id);
        
        // Robustness fallback: If checking via socket failed (e.g. stale socket), check session
        if (!user && sessionId) {
            user = gameState.users.find(u => u.sessionId === sessionId);
            // If found by session but socket mismatch, update socket? 
            // Maybe safer just to process the submission.
            // But if we process submission without updating socket, subsequent emits (like "joined") might go to wrong place?
            // Actually, if we are here, it means 'join-game' (reconnect) might have missed or race condition.
            if (user) {
               console.log(`[Submit] Found user ${user.name} by SessionID (SocketID mismatch corrected)`);
               user.id = socket.id; // Self-heal: update socket ID
               user.online = true;
            }
        }

        if (!user) return; // Still not found
        if (!gameState.slots[user.slot]) return; // Slot invalid?

        gameState.slots[user.slot].submitted = true;
        gameState.slots[user.slot].value = parseInt(value, 10);
        user.submitted = true;
        user.value = parseInt(value, 10);

        io.emit('state-update', getPublicState());
        checkGameEnd();
    });
    
    socket.on('disconnect', () => {
        const user = gameState.users.find(u => u.id === socket.id);
        if (user) {
            user.online = false;
            // We do NOT remove the user or clear the slot, to allow reconnection.
            io.emit('state-update', getPublicState());
        }
    });
});

const PORT = 3000;
server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
