// All settings come from environment variables. See .env.example and README.md.
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { aiConfigFromEnv } from "./llm.js";

// Minimal .env loader so local runs need no extra packages.
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const env = process.env;
const port = Number(env.PORT || 8787);
const dev = env.SAYWELL_DEV === "1" || env.NODE_ENV === "development";

if (!dev && !env.SESSION_SECRET) {
  console.error("SESSION_SECRET is required in production. Generate one with: openssl rand -hex 32");
  process.exit(1);
}

export const config = {
  appName: env.APP_NAME || "Saywell",
  port,
  dev,
  baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, ""),
  sessionSecret: env.SESSION_SECRET || randomBytes(32).toString("hex"),
  dbPath: env.DB_PATH || "./data/saywell.db",
  // Comma-separated emails that can open /admin.html (anonymous usage and card feedback only)
  adminEmails: (env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),

  mail: {
    resendKey: env.RESEND_API_KEY || "",
    from: env.MAIL_FROM || "Saywell <login@gosaywell.com>"
  },

  assembly: {
    key: env.ASSEMBLYAI_API_KEY || "",
    zone: env.ASSEMBLYAI_ZONE || "eu",              // eu | us | global
    model: env.ASSEMBLYAI_MODEL || "universal-streaming-english",
    // Speaker labels cost extra ($0.12/hour) and the adviser doesn't need them, so they're off unless asked for.
    speakerLabels: env.ASSEMBLYAI_SPEAKER_LABELS === "1"
  },

  // AI for live cards and debriefs. See server/llm.js and README "Choosing the AI".
  ai: aiConfigFromEnv(env),
  // Admin-only model head-to-head (server/eval-cases.js). Off unless a token is set.
  evalToken: env.EVAL_TOKEN || "",
  // Optional, for the admin cost estimate: "model=input/output" in USD per million tokens, comma separated.
  aiPrices: Object.fromEntries(String(env.AI_PRICES || "").split(",").map((x) => x.trim().match(/^(.+?)=([\d.]+)\/([\d.]+)$/)).filter(Boolean).map((m) => [m[1].trim(), { input: +m[2], output: +m[3] }])),

  paddle: {
    env: env.PADDLE_ENV === "production" ? "production" : "sandbox",
    apiKey: env.PADDLE_API_KEY || "",
    clientToken: env.PADDLE_CLIENT_TOKEN || "",
    webhookSecret: env.PADDLE_WEBHOOK_SECRET || "",
    pricePro: env.PADDLE_PRICE_PRO || "",
    priceProYearly: env.PADDLE_PRICE_PRO_YEARLY || "",
    priceTeam: env.PADDLE_PRICE_TEAM || ""
  },

  // "public" (the subscription web app) or "client" (installed next to a client's Open WebUI)
  edition: env.EDITION === "client" ? "client" : "public",

  // Client edition settings. See docs/CLIENT-EDITION.md.
  client: {
    owuiUrl: (env.OWUI_URL || "").replace(/\/$/, ""),
    owuiServiceKey: env.OWUI_SERVICE_API_KEY || "",
    meetingsKbId: env.OWUI_MEETINGS_KB_ID || "",
    knowledgeIds: (env.OWUI_KNOWLEDGE_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
    managementGroup: env.MANAGEMENT_GROUP || "Management",
    managementEmails: (env.MANAGEMENT_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
    retentionDays: Number(env.RETENTION_DAYS || 365),
    speechUrl: env.SPEECH_SERVER_URL || "http://127.0.0.1:8178/v1/audio/transcriptions",
    speechModel: env.SPEECH_SERVER_MODEL || "parakeet-tdt-0.6b-v3",
    speechLanguage: env.SPEECH_LANGUAGE || "",
    dictionaryFile: env.SPEECH_DICTIONARY_FILE || ""
  },

  // Fair-use limits, per calendar month.
  plans: {
    free: { liveSessions: Number(env.FREE_LIVE_SESSIONS || 2), liveSessionMinutes: Number(env.FREE_LIVE_MINUTES || 20), dictateMinutes: 60, aiBudgetUsd: Number(env.FREE_AI_BUDGET_USD || 0.75),
      // Free allowances. Dating is the free hook, so it's generous and runs on the fast model.
      allowances: { dating: { limit: Number(env.FREE_DATING_PER_DAY || 5), per: "day" }, tricky: { limit: Number(env.FREE_TRICKY_PER_MONTH || 3), per: "month" }, prep: { limit: Number(env.FREE_PREP_PER_MONTH || 1), per: "month" } } },
    pro:  { liveMinutes: Number(env.PRO_LIVE_MINUTES || 1200), dictateMinutes: Number(env.PRO_DICTATE_MINUTES || 1200), aiBudgetUsd: Number(env.PRO_AI_BUDGET_USD || 5) }
  },
  // Fair use. A Pro month nets about £9 after VAT and Paddle's fee, so each person's AI and cloud speech
  // cost is capped well inside that. Free users together are capped too, as a backstop against abuse.
  fairUse: {
    warnAt: 0.8,
    freeMonthlyCapUsd: Number(env.FREE_MONTHLY_CAP_USD || 25),
    speechUsdPerHour: Number(env.SPEECH_USD_PER_HOUR || 0.15),
    speakerLabelsUsdPerHour: Number(env.SPEAKER_LABELS_USD_PER_HOUR || 0.12)
  }
};

