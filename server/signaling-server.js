// server/signaling-server.js
// Minimal WebSocket signaling server for one-to-one calls.
// Usage: node server/signaling-server.js

const WebSocket = require('ws');

const PORT = process.env.SIGNAL_PORT || 8888;
const wss = new WebSocket.Server({ port: PORT });

console.log(`Signaling server running on ws://localhost:${PORT}`);

// Keep the list of connected clients (simple).
// For a one-time 1:1 call we relay messages to the other connected peer.
let clients = new Set();

wss.on('connection', (ws) => {
  console.log('Client connected');
  clients.add(ws);

  ws.on('message', (message) => {
    // Expect JSON messages with a { type, payload } shape
    try {
      const data = JSON.parse(message.toString());
      console.log('Received message:', data.type);

      // Broadcast to all other clients (except sender)
      for (const client of clients) {
        if (client !== ws && client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify(data));
        }
      }
    } catch (err) {
      console.error('Invalid message', err);
    }
  });

  ws.on('close', () => {
    console.log('Client disconnected');
    clients.delete(ws);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error', err);
    clients.delete(ws);
  });
});
