// Free, private speech recognition built into Chrome and Edge (139+). Audio and text stay on the laptop.
// Same callback shape as SpeechStream in capture.js, so live.js and dictate.js can use either.

const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;

const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);

/** "available" | "downloadable" | "downloading" | "unavailable" */
export async function localAvailability(lang) {
  const C = SR();
  if (!C || typeof C.available !== "function") return "unavailable";
  try { return await withTimeout(C.available({ langs: [lang], processLocally: true }), 4000, "unavailable"); }
  catch { return "unavailable"; }
}

/** Download the language pack if needed. Must run from a click: browsers refuse it otherwise. */
export async function ensureLocal(lang) {
  const state = await localAvailability(lang);
  if (state === "available") return true;
  if (state === "unavailable") return false;
  const C = SR();
  try {
    // Some Chromium builds (Brave, for one) never finish installing, so don't wait forever.
    const ok = await withTimeout(C.install({ langs: [lang], processLocally: true }), 120000, false);
    return ok === true || (await localAvailability(lang)) === "available";
  } catch { return false; }
}

const QUESTION_START = /^(what|how|when|where|why|who|whom|whose|which|can|could|would|will|won't|do|does|did|didn't|is|isn't|are|aren't|was|were|should|shall|have|has|may|might|any|anyone|anything)\b/i;

/** On-device recognisers often return bare text. Add a capital and an ending so the adviser can spot questions. */
export function punctuateIfBare(text) {
  let t = String(text || "").trim();
  if (!t) return t;
  t = t[0].toUpperCase() + t.slice(1);
  if (/[.?!…]$/.test(t)) return t;
  return t + (QUESTION_START.test(t) ? "?" : ".");
}

export class LocalSpeechStream {
  /**
   * @param {object} o
   * @param {MediaStream|null} o.media   audio to listen to; null means the default microphone
   * @param {string} o.lang              e.g. "en-GB"
   * @param {AudioContext} [o.ctx]       only used for the level meter
   * @param {(text:string)=>void} o.onPartial
   * @param {(turn:{text:string, durationMs:number})=>void} o.onTurn
   * @param {(state:string, detail?:string)=>void} o.onState
   * @param {(rms:number)=>void} [o.onLevel]
   */
  constructor(o) {
    Object.assign(this, o);
    this.running = false; this.rec = null; this.restarts = 0; this.startedAt = 0; this.turnStart = 0;
  }

  async start() {
    this.running = true;
    if (this.ctx && this.media && this.onLevel) {
      const src = this.ctx.createMediaStreamSource(this.media);
      const an = this.ctx.createAnalyser(); an.fftSize = 1024;
      src.connect(an);
      const buf = new Float32Array(an.fftSize);
      this.levelTimer = setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let s = 0; for (const v of buf) s += v * v;
        this.onLevel(Math.sqrt(s / buf.length));
      }, 100);
      this.levelNodes = [src, an];
    }
    this.open();
  }

  open() {
    const C = SR();
    if (!C) { this.onState("error", "This browser has no built-in speech recognition."); return; }
    const rec = new C();
    rec.lang = this.lang;
    rec.processLocally = true;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    this.rec = rec;
    this.startedAt = Date.now();

    rec.onstart = () => this.onState("listening");
    rec.onresult = (e) => {
      let partial = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i], text = r[0] ? r[0].transcript : "";
        if (r.isFinal) {
          const clean = punctuateIfBare(text);
          this.onPartial("");
          if (clean) {
            const words = clean.split(/\s+/).length;
            const durationMs = this.turnStart ? Date.now() - this.turnStart : words * 380;
            this.onTurn({ text: clean, durationMs });
          }
          this.turnStart = 0;
        } else {
          if (!this.turnStart) this.turnStart = Date.now();
          partial += text;
        }
      }
      if (partial) this.onPartial(partial.trim());
    };
    rec.onerror = (e) => {
      const err = e.error;
      if (err === "no-speech" || err === "aborted") return;           // normal during pauses; onend restarts
      const msg = {
        "not-allowed": "Microphone access was blocked.",
        "service-not-allowed": "This browser won't run on-device speech here.",
        "language-not-supported": "The speech pack for this language isn't installed.",
        "audio-capture": "Couldn't capture this audio.",
        "network": "On-device speech tried to use the network."
      }[err] || `Speech recognition stopped (${err}).`;
      this.fatal = { code: err, msg };
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      if (!this.running) return this.onState("stopped");
      if (this.fatal) { const f = this.fatal; this.running = false; return this.onState("error", f.msg, f.code); }
      // Chrome ends sessions after silence or a time limit. Restart, but give up if it keeps dying instantly.
      const quick = Date.now() - this.startedAt < 1500;
      this.restarts = quick ? this.restarts + 1 : 0;
      if (this.restarts > 5) { this.running = false; return this.onState("error", "Built-in speech keeps stopping.", "flapping"); }
      setTimeout(() => this.running && this.open(), quick ? 400 : 50);
    };

    try {
      const track = this.media && this.media.getAudioTracks()[0];
      if (track) rec.start(track); else rec.start();
    } catch (err) {
      this.running = false;
      this.onState("error", "Couldn't start built-in speech on this audio.", "start-failed");
    }
  }

  async stop() {
    this.running = false;
    clearInterval(this.levelTimer);
    try { this.levelNodes && this.levelNodes.forEach((n) => n.disconnect()); } catch { /* ignore */ }
    try { this.rec && this.rec.stop(); } catch { /* already stopped */ }
  }
}
