import { test } from "node:test";
import assert from "node:assert/strict";
import { punctuateIfBare } from "../public/js/local-speech.js";

test("bare on-device text gets a capital and the right ending", () => {
  assert.equal(punctuateIfBare("what does it cost"), "What does it cost?");
  assert.equal(punctuateIfBare("could we speak to them"), "Could we speak to them?");
  assert.equal(punctuateIfBare("we spent four thousand"), "We spent four thousand.");
  assert.equal(punctuateIfBare("Already punctuated!"), "Already punctuated!");
  assert.equal(punctuateIfBare("   "), "");
});

test("long on-device results are cut into regular chunks", async () => {
  const { chunkCut } = await import("../public/js/local-speech.js");
  assert.equal(chunkCut(10, 0, 1000), 0, "short and recent: wait");
  assert.equal(chunkCut(48, 0, 5000), 45, "45 fresh words: cut, keeping the last 3");
  assert.equal(chunkCut(20, 0, 21000), 17, "20 seconds: cut");
  assert.equal(chunkCut(60, 45, 21000), 0, "too few new words since the last cut");
  assert.equal(chunkCut(65, 45, 21000), 62);
});

test("chunks of one long sentence read as one sentence", () => {
  assert.equal(punctuateIfBare("so you built it for twenty dollars and you", { more: true }), "So you built it for twenty dollars and you…");
  assert.equal(punctuateIfBare("did it on your own with no code", { cont: true, question: false }), "…did it on your own with no code.");
  assert.equal(punctuateIfBare("how much did the app cost you", { more: true }), "How much did the app cost you…");
  assert.equal(punctuateIfBare("to build in the end", { cont: true, question: true }), "…to build in the end?");
  assert.equal(punctuateIfBare("and then,", { more: true }), "And then…");
});
