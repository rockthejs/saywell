import { test } from "node:test";
import assert from "node:assert/strict";
import { clean, DEFAULT_DICT, DEFAULT_SNIPS } from "../public/js/cleanup.js";

const opts = { dict: DEFAULT_DICT, snips: DEFAULT_SNIPS, fillers: true, numbers: true, caps: true };
const c = (t) => clean(t, opts).text;

test("fillers and stutters", () => assert.equal(c("so um the the deck is uh ready for review full stop"), "So the deck is ready for review."));
test("scratch that restarts the phrase", () => assert.equal(c("send it on monday scratch that send it on wednesday full stop"), "Send it on Wednesday."));
test("scratch that swaps a number", () => assert.equal(c("the plan costs two thousand pounds scratch that three thousand pounds"), "The plan costs £3,000."));
test("money and percentages", () => assert.equal(c("we spent four thousand two hundred pounds and conversion rose twelve point five percent"), "We spent £4,200 and conversion rose 12.5%."));
test("years read in pairs", () => assert.equal(c("born in nineteen ninety nine"), "Born in 1999."));
test("dictionary", () => assert.equal(c("push the type script fix to git hub"), "Push the TypeScript fix to GitHub."));
test("commands and snippets", () => assert.equal(c("thanks comma new line here's my link colon insert my calendar link"), "Thanks,\nHere's my link: cal.com/your-name"));
test("small numbers stay as words", () => assert.equal(c("i have one question"), "I have one question."));
