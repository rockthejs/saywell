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
