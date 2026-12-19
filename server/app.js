// HTTP routes. Dependency-free: Node's http module, node:sqlite and fetch.
import { readFile, stat } from "node:fs/promises";
import { join, normalize, extname, resolve } from "node:path";
import { signSession, verifySession, sessionCookie, clearCookie, newLoginToken, hashToken, validEmail, sendLoginEmail } from "./auth.js";
import { casesFor, MODELS as EVAL_MODELS } from "./eval-cases.js";
import { runEval, discoverModels, tinyPdf } from "./eval.js";
import { timingSafeEqual } from "node:crypto";
import { verifyPaddleSignature, applySubscriptionEvent, planFor, remaining, portalUrl, paddleApiBase } from "./billing.js";
import { sttSocketUrl } from "./providers.js";
import { complete, stream, notReady, parseJsonReply, webLookup } from "./llm.js";
import { createClientEdition } from "./client.js";
import { acceptWebSocket } from "./ws.js";
import { attachSpeechSocket } from "./stt-server.js";
import { ADVISOR_SYSTEM, advisorStable, advisorUser, DEBRIEF_SYSTEM, debriefUser, LONG_MEETING_CHARS, splitTranscript, SECTION_SYSTEM, sectionUser, SUMMARY_SYSTEM, summaryUser, EXPLAIN_SYSTEM, explainUser, BRIEF_SYSTEM, briefUser, PREP_SYSTEM, prepUser, DATING_SYSTEM, datingUser, TRICKY_SYSTEM, trickyUser, HOWYOUDID_SYSTEM, howYouDidUser } from "./prompts.js";

const PUBLIC = resolve("public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8" };
const SESSION_STALE_MS = 3 * 60 * 1000;

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }

/** Simple fixed-window rate limiter held in memory. */
function limiter() {
  const hits = new Map();
  return (key, max, windowMs) => {
    const now = Date.now(), h = hits.get(key);
    if (!h || now > h.reset) { hits.set(key, { n: 1, reset: now + windowMs }); return true; }
    if (h.n >= max) return false;
    h.n++; return true;
  };
}

export function createApp({ config, db, fetchImpl = fetch, log = console.log }) {
  const allow = limiter();
  const client = config.edition === "client" ? createClientEdition({ config, db, fetchImpl, log }) : null;
  // Client installs have no plans or limits: it's their own hardware.
  const rem = (user, kind, sessionSeconds = 0) => client
    ? { plan: "client", left: 1e9, used: 0, limit: 0, sessionsLeft: 1e9 }
    : remaining(db, user, kind, config.plans, sessionSeconds, { asPro: (config.adminEmails || []).includes(user.email) });
  const secure = config.baseUrl.startsWith("https://");
  const origin = () => new URL(config.baseUrl).origin;
  // Token counts per job and model, for working out the real cost per meeting hour. No content.
  // Fair use: every AI call is also charged to the person who made it, so nobody can cost more than they pay.
  // OpenRouter reports the real cost; for other providers we estimate from tokens.
  const PRICE_PER_M = [[/haiku/i, 1, 5], [/sonnet/i, 3, 15], [/opus/i, 15, 75]];
  const estimate = ({ model = "", input = 0, output = 0 }) => {
    const row = PRICE_PER_M.find(([re]) => re.test(model)) || [null, 3, 15];
    return (input * row[1] + output * row[2]) / 1e6;
  };
  const cloudStreams = new Map();   // session id -> cloud speech streams in use, for fair use costing
  const isAdmin = (user) => Boolean(user) && (config.adminEmails || []).includes(user.email);
  const planOf = (user) => (client ? "client" : planFor(user));
  const track = (job, user) => (u) => {
    try { db.addAiUsage(job, u); } catch { /* never block a reply */ }
    if (!user || client) return;
    try { db.addUserCost(user.id, planOf(user), typeof u.cost === "number" && u.cost > 0 ? u.cost : estimate(u)); } catch { /* never block a reply */ }
  };
  function fairUse(user) {
    if (client || isAdmin(user)) return { used: 0, budget: Infinity, ratio: 0, unlimited: true };
    const plan = planOf(user);
    const budget = plan === "free" ? config.plans.free.aiBudgetUsd : config.plans.pro.aiBudgetUsd;
    if (typeof budget !== "number") return { used: 0, budget: Infinity, ratio: 0, unlimited: true };   // no budget configured
    const used = db.userCost(user.id);
    const freeCapHit = plan === "free" && db.planCost("free") >= (config.fairUse ? config.fairUse.freeMonthlyCapUsd : Infinity);
    return { used, budget, ratio: budget ? used / budget : 1, plan, freeCapHit };
  }
  const resetsOn = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10); };
  // grace lets a meeting that is already under way finish its debrief.
  function requireBudget(user, grace = 1) {
    const f = fairUse(user);
    if (f.unlimited) return f;
    if (f.freeCapHit) throw new HttpError(429, "Free AI features are busy this month. Upgrade to Pro to keep going.", { fairUse: true, upgrade: true });
    if (f.ratio >= grace) {
      throw new HttpError(429, f.plan === "free"
        ? "You've used this month's free AI allowance. Upgrade to Pro, or it resets on " + resetsOn() + "."
        : "You've reached this month's fair use allowance. It resets on " + resetsOn() + ".", { fairUse: true, upgrade: f.plan === "free" });
    }
    return f;
  }
  const overBudget = (user) => { try { requireBudget(user); return false; } catch { return true; } };

  const csp = [
    "default-src 'self'",
    "script-src 'self' https://cdn.paddle.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.paddle.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https://*.paddle.com",
    "connect-src 'self' wss://streaming.eu.assemblyai.com wss://streaming.us.assemblyai.com wss://streaming.assemblyai.com https://*.paddle.com",
    "frame-src https://*.paddle.com",
    "worker-src 'self' blob:",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join("; ");

  function baseHeaders(res) {
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "microphone=(self), display-capture=(self), camera=()");
    if (secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  const send = (res, status, body, type = "application/json; charset=utf-8") => {
    res.statusCode = status;
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "no-store");
    res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
  };

  async function readBody(req, limit = 64 * 1024) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, "Request too large."); chunks.push(c); }
    return Buffer.concat(chunks).toString("utf8");
  }
  // Uploaded context: text and Word files arrive as text (read in the browser); PDFs arrive as base64 and go to
  // the model as file parts, parsed by OpenRouter's free text extractor. Nothing is stored.
  const UPLOAD_LIMIT = 12 * 1024 * 1024;
  // OpenRouter's EU in-region address (eu.openrouter.ai) only supports the "native" PDF engine,
  // where the model reads the PDF itself; elsewhere the cheaper text extractor is used.
  const euRouting = /\/\/eu\.openrouter\.ai/.test(((config.ai.providers || {}).openrouter || {}).baseUrl || "");
  const PDF_PLUGIN = [{ id: "file-parser", pdf: { engine: euRouting ? "native" : "pdf-text" } }];
  function textDocs(docs) {
    return (Array.isArray(docs) ? docs : []).slice(0, 6)
      .map((d) => `--- ${String((d && d.name) || "file").slice(0, 80)} ---\n${String((d && d.text) || "").slice(0, 30000)}`)
      .filter((x) => x.length > 12).join("\n\n").slice(0, 60000);
  }
  function pdfParts(pdfs, job) {
    const list = Array.isArray(pdfs) ? pdfs.slice(0, 4) : [];
    if (!list.length) return [];
    const provider = config.ai[job] && config.ai[job].provider;
    if (provider !== "openrouter" && provider !== "anthropic") throw new HttpError(400, "PDFs can't be read on this server yet. Save the file as Word or text, or paste the text.");
    let total = 0;
    return list.map((f) => {
      const data = String((f && f.data) || "").replace(/^data:[^,]*,/, "");
      if (!/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, "One of the files couldn't be read.");
      total += data.length * 0.75;
      if (total > 8 * 1024 * 1024) throw new HttpError(413, "Those files are too big together. Keep PDFs under 8 MB in total.");
      return { type: "file", file: { filename: String((f && f.name) || "document.pdf").slice(0, 80), file_data: `data:application/pdf;base64,${data}` } };
    });
  }
  const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
  function imageParts(images, job) {
    const list = Array.isArray(images) ? images.slice(0, 8) : [];
    if (!list.length) return [];
    const provider = config.ai[job] && config.ai[job].provider;
    if (provider !== "openrouter" && provider !== "anthropic") throw new HttpError(400, "Screenshots can't be read on this server yet. Paste the text instead.");
    let total = 0;
    return list.map((f) => {
      const type = String((f && f.type) || "image/jpeg").toLowerCase();
      const data = String((f && f.data) || "").replace(/^data:[^,]*,/, "");
      if (!IMAGE_TYPES.has(type) || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, "One of the images couldn't be read. Use PNG or JPEG screenshots.");
      total += data.length * 0.75;
      if (total > 8 * 1024 * 1024) throw new HttpError(413, "Those screenshots are too big together. Try fewer at once.");
      return { type: "image_url", image_url: { url: `data:${type};base64,${data}` } };
    });
  }
  // Dating read-outs. The temperature only reports visible signals; the score is about the user's own texting.
  const LEVELS = ["too early", "cold", "cool", "warming", "warm", "hot", "cooling"];
  function temperatureOf(x, t) {
    if (!x) return null;
    const level = LEVELS.includes(String(x.level).toLowerCase()) ? String(x.level).toLowerCase() : "too early";
    const signals = (Array.isArray(x.signals) ? x.signals : []).slice(0, 4)
      .map((g) => ({ signal: t(g && g.signal, 120), quote: t(g && g.quote, 100), dir: g && g.dir === "down" ? "down" : "up" })).filter((g) => g.signal);
    return { level, label: t(x.label, 60), signals };
  }
  function scoreOf(x, t) {
    if (!x) return null;
    const v = Math.round(Math.min(10, Math.max(0, Number(x.value) || 0)) * 10) / 10;
    const list = (a) => (Array.isArray(a) ? a : []).slice(0, 2).map((y) => t(y, 120)).filter(Boolean);
    return { value: v, verdict: t(x.verdict, 100), good: list(x.good), work: list(x.work) };
  }
  const withFiles = (text, parts) => (parts.length ? [{ type: "text", text }, ...parts] : text);

  // Reads a tiny built-in PDF with the live and smart models, to prove PDF reading works on the current route.
  async function pdfCheck() {
    const pdf = [{ name: "check.pdf", data: tinyPdf("Saywell PDF check. The secret word is marmalade.").toString("base64") }];
    const out = {};
    await Promise.all(["live", "debrief"].map(async (job) => {
      const t0 = Date.now();
      try {
        const parts = pdfParts(pdf, job);
        const text = await complete({ ai: config.ai, job, system: "Answer in one word.", user: withFiles("What is the secret word in the attached PDF?", parts), plugins: PDF_PLUGIN, maxTokens: 200, fetchImpl });
        out[job] = { model: config.ai[job].model, ok: /marmalade/i.test(text), ms: Date.now() - t0, reply: String(text).slice(0, 80) };
      } catch (e) { out[job] = { model: config.ai[job].model, ok: false, ms: Date.now() - t0, error: String(e && e.message || e).slice(0, 200) }; }
    }));
    return out;
  }

  // The admin page's "Run checks": the models and route that are live now, with test scripts only.
  async function adminChecks() {
    const or = (config.ai.providers || {}).openrouter || {};
    const route = /\/\/eu\./.test(or.baseUrl || "") ? "Europe (eu.openrouter.ai)" : "Standard (openrouter.ai)";
    const evalOne = async (name, tier, job, caseIds) => {
      const model = (config.ai[job] || config.ai.live).model;
      try {
        const r = await runEval({ config, fetchImpl, cases: casesFor(tier).filter((c) => caseIds.includes(c.id)), models: [model], judge: false });
        const sm = r.summary[0] || {};
        const bad = r.results.filter((x) => x.err || !x.readable);
        return { name, model, ok: !bad.length && sm.calls > 0, ms: sm.medianMs, cost: sm.avgCost, detail: bad.length ? bad.map((x) => `${x.case}: ${x.err || "couldn't read the reply"}`).join("; ") : `${sm.readable} of ${sm.calls} replies readable` };
      } catch (e) { return { name, model, ok: false, detail: String(e && e.message || e).slice(0, 200) }; }
    };
    const [pdf, ...rest] = await Promise.all([
      pdfCheck(),
      evalOne("Live cards", "fast", "live", ["interview-salary", "tricky-defensive"]),
      evalOne("Free Dating replies", "fast", "dating", ["dating-banter"]),
      evalOne("Interview prep", "smart", "debrief", ["prep"])
    ]);
    const pdfRows = Object.entries(pdf).map(([job, p]) => ({ name: `PDF reading (${job === "live" ? "fast model" : "smart model"})`, model: p.model, ok: p.ok, ms: p.ms, detail: p.error || (p.ok ? "Read the test PDF correctly" : `Replied "${p.reply}"`) }));
    return { route, ranAt: new Date().toISOString(), checks: [...rest, ...pdfRows] };
  }

  // Pro-only features. Admins get them too, so they can be tried before billing is switched on.
  const hasPro = (user) => Boolean(client) || planFor(user) !== "free" || (config.adminEmails || []).includes(user.email);
  function requirePro(user, what) {
    if (!hasPro(user)) throw new HttpError(402, `${what} is part of Pro. Upgrade in Account to use it.`);
  }
  // Free allowances: Pro, admins and client installs have none. Counted only when a reply is delivered.
  const periodKey = (per) => new Date().toISOString().slice(0, per === "day" ? 10 : 7);
  function allowance(user, feature) {
    if (hasPro(user)) return null;
    const a = ((config.plans.free || {}).allowances || {})[feature];
    if (!a) return null;
    const used = db.featureUsed(user.id, feature, periodKey(a.per));
    return { limit: a.limit, per: a.per, used, left: Math.max(0, a.limit - used) };
  }
  const ALLOWANCE_WORDS = { dating: "free replies today", tricky: "free tricky talk preps this month", prep: "free interview prep this month" };
  function requireAllowance(user, feature) {
    const a = allowance(user, feature);
    if (a && a.left <= 0) throw new HttpError(402, `You've used your ${a.limit} ${ALLOWANCE_WORDS[feature]}. ${a.per === "day" ? "More tomorrow, or" : "It resets next month, or"} go Pro for unlimited.`, { upgrade: true });
    return a;
  }
  const useAllowance = (user, feature) => { if (allowance(user, feature)) db.addFeatureUse(user.id, feature, periodKey(config.plans.free.allowances[feature].per)); };

  async function readJson(req, limit) {
    const raw = await readBody(req, limit);
    try { return raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "That request wasn't valid JSON."); }
  }

  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((p) => p[0]).map(([k, ...v]) => [k, v.join("=")]));
  function currentUser(req) {
    const uid = verifySession(cookies(req).sw_session, config.sessionSecret);
    return uid ? db.userById(uid) : null;
  }
  function requireUser(req) {
    const u = currentUser(req);
    if (!u) throw new HttpError(401, "Please sign in again.");
    return u;
  }
  function requireManager(req) {
    const u = requireUser(req);
    if (!client) throw new HttpError(404, "Not found.");
    if (!u.is_manager) throw new HttpError(403, "Only management can see saved meetings.");
    return u;
  }
  function checkOrigin(req) {
    const o = req.headers.origin;
    if (o && o !== origin()) throw new HttpError(403, "Cross-site request refused.");
  }
  const ip = (req) => String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();

  function activeSession(user, id, kind) {
    const s = id && db.session(id);
    if (!s || s.user_id !== user.id || (kind && s.kind !== kind)) throw new HttpError(404, "That session has ended. Start a new one.");
    if (s.ended || Date.now() - s.last_beat > SESSION_STALE_MS) throw new HttpError(410, "That session timed out. Start a new one.");
    return s;
  }

  function me(user) {
    const live = rem(user, "live");
    const dictate = rem(user, "dictate");
    return {
      email: user.email,
      plan: client ? "client" : planFor(user),
      status: user.subscription_status || null,
      periodEnd: user.period_end || null,
      canManageBilling: !!user.paddle_customer_id,
      edition: config.edition,
      isManager: !!(client && user.is_manager),
      displayName: user.display_name || "",
      usage: client ? { live: { kind: "unlimited" }, dictate: { kind: "unlimited" } } : {
        live: live.plan === "free"
          ? { kind: "sessions", used: live.used, limit: live.limit, sessionMinutes: config.plans.free.liveSessionMinutes }
          : { kind: "minutes", used: Math.round(live.used / 60), limit: Math.round(live.limit / 60) },
        dictate: { kind: "minutes", used: Math.round(dictate.used / 60), limit: Math.round(dictate.limit / 60) }
      },
      speech: { cloud: client ? true : !!config.assembly.key, server: !!client },
      paddle: { env: config.paddle.env, clientToken: config.paddle.clientToken, pricePro: config.paddle.pricePro, priceProYearly: config.paddle.priceProYearly || "" },
      allowances: client ? {} : Object.fromEntries(["dating", "tricky", "prep"].map((f) => [f, allowance(user, f)]).filter(([, a]) => a)),
      appName: config.appName,
      isAdmin: (config.adminEmails || []).includes(user.email),
      pro: hasPro(user),
      fairUse: (() => { const f = fairUse(user); return f.unlimited ? { unlimited: true } : { percent: Math.min(100, Math.round(f.ratio * 100)), resetsOn: resetsOn(), warn: f.ratio >= (config.fairUse ? config.fairUse.warnAt : 0.8) }; })(),
      userId: user.id
    };
  }

  const routes = {
    "GET /healthz": async (req, res) => send(res, 200, { ok: true }),

    "POST /api/auth/start": async (req, res) => {
      checkOrigin(req);
      if (client) throw new HttpError(404, "Sign in with your Open WebUI account.");
      const { email: rawEmail } = await readJson(req, 2048);
      const email = String(rawEmail || "").trim().toLowerCase();
      if (!validEmail(email)) throw new HttpError(400, "That email doesn't look right. Check it and try again.");
      if (!allow(`login:${ip(req)}`, 10, 15 * 60000) || !allow(`login:${email}`, 5, 15 * 60000)) throw new HttpError(429, "Too many sign-in emails. Wait 15 minutes and try again.");
      const { token, hash } = newLoginToken();
      db.saveLoginToken(hash, email, Date.now() + 15 * 60000);
      const link = `${config.baseUrl}/auth/verify?t=${token}`;
      if (config.mail.resendKey) await sendLoginEmail({ to: email, link, appName: config.appName, mail: config.mail, fetchImpl });
      else if (config.dev) { log(`[dev] sign-in link for ${email}: ${link}`); return send(res, 200, { ok: true, devLink: link }); }
      else throw new HttpError(500, "Email isn't set up on this server yet.");
      send(res, 200, { ok: true });
    },

    "GET /auth/verify": async (req, res, url) => {
      const email = db.useLoginToken(hashToken(url.searchParams.get("t") || ""));
      if (!email) { res.statusCode = 302; res.setHeader("Location", "/?link=expired"); return res.end(); }
      const user = db.userByEmail(email) || db.createUser(email);
      res.statusCode = 302;
      res.setHeader("Set-Cookie", sessionCookie(signSession(user.id, config.sessionSecret), { secure }));
      res.setHeader("Location", "/app");
      res.end();
    },

    "POST /api/auth/owui": async (req, res) => {
      checkOrigin(req);
      if (!client) throw new HttpError(404, "Not found.");
      const { email, password } = await readJson(req, 4096);
      const em = String(email || "").trim().toLowerCase();
      if (!validEmail(em) || !password) throw new HttpError(400, "Enter the email and password you use for Open WebUI.");
      if (!allow(`owui-login:${ip(req)}`, 10, 15 * 60000)) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");
      let user;
      try { user = await client.signIn(em, String(password)); }
      catch (e) { throw new HttpError(e.status === 400 || e.status === 401 || e.status === 403 ? 401 : 502, e.status === 400 || e.status === 401 || e.status === 403 ? "That email and password didn't work in Open WebUI." : "Couldn't reach Open WebUI. Try again in a minute."); }
      res.setHeader("Set-Cookie", sessionCookie(signSession(user.id, config.sessionSecret, 7), { secure, days: 7 }));
      send(res, 200, { ok: true });
    },

    "POST /api/auth/logout": async (req, res) => {
      res.setHeader("Set-Cookie", clearCookie(secure));
      send(res, 200, { ok: true });
    },

    "GET /api/me": async (req, res) => send(res, 200, me(requireUser(req))),

    "POST /api/sessions/start": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const { kind } = await readJson(req, 1024);
      if (kind !== "live" && kind !== "dictate") throw new HttpError(400, "Unknown tool.");
      const r = rem(user, kind);
      if (kind === "live" && r.plan === "free" && r.sessionsLeft <= 0) throw new HttpError(402, `You've used your ${config.plans.free.liveSessions} free meetings this month. Upgrade for unlimited meetings.`, { upgrade: true });
      if (r.left <= 0) throw new HttpError(402, kind === "live" ? "You've reached this month's meeting limit." : "You've used this month's dictation minutes.", { upgrade: r.plan === "free" });
      const id = db.startSession(user.id, kind);
      db.addUsage(user.id, kind, 0, 1);
      send(res, 200, { id, remainingSeconds: r.left });
    },

    "POST /api/sessions/beat": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const { id, seconds } = await readJson(req, 1024);
      const s = activeSession(user, id);
      // Trust the server clock, not the browser: count at most the real time since the last beat.
      const elapsed = Math.max(0, Math.min(Number(seconds) || 0, (Date.now() - s.last_beat) / 1000 + 5, 120));
      db.beat(s.id, elapsed);
      db.addUsage(user.id, s.kind, elapsed);
      // Cloud speech costs per hour of audio per stream; on-device speech is free.
      const cloud = cloudStreams.get(s.id);
      if (cloud && !client && config.fairUse) {
        const perHour = cloud.streams * config.fairUse.speechUsdPerHour + cloud.labelled * config.fairUse.speakerLabelsUsdPerHour;
        try { db.addUserCost(user.id, planOf(user), (perHour * elapsed) / 3600); } catch { /* never block */ }
        // A call already under way can't run up speech costs past the allowance (plus the debrief's grace).
        const f = fairUse(user);
        if (!f.unlimited && (f.ratio >= 1.15 || f.freeCapHit)) {
          db.endSession(s.id); cloudStreams.delete(s.id);
          throw new HttpError(402, `You've used this month's fair use allowance, so this session has stopped. It resets on ${resetsOn()}.`, { fairUse: true, upgrade: f.plan === "free" });
        }
      }
      const r = rem(user, s.kind, s.seconds + elapsed);
      if (r.left <= 0) { db.endSession(s.id); throw new HttpError(402, "You've reached your limit, so this session has stopped.", { upgrade: r.plan === "free" }); }
      send(res, 200, { remainingSeconds: r.left });
    },

    "POST /api/sessions/end": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const { id } = await readJson(req, 1024);
      const s = id && db.session(id);
      if (s && s.user_id === user.id) db.endSession(s.id);
      send(res, 200, { ok: true });
    },

    "POST /api/stt-token": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const { sessionId, stream } = await readJson(req, 1024);
      if (!["us", "them", "room", "dictate"].includes(stream)) throw new HttpError(400, "Unknown audio stream.");
      const s = activeSession(user, sessionId);
      if (!allow(`stt:${user.id}`, 20, 60000)) throw new HttpError(429, "Too many reconnects. Wait a minute.");
      if (client) return send(res, 200, { url: client.speechUrl(user, s.id, stream, req.headers.host, secure || req.headers["x-forwarded-proto"] === "https") });
      if (!config.assembly.key) throw new HttpError(503, "Speech service isn't configured on this server.");
      const r = rem(user, s.kind, s.seconds);
      if (r.left <= 0) throw new HttpError(402, "You've reached your limit.");
      requireBudget(user);
      const labelled = Boolean(config.assembly.speakerLabels && (stream === "them" || stream === "room"));
      const url = await sttSocketUrl({ assembly: config.assembly, maxSessionSeconds: r.left, speakerLabels: labelled, fetchImpl });
      const c = cloudStreams.get(s.id) || { streams: 0, labelled: 0, seen: new Set() };
      if (!c.seen.has(stream)) { c.seen.add(stream); c.streams += 1; if (labelled) c.labelled += 1; }
      cloudStreams.set(s.id, c);
      send(res, 200, { url });
    },

    "POST /api/advise": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, 96 * 1024);
      activeSession(user, body.sessionId, "live");
      if (!allow(`advise:${user.id}`, 1, 6000)) return send(res, 200, { card: null, skipped: "rate" });
      if (overBudget(user)) return send(res, 200, { card: null, skipped: "fair-use" });
      if (notReady(config.ai, "live")) throw new HttpError(503, "AI isn't configured on this server.");
      let knowledge = [];
      if (client) {
        // Search what was just said against the company's own documents, with this user's permissions.
        const query = String(body.transcript || "").split("\n").slice(-3).map((l) => l.replace(/^\d\d:\d\d [^:]*: /, "")).join(" ").slice(-500);
        try { knowledge = await client.knowledge(user, query); }
        catch (e) { log(JSON.stringify({ level: "warn", msg: "knowledge search failed", status: e.status })); }
      }
      const text = await complete({ ai: config.ai, job: "live", system: ADVISOR_SYSTEM, stable: advisorStable(body), user: advisorUser({ ...body, knowledge, withStable: false }), maxTokens: 300, fetchImpl, onUsage: track("live", user) });
      const card = parseJsonReply(text);
      // Mark cards that drew on a company document so the card can say "From: <document>" rather than "From your notes".
      if (card && card.source && knowledge.length) {
        const src = String(card.source).toLowerCase();
        card.fromDocs = knowledge.some((k) => { const name = String(k.source || "").toLowerCase(); return name && (src.includes(name) || name.includes(src)); });
      }
      send(res, 200, { card, sources: knowledge.length });
    },

    "POST /api/brief": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, UPLOAD_LIMIT);
      const docs = textDocs(body.docs);
      const pdfs = [...pdfParts(body.pdfs, "live"), ...imageParts(body.images, "live")];
      const pasted = [String(body.pasted || "").trim(), docs].filter(Boolean).join("\n\n");
      if (pasted.length < 15 && !pdfs.length) throw new HttpError(400, "Paste a bit more, or add a file: an invite, an email or a description works well.");
      if (!allow(`brief:${user.id}`, 20, 60 * 60000)) throw new HttpError(429, "That's a lot of briefs this hour. Try again later.");
      requireBudget(user);
      if (notReady(config.ai, "live")) throw new HttpError(503, "AI isn't configured on this server.");
      const prompt = briefUser({ pasted: pasted || "(see the attached files)", current: body.current || {} });
      const text = await complete({ ai: config.ai, job: "live", system: BRIEF_SYSTEM, user: withFiles(prompt, pdfs), plugins: pdfs.some((p) => p.type === "file") ? PDF_PLUGIN : undefined, maxTokens: 1600, fetchImpl, onUsage: track("brief", user) });
      const out = parseJsonReply(text);
      if (!out) throw new HttpError(502, "Couldn't make a brief from that. Try pasting it again.");
      const t = (v, n) => String(v || "").replace(/\s*\u2014\s*/g, ", ").trim().slice(0, n);
      const audience = ["non-technical", "mixed", "technical"].includes(out.audience) ? out.audience : "mixed";
      send(res, 200, { brief: { goal: t(out.goal, 1000), audience, notes: t(out.notes, 8000), ourSide: t(out.ourSide, 300), theirSide: t(out.theirSide, 300) } });
    },

    "POST /api/prep": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, UPLOAD_LIMIT);
      const advert = [String(body.advert || "").trim(), textDocs(body.advertDocs)].filter(Boolean).join("\n\n");
      const cv = [String(body.cv || "").trim(), textDocs(body.cvDocs)].filter(Boolean).join("\n\n");
      const extra = textDocs(body.docs);
      const pdfs = [...pdfParts(body.pdfs, "debrief"), ...imageParts(body.images, "debrief")];
      if (advert.length < 40 && !pdfs.length) throw new HttpError(400, "Add the job advert: paste it or add the file.");
      if (cv.length < 40 && !pdfs.length) throw new HttpError(400, "Add your CV: paste it or add the file.");
      if (!allow(`prep:${user.id}`, 6, 60 * 60000)) throw new HttpError(429, "That's a lot of interview prep this hour. Try again later.");
      requireAllowance(user, "prep");
      requireBudget(user);
      if (notReady(config.ai, "debrief")) throw new HttpError(503, "AI isn't configured on this server.");
      const company = String(body.company || "").replace(/\s+/g, " ").trim().slice(0, 80);
      // Only the company name goes to the web search, never the CV or the advert.
      let web = null;
      if (company && !client) {
        try {
          web = await webLookup({ ai: config.ai, fetchImpl, onUsage: track("lookup", user), maxResults: 5, maxTokens: 600,
            question: `What are the most recent news stories about the company "${company}" (results, launches, leadership, funding, layoffs, controversies)? Give a date for each. Plain sentences, no em dashes.` });
        } catch { web = null; }
      }
      const prompt = prepUser({ advert, cv, extra, company, web });
      const text = await complete({ ai: config.ai, job: "debrief", system: PREP_SYSTEM, user: withFiles(prompt, pdfs), plugins: pdfs.some((p) => p.type === "file") ? PDF_PLUGIN : undefined, maxTokens: 4500, fetchImpl, onUsage: track("prep", user) });
      const out = parseJsonReply(text);
      if (!out || !out.brief) throw new HttpError(502, "Couldn't put the prep together. Try again.");
      const t = (v, n) => String(v || "").replace(/\s*\u2014\s*/g, ", ").trim().slice(0, n);
      const b = out.brief;
      const audience = ["non-technical", "mixed", "technical"].includes(b.audience) ? b.audience : "mixed";
      const questions = (Array.isArray(out.questions) ? out.questions : []).slice(0, 8).map((x) => ({
        q: t(x && x.q, 300), why: t(x && x.why, 300), story: t(x && x.story, 400),
        points: (Array.isArray(x && x.points) ? x.points : []).slice(0, 4).map((p) => t(p, 240)).filter(Boolean) })).filter((x) => x.q);
      useAllowance(user, "prep");
      const news = (Array.isArray(out.news) ? out.news : []).slice(0, 4).map((x) => ({ item: t(x && x.item, 300), date: t(x && x.date, 40), use: t(x && x.use, 300) })).filter((x) => x.item);
      send(res, 200, {
        brief: { goal: t(b.goal, 1000), audience, notes: t(b.notes, 8000), ourSide: t(b.ourSide, 300), theirSide: t(b.theirSide, 300) },
        questions, news, askThem: (Array.isArray(out.askThem) ? out.askThem : []).slice(0, 4).map((x) => t(x, 300)).filter(Boolean),
        aboutMe: t(out.aboutMe, 1200), salary: t(out.salary, 500),
        sources: web ? web.sources : [], searched: Boolean(web)
      });
    },

    "POST /api/dating": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, UPLOAD_LIMIT);
      const images = imageParts(body.images, "debrief");
      const chat = [String(body.chat || "").trim(), textDocs(body.docs)].filter(Boolean).join("\n\n");
      const profile = String(body.profile || "").trim();
      if (chat.length < 10 && profile.length < 10 && !images.length) throw new HttpError(400, "Paste the chat or add screenshots of it first.");
      if (!allow(`dating:${user.id}`, 40, 60 * 60000)) throw new HttpError(429, "That's a lot of replies this hour. Try again later.");
      requireAllowance(user, "dating");
      requireBudget(user);
      // Free replies use the fast model, which keeps the free hook cheap to run. Pro gets the sharper one.
      const datingJob = hasPro(user) ? "debrief" : (config.ai.dating ? "dating" : "live");
      if (notReady(config.ai, datingJob)) throw new HttpError(503, "AI isn't configured on this server.");
      const text = await complete({ ai: config.ai, job: datingJob, system: DATING_SYSTEM,
        user: withFiles(datingUser({ chat, profile, about: body.about, aim: body.aim }), images), maxTokens: 1200, fetchImpl, onUsage: track("dating", user) });
      const out = parseJsonReply(text);
      if (!out || !Array.isArray(out.replies)) throw new HttpError(502, "Couldn't write replies this time. Try again.");
      useAllowance(user, "dating");
      const t = (v, n) => String(v || "").replace(/\s*\u2014\s*/g, ", ").trim().slice(0, n);
      send(res, 200, {
        read: t(out.read, 600),
        replies: out.replies.slice(0, 3).map((r) => ({ style: t(r && r.style, 40), text: t(r && r.text, 400), why: t(r && r.why, 200) })).filter((r) => r.text),
        askOut: { when: t(out.askOut && out.askOut.when, 200), text: t(out.askOut && out.askOut.text, 400) },
        avoid: t(out.avoid, 200),
        temperature: temperatureOf(out.temperature, t),
        score: scoreOf(out.score, t)
      });
    },

    "POST /api/tricky": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, UPLOAD_LIMIT);
      const situation = String(body.situation || "").trim();
      const parts = [...pdfParts(body.pdfs, "debrief"), ...imageParts(body.images, "debrief")];
      if (situation.length < 20 && !parts.length) throw new HttpError(400, "Say a bit more about the situation first.");
      if (!allow(`tricky:${user.id}`, 10, 60 * 60000)) throw new HttpError(429, "That's a lot of prep this hour. Try again later.");
      requireAllowance(user, "tricky");
      requireBudget(user);
      if (notReady(config.ai, "debrief")) throw new HttpError(503, "AI isn't configured on this server.");
      const text = await complete({ ai: config.ai, job: "debrief", system: TRICKY_SYSTEM,
        user: withFiles(trickyUser({ situation, who: body.who, want: body.want, worry: body.worry, extra: textDocs(body.docs) }), parts),
        plugins: parts.some((p) => p.type === "file") ? PDF_PLUGIN : undefined, maxTokens: 3000, fetchImpl, onUsage: track("tricky", user) });
      const out = parseJsonReply(text);
      if (!out || !out.brief) throw new HttpError(502, "Couldn't put the prep together. Try again.");
      useAllowance(user, "tricky");
      const t = (v, n) => String(v || "").replace(/\s*\u2014\s*/g, ", ").trim().slice(0, n);
      const b = out.brief, l = out.limits || {};
      send(res, 200, {
        brief: { goal: t(b.goal, 1000), audience: ["non-technical", "mixed", "technical"].includes(b.audience) ? b.audience : "mixed", notes: t(b.notes, 8000), ourSide: t(b.ourSide, 300), theirSide: t(b.theirSide, 300) },
        opening: t(out.opening, 600),
        pushback: (Array.isArray(out.pushback) ? out.pushback : []).slice(0, 6).map((x) => ({ they: t(x && x.they, 300), you: t(x && x.you, 400) })).filter((x) => x.they),
        limits: { aim: t(l.aim, 300), accept: t(l.accept, 300), walkAway: t(l.walkAway, 300) },
        avoid: (Array.isArray(out.avoid) ? out.avoid : []).slice(0, 4).map((x) => t(x, 160)).filter(Boolean),
        close: t(out.close, 400)
      });
    },

    "POST /api/howyoudid": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, 900 * 1024);
      const transcript = String(body.transcript || "");
      if (transcript.length < 200) return send(res, 200, { score: null, skipped: "short" });
      if (!allow(`howyoudid:${user.id}`, 10, 60 * 60000)) throw new HttpError(429, "Too many scores this hour. Try again later.");
      requireBudget(user, 1.15);
      if (notReady(config.ai, "live")) throw new HttpError(503, "AI isn't configured on this server.");
      const text = await complete({ ai: config.ai, job: "live", system: HOWYOUDID_SYSTEM, user: howYouDidUser({ kind: body.kind, brief: body.brief, transcript, stats: body.stats }), maxTokens: 500, fetchImpl, onUsage: track("howyoudid", user) });
      const out = parseJsonReply(text);
      if (!out || out.skip) return send(res, 200, { score: null, skipped: "listening" });
      const t = (v, n) => String(v || "").replace(/\s*\u2014\s*/g, ", ").trim().slice(0, n);
      send(res, 200, { score: scoreOf(out, t) });
    },

    "POST /api/summary": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, 64 * 1024);
      activeSession(user, body.sessionId, "live");
      if (!allow(`summary:${user.id}`, 1, 30000)) return send(res, 200, { summary: null, skipped: "rate" });
      if (overBudget(user)) return send(res, 200, { summary: null, skipped: "fair-use" });
      if (notReady(config.ai, "live")) throw new HttpError(503, "AI isn't configured on this server.");
      const text = await complete({ ai: config.ai, job: "live", system: SUMMARY_SYSTEM, user: summaryUser(body), maxTokens: 500, fetchImpl, onUsage: track("summary", user) });
      const out = parseJsonReply(text);
      const points = Array.isArray(out && out.points) ? out.points.map((x) => String(x).slice(0, 300)).filter(Boolean).slice(0, 6) : [];
      const terms = Array.isArray(out && out.terms) ? out.terms
        .map((t) => ({ term: String((t && t.term) || "").trim().slice(0, 60), kind: String((t && t.kind) || "other").slice(0, 12) }))
        .filter((t) => t.term.length > 1 && points.some((p) => p.toLowerCase().includes(t.term.toLowerCase()))).slice(0, 8) : [];
      send(res, 200, { summary: points.length ? { points, terms } : null });
    },

    "POST /api/explain": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, 32 * 1024);
      activeSession(user, body.sessionId, "live");
      if (!allow(`explain:${user.id}`, 20, 60 * 60000)) throw new HttpError(429, "That's a lot of look-ups this hour. Try again later.");
      requireBudget(user);
      if (notReady(config.ai, "live")) throw new HttpError(503, "AI isn't configured on this server.");
      const term = String(body.term || "").trim().slice(0, 60);
      if (!term) throw new HttpError(400, "Nothing to explain.");
      // Only the term goes to the web search; the conversation never does. Client installs stay offline.
      let web = null;
      const wantsWeb = !client && body.kind !== "number";
      if (wantsWeb) {
        try { web = await webLookup({ ai: config.ai, query: term, fetchImpl, onUsage: track("lookup", user) }); }
        catch (e) { log(JSON.stringify({ level: "warn", msg: "web lookup failed", status: e.status })); }
      }
      let knowledge = [];
      if (client) { try { knowledge = await client.knowledge(user, term); } catch { /* fine without */ } }
      const notes = knowledge.length ? `${body.brief && body.brief.notes ? body.brief.notes + "\n" : ""}${knowledge.slice(0, 3).map((k) => `${k.source}: ${String(k.text).slice(0, 500)}`).join("\n")}` : undefined;
      const text = await complete({ ai: config.ai, job: "live", system: EXPLAIN_SYSTEM,
        user: explainUser({ brief: notes ? { ...body.brief, notes } : body.brief, term, context: body.context, web }), maxTokens: 300, fetchImpl, onUsage: track("explain", user) });
      const out = parseJsonReply(text) || {};
      const clean = (v) => String(v || "").slice(0, 400);
      send(res, 200, { term, what: clean(out.what), why: clean(out.why), ask: clean(out.ask),
        sources: web ? web.sources : [], docs: knowledge.slice(0, 3).map((k) => k.source) });
    },

    "POST /api/debrief": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, 900 * 1024);
      if (!allow(`debrief:${user.id}`, 6, 60 * 60000)) throw new HttpError(429, "Too many debriefs this hour. Try again later.");
      requireBudget(user, 1.15);   // let the meeting they've just had get its debrief
      if (notReady(config.ai, "debrief")) throw new HttpError(503, "AI isn't configured on this server.");
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Accel-Buffering", "no");
      let full = "";
      const write = (t) => { full += t; try { res.write(t); } catch { /* the browser left; keep going so the meeting still saves */ } };
      let ok = true;
      try {
        let sectionNotes;
        const transcript = String(body.transcript || "");
        if (transcript.length > LONG_MEETING_CHARS) {
          // Map step: short notes on each part, a few at a time, using the cheaper live model.
          const parts = splitTranscript(transcript);
          sectionNotes = new Array(parts.length).fill("");
          for (let i = 0; i < parts.length; i += 3) {
            await Promise.all(parts.slice(i, i + 3).map(async (part, j) => {
              try {
                sectionNotes[i + j] = await complete({ ai: config.ai, job: "live", system: SECTION_SYSTEM, user: sectionUser({ brief: body.brief, part, index: i + j, total: parts.length }), maxTokens: 400, fetchImpl, onUsage: track("debrief-notes", user) });
              } catch { sectionNotes[i + j] = "(notes for this part are missing)"; }
            }));
          }
        }
        await stream({ ai: config.ai, job: "debrief", system: DEBRIEF_SYSTEM, user: debriefUser({ ...body, sectionNotes }), maxTokens: 1100, fetchImpl, onText: write, onUsage: track("debrief", user) });
      } catch { ok = false; try { res.write("\n\n[The debrief stopped early. Try again.]"); } catch { /* gone */ } }
      if (client && body.save) {
        // Client edition: save transcript, cards and debrief for management, even if the debrief failed.
        try {
          await client.saveMeeting(user, { title: body.title, brief: body.brief, transcript: body.transcript, cards: body.cards, debrief: ok ? full : "(debrief failed)" });
          try { res.write("\n\n[Saved for management]"); } catch { /* gone */ }
        } catch (e) {
          log(JSON.stringify({ level: "error", msg: "meeting save failed", error: String(e.message).slice(0, 200) }));
          try { res.write("\n\n[This meeting could not be saved. Tell your Saywell administrator.]"); } catch { /* gone */ }
        }
      }
      try { res.end(); } catch { /* gone */ }
    },

    // Android's share menu posts here. The app's service worker normally answers it; this covers the
    // rare case where it isn't running yet. Nothing shared is read or kept.
    "POST /share-target": async (req, res) => {
      req.resume();
      res.statusCode = 303; res.setHeader("Location", "/app#dating"); res.end();
    },

    "POST /api/feedback": async (req, res) => {
      checkOrigin(req);
      requireUser(req);
      const { type, origin: o, value } = await readJson(req, 512);
      if (["ask", "add", "answer", "clarify", "pace", "close"].includes(type) && ["rule", "ai"].includes(o) && ["up", "down"].includes(value)) db.addFeedback(type, o, value);
      send(res, 200, { ok: true });
    },

    "GET /api/meetings": async (req, res) => {
      const user = requireManager(req);
      send(res, 200, { meetings: db.meetings().map((m) => ({ id: m.id, title: m.title, runBy: m.runner_email, createdAt: m.created_at, expiresAt: m.expires_at, keep: !!m.keep })), retentionDays: config.client.retentionDays });
    },

    "GET /api/meetings/view": async (req, res, url) => {
      const user = requireManager(req);
      const m = db.meeting(url.searchParams.get("id") || "");
      if (!m) throw new HttpError(404, "That meeting doesn't exist or has been deleted.");
      const text = await client.owui.fileText(m.owui_file_id);
      db.addAudit(user.email, "view", m.id);
      send(res, 200, { id: m.id, title: m.title, text });
    },

    "POST /api/meetings/keep": async (req, res) => {
      checkOrigin(req);
      const user = requireManager(req);
      const { id, keep } = await readJson(req, 1024);
      const m = db.meeting(id || "");
      if (!m) throw new HttpError(404, "That meeting doesn't exist or has been deleted.");
      db.setKeep(m.id, !!keep);
      db.addAudit(user.email, keep ? "keep" : "unkeep", m.id);
      send(res, 200, { ok: true });
    },

    "GET /api/audit": async (req, res) => {
      requireManager(req);
      send(res, 200, { entries: db.audit(300).map((a) => ({ at: a.at, who: a.user_email, action: a.action, meeting: a.title || a.meeting_id || "", detail: a.detail || "" })) });
    },

    // Model head-to-head: runs the test cases through two models with the production code path.
    // Off unless EVAL_TOKEN is set; called with that token, never by users. Test scripts only, no user data.
    "POST /api/admin/eval": async (req, res) => {
      const token = String(req.headers["x-eval-token"] || "");
      if (!config.evalToken || client || token.length !== config.evalToken.length || !timingSafeEqual(Buffer.from(token), Buffer.from(config.evalToken))) throw new HttpError(404, "Not found.");
      const body = await readJson(req, 4096);
      if (body.routeCheck) {
        // Shows how OpenRouter answers this key on the global and EU addresses (status and its error message only).
        const key = ((config.ai.providers || {}).openrouter || {}).key || "";
        const out = {};
        for (const [name, base] of [["global", "https://openrouter.ai/api/v1"], ["eu", "https://eu.openrouter.ai/api/v1"]]) {
          const info = await fetchImpl(`${base}/key`, { headers: { authorization: `Bearer ${key}` } }).then(async (r) => ({ status: r.status, body: (await r.text()).slice(0, 400) })).catch((e) => ({ error: String(e.message || e) }));
          const chat = await fetchImpl(`${base}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "anthropic/claude-haiku-5.5", max_tokens: 5, messages: [{ role: "user", content: "Say ok" }], provider: { zdr: true, data_collection: "deny" } }) }).then(async (r) => ({ status: r.status, body: (await r.text()).slice(0, 400) })).catch((e) => ({ error: String(e.message || e) }));
          out[name] = { key: info, chat };
        }
        return send(res, 200, out);
      }
      if (body.pdfCheck) return send(res, 200, { engine: PDF_PLUGIN[0].pdf.engine, pdf: await pdfCheck() });
      if (body.discover) return send(res, 200, { models: await discoverModels({ config, fetchImpl, match: body.match && String(body.match).slice(0, 200), region: body.region === "eu" ? "eu" : "" }) });
      const tier = body.tier === "smart" ? "smart" : "fast";
      const models = Array.isArray(body.models) && body.models.length ? body.models.slice(0, 10).map(String) : EVAL_MODELS[tier];
      const only = Array.isArray(body.cases) ? new Set(body.cases.map(String)) : null;
      const cases = casesFor(tier).filter((c) => !only || only.has(c.id));
      send(res, 200, { tier, ...(await runEval({ config, fetchImpl, cases, models, judge: Boolean(body.judge) })) });
    },

    "POST /api/admin/checks": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      if (!isAdmin(user)) throw new HttpError(403, "Admins only.");
      if (client) throw new HttpError(404, "Not found.");
      send(res, 200, await adminChecks());
    },

    "GET /api/admin/stats": async (req, res) => {
      const user = requireUser(req);
      if (!(config.adminEmails || []).includes(user.email)) throw new HttpError(403, "Admins only.");
      send(res, 200, { ...db.stats(), planCosts: db.planCosts(), topUserCosts: db.topUserCosts(), fairUse: { freeBudget: config.plans.free.aiBudgetUsd, proBudget: config.plans.pro.aiBudgetUsd, freeCap: config.fairUse ? config.fairUse.freeMonthlyCapUsd : null }, aiUsage: db.aiUsage(), aiPrices: config.aiPrices || {}, feedback: db.feedbackSummary(), ai: { live: config.ai.live, debrief: config.ai.debrief, dating: config.ai.dating || config.ai.live } });
    },

    "POST /api/billing/portal": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      if (!user.paddle_customer_id) throw new HttpError(400, "There's no subscription on this account yet.");
      const url = await portalUrl({ apiBase: paddleApiBase(config.paddle.env), apiKey: config.paddle.apiKey, customerId: user.paddle_customer_id, subscriptionId: user.subscription_id, fetchImpl });
      if (!url) throw new HttpError(502, "Couldn't open billing. Try again in a minute.");
      send(res, 200, { url });
    },

    "POST /api/paddle/webhook": async (req, res) => {
      const raw = await readBody(req, 512 * 1024);
      if (!verifyPaddleSignature(raw, req.headers["paddle-signature"], config.paddle.webhookSecret)) throw new HttpError(401, "Bad signature.");
      const event = JSON.parse(raw);
      if (event.event_id && db.seenWebhook(event.event_id)) return send(res, 200, { ok: true, duplicate: true });
      applySubscriptionEvent(db, event, config.paddle);
      send(res, 200, { ok: true });
    },

    "DELETE /api/account": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      if (["active", "trialing", "past_due"].includes(user.subscription_status)) throw new HttpError(409, "Cancel your subscription in Billing first, then delete your account.");
      db.deleteUser(user.id);
      res.setHeader("Set-Cookie", clearCookie(secure));
      send(res, 200, { ok: true });
    }
  };

  async function serveStatic(req, res, pathname) {
    let rel = pathname === "/" ? (client ? "/client.html" : "/index.html") : pathname === "/app" ? "/app.html"
      : ["/terms", "/privacy", "/refunds"].includes(pathname) ? pathname + ".html" : pathname;
    const file = normalize(join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC)) throw new HttpError(404, "Not found.");
    let st;
    try { st = await stat(file); } catch { throw new HttpError(404, "Not found."); }
    if (!st.isFile()) throw new HttpError(404, "Not found.");
    const ext = extname(file);
    res.statusCode = 200;
    res.setHeader("Content-Type", TYPES[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", ext === ".html" || rel === "/sw.js" || ext === ".webmanifest" ? "no-cache" : "public, max-age=300");
    res.end(await readFile(file));
  }

  /** WebSocket upgrades: only the client edition's speech socket. */
  function upgrade(req, socket, head) {
    const url = new URL(req.url, config.baseUrl);
    if (!client || url.pathname !== "/ws/stt") { socket.destroy(); return; }
    const ticket = client.useTicket(url.searchParams.get("t") || "");
    if (!ticket) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    const conn = acceptWebSocket(req, socket, head);
    if (!conn) return;
    attachSpeechSocket(conn, { url: config.client.speechUrl, model: config.client.speechModel, language: config.client.speechLanguage, dictionary: client.dictionary, fetchImpl });
    log(JSON.stringify({ t: new Date().toISOString(), m: "WS", p: "/ws/stt", s: 101, u: ticket.userId.slice(0, 8) }));
  }

  const handler = async function handler(req, res) {
    const started = Date.now();
    const url = new URL(req.url, config.baseUrl);
    baseHeaders(res);
    let uidForLog = "";
    try {
      const route = routes[`${req.method} ${url.pathname}`];
      if (route) await route(req, res, url);
      else if (req.method === "GET" || req.method === "HEAD") await serveStatic(req, res, url.pathname);
      else throw new HttpError(404, "Not found.");
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) log(JSON.stringify({ level: "error", path: url.pathname, error: String(err && err.message || err).slice(0, 200) }));
      if (!res.headersSent) send(res, status, { error: err instanceof HttpError ? err.message : "Something went wrong on our side. Try again.", ...(err.extra || {}) });
      else res.end();
    } finally {
      // Access log: method, path without query string, status, time. Never bodies, never tokens.
      const u = currentUser(req); uidForLog = u ? u.id.slice(0, 8) : "";
      log(JSON.stringify({ t: new Date().toISOString(), m: req.method, p: url.pathname, s: res.statusCode, ms: Date.now() - started, u: uidForLog }));
    }
  };
  handler.upgrade = upgrade;
  handler.client = client;
  return handler;
}
