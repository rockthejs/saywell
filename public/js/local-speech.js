// Free, private speech recognition built into Chrome and Edge (139+). Audio and text stay on the laptop.
// Same callback shape as SpeechStream in capture.js, so live.js and dictate.js can use either.

const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;

const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);

/** "available" | "downloadable" | "downloading" | "unavailable" */
export async function localAvailability(lang) {
  // Brave and Opera show the speech API but switch off the on-device engine behind it, so it fails silently.
  if (navigator.brave || /\bOPR\//.test(navigator.userAgent)) return "unavailable";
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
// When long speech is cut into chunks: `cont` means this chunk carries on from the last one (no capital,
// leading "…"), `more` means the sentence carries on in the next one (trailing "…" instead of a full stop),
// and `question` says whether the whole sentence started like a question.
export function punctuateIfBare(text, { cont = false, more = false, question } = {}) {
  let t = String(text || "").trim();
  if (!t) return t;
  if (cont) t = "…" + t;
  else t = t[0].toUpperCase() + t.slice(1);
  if (/[.?!…,;:]$/.test(t)) return more ? t.replace(/[,;:]$/, "") + "…" : t;
  if (more) return t + "…";
  const q = question ?? QUESTION_START.test(t);
  return t + (q ? "?" : ".");
}


/**
 * On-device speech often keeps one result open for minutes when nobody pauses (podcasts, fast talkers).
 * Decide when to cut a finished chunk off the front of a still-growing result so the transcript and the
 * adviser get regular turns. Returns the word index to cut up to, or 0 to wait.
 */
export const CHUNK = { words: 45, seconds: 20, minWords: 15, holdBack: 3 };
export function chunkCut(totalWords, emitted, msSinceChunk, c = CHUNK) {
  const fresh = totalWords - emitted;
  if (fresh - c.holdBack < c.minWords) return 0;                       // keep the last few words: they still change
  if (fresh >= c.words || msSinceChunk >= c.seconds * 1000) return totalWords - c.holdBack;
  return 0;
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
    const emitted = new Map();   // result index -> words already sent as turns
    rec.onresult = (e) => {
      let partial = "";
      const send = (words, opts) => {
        const clean = punctuateIfBare(words.join(" "), opts);
        if (!clean) return;
        const durationMs = this.turnStart ? Date.now() - this.turnStart : words.length * 380;
        this.onTurn({ text: clean, durationMs });
      };
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i], words = (r[0] ? r[0].transcript : "").trim().split(/\s+/).filter(Boolean);
        const done = emitted.get(i) || 0;
        const question = QUESTION_START.test(words.join(" "));
        if (r.isFinal) {
          this.onPartial("");
          if (words.length > done) send(words.slice(done), { cont: done > 0, question });
          emitted.delete(i);
          this.turnStart = 0;
        } else {
          if (!this.turnStart) this.turnStart = Date.now();
          const cut = chunkCut(words.length, done, Date.now() - this.turnStart);
          if (cut > done) { send(words.slice(done, cut), { cont: done > 0, more: true }); emitted.set(i, cut); this.turnStart = Date.now(); }
          partial += (partial ? " " : "") + words.slice(emitted.get(i) || 0).join(" ");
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
