import { test } from "node:test";
import assert from "node:assert/strict";
import { AdvisorEngine, mmss } from "../public/js/engine.js";

const PITCH = [
  ["You", "us", "Thanks everyone for the time. We'll walk you through the document intelligence system, then leave plenty of time for questions."],
  ["Helen", "them", "Great. Can you start with what problem this actually solves for us?"],
  ["You", "us", "Sure. So the architecture is a RAG pipeline. We chunk your documents, generate embeddings, store them in a vector database, and at query time we do retrieval with a reranker before the LLM generates an answer."],
  ["Helen", "them", "Okay. I'm not sure I followed all of that."],
  ["You", "us", "And the orchestration layer is deterministic, so it does map-reduce over the whole corpus rather than top-k only."],
  ["David", "them", "What does it cost?"],
  ["Priya", "us", "Shall I show the demo now?"],
  ["You", "us", "Yes, go for it."],
  ["Priya", "us", "So here I'm asking which suppliers changed their pressure ratings in the last two years. It reads all four hundred spec sheets and gives the answer with page references."],
  ["David", "them", "Sorry, I asked earlier. What does this cost us, roughly?"],
  ["You", "us", "It depends a bit on scope. The hardware is one part, and then there's the integration work and the permissions model."],
  ["You", "us", "Right, so the pilot is eighteen thousand fixed."]
];

function play(engine, lines) {
  let t = 1;
  const cards = [];
  for (const [who, side, text] of lines) {
    const dur = Math.max(1.6, text.split(/\s+/).length / 2.6);
    const r = engine.addTurn({ who, side, text, start: t, end: t + dur });
    cards.push(...r.cards.map((c) => c.text));
    t += dur + 1;
    const tc = engine.tick(t);
    if (tc) cards.push(tc.text);
  }
  return cards;
}

test("pitch: catches jargon, confusion, and the cost question asked twice", () => {
  const e = new AdvisorEngine({ audience: "non-technical", sensitivity: "balanced" });
  const cards = play(e, PITCH);
  assert.ok(cards.some((c) => c.startsWith("Jargon:")), "jargon card");
  assert.ok(cards.some((c) => c.includes("sounds unsure")), "confusion card");
  assert.ok(cards.some((c) => c.includes("asked this 2 times")), "repeat cost card");
  // the cost question is resolved once a number is given
  assert.ok(!e.openQuestions().some((q) => /cost/i.test(q.text)), "cost resolved by £ figure");
});

test("technical audience does not get jargon cards", () => {
  const e = new AdvisorEngine({ audience: "technical" });
  assert.ok(!play(e, PITCH).some((c) => c.startsWith("Jargon:")));
});

test("quiet sensitivity shows fewer cards than chatty", () => {
  const q = play(new AdvisorEngine({ audience: "non-technical", sensitivity: "quiet" }), PITCH).length;
  const c = play(new AdvisorEngine({ audience: "non-technical", sensitivity: "chatty" }), PITCH).length;
  assert.ok(q <= c, `quiet ${q} vs chatty ${c}`);
});

test("echo from speakers into the mic is ignored", () => {
  const e = new AdvisorEngine();
  e.addTurn({ who: "Them", side: "them", text: "Can you send the proposal by Friday please", start: 10, end: 13 });
  const r = e.addTurn({ who: "You", side: "us", text: "can you send the proposal by friday please", start: 10.5, end: 13.4 });
  assert.equal(r.echo, true);
  assert.equal(e.turns.length, 1);
});

test("asks the AI after a question from them, respecting the gap", () => {
  const e = new AdvisorEngine({ sensitivity: "balanced" });
  const r1 = e.addTurn({ who: "Them", side: "them", text: "What would you need from us to get started?", start: 100, end: 103 });
  assert.equal(r1.askLLM, true);
  e.markLLM(103);
  const r2 = e.addTurn({ who: "Them", side: "them", text: "And who would be our main contact day to day?", start: 110, end: 113 });
  assert.equal(r2.askLLM, false, "too soon after the last AI call");
});

test("AI cards below the confidence bar are dropped, duplicates too", () => {
  const e = new AdvisorEngine({ sensitivity: "quiet" });
  assert.equal(e.acceptAICard({ show: true, type: "add", text: "Mention the reference client", confidence: 0.7 }, 50), null);
  assert.ok(e.acceptAICard({ show: true, type: "add", text: "Mention the reference client", confidence: 0.9 }, 50));
  assert.equal(e.acceptAICard({ show: true, type: "add", text: "Mention the reference client", confidence: 0.95 }, 300), null);
});

test("monologue nudge after 30s of continuous talking", () => {
  const e = new AdvisorEngine();
  for (let s = 0; s <= 36; s += 2) e.activity("us", s);
  const c = e.tick(36);
  assert.ok(c && c.text.includes("held the floor"));
});

test("in-room mode never runs side-based rules", () => {
  const e = new AdvisorEngine({ mode: "room" });
  const r = e.addTurn({ who: "Room", side: "room", text: "So the RAG pipeline uses embeddings and a vector database with a reranker", start: 1, end: 6 });
  assert.equal(r.cards.length, 0);
  assert.equal(r.askLLM, true);
  assert.equal(e.tick(200), null);
});

test("feedback toggles and counts", () => {
  const e = new AdvisorEngine();
  const c = e.showCard({ type: "ask", text: "x" }, 1);
  e.feedback(c.id, "up"); assert.deepEqual(e.fb, { up: 1, down: 0 });
  e.feedback(c.id, "down"); assert.deepEqual(e.fb, { up: 0, down: 1 });
  e.feedback(c.id, "down"); assert.deepEqual(e.fb, { up: 0, down: 0 });
  assert.equal(mmss(75), "01:15");
});

test("run-on speech: questions are trimmed to the question, and long silences ask for a way back in", async () => {
  const { trimQuestion, AdvisorEngine } = await import("../public/js/engine.js");
  const runOn = "Was it the experience with refrigerators that led you to this idea yeah for this app specifically yeah for sure just the whole reselling idea because I loved the idea of reselling but how much did the app cost you to build?";
  assert.equal(trimQuestion(runOn), "How much did the app cost you to build?");
  assert.equal(trimQuestion("What does it cost?"), "What does it cost?");
  assert.ok(trimQuestion("a ".repeat(40) + "end?").startsWith("…"));

  const e = new AdvisorEngine({ sensitivity: "chatty", audience: "mixed", mode: "call" });
  let hinted = null;
  for (let t = 0; t < 200; t += 30) {
    const r = e.addTurn({ side: "them", who: "Them", text: "We talked about growth and the local news segment and the creator deal for a while now.", start: t, end: t + 25 });
    if (r.askLLM) e.markLLM(t + 25);
    if (r.hint) { hinted = { at: t + 25, ...r.hint }; break; }
  }
  assert.ok(hinted && hinted.quiet >= 90, "after 90s of silence on Chatty, the AI is asked for a way back in");
  e.addTurn({ side: "us", who: "John", text: "Right, so how did you get on the news?", start: 220, end: 224 });
  const r = e.addTurn({ side: "them", who: "Them", text: "We emailed every producer with a short pitch and a demo video, that is all it took.", start: 230, end: 250 });
  assert.ok(!r.hint, "no nudge right after speaking");
});

test("debrief text loses stray markdown", async () => {
  globalThis.document ??= undefined;
  const src = (await import("node:fs")).readFileSync(new URL("../public/js/live.js", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export function plainDebrief"), src.indexOf("function renderDebrief"));
  const plainDebrief = new Function(body.replace("export ", "") + "; return plainDebrief;")();
  assert.equal(plainDebrief("**How it went**\n## Questions\n* one\n- two **bold** here"), "How it went\nQuestions\n- one\n- two bold here");
});
