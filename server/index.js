import { createServer } from "node:http";
import { config } from "./config.js";
import { openDb } from "./db.js";
import { createApp } from "./app.js";
import { notReady } from "./llm.js";

const db = openDb(config.dbPath);
const handler = createApp({ config, db });

// Housekeeping: drop used sign-in tokens and old session counters.
setInterval(() => { db.pruneLoginTokens(); db.pruneSessions(); }, 60 * 60 * 1000).unref();

createServer(handler).listen(config.port, () => {
  console.log(`${config.appName} listening on ${config.baseUrl} (${config.dev ? "dev" : "production"}, payments: ${config.paddle.env})`);
  const missing = [
    !config.assembly.key && "ASSEMBLYAI_API_KEY",
    
    !config.mail.resendKey && "RESEND_API_KEY",
    !config.paddle.clientToken && "PADDLE_CLIENT_TOKEN"
  ].filter(Boolean);
  if (missing.length) console.log(`Not configured yet: ${missing.join(", ")}`);
  for (const job of ["live", "debrief"]) {
    const why = notReady(config.ai, job);
    console.log(`AI for ${job}: ${config.ai[job].provider} / ${config.ai[job].model || "(no model)"}${why ? ` — not ready: ${why}` : ""}`);
  }
});
