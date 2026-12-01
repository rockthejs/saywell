// Client edition, management only: saved meetings, keep/unkeep, and the access log.
import { api, $, esc, toast } from "./api.js";

const fmt = (t) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const date = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function initMeetings() { /* loaded on first visit */ }

export async function showMeetings() {
  try {
    const [{ meetings, retentionDays }, { entries }] = await Promise.all([api("/api/meetings"), api("/api/audit")]);
    $("#retDays").textContent = retentionDays;
    const list = $("#meetingList"); list.innerHTML = meetings.length ? "" : `<li class="muted">No meetings saved yet.</li>`;
    for (const m of meetings) {
      const li = document.createElement("li");
      li.innerHTML = `<div class="meta"><span>${esc(fmt(m.createdAt))} · ${esc(m.runBy)}</span><span>${m.keep ? "Kept" : `Deletes ${esc(date(m.expiresAt))}`}</span></div>
        <div style="font-weight:600">${esc(m.title)}</div>
        <div style="display:flex;gap:6px"><button class="chip" type="button" data-a="open">Open</button><button class="chip" type="button" data-a="keep" aria-pressed="${m.keep}">${m.keep ? "Kept" : "Keep"}</button></div>`;
      li.querySelector('[data-a="open"]').addEventListener("click", async () => {
        $("#mvTitle").textContent = m.title; $("#mvText").textContent = "Loading…";
        try { const v = await api(`/api/meetings/view?id=${encodeURIComponent(m.id)}`); $("#mvText").textContent = v.text; refreshAudit(); }
        catch (e) { $("#mvText").textContent = e.message; }
      });
      li.querySelector('[data-a="keep"]').addEventListener("click", async () => {
        try { await api("/api/meetings/keep", { id: m.id, keep: !m.keep }); toast(m.keep ? "It will be deleted on schedule." : "Kept until you un-keep it."); showMeetings(); }
        catch (e) { toast(e.message); }
      });
      list.appendChild(li);
    }
    renderAudit(entries);
  } catch (e) { $("#meetingList").innerHTML = `<li class="msg err">${esc(e.message)}</li>`; }
}

async function refreshAudit() { try { renderAudit((await api("/api/audit")).entries); } catch { /* ignore */ } }
function renderAudit(entries) {
  const ol = $("#auditList"); ol.innerHTML = entries.length ? "" : `<li class="muted">Nothing yet.</li>`;
  const verb = { save: "saved", view: "opened", keep: "kept", unkeep: "stopped keeping", expire: "deleted (retention)" };
  for (const a of entries.slice(0, 50)) {
    const li = document.createElement("li");
    li.innerHTML = `<div class="meta"><span>${esc(fmt(a.at))}</span></div><div>${esc(a.who)} ${esc(verb[a.action] || a.action)} <b>${esc(a.meeting)}</b></div>`;
    ol.appendChild(li);
  }
}
