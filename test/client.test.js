// Client edition end to end, with fake Open WebUI, fake Parakeet and fake Ollama behind a fake fetch.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { openDb } from "../server/db.js";
import { createApp } from "../server/app.js";
import { Segmenter, parseDictionary, applyDictionary } from "../server/stt-server.js";

const OWUI = "http://owui.test";
const USERS = {
  "helen@rendersafe.test": { id: "u-helen", password: "pw1", role: "user", name: "Helen" },   // in Management group
  "sam@rendersafe.test": { id: "u-sam", password: "pw2", role: "user", name: "Sam" }          // not management
};
const seen = { searches: [], uploads: [], added: [], removed: [], deleted: [], llmPrompts: [], parakeet: 0 };
const files = {};

async function fakeFetch(url, init = {}) {
  const u = new URL(String(url));
  const auth = (init.headers && (init.headers.Authorization || init.headers.authorization)) || "";
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
  if (u.origin === OWUI) {
    const p = u.pathname;
    if (p === "/api/v1/auths/signin") {
      const { email, password } = JSON.parse(init.body);
      const usr = USERS[email];
      if (!usr || usr.password !== password) return json({ detail: "bad" }, 400);
      return json({ token: `tok-${usr.id}`, id: usr.id, email, name: usr.name, role: usr.role });
    }
    if (p === "/api/v1/groups/") { assert.equal(auth, "Bearer svc"); return json([{ id: "g1", name: "Management", user_ids: ["u-helen"] }]); }
    if (p === "/api/v1/knowledge/") return json([{ id: "kb-specs", name: "Specs" }, { id: "kb-meetings", name: "Meetings" }]);
    if (p === "/api/v1/retrieval/query/collection") {
      const body = JSON.parse(init.body);
      seen.searches.push({ auth, ids: body.collection_names, query: body.query });
      return json({ documents: [["Valve V-200 is rated to 250 bar."]], metadatas: [[{ name: "valve-specs.pdf", page: 11 }]], distances: [[0.2]] });
    }
    if (p === "/api/v1/files/" && init.method === "POST") {
      const f = init.body.get("file"); const id = `file-${Object.keys(files).length + 1}`;
      files[id] = await f.text(); seen.uploads.push({ id, name: f.name, auth }); return json({ id });
    }
    if (/\/process\/status$/.test(p)) return json({ status: "completed" });
    if (/\/api\/v1\/knowledge\/.+\/file\/add$/.test(p)) { seen.added.push(JSON.parse(init.body).file_id); return json({ ok: true }); }
    if (/\/api\/v1\/knowledge\/.+\/file\/remove$/.test(p)) { seen.removed.push(JSON.parse(init.body).file_id); return json({ ok: true }); }
    if (/\/api\/v1\/files\/[^/]+\/content$/.test(p)) return new Response(files[p.split("/")[4]] || "", { status: 200 });
    if (/\/api\/v1\/files\/[^/]+$/.test(p) && init.method === "DELETE") { seen.deleted.push(p.split("/")[4]); return json({ ok: true }); }
    return json({ detail: "nope" }, 404);
  }
  if (u.host === "parakeet.test") { seen.parakeet++; return json({ text: "what is the pressure rating on the render safe valve" }); }
  if (u.host === "ollama.test") {
    const body = JSON.parse(init.body);
    seen.llmPrompts.push(body.messages[1].content);
    if (body.stream) {
      const enc = new TextEncoder();
      return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"How it went\\nGood."}}]}\n\ndata: [DONE]\n\n')); c.close(); } }), { status: 200 });
    }
    return json({ choices: [{ message: { content: '{"show":true,"type":"add","text":"V-200 is rated to 250 bar","why":"They asked","source":"valve-specs.pdf","confidence":0.9}' } }] });
  }
  return new Response("unmocked " + u.href, { status: 500 });
}

const config = {
  appName: "Saywell", edition: "client", dev: true, baseUrl: "http://localhost:0", sessionSecret: "s3cret",
  mail: { resendKey: "", from: "x" }, assembly: { key: "", zone: "eu", model: "m", speakerLabels: false },
  ai: { live: { provider: "ollama", model: "gemma4:26b" }, debrief: { provider: "ollama", model: "gemma4:31b" }, providers: { ollama: { baseUrl: "http://ollama.test/v1", key: "" } } },
  paddle: { env: "sandbox" }, plans: { free: { liveSessions: 3, liveSessionMinutes: 45, dictateMinutes: 60 }, pro: { liveMinutes: 1200, dictateMinutes: 1200 } },
  adminEmails: [],
  client: { owuiUrl: OWUI, owuiServiceKey: "svc", meetingsKbId: "kb-meetings", knowledgeIds: [], managementGroup: "Management", managementEmails: [],
    retentionDays: 365, speechUrl: "http://parakeet.test/v1/audio/transcriptions", speechModel: "parakeet-tdt-0.6b-v3", speechLanguage: "", dictionaryFile: "" }
};

let server, base, db, handler;
before(async () => {
  db = openDb(":memory:");
  handler = createApp({ config, db, fetchImpl: fakeFetch, log: () => {} });
  handler.client.dictionary.push(...parseDictionary("render safe = Rendersafe"));
  server = createServer(handler); server.on("upgrade", handler.upgrade);
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`; config.baseUrl = base;
});
after(() => server.close());

const cookies = {};
async function call(who, method, path, body) {
  const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", Origin: base, Cookie: cookies[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, res };
}
async function signIn(who, email, password) {
  const r = await call(who, "POST", "/api/auth/owui", { email, password });
  if (r.status === 200) cookies[who] = r.res.headers.get("set-cookie").split(";")[0];
  return r;
}

test("dictionary and segmenter", () => {
  assert.equal(applyDictionary("the render  safe pilot", parseDictionary("render safe = Rendersafe")), "the Rendersafe pilot");
  const got = [];
  const seg = new Segmenter((pcm, ms) => got.push(ms));
  const chunk = (amp) => { const b = Buffer.alloc(3200); for (let i = 0; i < 1600; i++) b.writeInt16LE(Math.round(Math.sin(i / 5) * amp), i * 2); return b; };
  for (let i = 0; i < 10; i++) seg.push(chunk(30));        // quiet
  for (let i = 0; i < 12; i++) seg.push(chunk(8000));      // 1.2 s of speech
  for (let i = 0; i < 10; i++) seg.push(chunk(30));        // pause ends it
  assert.equal(got.length, 1);
  assert.ok(got[0] >= 1200 && got[0] <= 1600, `utterance ms ${got[0]}`);
});

test("sign in with Open WebUI; management comes from the group", async () => {
  assert.equal((await signIn("bad", "helen@rendersafe.test", "wrong")).status, 401);
  assert.equal((await signIn("helen", "helen@rendersafe.test", "pw1")).status, 200);
  assert.equal((await signIn("sam", "sam@rendersafe.test", "pw2")).status, 200);
  const h = await call("helen", "GET", "/api/me"), s = await call("sam", "GET", "/api/me");
  assert.equal(h.json.edition, "client");
  assert.equal(h.json.isManager, true);
  assert.equal(s.json.isManager, false);
  assert.equal((await call("sam", "POST", "/api/auth/start", { email: "x@y.zz" })).status, 404, "no magic links in client edition");
  const row = db.userByEmail("sam@rendersafe.test");
  assert.ok(row.owui_token && !row.owui_token.includes("tok-u-sam"), "Open WebUI token is stored encrypted");
});

test("speech runs through the office Parakeet server over Saywell's WebSocket", async () => {
  const s = await call("sam", "POST", "/api/sessions/start", { kind: "live" });
  assert.equal(s.status, 200);
  const t = await call("sam", "POST", "/api/stt-token", { sessionId: s.json.id, stream: "them" });
  assert.match(t.json.url, /^ws:\/\/localhost:\d+\/ws\/stt\?t=/);
  const ws = new WebSocket(t.json.url);
  ws.binaryType = "arraybuffer";
  const msgs = [];
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
  const chunk = (amp) => { const b = new Int16Array(1600); for (let i = 0; i < 1600; i++) b[i] = Math.round(Math.sin(i / 5) * amp); return b.buffer; };
  for (let i = 0; i < 5; i++) ws.send(chunk(20));
  for (let i = 0; i < 15; i++) ws.send(chunk(9000));
  for (let i = 0; i < 10; i++) ws.send(chunk(20));
  ws.send(JSON.stringify({ type: "Terminate" }));
  await new Promise((r) => setTimeout(r, 400));
  const turn = msgs.find((m) => m.type === "Turn");
  assert.ok(turn, JSON.stringify(msgs));
  assert.equal(turn.transcript, "what is the pressure rating on the Rendersafe valve");
  assert.ok(msgs.some((m) => m.type === "Termination"));
  const reuse = new WebSocket(t.json.url);
  const outcome = await new Promise((r) => { reuse.onopen = () => r("open"); reuse.onerror = () => r("refused"); reuse.onclose = () => r("refused"); });
  assert.equal(outcome, "refused", "speech tickets work once");
});

test("adviser searches company documents with the user's own token; only managers search past meetings", async () => {
  const s = await call("sam", "POST", "/api/sessions/start", { kind: "live" });
  const r = await call("sam", "POST", "/api/advise", { sessionId: s.json.id, brief: { goal: "win" }, transcript: "00:10 Them A (THEM): What is the pressure rating on the V-200?", shown: [] });
  assert.equal(r.status, 200);
  assert.equal(r.json.card.source, "valve-specs.pdf");
  assert.equal(r.json.card.fromDocs, true, "cards from company documents are labelled as such");
  const search = seen.searches.at(-1);
  assert.equal(search.auth, "Bearer tok-u-sam");
  assert.deepEqual(search.ids, ["kb-specs"], "non-managers never search the Meetings knowledge base");
  assert.match(seen.llmPrompts.at(-1), /valve-specs\.pdf, p\.12: Valve V-200 is rated to 250 bar/);

  const hs = await call("helen", "POST", "/api/sessions/start", { kind: "live" });
  await call("helen", "POST", "/api/advise", { sessionId: hs.json.id, brief: {}, transcript: "00:10 Them (THEM): Same question as last month?", shown: [] });
  assert.deepEqual(seen.searches.at(-1).ids, ["kb-specs", "kb-meetings"], "managers also search past meetings");
});

test("meetings save to the management knowledge base; only managers can open them, and every view is logged", async () => {
  const d = await call("sam", "POST", "/api/debrief", { save: true, title: "Pilot pitch", brief: { goal: "Pilot approval", theirSide: "Acme" }, transcript: "[00:10] Them: What does it cost?", cards: ["00:40 Give the number"] });
  assert.equal(d.status, 200);
  assert.match(d.json, /How it went\nGood\.[\s\S]*\[Saved for management\]/);
  assert.equal(seen.uploads.at(-1).auth, "Bearer svc");
  assert.match(seen.uploads.at(-1).name, /^Meeting \d{4}-\d\d-\d\d \d{4} Pilot pitch\.md$/);
  assert.ok(seen.added.includes(seen.uploads.at(-1).id));
  const stored = files[seen.uploads.at(-1).id];
  assert.match(stored, /# Pilot pitch[\s\S]*Run by: Sam[\s\S]*## Debrief[\s\S]*## Transcript[\s\S]*What does it cost\?/);

  assert.equal((await call("sam", "GET", "/api/meetings")).status, 403);
  const list = await call("helen", "GET", "/api/meetings");
  assert.equal(list.json.meetings.length, 1);
  const m = list.json.meetings[0];
  assert.ok(m.expiresAt - m.createdAt > 364 * 86400000, "kept for 12 months");
  const view = await call("helen", "GET", `/api/meetings/view?id=${m.id}`);
  assert.match(view.json.text, /Pilot pitch/);
  assert.equal((await call("sam", "GET", `/api/meetings/view?id=${m.id}`)).status, 403);
  await call("helen", "POST", "/api/meetings/keep", { id: m.id, keep: true });
  const audit = await call("helen", "GET", "/api/audit");
  assert.deepEqual(audit.json.entries.map((e) => e.action).slice(0, 3), ["keep", "view", "save"]);
});

test("retention deletes expired meetings unless kept", async () => {
  const d = await call("sam", "POST", "/api/debrief", { save: true, title: "Old call", brief: {}, transcript: "[00:01] Them: hi", cards: [] });
  assert.match(d.json, /Saved for management/);
  db.raw.exec("UPDATE meetings SET expires_at = 1");       // pretend 12 months have passed for both meetings
  const n = await handler.client.runRetention();
  assert.equal(n, 1, "the kept meeting survives");
  const list = await call("helen", "GET", "/api/meetings");
  assert.deepEqual(list.json.meetings.map((m) => m.title), ["Pilot pitch"]);
  assert.equal(seen.deleted.length, 1);
  assert.equal(seen.removed.length, 1);
});
