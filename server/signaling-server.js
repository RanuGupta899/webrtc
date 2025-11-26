// server.js — Production-ready WebRTC signaling server for Railway
import { WebSocketServer } from "ws";

const PORT = process.env.PORT || 8888;

// Railway automatically upgrades ws:// → wss://
const wss = new WebSocketServer({
  port: PORT,
  host: "0.0.0.0",
});

console.log(`Signaling server running on port ${PORT}`);

// Map: callId → { caller, callee }
const rooms = new Map();

wss.on("connection", (ws) => {
  console.log("Client connected");

  // Keep connection alive (Railway closes idle connections)
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      console.error("Invalid JSON:", err);
      return;
    }

    const { type, callId, payload } = msg;
    if (!callId) return;

    // Create room if not exists
    if (!rooms.has(callId)) {
      rooms.set(callId, { caller: null, callee: null });
    }

    const room = rooms.get(callId);

    // Register caller / callee only once
    if (!room.caller) {
      room.caller = ws;
      console.log(`Caller joined room ${callId}`);
    } else if (!room.callee && room.caller !== ws) {
      room.callee = ws;
      console.log(`Callee joined room ${callId}`);
    }

    // Determine target peer
    const target = room.caller === ws ? room.callee : room.caller;

    // Forward signaling message
    if (target && target.readyState === ws.OPEN) {
      target.send(JSON.stringify({ type, callId, payload }));
    }
  });

  ws.on("close", () => {
    console.log("Client disconnected");

    // Cleanup rooms
    for (const [callId, room] of rooms.entries()) {
      if (room.caller === ws) room.caller = null;
      if (room.callee === ws) room.callee = null;

      // Remove empty rooms
      if (!room.caller && !room.callee) {
        rooms.delete(callId);
        console.log(`Room ${callId} removed`);
      }
    }
  });

  ws.on("error", (e) => {
    console.error("WebSocket error:", e);
  });
});

// Heartbeat (Railway kills inactive WS otherwise)
const interval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on("close", () => {
  clearInterval(interval);
});
