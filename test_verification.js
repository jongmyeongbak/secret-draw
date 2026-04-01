const { io } = require("socket.io-client");

const socket = io("http://localhost:3000", {
    reconnection: false // Manual control for testing
});
const socket2 = io("http://localhost:3000");

// Steps
// 1. Setup Game
// 2. Join Player 1 (with Session)
// 3. Join Player 2
// 4. Disconnect P1
// 5. Reconnect P1 (with Session) -> Verify Restoration
// 6. Submit P1
// 7. Submit P2
// 8. Verify Result

let p1Joined = false;
let p1Restored = false;
let p2Joined = false;
const SESSION_ID_1 = "TEST_SESSION_1";

socket.on("connect", () => {
    console.log("P1 Connected");
    if (!p1Joined) {
        // Initial Connection
        socket.emit("setup-game", { n: 2, title: "Test Game" });
    } else {
        // Reconnection - handled by loop logic
        // console.log("P1 Reconnected, waiting for loop trigger...");
    }
});

socket.on("state-update", (state) => {
    if (state.isSetup && !p1Joined) {
        console.log("Game Setup OK, Joining P1...");
        socket.emit("join-game", { name: "Player1", sessionId: SESSION_ID_1 });
        p1Joined = true;
    }

    if (state.result) {
        console.log("Result Received:", state.result);
        if (state.result.sum === 30 && p1Restored) {
            console.log("VERIFICATION SUCCESS: Sum correct AND Session restored.");
            process.exit(0);
        } else if (!p1Restored) {
            console.error("VERIFICATION FAILED: Result correct but Session NOT restored.");
            process.exit(1);
        } else {
            console.error("VERIFICATION FAILED: Sum is incorrect.");
            process.exit(1);
        }
    }
});

socket.on("joined", (data) => {
    console.log("P1 Joined Slot:", data.slot, "Restored:", data.restored);
    
    if (data.restored) {
        p1Restored = true;
        console.log("P1 Session Restored Successfully!");
        
        // Test Submission After Reconnect
        // This validates the fix for "Late submission requires re-entry"
        setTimeout(() => {
            console.log("P1 Attempting Re-Submission with Session (Robust check)...");
            // If the clientside logic works, it wouldn't send this. 
            // usages: We just ensure server accepts or ignores without error.
            socket.emit("submit-secret", { value: 10, sessionId: SESSION_ID_1 });
        }, 500);

    } else {
        // First join
        if (!p2Joined) setupP2();
        
        // Trigger Disconnect/Reconnect Test with NEW SESSION (Simulate Reset/Loss)
        setTimeout(() => {
            console.log("P1 Disconnecting for test...");
            socket.disconnect();
            
            setTimeout(() => {
                console.log("P1 Reconnecting with NEW SESSION...");
                socket.connect();
                // Send join with SAME NAME but NEW SESSION ID to test fallback
                socket.emit("join-game", { name: "Player1", sessionId: "NEW_SESSION_ID_" + Date.now() });
            }, 1000);
        }, 1000);
    }
});

function setupP2() {
    p2Joined = true;
    if (socket2.connected) {
        socket2.emit("join-game", "Player2");
    } else {
        socket2.on("connect", () => {
            socket2.emit("join-game", "Player2");
        });
    }
    
    socket2.on("joined", (data) => {
        console.log("P2 Joined Slot:", data.slot);
        setTimeout(() => {
            console.log("P2 Submitting 20");
            socket2.emit("submit-secret", 20);
        }, 500); // Submit slightly later to ensure P1 is back
    });
}

// Timeout after 20s
setTimeout(() => {
    console.error("VERIFICATION TIMEOUT");
    process.exit(1);
}, 20000);
