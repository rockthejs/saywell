// HTTP routes. Dependency-free: Node's http module, node:sqlite and fetch.
import { readFile, stat } from "node:fs/promises";
import { join, normalize, extname, resolve } from "node:path";
import { signSession, verifySession, sessionCookie, clearCookie, newLoginToken, hashToken, validEmail, sendLoginEmail } from "./auth.js";
import { verifyPaddleSignature, applySubscriptionEvent, planFor, remaining, portalUrl, paddleApiBase } from "./billing.js";
import { sttSocketUrl } from "./providers.js";
import { complete, stream, notReady, parseJsonReply } from "./llm.js";
import { ADVISOR_SYSTEM, advisorUser, DEBRIEF_SYSTEM, debriefUser } from "./prompts.js";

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
  const secure = config.baseUrl.startsWith("https://");
  const origin = () => new URL(config.baseUrl).origin;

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
    const live = remaining(db, user, "live", config.plans);
    const dictate = remaining(db, user, "dictate", config.plans);
    return {
      email: user.email,
      plan: planFor(user),
      status: user.subscription_status || null,
      periodEnd: user.period_end || null,
      canManageBilling: !!user.paddle_customer_id,
      usage: {
        live: live.plan === "free"
          ? { kind: "sessions", used: live.used, limit: live.limit, sessionMinutes: config.plans.free.liveSessionMinutes }
          : { kind: "minutes", used: Math.round(live.used / 60), limit: Math.round(live.limit / 60) },
        dictate: { kind: "minutes", used: Math.round(dictate.used / 60), limit: Math.round(dictate.limit / 60) }
      },
      speech: { cloud: !!config.assembly.key },
      paddle: { env: config.paddle.env, clientToken: config.paddle.clientToken, pricePro: config.paddle.pricePro, priceTeam: config.paddle.priceTeam },
      appName: config.appName,
      isAdmin: (config.adminEmails || []).includes(user.email),
      userId: user.id
    };
  }

  const routes = {
    "GET /healthz": async (req, res) => send(res, 200, { ok: true }),

    "POST /api/auth/start": async (req, res) => {
      checkOrigin(req);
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
      const r = remaining(db, user, kind, config.plans);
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
      const r = remaining(db, user, s.kind, config.plans, s.seconds + elapsed);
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
      if (!config.assembly.key) throw new HttpError(503, "Speech service isn't configured on this server.");
      const r = remaining(db, user, s.kind, config.plans, s.seconds);
      if (r.left <= 0) throw new HttpError(402, "You've reached your limit.");
      const url = await sttSocketUrl({ assembly: config.assembly, maxSessionSeconds: r.left, speakerLabels: config.assembly.speakerLabels && (stream === "them" || stream === "room"), fetchImpl });
      send(res, 200, { url });
    },

    "POST /api/advise": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, 96 * 1024);
      activeSession(user, body.sessionId, "live");
      if (!allow(`advise:${user.id}`, 1, 6000)) return send(res, 200, { card: null, skipped: "rate" });
      if (notReady(config.ai, "live")) throw new HttpError(503, "AI isn't configured on this server.");
      const text = await complete({ ai: config.ai, job: "live", system: ADVISOR_SYSTEM, user: advisorUser(body), maxTokens: 300, fetchImpl });
      send(res, 200, { card: parseJsonReply(text) });
    },

    "POST /api/debrief": async (req, res) => {
      checkOrigin(req);
      const user = requireUser(req);
      const body = await readJson(req, 400 * 1024);
      if (!allow(`debrief:${user.id}`, 6, 60 * 60000)) throw new HttpError(429, "Too many debriefs this hour. Try again later.");
      if (notReady(config.ai, "debrief")) throw new HttpError(503, "AI isn't configured on this server.");
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Accel-Buffering", "no");
      try {
        await stream({ ai: config.ai, job: "debrief", system: DEBRIEF_SYSTEM, user: debriefUser(body), maxTokens: 900, fetchImpl, onText: (t) => res.write(t) });
      } catch { res.write("\n\n[The debrief stopped early. Try again.]"); }
      res.end();
    },

    "POST /api/feedback": async (req, res) => {
      checkOrigin(req);
      requireUser(req);
      const { type, origin: o, value } = await readJson(req, 512);
      if (["ask", "add", "answer", "clarify", "pace", "close"].includes(type) && ["rule", "ai"].includes(o) && ["up", "down"].includes(value)) db.addFeedback(type, o, value);
      send(res, 200, { ok: true });
    },

    "GET /api/admin/stats": async (req, res) => {
      const user = requireUser(req);
      if (!(config.adminEmails || []).includes(user.email)) throw new HttpError(403, "Admins only.");
      send(res, 200, { ...db.stats(), feedback: db.feedbackSummary(), ai: { live: config.ai.live, debrief: config.ai.debrief } });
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
    let rel = pathname === "/" ? "/index.html" : pathname === "/app" ? "/app.html" : pathname;
    const file = normalize(join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC)) throw new HttpError(404, "Not found.");
    let st;
    try { st = await stat(file); } catch { throw new HttpError(404, "Not found."); }
    if (!st.isFile()) throw new HttpError(404, "Not found.");
    const ext = extname(file);
    res.statusCode = 200;
    res.setHeader("Content-Type", TYPES[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", ext === ".html" ? "no-cache" : "public, max-age=300");
    res.end(await readFile(file));
  }

  return async function handler(req, res) {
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
}
