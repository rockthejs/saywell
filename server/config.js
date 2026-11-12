// All settings come from environment variables. See .env.example and README.md.
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";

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

  mail: {
    resendKey: env.RESEND_API_KEY || "",
    from: env.MAIL_FROM || "Saywell <login@example.com>"
  },

  assembly: {
    key: env.ASSEMBLYAI_API_KEY || "",
    zone: env.ASSEMBLYAI_ZONE || "eu",              // eu | us | global
    model: env.ASSEMBLYAI_MODEL || "universal-streaming-english"
  },

  anthropic: {
    key: env.ANTHROPIC_API_KEY || "",
    liveModel: env.ANTHROPIC_LIVE_MODEL || "claude-haiku-5-5",
    debriefModel: env.ANTHROPIC_DEBRIEF_MODEL || "claude-sonnet-5-5"
  },

  paddle: {
    env: env.PADDLE_ENV === "production" ? "production" : "sandbox",
    apiKey: env.PADDLE_API_KEY || "",
    clientToken: env.PADDLE_CLIENT_TOKEN || "",
    webhookSecret: env.PADDLE_WEBHOOK_SECRET || "",
    pricePro: env.PADDLE_PRICE_PRO || "",
    priceTeam: env.PADDLE_PRICE_TEAM || ""
  },

  // Fair-use limits, per calendar month.
  plans: {
    free: { liveSessions: 3, liveSessionMinutes: 45, dictateMinutes: 60 },
    pro:  { liveMinutes: Number(env.PRO_LIVE_MINUTES || 1800), dictateMinutes: Number(env.PRO_DICTATE_MINUTES || 1200) }
  }
};

