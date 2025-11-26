// server.js  (final production-ready)
// One-to-one WebRTC signaling server using callId routing

import { WebSocketServer } from "ws";

const PORT = process.env.PORT || 8888;
const wss = new WebSocketServer({ port: PORT });

console.log(`Signaling server running on ws://0.0.0.0:${PORT}`);

// callId → { caller, callee }
const rooms = new Map();

wss.on("connection", (ws) => {
  console.log("Client connected");

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw);

      const { type, callId, payload } = msg;
      if (!callId) return;

      if (!rooms.has(callId)) {
        rooms.set(callId, { caller: null, callee: null });
      }

      const room = rooms.get(callId);

      // Register caller/callee automatically
      if (!room.caller) room.caller = ws;
      else if (!room.callee && room.caller !== ws) room.callee = ws;

      // determine target
      const target = room.caller === ws ? room.callee : room.caller;

      if (target && target.readyState === ws.OPEN) {
        target.send(JSON.stringify({ type, callId, payload }));
      }
    } catch (err) {
      console.error("Message error:", err);
    }
  });

  ws.on("close", () => {
    console.log("Client disconnected");

    // Remove from rooms
    for (const [callId, room] of rooms.entries()) {
      if (room.caller === ws) room.caller = null;
      if (room.callee === ws) room.callee = null;

      if (!room.caller && !room.callee) {
        rooms.delete(callId);
      }
    }
  });

  ws.on("error", (e) => console.error("WS Error:", e));
});
