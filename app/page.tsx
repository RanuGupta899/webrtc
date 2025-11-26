"use client";

import { JSX, useEffect, useRef, useState } from "react";

/**
 * One-time WebRTC call client (App Router / TypeScript)
 * - Caller creates a callId and clicks "Start Call"
 * - Callee enters callId and clicks "Join Call"
 * - Signaling messages include callId so server routes between the two peers
 *
 * IMPORTANT: This assumes your signaling server forwards messages by callId.
 * Message shape sent to server: { type, callId, payload }
 */

function uuidv4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function Page(): JSX.Element {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);

  // Auto-detect deployed domain
const defaultWS =
  typeof window !== "undefined"
    ? window.location.hostname.includes("localhost")
      ? "ws://localhost:8888"
      : "wss://webrtc-production-ce34.up.railway.app"
    : "ws://localhost:8888";



  const [wsUrl, setWsUrl] = useState(defaultWS);  const [connected, setConnected] = useState(false);
  const [role, setRole] = useState<"caller" | "callee">("caller");
  const [status, setStatus] = useState("idle");
  const [callId, setCallId] = useState<string>("");
  const [inputCallId, setInputCallId] = useState<string>("");

  const rtcConfig: RTCConfiguration = {
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  };

  useEffect(() => {
    return () => cleanup();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function cleanup() {
    try {
      pcRef.current?.close();
      pcRef.current = null;
    } catch (e) {
      /* ignore */
    }

    try {
      wsRef.current?.close();
      wsRef.current = null;
    } catch (e) {
      /* ignore */
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }

    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;

    setStatus("idle");
  }

  async function startLocalStream(): Promise<MediaStream> {
    if (localStreamRef.current) return localStreamRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      localStreamRef.current = stream;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      setStatus("Local stream started");
      return stream;
    } catch (err) {
      console.warn("getUserMedia failed, using empty stream fallback:", err);
      // fallback to an empty stream — still allows negotiation for development
      const fallback = new MediaStream();
      localStreamRef.current = fallback;
      if (localVideoRef.current) localVideoRef.current.srcObject = fallback;
      setStatus("No camera/mic — using fallback stream");
      return fallback;
    }
  }

  function connectWebSocket(): void {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        setStatus("WebSocket connected");
      };

      ws.onmessage = async (ev: MessageEvent<string>) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            callId?: string;
            payload?: any;
          };
          // ignore messages for other callId
          if (msg.callId && msg.callId !== (callId || inputCallId)) return;

          if (msg.type === "offer" && role === "callee") {
            await handleRemoteOffer(msg.payload, msg.callId);
          } else if (msg.type === "answer" && role === "caller") {
            await handleRemoteAnswer(msg.payload);
          } else if (msg.type === "ice-candidate") {
            if (pcRef.current && msg.payload) {
              try {
                await pcRef.current.addIceCandidate(new RTCIceCandidate(msg.payload));
              } catch (e) {
                console.warn("addIceCandidate error:", e);
              }
            }
          } else if (msg.type === "hangup") {
            hangup(true);
          }
        } catch (e) {
          console.error("ws.onmessage parse/handle error", e);
        }
      };

      ws.onerror = (e) => {
        console.error("WebSocket error", e);
        setStatus("WebSocket error");
      };

      ws.onclose = () => {
        setConnected(false);
        setStatus("WebSocket closed");
      };
    } catch (e) {
      console.error("connectWebSocket failed", e);
      setStatus("WebSocket init error");
    }
  }

  function sendSignal(type: string, payload?: any, callIdToUse?: string) {
    const cid = callIdToUse ?? callId ?? inputCallId;
    if (!cid) {
      console.warn("No callId available to send signal:", type);
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      const msg = { type, callId: cid, payload };
      wsRef.current.send(JSON.stringify(msg));
    } else {
      console.warn("WebSocket not open - cannot send", type);
    }
  }

  function createPeerConnection(): RTCPeerConnection {
    // always create a fresh PC for a new call (guard: close old if exists)
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch (e) {}
      pcRef.current = null;
    }

    const pc = new RTCPeerConnection(rtcConfig);
    pcRef.current = pc;

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendSignal("ice-candidate", ev.candidate);
      }
    };

    pc.ontrack = (ev) => {
      if (remoteVideoRef.current) {
        // attach first received stream
        remoteVideoRef.current.srcObject = ev.streams[0] ?? null;
      }
    };

    pc.onconnectionstatechange = () => {
      setStatus(`PC: ${pc.connectionState}`);
    };

    return pc;
  }

  async function attachTracksIfNeeded(pc: RTCPeerConnection, stream: MediaStream) {
    const existingTracks = pc.getSenders().map((s) => s.track).filter(Boolean);
    stream.getTracks().forEach((track) => {
      if (!existingTracks.includes(track)) {
        pc.addTrack(track, stream);
      }
    });
  }

  // Caller: create callId and start the call (create offer)
  async function startCall() {
    // create new call id
    const cid = uuidv4();
    setCallId(cid);
    setInputCallId(cid); // prefill input so callee can join if on same device
    setRole("caller");

    connectWebSocket();
    setStatus("Creating peer and preparing offer...");

    const stream = await startLocalStream();
    const pc = createPeerConnection();

    await attachTracksIfNeeded(pc, stream);

    // create offer once
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    // send with callId so server routes
    sendSignal("offer", offer, cid);

    setStatus(`Offer sent. Share call ID: ${cid}`);
  }

  // Callee: join a call using an existing callId (inputCallId)
  async function joinCall() {
    if (!inputCallId) {
      alert("Enter call ID to join.");
      return;
    }
    setCallId(inputCallId);
    setRole("callee");
    connectWebSocket();

    setStatus("Ready to receive offer (joined call).");
    // server should forward the offer to this client; when offer arrives ws.onmessage will call handleRemoteOffer
  }

  async function handleRemoteOffer(offer: RTCSessionDescriptionInit, incomingCallId?: string) {
    setStatus("Received offer; creating answer...");
    if (incomingCallId) setCallId(incomingCallId);

    const stream = await startLocalStream();
    const pc = createPeerConnection();

    // set remote then add local tracks
    await pc.setRemoteDescription(offer);
    await attachTracksIfNeeded(pc, stream);

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    // send answer back (server routes by callId)
    sendSignal("answer", answer);
    setStatus("Answer sent; connected (pending ICE).");
  }

  async function handleRemoteAnswer(answer: RTCSessionDescriptionInit) {
    if (!pcRef.current) {
      console.warn("No pc when answer received");
      return;
    }
    await pcRef.current.setRemoteDescription(answer);
    setStatus("Connected (answer applied).");
  }

  function hangup(remote = false) {
    if (!remote) {
      sendSignal("hangup", null);
    }
    cleanup();
    setStatus("Call ended");
  }

  return (
    <div className="min-h-screen bg-gray-900 text-white p-6 flex flex-col items-center">
      <h1 className="text-3xl font-bold mb-6 text-teal-400">WebRTC One-Time Call (caller ↔ callee)</h1>

      <div className="bg-gray-800 p-6 rounded-xl shadow-xl w-full max-w-xl mb-6">
        <label className="block mb-4">
          <span className="text-gray-300">Signaling Server (WebSocket)</span>
          <input
            value={wsUrl}
            onChange={(e) => setWsUrl(e.target.value)}
            className="w-full mt-1 p-2 rounded bg-gray-700 border border-gray-600"
            placeholder="ws://localhost:8888"
          />
        </label>

        <div className="grid grid-cols-2 gap-3 mb-4">
          <div>
            <button
              onClick={() => {
                connectWebSocket();
              }}
              disabled={connected}
              className="w-full px-3 py-2 bg-blue-600 hover:bg-blue-700 rounded"
            >
              Connect WS
            </button>
          </div>

          <div>
            <button
              onClick={() => {
                if (connected) {
                  setStatus("WebSocket already connected");
                } else {
                  connectWebSocket();
                }
              }}
              className="w-full px-3 py-2 bg-indigo-600 hover:bg-indigo-700 rounded"
            >
              Ensure WS
            </button>
          </div>
        </div>

        <label className="block mb-4">
          <span className="text-gray-300">Call ID (share this with callee)</span>
          <input
            value={callId}
            readOnly
            className="w-full mt-1 p-2 rounded bg-gray-800 border border-gray-600"
            placeholder="Not created yet"
          />
        </label>

        <div className="grid grid-cols-3 gap-3 mb-4">
          <button
            onClick={startCall}
            className="col-span-1 px-3 py-2 bg-green-600 hover:bg-green-700 rounded"
          >
            Create & Start Call (Caller)
          </button>

          <input
            className="col-span-1 p-2 rounded bg-gray-700 border border-gray-600"
            placeholder="Paste call ID here"
            value={inputCallId}
            onChange={(e) => setInputCallId(e.target.value)}
          />

          <button
            onClick={joinCall}
            className="col-span-1 px-3 py-2 bg-yellow-600 hover:bg-yellow-700 rounded"
          >
            Join Call (Callee)
          </button>
        </div>

        <div className="flex gap-3">
          <button onClick={() => hangup(false)} className="px-3 py-2 bg-red-600 hover:bg-red-700 rounded">
            Hang Up
          </button>

          <div className="ml-auto text-gray-300">
            <strong>Status:</strong> {status}
          </div>
        </div>
      </div>

      <div className="flex gap-6 flex-wrap justify-center w-full px-6">
        <div className="text-center flex-1">
          <p className="mb-3 font-semibold text-teal-300">Local Stream</p>
          <video ref={localVideoRef} autoPlay playsInline muted className="w-full max-w-md h-56 bg-black rounded-2xl shadow-2xl border border-gray-700" />
        </div>

        <div className="text-center flex-1">
          <p className="mb-3 font-semibold text-orange-300">Remote Stream</p>
          <video ref={remoteVideoRef} autoPlay playsInline className="w-full max-w-md h-56 bg-black rounded-2xl shadow-2xl border border-gray-700" />
        </div>
      </div>
    </div>
  );
}
