// Saywell Live advisor engine. Pure module: runs in the browser and in Node tests.
// It receives finished turns ("us" from the mic, "them" from the shared meeting tab, or "room" for
// in-person meetings), keeps the meeting state in memory only, and decides when a rule-based card
// should show and when it's worth asking the AI for a content card.

export const SENSITIVITY = {
  quiet:    { gap: 90, llmGap: 120, conf: 0.8,  quietGap: 300 },
  balanced: { gap: 40, llmGap: 55,  conf: 0.65, quietGap: 180 },
  chatty:   { gap: 18, llmGap: 25,  conf: 0.5,  quietGap: 90 }
};

const Q_START = /^(what|how|when|where|why|who|which|can|could|would|will|do|does|did|is|are|was|were|should|have|has)$/i;
/** Speech without punctuation can turn a whole paragraph into one "question". Keep just the question part. */
export function trimQuestion(q, max = 25) {
  const w = String(q || "").trim().split(/\s+/).filter(Boolean);
  if (w.length <= max) return w.join(" ");
  for (let j = Math.max(0, w.length - max); j < w.length - 2; j++) {
    if (Q_START.test(w[j].replace(/[^a-z']/gi, ""))) { const out = w.slice(j).join(" "); return out[0].toUpperCase() + out.slice(1); }
  }
  return "…" + w.slice(-max).join(" ");
}

export const KINDS = { ask: "Ask", add: "Add", answer: "Answer", coach: "Coach", clarify: "Clarify", pace: "Pace", close: "Close" };

const JARGON = ["rag", "embedding", "embeddings", "vector database", "vector", "reranker", "llm", "llms", "quantised", "quantized",
  "inference", "latency", "p95", "orchestration", "deterministic", "map-reduce", "top-k", "corpus", "open weights", "benchmarks",
  "eval set", "evals", "api", "apis", "rpa", "chunk", "chunking", "kubernetes", "microservices", "fine-tuning", "fine-tune",
  "tokens", "context window", "agentic", "pipeline", "schema", "backend", "middleware", "throughput"];

const STOP = new Set(("the a an and or but so to of in on for with at by from is are was were be been it its this that those these what " +
  "which who whom how when where why do does did can could would should will shall we you they our your their us me my i he she " +
  "him her them if not just really actually roughly exactly even then than there here about into as up out any some much many " +
  "more most very").split(" "));

// Question families with what a real answer tends to contain.
const Q_GROUPS = [
  { q: /\b(cost|price|pricing|budget|pay|spend|number)\b/i, a: /£|\$|€|\b\d|\bthousand\b|\bgrand\b|\bk\b|\bfixed\b|per (month|year|day|seat)/i, min: 3 },
  { q: /\bhow long\b|\bwhen\b|timeline|start date|deadline/i, a: /\b(weeks?|months?|days?|monday|tuesday|wednesday|thursday|friday|quarter|q[1-4]|date|by the|\d)/i, min: 3 },
  { q: /who (maintains|supports|looks after|runs|owns)/i, a: /handover|support|maintain|train|health check|we('d| would| will)|our team/i, min: 5 },
  { q: /who else|other clients|references?\b|case stud/i, a: /client|customer|reference|case|company|firm/i, min: 5 },
  { q: /how do (we|you|i) know|working|measure|success|kpi/i, a: /score|measure|metric|accuracy|test|target|track/i, min: 5 },
  { q: /make[s]? (things|stuff) up|hallucinat|wrong answers?|accurate/i, a: /cite|source|page|links?|guess|evidence|check/i, min: 5 },
  { q: /secur|data|privacy|gdpr|leave the building|where does (it|that|this) run/i, a: /on[- ]prem|local|server|encrypt|never leaves|stays|uk|eu|retention|stored/i, min: 5 },
  { q: /how (would|does|will|could) (that|it|this) (even )?work/i, a: /./, min: 15 }
];

const CONFUSED = /not sure (i|we) (follow|followed|understand|get)|you('ve| have) lost me|i('m| am) lost|what do you mean|can you explain|in plain english|too technical|over my head|\.\.\.$/i;

const words = (t) => String(t).split(/\s+/).filter(Boolean);
const norm = (t) => String(t).toLowerCase().replace(/[^a-z0-9£$€\s'-]/g, " ");
export const mmss = (s) => { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); };

function keywords(t) { return words(norm(t)).filter((w) => w.length > 3 && !STOP.has(w)); }
function overlap(a, b) {
  const A = new Set(words(norm(a))), B = new Set(words(norm(b)));
  if (!A.size || !B.size) return 0;
  let n = 0; A.forEach((w) => { if (B.has(w)) n++; });
  return n / Math.min(A.size, B.size);
}

export class AdvisorEngine {
  constructor({ sensitivity = "balanced", audience = "mixed", mode = "call", rules = true } = {}) {
    this.sensitivity = SENSITIVITY[sensitivity] ? sensitivity : "balanced";
    this.audience = audience;
    this.mode = mode;            // "call" (mic + shared tab) or "room" (mic only)
    this.rules = rules;
    this.turns = [];
    this.cards = [];
    this.open = [];
    this.usQs = 0;
    this.fb = { up: 0, down: 0 };
    this.talk = { us: 0, them: 0 };
    this.lastCardT = -1e9;
    this.lastLLM = -1e9;
    this.lastShareNudge = -1e9;
    this.lastQuietAsk = -1e9;
    this.runStart = null;
    this.runFlagged = null;
    this.lastActivity = { us: -1e9, them: -1e9 };
  }

  get cfg() { return SENSITIVITY[this.sensitivity]; }
  setSensitivity(s) { if (SENSITIVITY[s]) this.sensitivity = s; }

  /** Live speech activity (partials), used for "you've held the floor" timing. */
  activity(side, now) {
    if (side === "us") {
      if (this.runStart === null || this.lastActivity.them > this.runStart) this.runStart = now;
      this.lastActivity.us = now;
    } else if (side === "them") {
      this.lastActivity.them = now;
      this.runStart = null;
    }
  }

  /** True when a mic turn is just the meeting audio leaking from speakers into the mic. */
  isEcho(turn) {
    if (turn.side !== "us" || this.mode !== "call") return false;
    return this.turns.some((t) => t.side === "them" && Math.abs(t.end - turn.end) < 10 && overlap(t.text, turn.text) > 0.6);
  }

  showCard(card, now, force = false) {
    if (!force && now - this.lastCardT < this.cfg.gap) return null;
    const c = { id: this.cards.length + 1, t: now, fb: null, origin: "rule", ...card };
    this.cards.push(c);
    this.lastCardT = now;
    return c;
  }

  feedback(cardId, value) {
    const c = this.cards.find((x) => x.id === cardId);
    if (!c) return;
    if (c.fb) this.fb[c.fb]--;
    c.fb = c.fb === value ? null : value;
    if (c.fb) this.fb[c.fb]++;
    return c;
  }

  /**
   * Add a finished turn. Returns { cards, askLLM, echo }.
   * turn: { side: "us"|"them"|"room", who, text, start, end } with times in seconds from meeting start.
   */
  addTurn(turn) {
    const out = { cards: [], askLLM: false, echo: false };
    const text = String(turn.text || "").trim();
    if (!text) return out;
    const t = { ...turn, text, w: words(text).length, i: this.turns.length };
    if (this.isEcho(t)) { out.echo = true; return out; }
    this.turns.push(t);
    const now = t.end;
    if (t.side === "us" || t.side === "them") this.talk[t.side] += Math.max(0, t.end - t.start);
    this.activity(t.side, now);
    const push = (c) => { if (c) out.cards.push(c); return c; };

    if (t.side === "us") {
      this.usQs += (text.match(/\?/g) || []).length;
      for (const q of this.open) {
        if (q.done) continue;
        if (this.resolves(q, t)) { q.done = true; continue; }
        q.turns++;
      }
      if (this.rules) {
        const stale = this.open.find((q) => !q.done && q.turns >= 2 && !q.nudged);
        if (stale) {
          const c = push(this.showCard({
            type: "answer",
            text: stale.asked > 1 ? `${stale.by} has asked this ${stale.asked} times: “${stale.text}” Answer it now.` : `${stale.by}'s question is still open: “${stale.text}”`,
            why: `First asked at ${mmss(stale.t)}. ${stale.turns} of your turns without a direct answer.`
          }, now, stale.asked > 1 || stale.turns >= 5));
          if (c) stale.nudged = true;
        }
        if (!out.cards.length && this.audience !== "technical") {
          const hits = this.jargon(text);
          if (hits.length >= 3) push(this.showCard({ type: "clarify", text: `Jargon: ${hits.slice(0, 3).join(", ")}. Say what it means for them.`, why: "This audience cares about time, cost and risk, not architecture." }, now));
        }
      }
    } else if (t.side === "them") {
      const qs = text.match(/[^.?!]*\?/g);
      if (qs) for (const raw of qs) {
        const q = trimQuestion(raw.trim());
        if (words(q).length < 2) continue;
        const g = Q_GROUPS.findIndex((x) => x.q.test(q));
        const same = g >= 0 && this.open.find((o) => !o.done && o.g === g);
        if (same) { same.text = q; same.by = t.who; same.asked++; same.nudged = false; }
        else this.open.push({ text: q, g, by: t.who, t: t.start, turns: 0, asked: 1, done: false, nudged: false });
      }
      if (this.rules && CONFUSED.test(text)) {
        push(this.showCard({ type: "pace", text: `${t.who} sounds unsure. Stop and ask which part to go back over.`, why: `“${text.length > 70 ? text.slice(0, 70) + "…" : text}”` }, now, true));
      }
      const worth = /\?/.test(text) || t.w >= 12 || /\.\.\.$/.test(text);
      out.askLLM = worth && !out.cards.length && this.llmReady(now);
      // "You've gone quiet": they've been talking a while and we haven't, so ask the AI for a way back in.
      const quietFor = now - Math.max(this.lastActivity.us, this.firstThem ?? now);
      if (out.askLLM && this.rules && quietFor >= this.cfg.quietGap && now - this.lastQuietAsk >= this.cfg.quietGap) {
        out.hint = { quiet: Math.round(quietFor) };
        this.lastQuietAsk = now;
      }
      if (this.firstThem === undefined) this.firstThem = t.start;
    } else {
      // in the room: we can't tell sides apart, so the AI does the listening
      out.askLLM = t.w >= 8 && this.llmReady(now);
    }
    return out;
  }

  llmReady(now) { return now - this.lastLLM >= this.cfg.llmGap && now - this.lastCardT >= this.cfg.gap * 0.6; }
  markLLM(now) { this.lastLLM = now; }

  /** Accept an AI card if it clears the confidence bar for the current sensitivity. */
  acceptAICard(v, now) {
    if (!v || !v.show || typeof v.text !== "string" || !v.text.trim()) return null;
    if ((+v.confidence || 0) < this.cfg.conf) return null;
    const type = KINDS[v.type] ? v.type : "add";
    const text = v.text.trim().slice(0, 160);
    if (this.cards.some((c) => c.text.toLowerCase() === text.toLowerCase())) return null;
    return this.showCard({ type, text, why: String(v.why || "").slice(0, 160), source: String(v.source || "").slice(0, 120), fromDocs: v.fromDocs === true, origin: "ai" }, now, true);
  }

  resolves(q, t) {
    const g = Q_GROUPS[q.g];
    if (g) return g.a.test(t.text) && t.w >= g.min;
    if (words(q.text).length <= 5) return true;
    const kw = keywords(q.text);
    const lower = t.text.toLowerCase();
    return t.w >= 10 && kw.some((k) => lower.includes(k.slice(0, Math.max(4, k.length - 2))));
  }

  jargon(text) {
    const lower = " " + text.toLowerCase().replace(/[,.;:!?()]/g, " ") + " ";
    return [...new Set(JARGON.filter((j) => lower.includes(" " + j + " ")))];
  }

  /** Continuous checks, call about once a second. Returns a card or null. */
  tick(now) {
    if (!this.rules || this.mode !== "call") return null;
    if (this.runStart !== null && now - this.lastActivity.us < 4 && now - this.runStart > 30 && this.runFlagged !== this.runStart) {
      const c = this.showCard({ type: "pace", text: `You've held the floor for ${Math.round(now - this.runStart)}s. Pause and check in.`, why: "Long runs lose people, especially non-technical listeners." }, now);
      if (c) { this.runFlagged = this.runStart; return c; }
    }
    const share = this.share();
    if (now > 120 && now - this.lastShareNudge > 150 && share > 60 && !this.open.some((q) => !q.done && q.turns >= 2 && !q.nudged)) {
      const c = this.showCard({ type: "ask", text: `You're on ${share}% of the airtime. Hand it over with a question.`, why: "People buy what they've said out loud." }, now);
      if (c) { this.lastShareNudge = now; return c; }
    }
    return null;
  }

  share() {
    const total = this.talk.us + this.talk.them;
    return total ? Math.round(this.talk.us / total * 100) : 0;
  }

  openQuestions() { return this.open.filter((q) => !q.done); }

  /** Transcript lines for the AI, newest last. */
  transcript(limit = 60) {
    return this.turns.slice(-limit).map((t) =>
      `${mmss(t.start)} ${t.who} (${t.side === "us" ? "OUR SIDE" : t.side === "them" ? "THEM" : "IN THE ROOM"}): ${t.text}`).join("\n");
  }

  plainTranscript() { return this.turns.map((t) => `[${mmss(t.start)}] ${t.who}: ${t.text}`).join("\n"); }
}
