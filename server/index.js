import { createServer } from "node:http";
import { config } from "./config.js";
import { openDb } from "./db.js";
import { createApp } from "./app.js";
import { notReady } from "./llm.js";

const db = openDb(config.dbPath);
const handler = createApp({ config, db });

// Housekeeping: drop used sign-in tokens and old session counters.
setInterval(() => { db.pruneLoginTokens(); db.pruneSessions(); }, 60 * 60 * 1000).unref();

const server = createServer(handler);
server.on("upgrade", handler.upgrade);
if (handler.client) {
  // Client edition: delete meetings past their retention date, hourly.
  const sweep = () => handler.client.runRetention().then((n) => n && console.log(`Retention: deleted ${n} expired meeting(s)`)).catch((e) => console.log("Retention failed:", e.message));
  setTimeout(sweep, 10000).unref();
  setInterval(sweep, 60 * 60 * 1000).unref();
}
server.listen(config.port, () => {
  console.log(`${config.appName} (${config.edition} edition) listening on ${config.baseUrl} (${config.dev ? "dev" : "production"}${config.edition === "public" ? `, payments: ${config.paddle.env}` : ""})`);
  const missing = config.edition === "client" ? [
    !config.client.owuiUrl && "OWUI_URL",
    !config.client.owuiServiceKey && "OWUI_SERVICE_API_KEY",
    !config.client.meetingsKbId && "OWUI_MEETINGS_KB_ID"
  ].filter(Boolean) : [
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
