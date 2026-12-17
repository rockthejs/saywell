// Live speech capture. Each audio source (your mic, the shared meeting tab) gets its own
// AssemblyAI WebSocket. Audio goes straight from the browser to AssemblyAI using a 60-second
// token from our server, so it never passes through or rests on Saywell's servers.
import { api } from "./api.js";

let workletLoaded = new WeakMap();

export async function audioContext() {
  const ctx = new AudioContext();
  if (!workletLoaded.get(ctx)) { await ctx.audioWorklet.addModule("/js/pcm-worklet.js"); workletLoaded.set(ctx, true); }
  if (ctx.state === "suspended") await ctx.resume();
  return ctx;
}

export async function getMic() {
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
}

/** Ask the user to share the meeting tab with its audio. Must be called straight from a click. */
export async function getMeetingTab() {
  const ms = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: "browser" },   // opens Chrome's picker on the "Chrome Tab" list
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    preferCurrentTab: false, selfBrowserSurface: "exclude", surfaceSwitching: "include", systemAudio: "include"
  });
  if (!ms.getAudioTracks().length) {
    ms.getTracks().forEach((t) => t.stop());
    const e = new Error("no-audio"); e.code = "no-audio"; throw e;
  }
  return ms;
}

export class SpeechStream {
  /**
   * @param {object} o
   * @param {AudioContext} o.ctx
   * @param {MediaStream} o.media
   * @param {string} o.sessionId  server session (counts usage, gates tokens)
   * @param {"us"|"them"|"room"|"dictate"} o.stream
   * @param {(text:string)=>void} o.onPartial
   * @param {(turn:{text:string, speaker?:string, durationMs:number})=>void} o.onTurn
   * @param {(state:string, detail?:string)=>void} o.onState
   * @param {(rms:number)=>void} [o.onLevel]
   */
  constructor(o) {
    Object.assign(this, o);
    this.running = false; this.ws = null; this.retries = 0; this.pendingUnformatted = new Map();
  }

  async start() {
    this.running = true;
    this.source = this.ctx.createMediaStreamSource(this.media);
    this.node = new AudioWorkletNode(this.ctx, "pcm16-downsampler", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
    this.mute = this.ctx.createGain(); this.mute.gain.value = 0;   // keeps the graph running without playing audio back
    this.source.connect(this.node); this.node.connect(this.mute); this.mute.connect(this.ctx.destination);
    this.node.port.onmessage = (e) => {
      const { pcm, rms } = e.data;
      if (this.onLevel) this.onLevel(rms);
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(pcm);
    };
    await this.connect();
  }

  async connect() {
    this.onState("connecting");
    const { url } = await api("/api/stt-token", { sessionId: this.sessionId, stream: this.stream });
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => { this.retries = 0; this.onState("listening"); };
    ws.onmessage = (e) => this.handle(e.data);
    ws.onerror = () => {};
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.running) return this.onState("stopped");
      if (this.retries++ < 4) {
        this.onState("reconnecting", e.reason || "");
        setTimeout(() => this.running && this.connect().catch((err) => this.onState("error", err.message)), 800 * this.retries);
      } else this.onState("error", "Lost the speech connection. Check your internet and start again.");
    };
  }

  handle(raw) {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "Turn") {
      const words = Array.isArray(msg.words) ? msg.words : [];
      const durationMs = words.length ? Math.max(0, (words[words.length - 1].end || 0) - (words[0].start || 0)) : 0;
      if (!msg.end_of_turn) { this.onPartial(msg.transcript || ""); return; }
      const key = msg.turn_order;
      if (msg.turn_is_formatted) {
        const p = this.pendingUnformatted.get(key);
        if (p) { clearTimeout(p.timer); this.pendingUnformatted.delete(key); }
        this.onPartial("");
        this.onTurn({ text: msg.transcript || "", speaker: msg.speaker_label, durationMs });
      } else {
        // Formatting usually follows within a moment; fall back to the raw turn if it doesn't.
        const timer = setTimeout(() => {
          this.pendingUnformatted.delete(key);
          this.onPartial("");
          this.onTurn({ text: msg.transcript || "", speaker: msg.speaker_label, durationMs });
        }, 1500);
        this.pendingUnformatted.set(key, { timer });
        this.onPartial(msg.transcript || "");
      }
    } else if (msg.type === "Termination") {
      this.onState("stopped");
    } else if (msg.type === "Warning") {
      // one sentence was lost; keep going
    } else if (msg.error) {
      this.onState("error", String(msg.error));
    }
  }

  async stop() {
    this.running = false;
    for (const p of this.pendingUnformatted.values()) clearTimeout(p.timer);
    this.pendingUnformatted.clear();
    try { if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "Terminate" })); } catch { /* closing anyway */ }
    const ws = this.ws;
    setTimeout(() => { try { ws && ws.close(1000); } catch { /* ignore */ } }, 1200);
    try { this.source && this.source.disconnect(); this.node && this.node.disconnect(); this.mute && this.mute.disconnect(); } catch { /* ignore */ }
  }
}

/** Heartbeat: tells the server how long the session has been running so it can count usage. */
export function startHeartbeat(sessionId, onLimit) {
  let last = Date.now();
  const beat = async () => {
    const now = Date.now(), seconds = (now - last) / 1000; last = now;
    try { await api("/api/sessions/beat", { id: sessionId, seconds }); }
    catch (e) { if (e.status === 402 || e.status === 410 || e.status === 404) onLimit(e); }
  };
  const id = setInterval(beat, 60000);
  return { stop: async () => { clearInterval(id); await beat().catch(() => {}); api("/api/sessions/end", { id: sessionId }).catch(() => {}); } };
}
