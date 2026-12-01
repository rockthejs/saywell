import { test } from "node:test";
import assert from "node:assert/strict";
import { upsertBrief, briefToFile, briefFromFile, briefName, fileNameFor, MAX_SAVED } from "../public/js/briefs.js";

const b = { goal: "Agree the pilot. Then dates.", audience: "technical", notes: "Pilot £18,000", ourSide: "Priya", theirSide: "Helen" };

test("saved briefs: replace by name, newest first, capped", () => {
  let list = upsertBrief([], "Acme", b, 1);
  list = upsertBrief(list, "Beta", b, 2);
  list = upsertBrief(list, "Acme", { ...b, notes: "new" }, 3);
  assert.deepEqual(list.map((x) => x.name), ["Acme", "Beta"]);
  assert.equal(list[0].brief.notes, "new");
  for (let i = 0; i < 40; i++) list = upsertBrief(list, "n" + i, b, i);
  assert.equal(list.length, MAX_SAVED);
});

test("exported briefs round-trip and odd files are refused", () => {
  const back = briefFromFile(briefToFile("Acme pitch", b));
  assert.equal(back.name, "Acme pitch");
  assert.deepEqual(back.brief, b);
  assert.throws(() => briefFromFile("not json"), /isn't a Saywell brief/);
  assert.throws(() => briefFromFile('{"hello":1}'), /isn't a Saywell brief/);
  const odd = briefFromFile(JSON.stringify({ saywell: "brief", audience: "aliens", notes: "x".repeat(9000), extra: "<script>" }));
  assert.equal(odd.brief.audience, "mixed");
  assert.equal(odd.brief.notes.length, 8000);
  assert.ok(!("extra" in odd.brief));
  assert.equal(briefName(b), "Agree the pilot");
  assert.equal(fileNameFor("Acme: Q1 pitch!"), "saywell-brief-acme-q1-pitch.json");
});
