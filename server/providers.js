// Outbound calls: AssemblyAI (speech) and Anthropic (cards and debriefs).
// Request and response bodies pass through memory only. Nothing here logs or stores content.

const hosts = (zone) => zone === "global"
  ? { token: "https://token.assemblyai.com/v1/token", ws: "wss://streaming.assemblyai.com/v3/ws" }
  : { token: `https://token.${zone}.assemblyai.com/v1/token`, ws: `wss://streaming.${zone}.assemblyai.com/v3/ws` };

/**
 * Mint a short-lived AssemblyAI token and return the full WebSocket URL for the browser.
 * The browser connects straight to AssemblyAI, so audio never passes through our server.
 */
export async function sttSocketUrl({ assembly, maxSessionSeconds, speakerLabels = false, fetchImpl = fetch }) {
  const h = hosts(assembly.zone);
  const res = await fetchImpl(h.token, {
    method: "POST",
    headers: { Authorization: assembly.key, "Content-Type": "application/json" },
    body: JSON.stringify({
      product: "streaming",
      expires_in_seconds: 60,
      max_session_duration_seconds: Math.max(60, Math.min(Math.floor(maxSessionSeconds), 3 * 3600)),
      access: { tts: { enabled: false }, llm_gateway: { enabled: false } }
    })
  });
  if (!res.ok) throw new Error(`assemblyai token ${res.status}`);
  const { token } = await res.json();
  if (!token) throw new Error("assemblyai token missing");
  const params = new URLSearchParams({
    sample_rate: "16000",
    encoding: "pcm_s16le",
    speech_model: assembly.model,
    format_turns: "true",
    token
  });
  if (speakerLabels) params.set("speaker_labels", "true");
  return `${h.ws}?${params}`;
}

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const headers = (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" });

export async function claudeText({ anthropic, model, system, user, maxTokens = 400, fetchImpl = fetch, signal }) {
  const res = await fetchImpl(ANTHROPIC_URL, {
    method: "POST",
    headers: headers(anthropic.key),
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
    signal
  });
  if (!res.ok) { const e = new Error(`anthropic ${res.status}`); e.status = res.status; throw e; }
  const json = await res.json();
  return (json.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
}

/** Stream text deltas from Claude, calling onText(delta) for each piece. */
export async function claudeStream({ anthropic, model, system, user, maxTokens = 900, onText, fetchImpl = fetch, signal }) {
  const res = await fetchImpl(ANTHROPIC_URL, {
    method: "POST",
    headers: headers(anthropic.key),
    body: JSON.stringify({ model, max_tokens: maxTokens, system, stream: true, messages: [{ role: "user", content: user }] }),
    signal
  });
  if (!res.ok || !res.body) { const e = new Error(`anthropic ${res.status}`); e.status = res.status; throw e; }
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const evt = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = evt.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      try {
        const data = JSON.parse(line.slice(5).trim());
        if (data.type === "content_block_delta" && data.delta && data.delta.type === "text_delta") onText(data.delta.text);
      } catch { /* ignore keep-alives */ }
    }
  }
}

/** Pull the first JSON object out of a model reply. */
export function parseJsonReply(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
