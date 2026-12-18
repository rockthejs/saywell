// One interface over the AI providers Saywell can use.
//
//   anthropic   Anthropic's own API (needs a zero-retention agreement with Anthropic for the no-storage promise)
//   openrouter  OpenRouter, always with zero data retention enforced on every request
//   ollama      a local Ollama server (client installs: nothing leaves the building)
//   openai      any other OpenAI-compatible server (vLLM, LM Studio, a hosted endpoint)
//
// Each job ("live" cards, "debrief") picks its own provider and model, so you can run fast, cheap cards
// and a stronger debrief, or test two models against each other.

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

export const DEFAULT_MODELS = {
  anthropic:  { live: "claude-haiku-5-5",            debrief: "claude-sonnet-5-5" },
  openrouter: { live: "anthropic/claude-haiku-5.5",  debrief: "anthropic/claude-sonnet-5.5" },
  ollama:     { live: "gemma4:26b",                  debrief: "gemma4:31b" },
  openai:     { live: "",                            debrief: "" }
};

/** Build the AI section of the config from environment variables. */
export function aiConfigFromEnv(env) {
  const providers = {
    anthropic: { key: env.ANTHROPIC_API_KEY || "" },
    openrouter: {
      key: env.OPENROUTER_API_KEY || "",
      baseUrl: (env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, ""),
      // e.g. "google-vertex/europe,amazon-bedrock/eu-west-1" to prefer EU-hosted zero-retention endpoints
      order: (env.OPENROUTER_PROVIDER_ORDER || "").split(",").map((s) => s.trim()).filter(Boolean),
      referer: env.BASE_URL || "",
      title: env.APP_NAME || "Saywell"
    },
    ollama: { baseUrl: (env.OLLAMA_BASE_URL || "http://localhost:11434/v1").replace(/\/$/, ""), key: env.OLLAMA_API_KEY || "" },
    openai: { baseUrl: (env.OPENAI_COMPAT_BASE_URL || "").replace(/\/$/, ""), key: env.OPENAI_COMPAT_API_KEY || "" }
  };
  // Sensible default: OpenRouter if it has a key, otherwise Anthropic.
  const fallback = providers.openrouter.key ? "openrouter" : "anthropic";
  const pick = (job) => {
    const provider = (env[`${job.toUpperCase()}_PROVIDER`] || fallback).toLowerCase();
    const legacy = provider === "anthropic" && (job === "live" ? env.ANTHROPIC_LIVE_MODEL : env.ANTHROPIC_DEBRIEF_MODEL);
    const model = env[`${job.toUpperCase()}_MODEL`] || legacy || (DEFAULT_MODELS[provider] || {})[job] || "";
    return { provider, model };
  };
  const live = pick("live");
  // Free Dating replies can use their own model (DATING_MODEL); by default the same fast model as live help.
  const dating = env.DATING_MODEL ? { provider: (env.DATING_PROVIDER || live.provider).toLowerCase(), model: env.DATING_MODEL } : live;
  return { live, debrief: pick("debrief"), dating, providers };
}

/** Is this job ready to run? Returns null if yes, or a reason. */
export function notReady(ai, job) {
  const { provider, model } = ai[job];
  const p = ai.providers[provider];
  if (!p) return `Unknown AI provider "${provider}".`;
  if (!model) return `No model set for ${job}.`;
  if ((provider === "anthropic" || provider === "openrouter") && !p.key) return `${provider} API key missing.`;
  if (provider === "openai" && !p.baseUrl) return "OPENAI_COMPAT_BASE_URL missing.";
  return null;
}

// Models OpenRouter says can't have reasoning switched off (learned from their first 400 and remembered).
const mustReason = new Set();
const REASONING_ROOM = 2500;
async function noteMandatoryReasoning(res, provider, model) {
  if (provider !== "openrouter" || res.status !== 400 || mustReason.has(model)) return false;
  const text = await res.text().catch(() => "");
  if (!/reasoning is mandatory/i.test(text)) return false;
  mustReason.add(model);
  return true;
}

// Prompt caching: Claude re-reads a cached prefix (the system prompt, and the brief during a meeting)
// at a fraction of the price and faster. Other providers (OpenAI) cache long prefixes automatically.
const CACHE = { type: "ephemeral" };
export const isClaude = (provider, model) => provider === "anthropic" || (provider === "openrouter" && /claude|^anthropic\//i.test(String(model)));
function withStable(provider, model, stable, user) {
  if (!stable) return user;
  const rest = typeof user === "string" ? [{ type: "text", text: user }] : user;
  if (isClaude(provider, model)) return [{ type: "text", text: stable, cache_control: CACHE }, ...rest];
  return typeof user === "string" ? `${stable}\n${user}` : [{ type: "text", text: stable }, ...rest];
}
const systemFor = (provider, model, system) => (isClaude(provider, model) ? [{ type: "text", text: system, cache_control: CACHE }] : system);

// `user` is a string, or an array of OpenAI-style content parts (text and PDF files).
function openaiRequest(ai, provider, model, system, user, maxTokens, stream, plugins) {
  const p = ai.providers[provider];
  const headers = { "Content-Type": "application/json" };
  if (p.key) headers.Authorization = `Bearer ${p.key}`;
  const body = {
    model,
    max_tokens: maxTokens,
    stream,
    messages: [{ role: "system", content: systemFor(provider, model, system) }, { role: "user", content: user }]
  };
  if (plugins && plugins.length) body.plugins = plugins;
  if (provider === "openrouter") {
    if (p.referer) headers["HTTP-Referer"] = p.referer;
    if (p.title) headers["X-Title"] = p.title;
    // Zero data retention is not optional: only route to endpoints that keep nothing.
    body.provider = { zdr: true, data_collection: "deny", ...(p.order.length ? { order: p.order } : {}) };
    // Hidden "thinking" counts against max_tokens, so a model that thinks can run out before it writes a word.
    // Turn it off where we can; where a model insists on it, give it room to think and still answer.
    if (mustReason.has(model)) body.max_tokens = maxTokens + REASONING_ROOM;
    else body.reasoning = { enabled: false };
  }
  if (provider === "ollama") body.options = { temperature: 0.2 };
  if (stream) body.stream_options = { include_usage: true };
  return { url: `${p.baseUrl}/chat/completions`, init: { method: "POST", headers, body: JSON.stringify(body) } };
}

function anthropicContent(user) {
  if (!Array.isArray(user)) return user;
  return user.map((p) => {
    if (p.type === "file") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: String(p.file.file_data).replace(/^data:[^,]*,/, "") } };
    if (p.type === "image_url") {
      const m = String(p.image_url.url).match(/^data:([^;]+);base64,(.*)$/);
      return { type: "image", source: { type: "base64", media_type: m ? m[1] : "image/jpeg", data: m ? m[2] : "" } };
    }
    return { type: "text", text: p.text, ...(p.cache_control ? { cache_control: p.cache_control } : {}) };
  });
}
function anthropicRequest(ai, model, system, user, maxTokens, stream) {
  return {
    url: ANTHROPIC_URL,
    init: {
      method: "POST",
      headers: { "x-api-key": ai.providers.anthropic.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: maxTokens, system: systemFor("anthropic", model, system), stream, messages: [{ role: "user", content: anthropicContent(user) }] })
    }
  };
}

function fail(res, provider) {
  const e = new Error(`${provider} ${res.status}`);
  e.status = res.status;
  return e;
}

/** Ask for a complete reply. */
// onUsage({ model, input, output, cost }) receives token counts only (cost in USD when the provider reports it).
const usageOf = (u = {}) => ({ input: u.input_tokens ?? u.prompt_tokens ?? 0, output: u.output_tokens ?? u.completion_tokens ?? 0, cost: typeof u.cost === "number" ? u.cost : null });

export async function complete({ ai, job, system, user, stable, maxTokens = 400, fetchImpl = fetch, signal, onUsage, plugins }) {
  const { provider, model } = ai[job];
  user = withStable(provider, model, stable, user);
  const build = () => provider === "anthropic" ? anthropicRequest(ai, model, system, user, maxTokens, false) : openaiRequest(ai, provider, model, system, user, maxTokens, false, plugins);
  let req = build();
  let res = await fetchImpl(req.url, { ...req.init, signal });
  if (!res.ok && await noteMandatoryReasoning(res, provider, model)) { req = build(); res = await fetchImpl(req.url, { ...req.init, signal }); }
  if (!res.ok) throw fail(res, provider);
  const json = await res.json();
  if (onUsage && json.usage) { try { onUsage({ model, ...usageOf(json.usage) }); } catch { /* accounting never breaks a reply */ } }
  if (provider === "anthropic") return (json.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const msg = json.choices && json.choices[0] && json.choices[0].message;
  return (msg && (typeof msg.content === "string" ? msg.content : "")) || "";
}

/** Stream a reply, calling onText(delta) as text arrives. */
export async function stream({ ai, job, system, user, maxTokens = 900, onText, fetchImpl = fetch, signal, onUsage }) {
  const { provider, model } = ai[job];
  const build = () => provider === "anthropic" ? anthropicRequest(ai, model, system, user, maxTokens, true) : openaiRequest(ai, provider, model, system, user, maxTokens, true);
  let req = build();
  let res = await fetchImpl(req.url, { ...req.init, signal });
  if (!res.ok && await noteMandatoryReasoning(res, provider, model)) { req = build(); res = await fetchImpl(req.url, { ...req.init, signal }); }
  if (!res.ok || !res.body) throw fail(res, provider);
  const decoder = new TextDecoder();
  let buf = "", inThink = false;
  const used = { input: 0, output: 0, cost: null };
  const emit = (t) => {
    // Hide <think>…</think> reasoning that some local models print before the answer.
    let out = "";
    for (const part of t.split(/(<\/?think>)/)) {
      if (part === "<think>") inThink = true;
      else if (part === "</think>") inThink = false;
      else if (!inThink) out += part;
    }
    if (out) onText(out);
  };
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const evt = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
      for (const line of evt.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const data = JSON.parse(payload);
          if (provider === "anthropic") {
            if (data.type === "content_block_delta" && data.delta && data.delta.type === "text_delta") emit(data.delta.text);
            if (data.type === "message_start" && data.message && data.message.usage) used.input = data.message.usage.input_tokens || 0;
            if (data.type === "message_delta" && data.usage) used.output = data.usage.output_tokens || used.output;
          } else {
            if (data.usage) Object.assign(used, usageOf(data.usage));
            const d = data.choices && data.choices[0] && data.choices[0].delta;
            if (d && typeof d.content === "string" && d.content) emit(d.content);
          }
        } catch { /* keep-alive or comment line */ }
      }
    }
  }
  if (onUsage && (used.input || used.output)) { try { onUsage({ model, ...used }); } catch { /* accounting never breaks a reply */ } }
}

/** Pull the first JSON object out of a model reply, ignoring any <think> block or code fences. */
export function parseJsonReply(text) {
  const clean = String(text).replace(/<think>[\s\S]*?<\/think>/g, "");
  const m = clean.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { /* try a repair */ }
  try { return JSON.parse(repairQuotes(m[0])); } catch { return null; }
}

/**
 * Models sometimes put spoken words in plain double quotes inside a JSON string without escaping them,
 * e.g. {"text":"Say: "£18k fixed."","why":"..."}. Treat a quote as the end of a string only when what
 * follows looks like JSON structure; otherwise escape it.
 */
export function repairQuotes(src) {
  let out = "", inStr = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr && ch === "\\") { out += ch + (src[i + 1] || ""); i++; continue; }
    if (ch === '"') {
      if (!inStr) { inStr = true; out += ch; continue; }
      const rest = src.slice(i + 1).match(/^\s*(.)/);
      const next = rest ? rest[1] : "";
      if (next === "" || next === "," || next === "}" || next === "]" || next === ":") {
        // A closing quote followed by a comma must be followed by another key or value.
        if (next === ",") {
          const after = src.slice(i + 1).match(/^\s*,\s*(.)/);
          const tail = src.slice(i + 1).replace(/^\s*,\s*/, "");
          if (!/^(["{\[\d-]|true\b|false\b|null\b)/.test(tail)) { out += '\\"'; continue; }
        }
        inStr = false; out += ch; continue;
      }
      out += '\\"'; continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Look something up on the web through OpenRouter's search plugin. Only the query is sent, never meeting text.
 * Returns { text, sources: [{ url, title }] }, or null when the live provider isn't OpenRouter.
 */
export async function webLookup({ ai, query, question, fetchImpl = fetch, onUsage, maxResults = 3, maxTokens = 350 }) {
  if (ai.live.provider !== "openrouter") return null;
  const p = ai.providers.openrouter;
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` };
  if (p.referer) headers["HTTP-Referer"] = p.referer;
  if (p.title) headers["X-Title"] = p.title;
  const body = {
    model: ai.live.model,
    max_tokens: maxTokens,
    messages: [
      { role: "system", content: "Answer from the web results in 3 short factual sentences, plain British English, no em dashes. If the results don't cover it, say so." },
      { role: "user", content: question ? String(question).slice(0, 300) : `What is "${String(query).slice(0, 120)}"?` }
    ],
    plugins: [{ id: "web", engine: "exa", max_results: maxResults }],
    provider: { zdr: true, data_collection: "deny", ...(p.order.length ? { order: p.order } : {}) }
  };
  if (mustReason.has(body.model)) body.max_tokens += REASONING_ROOM; else body.reasoning = { enabled: false };
  const res = await fetchImpl(`${p.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) throw fail(res, "openrouter");
  const json = await res.json();
  if (onUsage && json.usage) { try { onUsage({ model: ai.live.model, ...usageOf(json.usage) }); } catch { /* never block */ } }
  const msg = (json.choices && json.choices[0] && json.choices[0].message) || {};
  const seen = new Set();
  const sources = (msg.annotations || []).map((a) => a.url_citation || a).filter((c) => c && c.url && !seen.has(c.url) && seen.add(c.url))
    .slice(0, maxResults).map((c) => ({ url: c.url, title: String(c.title || c.url).slice(0, 120) }));
  return { text: String(msg.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim(), sources };
}
