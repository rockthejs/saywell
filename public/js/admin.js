import { api, $, esc } from "./api.js";

const table = (rows, cols) => `<table class="ledger" style="width:100%;border-collapse:collapse;font:14px var(--font-mono)">
  <tr>${cols.map((c) => `<th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--rule)">${esc(c[1])}</th>`).join("")}</tr>
  ${rows.map((r) => `<tr>${cols.map((c) => `<td style="padding:6px 8px;border-bottom:1px solid var(--rule)">${esc(r[c[0]] ?? "")}</td>`).join("")}</tr>`).join("")}</table>`;

api("/api/admin/stats").then((s) => {
  const fb = s.feedback.map((f) => ({ ...f, ratio: f.useful + f.noise ? Math.round(f.useful / (f.useful + f.noise) * 100) + "%" : "–" }));
  const usage = s.usage.map((u) => ({ ...u, hours: (u.seconds / 3600).toFixed(1) }));
  $("#out").innerHTML = `
    <div class="panel"><h3>AI</h3><p class="muted" style="margin:0">Live cards: ${esc(s.ai.live.provider)} / ${esc(s.ai.live.model)} · Debriefs: ${esc(s.ai.debrief.provider)} / ${esc(s.ai.debrief.model)}</p></div>
    <div class="panel"><h3>Users by plan</h3>${table(s.usersByPlan, [["plan", "Plan"], ["n", "Users"]])}</div>
    <div class="panel"><h3>Usage in ${esc(s.month)}</h3>${table(usage, [["kind", "Tool"], ["hours", "Hours"], ["sessions", "Sessions"], ["users", "Users"]])}
      <p class="note">Heaviest meeting users this month (minutes): ${s.heavyUsers.join(", ") || "none"}</p></div>
    <div class="panel"><h3>Card feedback</h3><p class="note" style="margin-top:0">What users marked Useful or Noise. Use it to tune the rules and the sensitivity settings.</p>
      ${table(fb, [["month", "Month"], ["card_type", "Card"], ["origin", "From"], ["useful", "Useful"], ["noise", "Noise"], ["ratio", "Useful %"]])}</div>`;
}).catch((e) => { $("#out").innerHTML = `<p class="msg err">${esc(e.message)}</p>`; });
