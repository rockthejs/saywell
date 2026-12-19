import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { openDb } from "../server/db.js";
import { createApp } from "../server/app.js";
import { verifyPaddleSignature } from "../server/billing.js";
import { signSession, verifySession } from "../server/auth.js";

// Fake outbound services so the test never touches the network.
const calls = [];
async function fakeFetch(url, init = {}) {
  calls.push({ url: String(url), body: init.body ? String(init.body) : "" });
  const u = String(url);
  if (u.includes("token.eu.assemblyai.com")) return new Response(JSON.stringify({ token: "tmp_abc", expires_in_seconds: 60 }), { status: 200 });
  if (u.includes("api.anthropic.com")) {
    const body = JSON.parse(init.body);
    if (body.stream) {
      const enc = new TextEncoder();
      const stream = new ReadableStream({ start(c) {
        c.enqueue(enc.encode('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1200,"output_tokens":1}}}\n\n'));
        c.enqueue(enc.encode('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"How it went\\n"}}\n\n'));
        c.enqueue(enc.encode('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Good meeting."}}\n\n'));
        c.enqueue(enc.encode('event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":240}}\n\n'));
        c.close();
      } });
      return new Response(stream, { status: 200 });
    }
    if (/You score how OUR SIDE did/.test(JSON.stringify(body.system || ""))) return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(/only listening|Room: hmm/.test(JSON.stringify(body.messages[0].content)) ? { skip: true } : { value: 7.25, verdict: "Clear, calm and a touch too polite", good: ["Clear ask", "Good question back"], work: ["State the number earlier", "Summarise the next step"] }) }], usage: { input_tokens: 900, output_tokens: 80 } }), { status: 200 });
    if (/dating-app messages/.test(JSON.stringify(body.system || ""))) return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ read: "They asked about your gym \u2014 pick that up.", replies: [{ style: "Playful", text: "Only if you promise not to tap out first", why: "Light" }, { style: "Curious", text: "Have you ever tried a martial art?", why: "Asks back" }, { style: "Towards a date", text: "Coffee near Ancoats on Saturday?", why: "Concrete" }], askOut: { when: "Now", text: "Coffee on Saturday?" }, avoid: "Long paragraphs", temperature: { level: "Warming", label: "Banter is flowing", signals: [{ signal: "Asks questions back", quote: "what do you do?", dir: "up" }, { signal: "x", quote: "y", dir: "sideways" }] }, score: { value: 12, verdict: "Funny, a bit keen", good: ["Good callbacks"], work: ["Fewer double texts"] } }) }], usage: { input_tokens: 1500, output_tokens: 200 } }), { status: 200 });
    if (/hard conversation/.test(JSON.stringify(body.system || ""))) return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ brief: { goal: "A pay rise to £48k", audience: "non-technical", notes: "- Lead work since March", ourSide: "You", theirSide: "Sarah (manager)" }, opening: "I'd like to talk about my pay.", pushback: [{ they: "No budget", you: "Then can we agree a review date?" }], limits: { aim: "£48k", accept: "£45k plus review", walkAway: "No change and no date" }, avoid: ["Comparing to colleagues"], close: "Can we put a date in?" }) }], usage: { input_tokens: 800, output_tokens: 300 } }), { status: 200 });
    if (/prepare for a job interview/.test(JSON.stringify(body.system || ""))) return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ brief: { goal: "Get the Solutions Architect job at Acme.", audience: "technical", notes: "- Role: Solutions Architect", ourSide: "John", theirSide: "Interviewer (Acme)" }, questions: [{ q: "Tell me about a hard deployment.", why: "Core of the role.", story: "Rendersafe local AI rollout", points: ["Air-gapped", "Two weeks", "Zero data leaves"] }], news: [], askThem: ["What does success look like in six months?"] }) }], usage: { input_tokens: 3000, output_tokens: 600 } }), { status: 200 });
    if (/prepare a brief/.test(JSON.stringify(body.system || ""))) return new Response(JSON.stringify({ content: [{ type: "text", text: '{"goal":"Follow the Q&A and get questions to ask.","audience":"wizards","notes":"- Tim Ferriss Q&A, chapters 00:32 to 01:19:24\\n- Leopold Aschenbrenner at 02:50","ourSide":"You (listening)","theirSide":"Tim Ferriss \u2014 host"}' }], usage: { input_tokens: 700, output_tokens: 80 } }), { status: 200 });
    if (/running summary/.test(JSON.stringify(body.system || ""))) return new Response(JSON.stringify({ content: [{ type: "text", text: '{"points":["Gibb built ResalePal for $20 and reached $8K a month.","A KSL news segment grew it 500% in two weeks."],"terms":[{"term":"ResalePal","kind":"product"},{"term":"KSL","kind":"company"},{"term":"Zebra","kind":"other"}]}' }], usage: { input_tokens: 500, output_tokens: 60 } }), { status: 200 });
    if (/explain a term/.test(JSON.stringify(body.system || ""))) return new Response(JSON.stringify({ content: [{ type: "text", text: '{"what":"An app that prices items from a photo.","why":"It is the business being discussed.","ask":"What does each lookup cost you?"}' }], usage: { input_tokens: 400, output_tokens: 50 } }), { status: 200 });
    return new Response(JSON.stringify({ content: [{ type: "text", text: '{"show":true,"type":"answer","text":"Give the price: £18k fixed.","why":"Asked twice.","source":"Pilot price","confidence":0.9}' }], usage: { input_tokens: 900, output_tokens: 40 } }), { status: 200 });
  }
  if (u.includes("paddle.com/customers/")) return new Response(JSON.stringify({ data: { urls: { general: { overview: "https://customer-portal.paddle.com/x" } } } }), { status: 200 });
  return new Response("not mocked", { status: 500 });
}

const config = {
  appName: "Saywell", dev: true, baseUrl: "http://localhost:0", sessionSecret: "test-secret",
  mail: { resendKey: "", from: "x" },
  assembly: { key: "aai", zone: "eu", model: "universal-streaming-english", speakerLabels: false },
  ai: { live: { provider: "anthropic", model: "claude-haiku-5-5" }, debrief: { provider: "anthropic", model: "claude-sonnet-5-5" }, providers: { anthropic: { key: "ant" } } },
  paddle: { env: "sandbox", apiKey: "pdl", clientToken: "ctok", webhookSecret: "whsec", pricePro: "pri_pro", priceTeam: "pri_team" },
  plans: { free: { liveSessions: 3, liveSessionMinutes: 45, dictateMinutes: 60, allowances: { dating: { limit: 5, per: "day" }, tricky: { limit: 3, per: "month" }, prep: { limit: 1, per: "month" } } }, pro: { liveMinutes: 1200, dictateMinutes: 1200 } }
};

let server, base, db, cookie = "";
const logs = [];
before(async () => {
  db = openDb(":memory:");
  server = createServer(createApp({ config, db, fetchImpl: fakeFetch, log: (l) => logs.push(l) }));
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
  config.baseUrl = base;
});
after(() => server.close());

const api = async (method, path, body, extra = {}) => {
  const res = await fetch(base + path, { method, redirect: "manual", headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie, ...extra }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, res };
};

test("session cookies are tamper-proof", () => {
  const v = signSession("u1", "s");
  assert.equal(verifySession(v, "s"), "u1");
  for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_") {
    if (c !== v.at(-1)) assert.equal(verifySession(v.slice(0, -1) + c, "s"), null, "any change to the signature is refused");
  }
  assert.equal(verifySession(v, "other"), null);
});

test("magic link sign-in, then /api/me", async () => {
  assert.equal((await api("GET", "/api/me")).status, 401);
  const start = await api("POST", "/api/auth/start", { email: "John@Example.com" });
  assert.equal(start.status, 200);
  const link = new URL(start.json.devLink);
  const verify = await fetch(base + link.pathname + link.search, { redirect: "manual" });
  assert.equal(verify.status, 302);
  assert.equal(verify.headers.get("location"), "/app");
  cookie = verify.headers.get("set-cookie").split(";")[0];
  const reuse = await fetch(base + link.pathname + link.search, { redirect: "manual" });
  assert.equal(reuse.headers.get("location"), "/?link=expired", "links work once");
  const me = await api("GET", "/api/me");
  assert.equal(me.json.email, "john@example.com");
  assert.equal(me.json.plan, "free");
});

test("cross-site POSTs are refused", async () => {
  const r = await api("POST", "/api/sessions/start", { kind: "live" }, { Origin: "https://evil.example" });
  assert.equal(r.status, 403);
});

test("live session: token, advise, debrief, and nothing logged", async () => {
  const s = await api("POST", "/api/sessions/start", { kind: "live" });
  assert.equal(s.status, 200);
  const tok = await api("POST", "/api/stt-token", { sessionId: s.json.id, stream: "them" });
  assert.equal(tok.status, 200);
  assert.match(tok.json.url, /^wss:\/\/streaming\.eu\.assemblyai\.com\/v3\/ws\?/);
  assert.match(tok.json.url, /token=tmp_abc/);
  assert.doesNotMatch(tok.json.url, /speaker_labels/, "speaker labels off by default (they cost extra)");
  const minted = JSON.parse(calls.find((c) => c.url.includes("assemblyai")).body);
  assert.equal(minted.product, "streaming");

  const secret = "PROJECT-NIGHTJAR budget is 4.2 million";
  const adv = await api("POST", "/api/advise", { sessionId: s.json.id, brief: { goal: "close", notes: secret }, transcript: "00:10 David (THEM): What does it cost?", shown: [] });
  assert.equal(adv.status, 200);
  assert.equal(adv.json.card.type, "answer");
  const again = await api("POST", "/api/advise", { sessionId: s.json.id, brief: {}, transcript: "x", shown: [] });
  assert.equal(again.json.skipped, "rate", "rate limited per user");

  // Paste anything: the brief comes back cleaned up, and the ads never reach the logs.
  const fill = await api("POST", "/api/brief", { pasted: "Tim Ferriss Q&A. Use code NIGHTJAR for 20% off AG1. [02:50] Leopold Aschenbrenner", current: { goal: "" } });
  assert.equal(fill.status, 200);
  assert.equal(fill.json.brief.audience, "mixed", "unknown audience falls back");
  assert.match(fill.json.brief.notes, /Leopold/);
  assert.equal(fill.json.brief.theirSide, "Tim Ferriss, host", "no em dashes");
  assert.equal((await api("POST", "/api/brief", { pasted: "hi" })).status, 400);
  assert.equal((await api("POST", "/api/brief", { pasted: "x".repeat(30) }, { Origin: "https://evil.example" })).status, 403);

  // Interview prep: CV and advert go to the AI; without OpenRouter there's no web search.
  const prep = await api("POST", "/api/prep", { company: "Acme", advert: "Solutions Architect at Acme. Must know local AI deployment and client workshops.", cv: "John Dang. AI Solutions Architect. Rendersafe local AI rollout, air-gapped, two weeks." });
  assert.equal(prep.status, 200);
  assert.equal(prep.json.brief.audience, "technical");
  assert.equal(prep.json.questions[0].points.length, 3);
  assert.equal(prep.json.searched, false);
  assert.equal((await api("POST", "/api/prep", { advert: "short", cv: "short" })).status, 400);
  // PDFs: the Anthropic route gets them as documents; junk is refused.
  const beforePdf = calls.length;
  const pdf = await api("POST", "/api/brief", { pasted: "", pdfs: [{ name: "invite.pdf", data: Buffer.from("%PDF-1.4 fake").toString("base64") }] });
  assert.equal(pdf.status, 200);
  const sentPdf = JSON.parse(calls[beforePdf].body);
  assert.equal(sentPdf.messages[0].content[1].type, "document");
  assert.equal((await api("POST", "/api/brief", { pdfs: [{ name: "x.pdf", data: "not base64!!" }] })).status, 400);

  // Free allowances: dating and tricky talk are open to free users up to a limit; one interview prep a month.
  const prepAgain = await api("POST", "/api/prep", { company: "Acme", advert: "Solutions Architect at Acme. Must know local AI deployment and client workshops.", cv: "John Dang. AI Solutions Architect. Rendersafe local AI rollout, air-gapped, two weeks." });
  assert.equal(prepAgain.status, 402, "one free interview prep a month");
  assert.match(prepAgain.json.error, /go Pro/);
  const me0 = (await api("GET", "/api/me")).json;
  assert.equal(me0.pro, false);
  assert.equal(me0.allowances.prep.left, 0);
  assert.deepEqual([me0.allowances.dating.limit, me0.allowances.dating.per], [5, "day"]);
  const freeCalls = calls.length;
  const freeDate = await api("POST", "/api/dating", { chat: "Them: hey, what do you do for fun?" });
  assert.equal(freeDate.status, 200, "free users get dating replies");
  assert.equal(JSON.parse(calls[freeCalls].body).model, "claude-haiku-5-5", "free replies use the fast model");
  for (let i = 0; i < 4; i++) assert.equal((await api("POST", "/api/dating", { chat: "Them: hey, what do you do for fun?" })).status, 200);
  const sixth = await api("POST", "/api/dating", { chat: "Them: hey, what do you do for fun?" });
  assert.equal(sixth.status, 402, "five free replies a day");
  assert.match(sixth.json.error, /More tomorrow/);
  assert.equal((await api("POST", "/api/tricky", { situation: "Asking my manager for a pay rise after a year of extra work." })).status, 200, "free users get tricky talk prep");
  assert.equal((await api("GET", "/api/me")).json.allowances.tricky.left, 2);
  config.adminEmails = ["john@example.com"];
  assert.equal((await api("GET", "/api/me")).json.pro, true);
  const nCalls = calls.length;
  const dating = await api("POST", "/api/dating", { chat: "Them: you run a gym?", images: [{ name: "chat.jpg", type: "image/jpeg", data: Buffer.from("fakejpeg").toString("base64") }] });
  assert.equal(dating.status, 200, "Pro has no daily limit");
  assert.equal(JSON.parse(calls[nCalls].body).model, "claude-sonnet-5-5", "Pro replies use the sharper model");
  assert.equal(dating.json.replies.length, 3);
  assert.deepEqual((await api("GET", "/api/me")).json.allowances, {}, "no allowances shown to Pro");
  assert.match(dating.json.read, /gym, pick that up/, "no em dashes");
  assert.equal(JSON.parse(calls[nCalls].body).messages[0].content[1].type, "image", "screenshots reach the model as images");
  assert.equal(dating.json.temperature.level, "warming");
  assert.equal(dating.json.temperature.signals[1].dir, "up", "unknown directions are tidied");
  assert.equal(dating.json.score.value, 10, "scores are capped at 10");
  assert.equal((await api("POST", "/api/dating", { images: [{ type: "image/svg+xml", data: "PHN2Zz4=" }] })).status, 400);
  const tricky = await api("POST", "/api/tricky", { situation: "Asking my manager for a pay rise after a year of extra work.", want: "£48k" });
  assert.equal(tricky.status, 200);
  assert.equal(tricky.json.limits.walkAway, "No change and no date");
  assert.equal(tricky.json.brief.theirSide, "Sarah (manager)");
  const hyd = await api("POST", "/api/howyoudid", { kind: "tricky", brief: { goal: "a rise" }, transcript: "[00:01] You: I'd like to talk about my pay. ".repeat(10), stats: { share: 52, questions: 3 } });
  assert.equal(hyd.status, 200);
  assert.equal(hyd.json.score.value, 7.3, "rounded to one decimal");
  assert.equal(hyd.json.score.work.length, 2);
  assert.equal((await api("POST", "/api/howyoudid", { kind: "meeting", transcript: "short" })).json.skipped, "short");
  config.adminEmails = [];

  // Running summary: terms that aren't in the points are dropped, so every highlight has something to click.
  const sum = await api("POST", "/api/summary", { sessionId: s.json.id, brief: { goal: "learn" }, previous: null, recent: "00:10 Them: Gibb built ResalePal NIGHTJAR" });
  assert.equal(sum.status, 200);
  assert.equal(sum.json.summary.points.length, 2);
  assert.deepEqual(sum.json.summary.terms.map((t) => t.term), ["ResalePal", "KSL"]);
  assert.equal((await api("POST", "/api/summary", { sessionId: s.json.id, brief: {}, recent: "x" })).json.skipped, "rate");
  // Explain a term: the meeting text never goes to a web search (and there's none when the provider isn't OpenRouter).
  const ex = await api("POST", "/api/explain", { sessionId: s.json.id, brief: { notes: secret }, term: "ResalePal", kind: "product", context: "Them: ResalePal NIGHTJAR" });
  assert.equal(ex.status, 200);
  assert.match(ex.json.what, /prices items/);
  assert.match(ex.json.ask, /\?$/);
  assert.deepEqual(ex.json.sources, []);
  assert.ok(!calls.some((c) => c.url.includes("openrouter")), "no web lookup without OpenRouter");

  const deb = await api("POST", "/api/debrief", { brief: { notes: secret }, transcript: "00:10 David: hi", cards: [] });
  assert.equal(deb.status, 200);
  assert.match(deb.json, /How it went\nGood meeting\./);

  const beat = await api("POST", "/api/sessions/beat", { id: s.json.id, seconds: 60 });
  assert.equal(beat.status, 200);
  assert.ok(db.usage(db.userByEmail("john@example.com").id, "live").seconds <= 6, "server clamps to real elapsed time");
  // The quiet hint reaches the prompt.
  await new Promise((r) => setTimeout(r, 6100));
  const before = calls.length;
  await api("POST", "/api/advise", { sessionId: s.json.id, brief: { goal: "g" }, transcript: "00:10 Them: blah", shown: [], hint: { quiet: 240 } });
  assert.match(JSON.stringify(JSON.parse(calls.at(-1).body).messages[0].content), /said nothing for about 4 minutes/);
  assert.ok(calls.length > before);
  const sentAdvise = JSON.parse(calls.at(-1).body);
  assert.equal(sentAdvise.system[0].cache_control.type, "ephemeral", "the coach's instructions are cached");
  assert.equal(sentAdvise.messages[0].content[0].cache_control.type, "ephemeral", "the brief is cached for the meeting");

  assert.ok(!logs.join("\n").includes("NIGHTJAR"), "meeting content never reaches the logs");
  assert.ok(!logs.filter((l) => !l.startsWith("[dev]")).join("\n").includes("t="), "sign-in tokens never reach the access log");
  const dump = JSON.stringify(db.raw.prepare("SELECT * FROM users").all()) + JSON.stringify(db.raw.prepare("SELECT * FROM live_sessions").all()) + JSON.stringify(db.raw.prepare("SELECT * FROM usage").all());
  assert.ok(!dump.includes("NIGHTJAR"), "meeting content never reaches the database");
});

test("free plan stops after 3 meetings", async () => {
  await api("POST", "/api/sessions/start", { kind: "live" });
  await api("POST", "/api/sessions/start", { kind: "live" });
  const fourth = await api("POST", "/api/sessions/start", { kind: "live" });
  assert.equal(fourth.status, 402);
  assert.equal(fourth.json.upgrade, true);
});

test("Paddle webhook upgrades the user; bad signatures are refused", async () => {
  const user = db.userByEmail("john@example.com");
  const event = { event_id: "evt_1", event_type: "subscription.created", data: { id: "sub_1", status: "active", customer_id: "ctm_1", custom_data: { user_id: user.id }, items: [{ price: { id: "pri_pro" } }], current_billing_period: { ends_at: "2026-12-12T00:00:00Z" } } };
  const raw = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", "whsec").update(`${ts}:${raw}`).digest("hex");
  assert.equal(verifyPaddleSignature(raw, `ts=${ts};h1=${h1}`, "whsec"), true);

  const bad = await fetch(base + "/api/paddle/webhook", { method: "POST", body: raw, headers: { "Paddle-Signature": `ts=${ts};h1=${"0".repeat(64)}` } });
  assert.equal(bad.status, 401);
  const good = await fetch(base + "/api/paddle/webhook", { method: "POST", body: raw, headers: { "Paddle-Signature": `ts=${ts};h1=${h1}` } });
  assert.equal(good.status, 200);
  const me = await api("GET", "/api/me");
  assert.equal(me.json.plan, "pro");
  assert.equal(me.json.canManageBilling, true);
  const fifth = await api("POST", "/api/sessions/start", { kind: "live" });
  assert.equal(fifth.status, 200, "paid plan is not capped at 3 meetings");
  const portal = await api("POST", "/api/billing/portal");
  assert.equal(portal.json.url, "https://customer-portal.paddle.com/x");
  const del = await api("DELETE", "/api/account");
  assert.equal(del.status, 409, "must cancel before deleting");
});

test("admin stats are admins-only and contain counts, not content", async () => {
  const denied = await api("GET", "/api/admin/stats");
  assert.equal(denied.status, 403);
  config.adminEmails = ["john@example.com"];
  const ok = await api("GET", "/api/admin/stats");
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.json.usage) && Array.isArray(ok.json.feedback));
  assert.ok(!JSON.stringify(ok.json).includes("NIGHTJAR"));
});

test("admin checks are admins-only and run every live model plus PDF reading", async () => {
  const saved = config.adminEmails;
  config.adminEmails = [];
  assert.equal((await api("POST", "/api/admin/checks", {})).status, 403);
  config.adminEmails = ["john@example.com"];
  const r = await api("POST", "/api/admin/checks", {});
  config.adminEmails = saved;
  assert.equal(r.status, 200);
  assert.match(r.json.route, /openrouter/);
  assert.deepEqual(r.json.checks.map((c) => c.name), ["Live cards", "Free Dating replies", "Interview prep", "PDF reading (fast model)", "PDF reading (smart model)"]);
});

test("screenshots can be shared to Saywell from Android's share menu", async () => {
  const { readFileSync } = await import("node:fs");
  const m = JSON.parse(readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
  assert.equal(m.share_target.action, "/share-target");
  assert.equal(m.share_target.method, "POST");
  assert.equal(m.share_target.params.files[0].name, "shots");
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(sw, /pathname === "\/share-target"/);
  const r = await fetch(base + "/share-target", { method: "POST", body: new FormData(), redirect: "manual" });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/app#dating");
});

test("admins get Pro limits, not the free plan's", async () => {
  const { remaining } = await import("../server/billing.js");
  const fakeDb = { usage: () => ({ seconds: 600, sessions: 2 }) };
  const plans = { free: { dictateMinutes: 60, liveSessions: 3, liveSessionMinutes: 30 }, pro: { dictateMinutes: 1200, liveMinutes: 1200 } };
  const freeUser = { subscription_status: null };
  assert.equal(remaining(fakeDb, freeUser, "live", plans).plan, "free");
  const admin = remaining(fakeDb, freeUser, "live", plans, 0, { asPro: true });
  assert.equal(admin.plan, "pro"); assert.equal(admin.limit, 1200 * 60);
  assert.equal(remaining(fakeDb, freeUser, "dictate", plans, 0, { asPro: true }).limit, 1200 * 60);
});

test("static files and path traversal", async () => {
  const r = await fetch(base + "/../server/config.js");
  assert.notEqual(r.status, 200);
  const h = await fetch(base + "/healthz");
  assert.equal(h.status, 200);
  assert.ok(h.headers.get("content-security-policy").includes("wss://streaming.eu.assemblyai.com"));
});

test("long meetings are debriefed from notes on each part", async () => {
  const { splitTranscript } = await import("../server/prompts.js");
  const line = (i) => `${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")} David (THEM): ${"we talked about the rollout plan and the budget ".repeat(4)}`;
  const transcript = Array.from({ length: 700 }, (_, i) => line(i)).join("\n");
  const parts = splitTranscript(transcript);
  assert.ok(parts.length >= 3 && parts.every((p) => p.length <= 40000));
  assert.equal(parts.join("\n"), transcript, "parts cut on line boundaries and lose nothing");
  assert.equal(splitTranscript(transcript, 1000, 5).length, 5, "very long meetings keep the start and most recent parts");

  const before = calls.length;
  const deb = await api("POST", "/api/debrief", { brief: { goal: "agree rollout" }, transcript, cards: [] });
  assert.equal(deb.status, 200);
  assert.match(deb.json, /Good meeting\./);
  const mine = calls.slice(before).filter((c) => c.url.includes("anthropic"));
  assert.equal(mine.length, parts.length + 1, "one notes call per part, then the debrief");
  const final = JSON.parse(mine.at(-1).body);
  assert.match(final.messages[0].content, /working notes on each part/);
});

test("installable app: manifest, icons and a code-only service worker", async () => {
  const m = await fetch(base + "/manifest.webmanifest");
  assert.equal(m.headers.get("content-type"), "application/manifest+json");
  const manifest = await m.json();
  assert.equal(manifest.start_url, "/app");
  for (const icon of manifest.icons) assert.equal((await fetch(base + icon.src)).status, 200, icon.src);
  const sw = await fetch(base + "/sw.js");
  assert.equal(sw.headers.get("cache-control"), "no-cache", "worker updates are picked up straight away");
  const code = await sw.text();
  assert.match(code, /startsWith\("\/api\/"\)/, "API calls are never cached");
  for (const path of code.match(/"\/[^"]+"/g).map((s) => s.slice(1, -1)).filter((p) => p.includes("."))) {
    if (path === "/sw.js") continue;
    assert.equal((await fetch(base + path)).status, 200, `shell file ${path} exists`);
  }
});

test("AI token counts are recorded per job for the cost page, with no content", async () => {
  const rows = db.aiUsage();
  const live = rows.find((r) => r.job === "live");
  assert.ok(live && live.calls >= 1, "live card calls are counted");
  assert.equal(live.input, live.calls * 900);
  assert.equal(rows.find((r) => r.job === "debrief").output, rows.find((r) => r.job === "debrief").calls * 240);
  assert.ok(rows.find((r) => r.job === "debrief"), "debriefs are counted");
  assert.ok(rows.find((r) => r.job === "debrief-notes"), "long-meeting notes are counted");
  assert.ok(!JSON.stringify(db.raw.prepare("SELECT * FROM ai_usage").all()).includes("NIGHTJAR"));
});

test("legal pages are published and linked for Paddle's domain review", async () => {
  for (const [path, must] of [["/terms", /Paddle\.com is the Merchant of Record for all our orders/], ["/refunds", /14 days(<\/strong>)? of your first payment[\s\S]*paddle\.net/], ["/privacy", /05786594[\s\S]*Poland Street[\s\S]*Paddle/]]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(await r.text(), must, path);
  }
  const home = await (await fetch(base + "/")).text();
  for (const link of ['href="/terms"', 'href="/privacy"', 'href="/refunds"']) assert.ok(home.includes(link), link);
});

test("web lookups send only the term and return their sources", async () => {
  const { webLookup } = await import("../server/llm.js");
  let sent;
  const fetchImpl = async (url, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ choices: [{ message: { content: "ResalePal is an app.", annotations: [
    { type: "url_citation", url_citation: { url: "https://tryresalepal.com", title: "ResalePal" } },
    { type: "url_citation", url_citation: { url: "https://tryresalepal.com", title: "dupe" } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.004 } }), { status: 200 }); };
  const ai = { live: { provider: "openrouter", model: "anthropic/claude-haiku-5.5" }, providers: { openrouter: { key: "k", baseUrl: "https://openrouter.ai/api/v1", order: ["google-vertex/europe"] } } };
  const r = await webLookup({ ai, query: "ResalePal", fetchImpl });
  assert.equal(r.text, "ResalePal is an app.");
  assert.deepEqual(r.sources, [{ url: "https://tryresalepal.com", title: "ResalePal" }]);
  assert.deepEqual(sent.plugins, [{ id: "web", engine: "exa", max_results: 3 }]);
  assert.equal(sent.provider.zdr, true);
  assert.equal(sent.messages[1].content, 'What is "ResalePal"?', "only the term is sent");
  assert.equal(await webLookup({ ai: { live: { provider: "ollama" } }, query: "x" }), null);
});

test("OpenRouter: thinking is switched off, and a model that insists on it gets room to answer", async () => {
  const { complete, stream } = await import("../server/llm.js");
  const ai = { live: { provider: "openrouter", model: "a/thinker" }, debrief: { provider: "openrouter", model: "a/thinker" },
    providers: { openrouter: { key: "k", baseUrl: "https://openrouter.ai/api/v1", order: [] } } };
  const sent = [];
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body); sent.push(b);
    if (b.reasoning && b.reasoning.enabled === false) return new Response('{"error":{"message":"Reasoning is mandatory for this endpoint and cannot be disabled.","code":400}}', { status: 400 });
    if (b.stream) return new Response('data: {"choices":[{"delta":{"content":"","reasoning":"hmm"}}]}\n\ndata: {"choices":[{"delta":{"content":"Debrief"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  };
  assert.equal(await complete({ ai, job: "live", system: "s", user: "u", maxTokens: 400, fetchImpl }), "ok");
  assert.equal(sent.length, 2, "retried once without the switch");
  assert.equal(sent[1].reasoning, undefined);
  assert.ok(sent[1].max_tokens > 2000, "room to think and still answer");
  let out = "";
  await stream({ ai, job: "debrief", system: "s", user: "u", maxTokens: 900, fetchImpl, onText: (t) => { out += t; } });
  assert.equal(out, "Debrief", "reasoning text never reaches the page");
  assert.equal(sent.length, 3, "the model is remembered, so no second failed call");

  const other = { ...ai, live: { provider: "openrouter", model: "a/plain" } };
  await complete({ ai: other, job: "live", system: "s", user: "u", fetchImpl: async (u, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: "x" } }] }), { status: 200 }); } });
  assert.deepEqual(sent.at(-1).reasoning, { enabled: false });
});

test("starred moments reach the debrief prompt", async () => {
  const { debriefUser, DEBRIEF_SYSTEM } = await import("../server/prompts.js");
  const u = debriefUser({ brief: {}, transcript: "[00:10] Them: hi", cards: [], moments: [{ t: "12:04", said: "Tim: the 18th question is what is the most generous interpretation", card: "Ask: how do you use it?" }] });
  assert.match(u, /starred during the meeting:\n- 12:04: Tim: the 18th question/);
  assert.match(u, /card on screen: Ask: how do you use it\?/);
  assert.match(DEBRIEF_SYSTEM, /Moments you saved/);
  assert.doesNotMatch(debriefUser({ brief: {}, transcript: "x", cards: [] }), /starred/);
});

test("interview prep: only the company name goes to the web search, and the news reaches the prep", async () => {
  const { createApp } = await import("../server/app.js");
  const { openDb } = await import("../server/db.js");
  const bodies = [];
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body); bodies.push(b);
    if (b.plugins && b.plugins[0].id === "web") return new Response(JSON.stringify({ choices: [{ message: { content: "Acme raised £20m in November 2026.", annotations: [{ type: "url_citation", url_citation: { url: "https://news.example/acme", title: "Acme raises" } }] } }] }), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ brief: { goal: "g", audience: "mixed", notes: "- n", ourSide: "John", theirSide: "Acme" }, questions: [], news: [{ item: "Raised £20m", date: "Nov 2026", use: "Ask about hiring plans" }], askThem: [] }) } }] }), { status: 200 });
  };
  const config = { appName: "Saywell", dev: true, baseUrl: "http://localhost:0", sessionSecret: "s", mail: { resendKey: "", from: "x" }, assembly: { key: "" },
    ai: { live: { provider: "openrouter", model: "a/h" }, debrief: { provider: "openrouter", model: "a/s" }, providers: { openrouter: { key: "k", baseUrl: "https://openrouter.ai/api/v1", order: [] } } },
    paddle: {}, plans: { free: { liveSessions: 3, liveSessionMinutes: 45, dictateMinutes: 60 }, pro: { liveMinutes: 1200, dictateMinutes: 1200 } } };
  const db = openDb(":memory:");
  const handler = createApp({ config, db, fetchImpl, log: () => {} });
  const { createServer } = await import("node:http");
  const srv = createServer(handler); await new Promise((r) => srv.listen(0, r));
  const base = `http://localhost:${srv.address().port}`;
  config.baseUrl = base;
  const start = await fetch(base + "/api/auth/start", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ email: "p@example.com" }) }).then((r) => r.json());
  const link = new URL(start.devLink);
  const login = await fetch(base + link.pathname + link.search, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const res = await fetch(base + "/api/prep", { method: "POST", headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie },
    body: JSON.stringify({ company: "Acme", advert: "Solutions Architect at Acme, SECRET-ADVERT-TEXT, local AI", cv: "John Dang SECRET-CV-TEXT built local AI for Rendersafe" }) });
  const json = await res.json();
  srv.closeAllConnections(); srv.close(); if (handler.close) handler.close();
  assert.equal(res.status, 200);
  const search = bodies.find((b) => b.plugins && b.plugins[0].id === "web");
  assert.ok(search, "news was searched");
  assert.ok(!JSON.stringify(search).includes("SECRET"), "no CV or advert text in the web search");
  assert.match(search.messages[1].content, /"Acme"/);
  const prepCall = bodies.find((b) => b.model === "a/s");
  assert.match(prepCall.messages[1].content, /Acme raised £20m/);
  assert.equal(json.searched, true);
  assert.deepEqual(json.sources, [{ url: "https://news.example/acme", title: "Acme raises" }]);
  assert.equal(json.news[0].date, "Nov 2026");
});

test("fair use: each person's AI cost is counted and cut off at their budget", async () => {
  const { createApp } = await import("../server/app.js");
  const { openDb } = await import("../server/db.js");
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body);
    if (/prepare a brief/.test(JSON.stringify(b.messages[0].content))) return new Response(JSON.stringify({ choices: [{ message: { content: '{"goal":"g","audience":"mixed","notes":"- n","ourSide":"You","theirSide":"Them"}' } }], usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.15 } }), { status: 200 });
    if (/meeting adviser|advis/i.test(JSON.stringify(b.messages[0].content))) return new Response(JSON.stringify({ choices: [{ message: { content: '{"show":false}' } }], usage: { prompt_tokens: 100, completion_tokens: 5, cost: 0.01 } }), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 10, completion_tokens: 1 } }), { status: 200 });
  };
  const config = { appName: "Saywell", dev: true, baseUrl: "http://localhost:0", sessionSecret: "s", mail: { resendKey: "", from: "x" }, assembly: { key: "" }, adminEmails: [],
    ai: { live: { provider: "openrouter", model: "anthropic/claude-haiku-5.5" }, debrief: { provider: "openrouter", model: "anthropic/claude-sonnet-5.5" }, providers: { openrouter: { key: "k", baseUrl: "https://openrouter.ai/api/v1", order: [] } } },
    paddle: {}, plans: { free: { liveSessions: 3, liveSessionMinutes: 30, dictateMinutes: 60, aiBudgetUsd: 0.4 }, pro: { liveMinutes: 1200, dictateMinutes: 1200, aiBudgetUsd: 5 } },
    fairUse: { warnAt: 0.8, freeMonthlyCapUsd: 25, speechUsdPerHour: 0.15, speakerLabelsUsdPerHour: 0.12 } };
  const db = openDb(":memory:");
  const { createServer } = await import("node:http");
  const srv = createServer(createApp({ config, db, fetchImpl, log: () => {} })); await new Promise((r) => srv.listen(0, r));
  const base = `http://localhost:${srv.address().port}`; config.baseUrl = base;
  const start = await fetch(base + "/api/auth/start", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ email: "f@example.com" }) }).then((r) => r.json());
  const link = new URL(start.devLink);
  const cookie = (await fetch(base + link.pathname + link.search, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
  const call = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie }, body: JSON.stringify(body) });
  const me = () => fetch(base + "/api/me", { headers: { Cookie: cookie } }).then((r) => r.json());
  const user = db.userByEmail("f@example.com");
  try {
    assert.equal((await me()).fairUse.percent, 0);
    assert.equal((await call("/api/brief", { pasted: "A calendar invite for a pitch on Friday" })).status, 200);
    assert.equal((await call("/api/brief", { pasted: "A calendar invite for a pitch on Friday" })).status, 200);
    assert.ok(Math.abs(db.userCost(user.id) - 0.30) < 1e-9, "OpenRouter's reported cost is charged to the person");
    const m = await me();
    assert.equal(m.fairUse.percent, 75);
    assert.equal((await call("/api/brief", { pasted: "A calendar invite for a pitch on Friday" })).status, 200, "still under budget");
    assert.equal((await me()).fairUse.warn, true);
    const over = await call("/api/brief", { pasted: "A calendar invite for a pitch on Friday" });
    assert.equal(over.status, 429, "cut off at the budget");
    assert.match((await over.json()).error, /free AI allowance/);
    // Live sessions: cards quietly pause instead of erroring.
    const s = await call("/api/sessions/start", { kind: "live" }).then((r) => r.json());
    const adv = await call("/api/advise", { sessionId: s.id, brief: {}, transcript: "x", shown: [] }).then((r) => r.json());
    assert.equal(adv.skipped, "fair-use");
    // Tokens without a reported cost are estimated from the model's price.
    db.addUserCost("someone", "pro", 0);
    assert.equal(db.planCost("free") > 0.44, true);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test("the live coach knows the kind of conversation and how OUR SIDE is talking", async () => {
  const { advisorUser, advisorStable, debriefUser, ADVISOR_SYSTEM, DEBRIEF_SYSTEM } = await import("../server/prompts.js");
  const u = advisorUser({ brief: { goal: "Get the job" }, kind: "interview", transcript: "00:10 Them: Tell me about yourself", shown: [], delivery: { share: 71, streak: 150 } });
  assert.match(u, /Kind of conversation: a job interview/);
  assert.match(u, /talking for 150 seconds without a break/);
  assert.doesNotMatch(advisorUser({ brief: {}, kind: "tricky", transcript: "x", shown: [], delivery: { share: 40, streak: 10 } }), /without a break/, "short turns aren't flagged");
  assert.match(advisorStable({ brief: {}, kind: "nonsense" }), /a meeting or call/, "unknown kinds fall back to a meeting");
  assert.doesNotMatch(advisorUser({ brief: {}, kind: "tricky", transcript: "x", shown: [], withStable: false }), /Kind of conversation/);
  assert.match(debriefUser({ brief: {}, transcript: "x", kind: "interview" }), /Kind of conversation: interview/);
  assert.match(ADVISOR_SYSTEM, /"coach"|coach:/);
  assert.match(DEBRIEF_SYSTEM, /Thank-you email/);
  for (const p of [ADVISOR_SYSTEM, DEBRIEF_SYSTEM]) assert.ok(!p.includes("\u2014"), "no em dashes in prompts");
});

test("model head-to-head endpoint is hidden without its token and runs both models with it", async () => {
  const { createApp } = await import("../server/app.js");
  const { openDb } = await import("../server/db.js");
  const sent = [];
  const fetchImpl = async (url, init) => { const b = JSON.parse(init.body); sent.push(b); return new Response(JSON.stringify({ choices: [{ message: { content: '{"show":false}' } }], usage: { prompt_tokens: 100, completion_tokens: 5, cost: 0.0004 } }), { status: 200 }); };
  const config = { appName: "Saywell", dev: true, baseUrl: "http://localhost:0", sessionSecret: "s", mail: { resendKey: "", from: "x" }, assembly: { key: "" }, adminEmails: [], evalToken: "sekret-token",
    ai: { live: { provider: "openrouter", model: "anthropic/claude-haiku-5.5" }, debrief: { provider: "openrouter", model: "anthropic/claude-sonnet-5.5" }, providers: { openrouter: { key: "k", baseUrl: "https://openrouter.ai/api/v1", order: [] } } },
    paddle: {}, plans: { free: { liveSessions: 2, liveSessionMinutes: 20, dictateMinutes: 60 }, pro: { liveMinutes: 1200, dictateMinutes: 1200 } } };
  const { createServer } = await import("node:http");
  const srv = createServer(createApp({ config, db: openDb(":memory:"), fetchImpl, log: () => {} })); await new Promise((r) => srv.listen(0, r));
  const base = `http://localhost:${srv.address().port}`;
  const post = (headers) => fetch(base + "/api/admin/eval", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ tier: "fast", cases: ["smalltalk", "sales-price-twice"] }) });
  try {
    assert.equal((await post({})).status, 404);
    assert.equal((await post({ "x-eval-token": "wrong-token!" })).status, 404);
    const r = await post({ "x-eval-token": "sekret-token" });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.results.length, 4, "two cases through two models");
    assert.deepEqual([...new Set(sent.map((b) => b.model))].sort(), ["anthropic/claude-haiku-5.5", "openai/gpt-6-luna"]);
    assert.ok(sent.every((b) => b.provider.zdr === true && b.provider.data_collection === "deny"), "zero data retention on every model");
    assert.equal(j.results[0].cost, 0.0004);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test("JSON replies with unescaped quotes around spoken words are repaired", async () => {
  const { parseJsonReply } = await import("../server/llm.js");
  const card = parseJsonReply('{"show":true,"type":"answer","text":"Give the number now: "£18k fixed."","why":"Asked twice.","source":"","confidence":0.9}');
  assert.equal(card.text, 'Give the number now: "£18k fixed."');
  assert.equal(card.why, "Asked twice.");
  assert.deepEqual(parseJsonReply('{"a":"x","b":true,"c":[1,2]}'), { a: "x", b: true, c: [1, 2] });
  assert.equal(parseJsonReply("no json here"), null);
});

test("head-to-head summarises speed, readability and two judges' scores per model", async () => {
  const { runEval } = await import("../server/eval.js");
  const { casesFor } = await import("../server/eval-cases.js");
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body);
    const isJudge = JSON.stringify(b.messages[0].content).includes("You judge the output");
    const content = isJudge ? (b.model.includes("sol") ? '{"score":6,"flaw":"a bit generic"}' : '{"score":8,"flaw":""}') : (b.model.includes("bad") ? "not json" : '{"show":false}');
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.0001 } }), { status: 200 });
  };
  const config = { ai: { providers: { openrouter: { key: "k", baseUrl: "https://openrouter.ai/api/v1", order: [] } } } };
  const cases = casesFor("fast").filter((c) => ["smalltalk", "sales-close"].includes(c.id));
  const { summary, results } = await runEval({ config, fetchImpl, cases, models: ["anthropic/claude-haiku-5.5", "acme/bad-model"], judge: true });
  const good = summary.find((s) => s.model.includes("haiku")), bad = summary.find((s) => s.model.includes("bad"));
  assert.equal(good.readable, 2); assert.equal(good.score, 7, "average of both judges");
  assert.equal(bad.readable, 0); assert.equal(bad.score, 1, "unreadable replies score 1");
  assert.ok(results.every((r) => typeof r.ms === "number"));
});

test("on OpenRouter's EU address, PDFs use the native reader (the only one supported there)", async () => {
  const { createApp } = await import("../server/app.js");
  const { openDb } = await import("../server/db.js");
  const { createServer } = await import("node:http");
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ choices: [{ message: { content: '{"brief":{"goal":"g","audience":"mixed","notes":"- n","ourSide":"You","theirSide":"Them"},"questions":[],"news":[],"askThem":[]}' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } }), { status: 200 }); };
  const config = { appName: "Saywell", dev: true, baseUrl: "http://localhost:0", sessionSecret: "s", mail: { resendKey: "", from: "x" }, assembly: { key: "" }, adminEmails: ["eu@example.com"],
    ai: { live: { provider: "openrouter", model: "anthropic/claude-haiku-5.5" }, debrief: { provider: "openrouter", model: "openai/gpt-6-sol" }, providers: { openrouter: { key: "k", baseUrl: "https://eu.openrouter.ai/api/v1", order: [] } } },
    paddle: {}, plans: { free: { liveSessions: 2, liveSessionMinutes: 20, dictateMinutes: 60 }, pro: { liveMinutes: 1200, dictateMinutes: 1200 } } };
  const db = openDb(":memory:");
  const srv = createServer(createApp({ config, db, fetchImpl, log: () => {} })); await new Promise((r) => srv.listen(0, r));
  const base = `http://localhost:${srv.address().port}`;
  config.baseUrl = base;
  try {
    const start = await (await fetch(base + "/api/auth/start", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ email: "eu@example.com" }) })).json();
    const login = await fetch(start.devLink.replace(/^https?:\/\/[^/]+/, base), { redirect: "manual" });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const pdf = "data:application/pdf;base64," + Buffer.from("%PDF-1.4 advert").toString("base64");
    const r = await fetch(base + "/api/prep", { method: "POST", headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie }, body: JSON.stringify({ company: "", advert: "Role", cv: "CV", pdfs: [{ name: "advert.pdf", data: pdf }] }) });
    assert.equal(r.status, 200);
    const call = sent.find((x) => x.body.plugins);
    assert.ok(call.url.startsWith("https://eu.openrouter.ai/"), "requests go to the EU address");
    assert.equal(call.body.plugins[0].pdf.engine, "native");
  } finally { srv.closeAllConnections(); srv.close(); }
});
