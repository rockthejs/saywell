// Outbound calls to AssemblyAI (cloud speech). AI calls live in llm.js.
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
