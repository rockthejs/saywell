import { test } from "node:test";
import assert from "node:assert/strict";
import { aiConfigFromEnv, complete, stream, notReady, parseJsonReply } from "../server/llm.js";

function capture(responder) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url: String(url), init, body: JSON.parse(init.body) }); return responder(String(url), JSON.parse(init.body)); };
  return { f, calls };
}
const sse = (lines) => new Response(new ReadableStream({ start(c) { const e = new TextEncoder(); for (const l of lines) c.enqueue(e.encode(l)); c.close(); } }), { status: 200 });

test("defaults: OpenRouter when it has a key, Haiku 5.5 for cards and Sonnet 5.5 for debriefs", () => {
  const ai = aiConfigFromEnv({ OPENROUTER_API_KEY: "or" });
  assert.deepEqual(ai.live, { provider: "openrouter", model: "anthropic/claude-haiku-5.5" });
  assert.deepEqual(ai.debrief, { provider: "openrouter", model: "anthropic/claude-sonnet-5.5" });
  assert.equal(notReady(ai, "live"), null);
  const bare = aiConfigFromEnv({});
  assert.equal(bare.live.provider, "anthropic");
  assert.ok(notReady(bare, "live"));
});

test("OpenRouter requests always force zero data retention", async () => {
  const ai = aiConfigFromEnv({ OPENROUTER_API_KEY: "or", OPENROUTER_PROVIDER_ORDER: "google-vertex/europe, amazon-bedrock/eu-west-1", APP_NAME: "Saywell" });
  const { f, calls } = capture(() => new Response(JSON.stringify({ choices: [{ message: { content: '{"show":false}' } }] }), { status: 200 }));
  const text = await complete({ ai, job: "live", system: "sys", user: "hi", fetchImpl: f });
  assert.equal(text, '{"show":false}');
  assert.equal(calls[0].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer or");
  assert.deepEqual(calls[0].body.provider, { zdr: true, data_collection: "deny", order: ["google-vertex/europe", "amazon-bedrock/eu-west-1"] });
  assert.equal(calls[0].body.messages[0].role, "system");
});

test("Ollama: local URL, no key, mixed providers per job", async () => {
  const ai = aiConfigFromEnv({ LIVE_PROVIDER: "ollama", LIVE_MODEL: "gemma4:26b", DEBRIEF_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://studio.local:11434/v1/" });
  assert.equal(ai.debrief.model, "gemma4:31b");
  const { f, calls } = capture(() => new Response(JSON.stringify({ choices: [{ message: { content: "<think>hmm</think>{\"show\":true,\"text\":\"Ask who signs off\"}" } }] }), { status: 200 }));
  const text = await complete({ ai, job: "live", system: "s", user: "u", fetchImpl: f });
  assert.equal(calls[0].url, "http://studio.local:11434/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[0].body.provider, undefined, "zero-retention routing is an OpenRouter-only field");
  assert.equal(parseJsonReply(text).text, "Ask who signs off", "thinking blocks are stripped");
});

test("streaming works for OpenAI-style and Anthropic-style replies, hiding <think>", async () => {
  const oa = aiConfigFromEnv({ DEBRIEF_PROVIDER: "ollama" });
  let out = "";
  await stream({ ai: oa, job: "debrief", system: "s", user: "u", onText: (t) => { out += t; }, fetchImpl: async () => sse([
    'data: {"choices":[{"delta":{"content":"<think>plan"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"ning</think>How it"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" went"}}]}\n\ndata: [DONE]\n\n'
  ]) });
  assert.equal(out, "How it went");

  const an = aiConfigFromEnv({ ANTHROPIC_API_KEY: "k" });
  out = "";
  await stream({ ai: an, job: "debrief", system: "s", user: "u", onText: (t) => { out += t; }, fetchImpl: async () => sse([
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Good "}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"meeting."}}\n\n'
  ]) });
  assert.equal(out, "Good meeting.");
});

test("errors carry the HTTP status", async () => {
  const ai = aiConfigFromEnv({ OPENROUTER_API_KEY: "or" });
  await assert.rejects(complete({ ai, job: "live", system: "s", user: "u", fetchImpl: async () => new Response("no", { status: 404 }) }), (e) => e.status === 404);
});

test("token usage is reported for OpenAI-style streams, including OpenRouter's own cost", async () => {
  const { stream: streamReply } = await import("../server/llm.js");
  const ai = { debrief: { provider: "openrouter", model: "anthropic/claude-sonnet-5.5" }, providers: { openrouter: { key: "k", baseUrl: "https://openrouter.ai/api/v1", order: [] } } };
  let sent;
  const fetchImpl = async (url, init) => {
    sent = JSON.parse(init.body);
    const enc = new TextEncoder();
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'));
      c.enqueue(enc.encode('data: {"choices":[],"usage":{"prompt_tokens":5000,"completion_tokens":300,"cost":0.0195}}\n\n'));
      c.enqueue(enc.encode("data: [DONE]\n\n"));
      c.close();
    } }), { status: 200 });
  };
  let text = "", used;
  await streamReply({ ai, job: "debrief", system: "s", user: "u", fetchImpl, onText: (t) => { text += t; }, onUsage: (u) => { used = u; } });
  assert.equal(text, "Hi");
  assert.deepEqual(sent.stream_options, { include_usage: true });
  assert.deepEqual(used, { model: "anthropic/claude-sonnet-5.5", input: 5000, output: 300, cost: 0.0195 });
});
