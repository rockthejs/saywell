// Storage for accounts, billing state and usage counters only.
// Nothing from a meeting (audio, transcript, notes, cards) is ever written here.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export function openDb(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      created_at INTEGER NOT NULL,
      paddle_customer_id TEXT,
      subscription_id TEXT,
      subscription_status TEXT,
      plan TEXT NOT NULL DEFAULT 'free',
      period_end INTEGER
    );
    CREATE INDEX IF NOT EXISTS users_paddle ON users(paddle_customer_id);
    CREATE TABLE IF NOT EXISTS login_tokens (
      hash TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS usage (
      user_id TEXT NOT NULL,
      month TEXT NOT NULL,
      kind TEXT NOT NULL,
      seconds INTEGER NOT NULL DEFAULT 0,
      sessions INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, month, kind)
    );
    CREATE TABLE IF NOT EXISTS live_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      last_beat INTEGER NOT NULL,
      seconds INTEGER NOT NULL DEFAULT 0,
      ended INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS card_feedback (
      month TEXT NOT NULL,
      card_type TEXT NOT NULL,
      origin TEXT NOT NULL,
      useful INTEGER NOT NULL DEFAULT 0,
      noise INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (month, card_type, origin)
    );
    CREATE TABLE IF NOT EXISTS user_cost (
      user_id TEXT NOT NULL,
      month TEXT NOT NULL,
      cost REAL NOT NULL DEFAULT 0,
      calls INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, month)
    );
    CREATE TABLE IF NOT EXISTS feature_use (
      user_id TEXT NOT NULL,
      feature TEXT NOT NULL,
      period TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, feature, period)
    );
    CREATE TABLE IF NOT EXISTS plan_cost (
      month TEXT NOT NULL,
      plan TEXT NOT NULL,
      cost REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (month, plan)
    );
    CREATE TABLE IF NOT EXISTS ai_usage (
      month TEXT NOT NULL,
      job TEXT NOT NULL,
      model TEXT NOT NULL,
      calls INTEGER NOT NULL DEFAULT 0,
      input INTEGER NOT NULL DEFAULT 0,
      output INTEGER NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (month, job, model)
    );
    CREATE TABLE IF NOT EXISTS webhook_events (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);

    -- Client edition only: an index of meetings saved into Open WebUI, and who opened them.
    -- The meeting content itself lives in Open WebUI, not here.
    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      owui_file_id TEXT,
      runner_id TEXT NOT NULL,
      runner_email TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      keep INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      user_email TEXT NOT NULL,
      action TEXT NOT NULL,
      meeting_id TEXT,
      detail TEXT
    );
  `);
  // Columns added after the first release (client edition sign-in through Open WebUI).
  for (const col of ["owui_id TEXT", "owui_token TEXT", "is_manager INTEGER NOT NULL DEFAULT 0", "display_name TEXT"]) {
    try { db.exec(`ALTER TABLE users ADD COLUMN ${col}`); } catch { /* already there */ }
  }

  const month = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 7);
  const q = (sql) => db.prepare(sql);

  return {
    raw: db,
    month,

    userByEmail: (email) => q("SELECT * FROM users WHERE email = ?").get(email),
    userById: (id) => q("SELECT * FROM users WHERE id = ?").get(id),
    userByPaddleCustomer: (cid) => q("SELECT * FROM users WHERE paddle_customer_id = ?").get(cid),
    createUser(email) {
      const id = randomUUID();
      q("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)").run(id, email, Date.now());
      return this.userById(id);
    },
    updateSubscription(id, { customerId, subscriptionId, status, plan, periodEnd }) {
      q(`UPDATE users SET paddle_customer_id = COALESCE(?, paddle_customer_id), subscription_id = ?, subscription_status = ?,
         plan = ?, period_end = ? WHERE id = ?`).run(customerId ?? null, subscriptionId ?? null, status ?? null, plan, periodEnd ?? null, id);
    },
    deleteUser(id) {
      q("DELETE FROM usage WHERE user_id = ?").run(id);
      q("DELETE FROM live_sessions WHERE user_id = ?").run(id);
      q("DELETE FROM users WHERE id = ?").run(id);
    },

    saveLoginToken: (hash, email, expiresAt) => q("INSERT INTO login_tokens (hash, email, expires_at) VALUES (?, ?, ?)").run(hash, email, expiresAt),
    useLoginToken(hash) {
      const row = q("SELECT * FROM login_tokens WHERE hash = ?").get(hash);
      if (!row || row.used || row.expires_at < Date.now()) return null;
      q("UPDATE login_tokens SET used = 1 WHERE hash = ?").run(hash);
      return row.email;
    },
    pruneLoginTokens: () => q("DELETE FROM login_tokens WHERE expires_at < ?").run(Date.now() - 86400000),

    usage(userId, kind, m = month()) {
      return q("SELECT seconds, sessions FROM usage WHERE user_id = ? AND month = ? AND kind = ?").get(userId, m, kind) || { seconds: 0, sessions: 0 };
    },
    addUsage(userId, kind, seconds, sessions = 0, m = month()) {
      q(`INSERT INTO usage (user_id, month, kind, seconds, sessions) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, month, kind) DO UPDATE SET seconds = seconds + excluded.seconds, sessions = sessions + excluded.sessions`)
        .run(userId, m, kind, Math.round(seconds), sessions);
    },

    startSession(userId, kind) {
      const id = randomUUID(), now = Date.now();
      q("INSERT INTO live_sessions (id, user_id, kind, started_at, last_beat) VALUES (?, ?, ?, ?, ?)").run(id, userId, kind, now, now);
      return id;
    },
    session: (id) => q("SELECT * FROM live_sessions WHERE id = ?").get(id),
    beat(id, seconds) { q("UPDATE live_sessions SET seconds = seconds + ?, last_beat = ? WHERE id = ?").run(Math.round(seconds), Date.now(), id); },
    endSession(id) { q("UPDATE live_sessions SET ended = 1 WHERE id = ?").run(id); },
    pruneSessions: () => q("DELETE FROM live_sessions WHERE last_beat < ?").run(Date.now() - 7 * 86400000),

    addFeedback(type, origin, value) {
      const up = value === "up" ? 1 : 0, down = value === "down" ? 1 : 0;
      q(`INSERT INTO card_feedback (month, card_type, origin, useful, noise) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(month, card_type, origin) DO UPDATE SET useful = useful + excluded.useful, noise = noise + excluded.noise`)
        .run(month(), type, origin, up, down);
    },
    addAiUsage(job, { model, input = 0, output = 0, cost = null }) {
      q(`INSERT INTO ai_usage (month, job, model, calls, input, output, cost) VALUES (?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(month, job, model) DO UPDATE SET calls = calls + 1, input = input + excluded.input, output = output + excluded.output, cost = cost + excluded.cost`)
        .run(month(), job, String(model).slice(0, 120), Math.max(0, input | 0), Math.max(0, output | 0), typeof cost === "number" && cost > 0 ? cost : 0);
    },
    // Fair use: what each person has cost us this month (US dollars), and the total per plan.
    addUserCost(userId, plan, cost) {
      const c = typeof cost === "number" && cost > 0 ? cost : 0;
      q(`INSERT INTO user_cost (user_id, month, cost, calls) VALUES (?, ?, ?, 1)
         ON CONFLICT(user_id, month) DO UPDATE SET cost = cost + excluded.cost, calls = calls + 1`).run(String(userId), month(), c);
      q(`INSERT INTO plan_cost (month, plan, cost) VALUES (?, ?, ?)
         ON CONFLICT(month, plan) DO UPDATE SET cost = cost + excluded.cost`).run(month(), String(plan), c);
    },
    // Free allowances: how many times someone used a feature in a day or month. Counts only, no content.
    featureUsed: (userId, feature, period) => (q("SELECT count FROM feature_use WHERE user_id = ? AND feature = ? AND period = ?").get(String(userId), String(feature), String(period)) || { count: 0 }).count,
    addFeatureUse(userId, feature, period) {
      q(`INSERT INTO feature_use (user_id, feature, period, count) VALUES (?, ?, ?, 1)
         ON CONFLICT(user_id, feature, period) DO UPDATE SET count = count + 1`).run(String(userId), String(feature), String(period));
    },
    userCost: (userId, m = month()) => (q("SELECT cost FROM user_cost WHERE user_id = ? AND month = ?").get(String(userId), m) || { cost: 0 }).cost,
    planCost: (plan, m = month()) => (q("SELECT cost FROM plan_cost WHERE plan = ? AND month = ?").get(String(plan), m) || { cost: 0 }).cost,
    planCosts: (m = month()) => q("SELECT plan, cost FROM plan_cost WHERE month = ?").all(m),
    topUserCosts: (m = month(), n = 20) => q("SELECT u.email, c.cost, c.calls FROM user_cost c LEFT JOIN users u ON u.id = c.user_id WHERE c.month = ? ORDER BY c.cost DESC LIMIT ?").all(m, n),
    aiUsage: (m = month()) => q("SELECT job, model, calls, input, output, cost FROM ai_usage WHERE month = ? ORDER BY job, model").all(m),
    feedbackSummary: () => q("SELECT * FROM card_feedback ORDER BY month DESC, card_type").all(),
    stats(m = month()) {
      return {
        month: m,
        usersByPlan: q(`SELECT CASE WHEN subscription_status IN ('active','trialing','past_due') THEN plan ELSE 'free' END AS plan, COUNT(*) AS n FROM users GROUP BY 1`).all(),
        usage: q("SELECT kind, SUM(seconds) AS seconds, SUM(sessions) AS sessions, COUNT(DISTINCT user_id) AS users FROM usage WHERE month = ? GROUP BY kind").all(m),
        heavyUsers: q("SELECT seconds FROM usage WHERE month = ? AND kind = 'live' ORDER BY seconds DESC LIMIT 5").all(m).map((r) => Math.round(r.seconds / 60))
      };
    },

    setOwuiLink(id, { owuiId, sealedToken, isManager, name }) {
      q("UPDATE users SET owui_id = ?, owui_token = ?, is_manager = ?, display_name = ? WHERE id = ?").run(owuiId ?? null, sealedToken ?? null, isManager ? 1 : 0, name ?? null, id);
    },

    addMeeting({ title, fileId, runner, retentionDays }) {
      const id = randomUUID(), now = Date.now();
      q("INSERT INTO meetings (id, title, owui_file_id, runner_id, runner_email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, title, fileId, runner.id, runner.email, now, now + retentionDays * 86400000);
      return id;
    },
    meetings: () => q("SELECT * FROM meetings WHERE deleted_at IS NULL ORDER BY created_at DESC").all(),
    meeting: (id) => q("SELECT * FROM meetings WHERE id = ? AND deleted_at IS NULL").get(id),
    setKeep: (id, keep) => q("UPDATE meetings SET keep = ? WHERE id = ?").run(keep ? 1 : 0, id),
    expiredMeetings: (now = Date.now()) => q("SELECT * FROM meetings WHERE deleted_at IS NULL AND keep = 0 AND expires_at < ?").all(now),
    markDeleted: (id) => q("UPDATE meetings SET deleted_at = ? WHERE id = ?").run(Date.now(), id),
    addAudit: (email, action, meetingId = null, detail = null) => q("INSERT INTO audit (at, user_email, action, meeting_id, detail) VALUES (?, ?, ?, ?, ?)").run(Date.now(), email, action, meetingId, detail),
    audit: (limit = 200) => q("SELECT a.*, m.title FROM audit a LEFT JOIN meetings m ON m.id = a.meeting_id ORDER BY a.id DESC LIMIT ?").all(limit),

    seenWebhook(id) {
      if (q("SELECT id FROM webhook_events WHERE id = ?").get(id)) return true;
      q("INSERT INTO webhook_events (id, received_at) VALUES (?, ?)").run(id, Date.now());
      return false;
    }
  };
}
