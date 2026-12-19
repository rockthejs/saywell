// Model head-to-head for the admin eval endpoint: runs test cases through several models with the
// production code path, times each call, checks the reply can be read, and has two judges from
// different model families score it. Test scripts only, never user data.
import { complete, parseJsonReply } from "./llm.js";

const JUDGES = ["anthropic/claude-sonnet-5.5", "openai/gpt-6-sol"];

const JUDGE_SYSTEM = `You judge the output of an AI coaching product called Saywell, which helps people during and around conversations that matter: job interviews, tricky talks, sales calls and dating messages.
Score the output from 1 to 10 as a top human coach would:
- Useful: would this genuinely help the person say the right thing at this moment?
- Specific: does it use the details given (notes, CV, chat) rather than generic advice?
- Accurate: does it avoid inventing facts, numbers or names that weren't given?
- Natural: does it sound like something a real person would say, in British English?
- Format: does it follow the requested format and length? Unreadable or broken JSON scores 1.
The "ideal" note says what a great answer would do; other good answers are fine too.
Reply with JSON only: {"score": 1-10, "flaw": "the main weakness in under 12 words, or empty"}`;

const judgeUser = (c, out) => `Task given to the AI:
${String(c.user).slice(0, 8000)}

What a great answer would do: ${c.ideal || "be genuinely useful"}

The AI's output:
${String(out).slice(0, 24000)}`;

// Run promises with a cap on how many are in flight.
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const p90 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)] : null; };

export async function discoverModels({ config, fetchImpl, match, region }) {
  const p = config.ai.providers.openrouter;
  const headers = { Authorization: `Bearer ${p.key}` };
  const base = p.baseUrl || "https://openrouter.ai/api/v1";
  // region "eu" lists only models that can be served inside the EU (works from the global address too).
  const models = await (await fetchImpl(`${base.replace("//eu.openrouter.ai", "//openrouter.ai")}/models${region ? `?region=${encodeURIComponent(region)}` : ""}`, { headers })).json();
  let zdr = null;
  try {
    const r = await fetchImpl(`${base}/endpoints/zdr`, { headers });
    if (r.ok) { const j = await r.json(); zdr = new Set((j.data || []).map((e) => e.model_id || e.model || e.id).filter(Boolean)); }
  } catch { /* not available */ }
  const re = new RegExp(match || "grok|gemini.*flash|deepseek.*flash|gpt-oss|qwen3|gemma|minimax|mistral|llama|kimi|glm|haiku|luna", "i");
  return (models.data || []).filter((m) => re.test(m.id)).map((m) => ({
    id: m.id, in: Math.round(Number(m.pricing && m.pricing.prompt) * 1e8) / 100, out: Math.round(Number(m.pricing && m.pricing.completion) * 1e8) / 100,
    created: m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : "", zdr: zdr ? zdr.has(m.id) : null
  })).sort((a, b) => (b.created || "").localeCompare(a.created || "")).slice(0, 60);
}

export async function runEval({ config, fetchImpl, cases, models, judge }) {
  const call = async (model, c) => {
    const ai = { ...config.ai, eval: { provider: "openrouter", model } };
    let usage = null; const t0 = Date.now();
    try {
      const out = await complete({ ai, job: "eval", system: c.system, user: c.user, maxTokens: c.maxTokens, fetchImpl, onUsage: (u) => { usage = u; } });
      const readable = c.id.startsWith("debrief") ? out.trim().length > 200 : Boolean(parseJsonReply(out));
      return { case: c.id, model, ms: Date.now() - t0, cost: usage && usage.cost, out, readable };
    } catch (e) { return { case: c.id, model, ms: Date.now() - t0, err: String(e.message || e).slice(0, 160), readable: false }; }
  };
  // Each model runs its cases one after another so timings aren't skewed by its own queue; models run side by side.
  const perModel = await Promise.all(models.map(async (m) => { const rs = []; for (const c of cases) rs.push(await call(m, c)); return rs; }));
  const results = perModel.flat();
  if (judge) {
    const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
    const jobs = results.flatMap((r, i) => (r.err ? [] : JUDGES.map((j) => ({ i, j }))));
    await pool(jobs, 12, async ({ i, j }) => {
      const r = results[i];
      if (!r.readable) { (r.scores ||= {})[j] = 1; (r.flaws ||= []).push("unreadable: " + String(r.out).slice(-80)); return; }
      const ai = { ...config.ai, judge: { provider: "openrouter", model: j } };
      try {
        const o = parseJsonReply(await complete({ ai, job: "judge", system: JUDGE_SYSTEM, user: judgeUser(byId[r.case], r.out), maxTokens: 200, fetchImpl }));
        if (o && Number(o.score)) { (r.scores ||= {})[j] = Number(o.score); if (o.flaw) (r.flaws ||= []).push(String(o.flaw).slice(0, 90)); }
      } catch { /* a judge failing doesn't sink the run */ }
    });
    for (const r of results) { const v = Object.values(r.scores || {}); r.score = v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; }
  }
  const summary = models.map((m) => {
    const rs = results.filter((r) => r.model === m), ok = rs.filter((r) => !r.err);
    const scored = rs.filter((r) => r.score != null);
    return {
      model: m, calls: rs.length, errors: rs.length - ok.length, readable: rs.filter((r) => r.readable).length,
      medianMs: median(ok.map((r) => r.ms)), p90Ms: p90(ok.map((r) => r.ms)),
      avgCost: ok.length ? ok.reduce((a, r) => a + (r.cost || 0), 0) / ok.length : null,
      score: scored.length ? Math.round((scored.reduce((a, r) => a + r.score, 0) / scored.length) * 10) / 10 : null
    };
  });
  return { summary, results };
}

/** A minimal one-page PDF containing a line of text, for checking PDF reading end to end. */
export function tinyPdf(line) {
  const text = String(line).replace(/[\\()]/g, (c) => "\\" + c);
  const stream = `BT /F1 14 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
