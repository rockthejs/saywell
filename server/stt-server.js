// Speech on your own server (client edition): the browser streams 16 kHz PCM over a WebSocket, this cuts it
// into utterances with a simple voice-activity detector, and sends each one to a Parakeet (or Whisper) server
// with an OpenAI-compatible /v1/audio/transcriptions endpoint, such as parakeet-api on the Mac Studio.
// Replies use the same message shape as AssemblyAI, so the browser code is shared.

const SAMPLE_RATE = 16000;

export function wavFromPcm16(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export function rms(pcm) {
  const n = Math.floor(pcm.length / 2);
  if (!n) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2) / 32768; s += v * v; }
  return Math.sqrt(s / n);
}

/** Apply "heard = written" corrections, e.g. "render safe = Rendersafe". */
export function applyDictionary(text, pairs) {
  let out = text;
  for (const { from, to } of pairs) out = out.replace(from, to);
  return out;
}
export function parseDictionary(src) {
  return String(src || "").split("\n").map((l) => l.trim()).filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => {
    const i = l.indexOf("=");
    const heard = l.slice(0, i).trim(), written = l.slice(i + 1).trim();
    const esc = heard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return { from: new RegExp(`\\b${esc}\\b`, "gi"), to: written };
  }).filter((p) => p.to);
}

/**
 * Segment audio into utterances. Calls onUtterance(pcmBuffer, durationMs).
 * Speech starts when a 100 ms chunk is well above the running noise floor; it ends after ~0.8 s of quiet
 * or 20 s of continuous speech.
 */
export class Segmenter {
  constructor(onUtterance, { silenceChunks = 8, maxMs = 20000, minMs = 400 } = {}) {
    this.onUtterance = onUtterance; this.silenceChunks = silenceChunks; this.maxMs = maxMs; this.minMs = minMs;
    this.noise = 0.004; this.speaking = false; this.parts = []; this.quiet = 0; this.ms = 0; this.pre = [];
  }
  push(chunk) {
    const level = rms(chunk);
    const chunkMs = (chunk.length / 2) / SAMPLE_RATE * 1000;
    const threshold = Math.max(0.012, this.noise * 3);
    const loud = level > threshold;
    if (!this.speaking) {
      this.noise = this.noise * 0.95 + Math.min(level, 0.05) * 0.05;
      this.pre.push(chunk); if (this.pre.length > 3) this.pre.shift();      // keep 300 ms lead-in
      if (loud) { this.speaking = true; this.parts = [...this.pre]; this.ms = this.pre.length * chunkMs; this.quiet = 0; this.pre = []; }
      return;
    }
    this.parts.push(chunk); this.ms += chunkMs;
    this.quiet = loud ? 0 : this.quiet + 1;
    if (this.quiet >= this.silenceChunks || this.ms >= this.maxMs) this.flush();
  }
  flush() {
    if (this.speaking) {
      // Drop the trailing quiet (keep 200 ms) so timing is right and the speech server does less work.
      const drop = Math.max(0, this.quiet - 2);
      const parts = drop ? this.parts.slice(0, this.parts.length - drop) : this.parts;
      const ms = parts.reduce((n, p) => n + (p.length / 2) / SAMPLE_RATE * 1000, 0);
      if (ms >= this.minMs) this.onUtterance(Buffer.concat(parts), ms);
    }
    this.speaking = false; this.parts = []; this.quiet = 0; this.ms = 0;
  }
}

export async function transcribe({ url, model, pcm, fetchImpl = fetch, language }) {
  const form = new FormData();
  form.append("file", new Blob([wavFromPcm16(pcm)], { type: "audio/wav" }), "utterance.wav");
  if (model) form.append("model", model);
  form.append("response_format", "json");
  if (language) form.append("language", language);
  const res = await fetchImpl(url, { method: "POST", body: form });
  if (!res.ok) throw new Error(`speech server ${res.status}`);
  const j = await res.json();
  return String((j && j.text) || "").trim();
}

/** Run one browser stream: binary PCM in, AssemblyAI-shaped Turn messages out. */
export function attachSpeechSocket(conn, { url, model, dictionary = [], fetchImpl = fetch, language }) {
  let order = 0, queue = Promise.resolve(), closed = false;
  conn.send(JSON.stringify({ type: "Begin" }));
  const seg = new Segmenter((pcm, ms) => {
    const turn = order++;
    // Keep turns in order even if one transcription is slower than the next.
    queue = queue.then(async () => {
      try {
        let text = await transcribe({ url, model, pcm, fetchImpl, language });
        if (!text || closed) return;
        text = applyDictionary(text, dictionary);
        conn.send(JSON.stringify({ type: "Turn", turn_order: turn, end_of_turn: true, turn_is_formatted: true, transcript: text, words: [{ start: 0, end: Math.round(ms) }] }));
      } catch (e) {
        if (!closed) conn.send(JSON.stringify({ type: "Warning", error: "The speech server didn't answer for one sentence." }));
      }
    });
  });
  conn.on("message", (data, binary) => {
    if (binary) seg.push(data);
    else {
      try { const m = JSON.parse(data); if (m.type === "Terminate") { seg.flush(); queue.then(() => { conn.send(JSON.stringify({ type: "Termination" })); conn.close(1000); }); } }
      catch { /* ignore */ }
    }
  });
  conn.on("close", () => { closed = true; });
  return seg;
}
