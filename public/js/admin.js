import { api, $, esc } from "./api.js";

const table = (rows, cols) => `<table class="ledger" style="width:100%;border-collapse:collapse;font:14px var(--font-mono)">
  <tr>${cols.map((c) => `<th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--rule)">${esc(c[1])}</th>`).join("")}</tr>
  ${rows.map((r) => `<tr>${cols.map((c) => `<td style="padding:6px 8px;border-bottom:1px solid var(--rule)">${esc(r[c[0]] ?? "")}</td>`).join("")}</tr>`).join("")}</table>`;

api("/api/admin/stats").then((s) => {
  const fb = s.feedback.map((f) => ({ ...f, ratio: f.useful + f.noise ? Math.round(f.useful / (f.useful + f.noise) * 100) + "%" : "–" }));
  const usage = s.usage.map((u) => ({ ...u, hours: (u.seconds / 3600).toFixed(1) }));
  const priced = (r) => r.cost > 0 ? r.cost : s.aiPrices[r.model] ? (r.input * s.aiPrices[r.model].input + r.output * s.aiPrices[r.model].output) / 1e6 : null;
  const ai = (s.aiUsage || []).map((r) => ({ ...r, usd: priced(r) == null ? "?" : "$" + priced(r).toFixed(2), input: r.input.toLocaleString("en-GB"), output: r.output.toLocaleString("en-GB") }));
  const known = (s.aiUsage || []).map(priced);
  const total = known.reduce((a, b) => a + (b || 0), 0);
  const liveHours = ((s.usage.find((u) => u.kind === "live") || {}).seconds || 0) / 3600;
  const perHour = liveHours > 0.05 && !known.includes(null) ? `About $${(total / liveHours).toFixed(3)} of AI per meeting hour this month (${liveHours.toFixed(1)} hours).`
    : known.includes(null) ? "Some models have no price yet. Set AI_PRICES (e.g. claude-haiku-5-5=1/5) to see cost per meeting hour, or use OpenRouter, which reports cost itself." : "Not enough meeting time yet to work out a cost per hour.";
  $("#out").innerHTML = `
    <div class="panel"><h3>AI</h3><p class="muted" style="margin:0">Live cards: ${esc(s.ai.live.model)} · Free Dating: ${esc((s.ai.dating || s.ai.live).model)} · Prep, Tricky talk, debriefs and Pro Dating: ${esc(s.ai.debrief.model)}</p></div>
    <div class="panel"><h3>AI cost in ${esc(s.month)}</h3>${ai.length ? table(ai, [["job", "Job"], ["model", "Model"], ["calls", "Calls"], ["input", "Tokens in"], ["output", "Tokens out"], ["usd", "Cost"]]) : '<p class="muted">No AI calls yet this month.</p>'}
      <p class="note">${esc(perHour)} Speech costs are separate: on-device speech is free; AssemblyAI is billed by them.</p></div>
    <div class="panel"><h3>Fair use in ${esc(s.month)}</h3>
      <p class="note" style="margin-top:0">Each person's AI and cloud speech cost is capped: Free at $${esc(s.fairUse.freeBudget)} a month, Pro at $${esc(s.fairUse.proBudget)} (a Pro month nets about £9 after VAT and Paddle). All free users together are capped at $${esc(s.fairUse.freeCap)}. Admins aren't capped.</p>
      ${table((s.planCosts || []).map((p) => ({ ...p, usd: "$" + p.cost.toFixed(2) })), [["plan", "Plan"], ["usd", "Cost so far"]])}
      <p class="note">Costliest people this month:</p>
      ${table((s.topUserCosts || []).map((u) => ({ ...u, usd: "$" + u.cost.toFixed(3) })), [["email", "Email"], ["calls", "Calls"], ["usd", "Cost"]])}</div>
    <div class="panel"><h3>Users by plan</h3>${table(s.usersByPlan, [["plan", "Plan"], ["n", "Users"]])}</div>
    <div class="panel"><h3>Usage in ${esc(s.month)}</h3>${table(usage, [["kind", "Tool"], ["hours", "Hours"], ["sessions", "Sessions"], ["users", "Users"]])}
      <p class="note">Heaviest meeting users this month (minutes): ${s.heavyUsers.join(", ") || "none"}</p></div>
    <div class="panel"><h3>Card feedback</h3><p class="note" style="margin-top:0">What users marked Useful or Noise. Use it to tune the rules and the sensitivity settings.</p>
      ${table(fb, [["month", "Month"], ["card_type", "Card"], ["origin", "From"], ["useful", "Useful"], ["noise", "Noise"], ["ratio", "Useful %"]])}</div>`;
}).catch((e) => { $("#out").innerHTML = `<p class="msg err">${esc(e.message)}</p>`; });

// "Run checks": tests the live AI route and models with built-in test scripts (no user data).
const checks = document.createElement("div");
checks.className = "panel";
checks.innerHTML = `<h3>Checks</h3>
  <p class="note" style="margin-top:0">Tests live cards, free Dating replies, interview prep and PDF reading on the models and route that are live now, using test scripts only. Takes about 20 seconds and costs about 3p.</p>
  <button class="btn" id="runChecks" type="button">Run checks</button>
  <div id="checksOut" style="margin-top:12px"></div>`;
$("#out").before(checks);
$("#runChecks").addEventListener("click", async () => {
  const btn = $("#runChecks"), out = $("#checksOut");
  btn.disabled = true; btn.textContent = "Checking…"; out.innerHTML = "";
  try {
    const r = await api("/api/admin/checks", {});
    const allOk = r.checks.every((c) => c.ok);
    const facts = (c) => [c.model.replace(/^[^/]+\//, ""), c.ms == null ? "" : (c.ms / 1000).toFixed(1) + "s", c.cost == null ? "" : "$" + c.cost.toFixed(4)].filter(Boolean).join(" · ");
    out.innerHTML = `<p class="msg ${allOk ? "" : "err"}" style="margin:0 0 8px"><strong>${allOk ? "All good." : "Something failed."}</strong> AI route: ${esc(r.route)}.</p>` +
      r.checks.map((c) => `<div style="padding:8px 0;border-top:1px solid var(--rule)">
        <div><strong style="color:${c.ok ? "inherit" : "var(--err, #c0392b)"}">${c.ok ? "✓" : "✗"} ${esc(c.name)}</strong></div>
        <div class="muted" style="font-size:14px">${esc(facts(c))}</div>
        <div class="note" style="margin:2px 0 0">${esc(c.detail || "")}</div></div>`).join("");
  } catch (e) { out.innerHTML = `<p class="msg err">${esc(e.message)}</p>`; }
  btn.disabled = false; btn.textContent = "Run checks again";
});
