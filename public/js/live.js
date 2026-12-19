// Saywell Live: the meeting adviser. Everything about a meeting lives in this module's memory
// and is dropped when the meeting is cleared or the tab closes.
import { api, $, $$, esc, toast, store, copyText, download } from "./api.js";
import { AdvisorEngine, KINDS, mmss } from "./engine.js";
import { audioContext, getMic, getMeetingTab, SpeechStream, startHeartbeat } from "./capture.js";
import { LocalSpeechStream, localAvailability, ensureLocal } from "./local-speech.js";
import { upsertBrief, briefToFile, briefFromFile, briefName, fileNameFor } from "./briefs.js";
import { readContextFile, splitFiles, ACCEPT } from "./files.js";

let account = null;
let sens = "balanced";
let M = null;   // the current meeting, or null

const brief = () => ({
  goal: $("#goal").value.trim(),
  audience: $("#audience").value,
  notes: $("#notes").value.trim(),
  ourSide: $("#ourSide").value.trim() || "You",
  theirSide: $("#theirSide").value.trim()
});
const mode = () => ($$('input[name="mode"]').find((r) => r.checked) || {}).value || "call";
const firstName = (s) => (s.split(/[,(]/)[0] || "You").trim() || "You";
const speechChoice = () => ($$('input[name="engine"]').find((r) => r.checked) || {}).value || "local";
const speechLang = () => $("#speechLang").value || "en-GB";
let localState = "unavailable";

/** Show whether free on-device speech is ready, needs a one-off download, or isn't available here. */
async function refreshSpeechStatus() {
  localState = await localAvailability(speechLang());
  const local = $('input[name="engine"][value="local"]'), cloud = $('input[name="engine"][value="cloud"]');
  const isClient = account && account.edition === "client";
  const paid = isClient || (account && account.plan !== "free");
  const cloudOk = account && account.speech && account.speech.cloud;
  const msg = {
    available: "Speech is turned into text on this computer. Free and private.",
    downloadable: "This browser will download a free speech pack the first time (a one-off).",
    downloading: "The free speech pack is downloading in the background.",
    unavailable: cloudOk ? "This browser can't turn speech into text itself, so Saywell uses our speech service. Audio isn't kept." : "This browser can't turn speech into text itself. Use Chrome or Edge on a computer."
  }[localState];
  $("#speechStatus").textContent = msg;
  local.disabled = localState === "unavailable";
  cloud.disabled = !cloudOk || (!paid && localState !== "unavailable");
  $("#cloudNote").textContent = isClient ? "Runs on your organisation's own speech server. Best accuracy, nothing leaves your network."
    : !cloudOk ? "Not set up on this server." : paid ? "Best accuracy and custom words. Audio is processed by our speech provider and not kept." : "Pro plan.";
  if (isClient && !refreshSpeechStatus.done) { cloud.checked = true; refreshSpeechStatus.done = true; }
  if (local.disabled && !cloud.disabled) cloud.checked = true;
  if (cloud.disabled && !local.disabled) local.checked = true;
  // Public app: on-device speech whenever the browser has it; our paid speech service only when it doesn't.
  if (!isClient) {
    $("#engineChoice").hidden = true;
    if (localState !== "unavailable") { local.checked = true; cloud.disabled = true; }
    else if (cloudOk) cloud.checked = true;
  }
}

/* ---------- saved briefs (this browser only) ---------- */
function fillBrief(b) {
  $("#goal").value = b.goal || ""; $("#audience").value = b.audience || "mixed"; $("#notes").value = b.notes || "";
  $("#ourSide").value = b.ourSide || ""; $("#theirSide").value = b.theirSide || "";
  if ($("#rememberBrief").checked) store.set("brief", brief());
}
/* ---------- start from anything: pasted text and files fill in the brief ---------- */
const ctxFiles = { afFiles: [], advertFiles: [], cvFiles: [], trFiles: [], dtFiles: [] };
const listFor = (key) => $("#" + key.replace("Files", "FileList"));
const usable = (key) => ctxFiles[key].filter((f) => !f.error);

function drawChips(key) {
  listFor(key).innerHTML = ctxFiles[key].map((f, i) => `<li class="${f.error ? "bad" : ""}" title="${esc(f.error || f.name)}">${esc(f.error ? f.error : f.name)}<button type="button" data-key="${key}" data-i="${i}" aria-label="Remove ${esc(f.name)}">×</button></li>`).join("");
  $$("button[data-i]", listFor(key)).forEach((b) => b.addEventListener("click", () => {
    ctxFiles[key].splice(Number(b.dataset.i), 1); drawChips(key); if (key === "cvFiles") rememberCv();
  }));
}
async function addFiles(key, files) {
  for (const file of [...files].slice(0, 6)) {
    try { ctxFiles[key].push(await readContextFile(file)); }
    catch (e) { ctxFiles[key].push({ name: file.name, error: e.message }); }
  }
  drawChips(key);
  if (key === "cvFiles") rememberCv();
}
function wireDrops() {
  for (const key of Object.keys(ctxFiles)) {
    const input = $("#" + key);
    input.accept = ACCEPT;
    input.addEventListener("change", () => { addFiles(key, input.files); input.value = ""; });
  }
  $$("[data-pick]").forEach((b) => b.addEventListener("click", () => $("#" + b.dataset.pick).click()));
  $$(".drop").forEach((zone) => {
    const key = zone.querySelector('input[type="file"]').id;
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("over"); if (e.dataTransfer.files.length) addFiles(key, e.dataTransfer.files); });
  });
}
const AF_PANELS = { meeting: "#afMeeting", interview: "#afInterview", tricky: "#afTricky", dating: "#afDating" };
function setAfMode(m) {
  if (!AF_PANELS[m]) m = "meeting";
  $$("#afMode button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === m)));
  for (const [k, sel] of Object.entries(AF_PANELS)) $(sel).hidden = k !== m;
  // Dating isn't a meeting, so the meeting settings step aside.
  $("#setupGrid").classList.toggle("solo", m === "dating");
  store.set("afMode", m);
}
// Pro sees "Unlocked" on the features free users get a taste of; free users see what's left.
const ALLOW_CHIP = {
  dating: (a) => a.left === a.limit ? `${a.limit} free a day` : a.left ? `${a.left} left today` : "None left today",
  tricky: (a) => a.left === a.limit ? `${a.limit} free a month` : a.left ? `${a.left} left this month` : "None left this month",
  prep: (a) => a.left ? `${a.left} free prep` : "Free prep used"
};
const ALLOW_LINE = {
  dating: (a) => a.left ? `${a.left} of ${a.limit} free replies left today. Pro has no daily limit and a sharper model.` : `That's today's ${a.limit} free replies. More tomorrow, or go Pro for no limit.`,
  tricky: (a) => a.left ? `${a.left} of ${a.limit} free tricky talk preps left this month. Unlimited on Pro.` : `You've used this month's ${a.limit} free preps. Unlimited on Pro.`,
  prep: (a) => a.left ? `Your free interview prep for this month, with the latest company news. Unlimited on Pro.` : `You've used this month's free interview prep. Unlimited on Pro.`
};
export function applyPro(me = account) {
  if (!me) return;
  const pro = Boolean(me.pro), allow = me.allowances || {};
  document.body.classList.toggle("no-pro", !pro);
  $$("[data-chip]").forEach((el) => {
    const f = el.dataset.chip, a = allow[f];
    if (me.edition === "client") { el.hidden = true; return; }
    el.hidden = false;
    el.className = "chip " + (pro ? "unlocked" : a && !a.left ? "empty" : "free");
    el.textContent = pro ? "Unlocked" : a ? ALLOW_CHIP[f](a) : "";
    if (!pro && !a) el.hidden = true;
  });
  $$("[data-allow]").forEach((el) => {
    const f = el.dataset.allow, a = allow[f];
    el.hidden = pro || !a;
    if (!el.hidden) { el.innerHTML = esc(ALLOW_LINE[f](a)) + (a.left ? "" : ' <a href="#account">See Pro</a>'); el.classList.toggle("empty", !a.left); }
  });
}
async function refreshAllowances() {
  try { const fresh = await api("/api/me"); account.allowances = fresh.allowances; account.pro = fresh.pro; applyPro(account); } catch { /* not important */ }
}
const showErr = (note, e, fallback) => {
  if (e.status === 402) { note.innerHTML = `${esc(e.message)} <a href="#account">See Pro</a>`; refreshAllowances(); }
  else note.textContent = e.message || fallback;
};
function flashBrief() {
  ["#goal", "#notes", "#ourSide", "#theirSide"].forEach((sel) => { const el = $(sel); el.classList.remove("just-filled"); void el.offsetWidth; el.classList.add("just-filled"); });
}

let briefBefore = null;
async function autoBrief() {
  const pasted = $("#briefPaste").value.trim(), note = $("#briefFillNote"), btn = $("#briefFill");
  const files = usable("afFiles");
  if (!pasted && !files.length) { note.textContent = "Paste something or add a file first: an invite, an email or a description."; $("#briefPaste").focus(); return; }
  if (!files.length && /^https?:\/\/\S+$/.test(pasted)) { note.textContent = "Saywell can't open links yet. Copy the text from that page and paste it here."; return; }
  btn.disabled = true; btn.textContent = "Filling in…"; note.textContent = files.length ? `Reading ${files.length === 1 ? "your file" : files.length + " files"}…` : "Reading what you pasted…";
  try {
    const before = brief();
    const { brief: b } = await api("/api/brief", { pasted, current: before, ...splitFiles(files) });
    briefBefore = before;
    fillBrief(b); flashBrief();
    $("#briefUndo").hidden = false;
    note.textContent = "Done. Check the brief below, then start.";
    $("#goal").scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (e) {
    note.textContent = e.message || "Couldn't fill in the brief. Try again.";
  } finally { btn.disabled = false; btn.textContent = "Prepare me"; }
}

/* ---------- job interview prep ---------- */
function rememberCv() {
  if (!$("#rememberCv").checked) { store.del("cv"); return; }
  const saved = { text: $("#prepCv").value, files: usable("cvFiles") };
  // Browsers keep about 5 MB per site, so a big PDF is too much to remember.
  if (JSON.stringify(saved).length > 3000000) {
    store.set("cv", { text: saved.text, files: saved.files.filter((f) => f.kind === "text") });
    toast("Your CV file is too big to remember here, so only the text is kept.");
  } else store.set("cv", saved);
}
function restoreCv() {
  const saved = store.get("cv", null);
  if (!saved) return;
  $("#rememberCv").checked = true;
  $("#prepCv").value = saved.text || "";
  ctxFiles.cvFiles = Array.isArray(saved.files) ? saved.files : [];
  drawChips("cvFiles");
}

let prepBefore = null, lastPrep = null;
async function prepInterview() {
  const note = $("#prepNote"), btn = $("#prepBtn");
  const company = $("#prepCompany").value.trim();
  const advert = $("#prepAdvert").value.trim(), cv = $("#prepCv").value.trim();
  const a = splitFiles(usable("advertFiles")), c = splitFiles(usable("cvFiles"));
  if (!advert && !a.docs.length && !a.pdfs.length) { note.textContent = "Add the job advert first: paste it or add the file."; $("#prepAdvert").focus(); return; }
  if (!cv && !c.docs.length && !c.pdfs.length) { note.textContent = "Add your CV: paste it or add the file."; $("#prepCv").focus(); return; }
  btn.disabled = true; btn.textContent = "Preparing…";
  const steps = [company ? `Searching for the latest news about ${company}…` : "Reading the advert…", "Matching your CV to the role…", "Working out the questions they'll ask…", "Writing your answers…"];
  let k = 0; note.textContent = steps[0];
  const tick = setInterval(() => { k = Math.min(k + 1, steps.length - 1); note.textContent = steps[k]; }, 7000);
  try {
    const before = brief();
    const r = await api("/api/prep", {
      company, advert, cv, advertDocs: a.docs, cvDocs: c.docs,
      pdfs: [...a.pdfs.map((p) => ({ ...p, name: `Job advert - ${p.name}` })), ...c.pdfs.map((p) => ({ ...p, name: `CV - ${p.name}` }))]
    });
    prepBefore = before; lastPrep = { ...r, company, kind: "interview" };
    histSave({ title: company ? `Interview at ${company}` : "Job interview", prep: lastPrep });
    fillBrief(r.brief); flashBrief();
    renderPrep(lastPrep);
    $("#prepUndo").hidden = false;
    note.textContent = company && !r.searched ? "Done, but the news search didn't work this time. Check the brief below." : "Done. Your prep is below, and the brief is filled in.";
    $("#prepSheet").scrollIntoView({ behavior: "smooth", block: "start" });
    refreshAllowances();
  } catch (e) {
    showErr(note, e, "Couldn't prepare that. Try again.");
  } finally { clearInterval(tick); btn.disabled = false; btn.textContent = "Prepare me"; }
}

function renderPrep(r) {
  $("#prepTitle").textContent = r.kind === "tricky" ? "Your conversation prep" : "Your interview prep";
  if (r.kind === "tricky") return renderTricky(r);
  const qs = (r.questions || []).map((q, i) => `<div class="prep-q"><b>${i + 1}. ${esc(q.q)}</b>${q.why ? `<span class="why">${esc(q.why)}</span>` : ""}
    ${q.story ? `<span class="story"><strong>Use:</strong> ${esc(q.story)}</span>` : ""}${q.points.length ? `<ol>${q.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ol>` : ""}</div>`).join("");
  const news = (r.news || []).map((n) => `<div><div>${n.date ? `<strong>${esc(n.date)}</strong> ` : ""}${esc(n.item)}</div>${n.use ? `<div class="use">${esc(n.use)}</div>` : ""}</div>`).join("");
  const src = (r.sources || []).length ? `<div class="prep-src">From the web: ${r.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`).join("")}</div>` : "";
  $("#prepBody").innerHTML =
    (r.aboutMe ? `<h4>"Tell me about yourself"</h4><p class="prep-about">${esc(r.aboutMe)}</p>` : "")
    + (qs ? `<h4>Questions they'll probably ask</h4>${qs}` : "")
    + (news ? `<h4>Latest on ${esc(r.company || "the company")}</h4><div class="prep-news">${news}</div>${src}` : "")
    + ((r.askThem || []).length ? `<h4>Questions to ask them</h4><ol>${r.askThem.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : "")
    + (r.salary ? `<h4>If they ask about salary</h4><p>${esc(r.salary)}</p>` : "");
  $("#prepSheet").hidden = false; $("#prepSheet").open = true;
}
function prepText(r) {
  if (r.kind === "tricky") return trickyText(r);
  const out = [`Interview prep${r.company ? `: ${r.company}` : ""}`, ""];
  if (r.aboutMe) out.push("Tell me about yourself", r.aboutMe, "");
  out.push("Questions they'll probably ask");
  (r.questions || []).forEach((q, i) => { out.push(`${i + 1}. ${q.q}`); if (q.story) out.push(`   Use: ${q.story}`); q.points.forEach((p, j) => out.push(`   ${j + 1}) ${p}`)); });
  if ((r.news || []).length) { out.push("", `Latest on ${r.company || "the company"}`); r.news.forEach((n) => out.push(`- ${n.date ? n.date + ": " : ""}${n.item}${n.use ? ` (${n.use})` : ""}`)); (r.sources || []).forEach((s) => out.push(`  ${s.title}: ${s.url}`)); }
  if ((r.askThem || []).length) { out.push("", "Questions to ask them"); r.askThem.forEach((x) => out.push(`- ${x}`)); }
  if (r.salary) out.push("", "If they ask about salary", r.salary);
  return out.join("\n");
}

/* ---------- tricky conversations (Pro) ---------- */
async function trickyPrep() {
  const note = $("#trNote"), btn = $("#trBtn");
  const situation = $("#trSituation").value.trim();
  const f = splitFiles(usable("trFiles"));
  if (situation.length < 20 && !f.pdfs.length && !f.images.length) { note.textContent = "Say a bit more about the situation first."; $("#trSituation").focus(); return; }
  btn.disabled = true; btn.textContent = "Preparing…"; note.textContent = "Working out what they'll say and how to answer…";
  try {
    const before = brief();
    const r = await api("/api/tricky", { situation, who: $("#trWho").value.trim(), want: $("#trWant").value.trim(), worry: $("#trWorry").value.trim(), ...f });
    prepBefore = before; lastPrep = { ...r, kind: "tricky" };
    histSave({ title: $("#trWho").value.trim() ? `Talk with ${$("#trWho").value.trim()}` : histTitle("Tricky talk"), prep: lastPrep });
    fillBrief(r.brief); flashBrief();
    renderPrep(lastPrep);
    note.textContent = "Done. Your prep is below, and the brief is filled in for live help during the conversation.";
    $("#prepSheet").scrollIntoView({ behavior: "smooth", block: "start" });
    refreshAllowances();
  } catch (e) {
    showErr(note, e, "Couldn't prepare that. Try again.");
  } finally { btn.disabled = false; btn.textContent = "Prepare me"; }
}
function renderTricky(r) {
  const l = r.limits || {};
  $("#prepBody").innerHTML =
    (r.opening ? `<h4>How to open</h4><div class="reply-card ask"><div class="rc-text">${esc(r.opening)}</div></div>` : "")
    + ((r.pushback || []).length ? `<h4>What they might say</h4><div class="pushback">${r.pushback.map((p) => `<div><span class="they">They: ${esc(p.they)}</span><span>You: ${esc(p.you)}</span></div>`).join("")}</div>` : "")
    + ((l.aim || l.accept || l.walkAway) ? `<h4>Your limits</h4><ul>${l.aim ? `<li><strong>Aim for:</strong> ${esc(l.aim)}</li>` : ""}${l.accept ? `<li><strong>Could accept:</strong> ${esc(l.accept)}</li>` : ""}${l.walkAway ? `<li><strong>Pause or walk away:</strong> ${esc(l.walkAway)}</li>` : ""}</ul>` : "")
    + ((r.avoid || []).length ? `<h4>Avoid</h4><ul>${r.avoid.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "")
    + (r.close ? `<h4>How to finish</h4><p>${esc(r.close)}</p>` : "");
  $("#prepSheet").hidden = false; $("#prepSheet").open = true;
}
function trickyText(r) {
  const l = r.limits || {}, out = ["Conversation prep", ""];
  if (r.opening) out.push("How to open", r.opening, "");
  if ((r.pushback || []).length) { out.push("What they might say"); r.pushback.forEach((p) => out.push(`- They: ${p.they}`, `  You: ${p.you}`)); out.push(""); }
  if (l.aim || l.accept || l.walkAway) out.push("Your limits", `- Aim for: ${l.aim}`, `- Could accept: ${l.accept}`, `- Pause or walk away: ${l.walkAway}`, "");
  if ((r.avoid || []).length) { out.push("Avoid"); r.avoid.forEach((x) => out.push(`- ${x}`)); out.push(""); }
  if (r.close) out.push("How to finish", r.close);
  return out.join("\n");
}

/* ---------- dating messages (Pro) ---------- */
async function datingReplies() {
  const note = $("#dtNote"), btn = $("#dtBtn");
  const chat = $("#dtChat").value.trim(), profile = $("#dtProfile").value.trim();
  const f = splitFiles(usable("dtFiles"));
  if (chat.length < 10 && profile.length < 10 && !f.images.length) { note.textContent = "Paste the chat or add screenshots of it first."; $("#dtChat").focus(); return; }
  store.set("datingAbout", $("#dtAbout").value.trim());
  btn.disabled = true; btn.textContent = "Getting replies…"; note.textContent = f.images.length ? "Reading your screenshots…" : "Reading the chat…";
  try {
    const r = await api("/api/dating", { chat, profile, about: $("#dtAbout").value.trim(), aim: $("#dtAim").value, docs: f.docs, images: f.images });
    renderDating(r);
    note.textContent = "Pick one, make it yours, and send it from the app.";
    refreshAllowances();
  } catch (e) {
    showErr(note, e, "Couldn't write replies this time. Try again.");
  } finally { btn.disabled = false; btn.textContent = "Get new replies"; }
}
const TEMP = {
  "too early": { icon: "⏳", name: "Too early to tell" }, cold: { icon: "🧊", name: "Cold" }, cool: { icon: "🌥️", name: "Cool" },
  warming: { icon: "🌤️", name: "Warming up" }, warm: { icon: "☀️", name: "Warm" }, hot: { icon: "🔥", name: "Hot" }, cooling: { icon: "🍂", name: "Cooling off" }
};
let lastDating = null;
function readouts(r) {
  const t = r.temperature, s = r.score;
  if (!t && !s) return "";
  const tt = t ? TEMP[t.level] || TEMP["too early"] : null;
  return `<div class="readouts">
    ${t ? `<div class="readout temp lvl-${esc(t.level.replace(" ", "-"))}"><span class="ro-k">Chat temperature</span>
      <span class="ro-v">${tt.icon} ${esc(tt.name)}</span>${t.label ? `<span class="ro-l">${esc(t.label)}</span>` : ""}
      ${t.signals.length ? `<ul class="signals">${t.signals.map((g) => `<li class="${g.dir}"><span>${g.dir === "down" ? "↓" : "↑"} ${esc(g.signal)}</span>${g.quote ? `<q>${esc(g.quote)}</q>` : ""}</li>`).join("")}</ul>` : ""}
      <span class="ro-note">A read of what's on screen, not a verdict on how they feel.</span></div>` : ""}
    ${s ? `<div class="readout score"><span class="ro-k">Your texting score</span>
      <span class="ro-v big">${s.value.toFixed(1)}<small>/10</small></span>${s.verdict ? `<span class="ro-l">${esc(s.verdict)}</span>` : ""}
      ${s.good.length ? `<ul class="signals">${s.good.map((g) => `<li class="up"><span>✓ ${esc(g)}</span></li>`).join("")}${s.work.map((g) => `<li class="down"><span>→ ${esc(g)}</span></li>`).join("")}</ul>` : ""}
      <button class="btn ghost" type="button" id="shareScore">Share my score</button></div>` : ""}
  </div>`;
}

/** A share card with only the score, the temperature and the fun line: never names, photos or messages. */
async function scoreCard(r, title = "MY TEXTING SCORE") {
  const W = 1080, H = 1350, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  try { await document.fonts.ready; } catch { /* system font is fine */ }
  const font = getComputedStyle(document.body).getPropertyValue("--font-body") || "system-ui";
  const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, "#121414"); bg.addColorStop(1, "#2a1f3d");
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const wrap = (text, x, y, max, lh) => {
    const words = String(text).split(" "); let line = "";
    for (const w of words) { const test = line ? line + " " + w : w; if (g.measureText(test).width > max && line) { g.fillText(line, x, y); line = w; y += lh; } else line = test; }
    if (line) g.fillText(line, x, y); return y;
  };
  g.textAlign = "center"; g.fillStyle = "#8b938e"; g.font = `500 34px ${font}`;
  g.fillText(title, W / 2, 230);
  g.fillStyle = "#f2f4f1"; g.font = `700 260px ${font}`;
  g.fillText(r.score.value.toFixed(1), W / 2, 520);
  g.fillStyle = "#8b938e"; g.font = `500 54px ${font}`; g.fillText("out of 10", W / 2, 600);
  g.fillStyle = "#f5c451"; g.font = `600 56px ${font}`;
  let y = wrap(r.score.verdict ? `“${r.score.verdict}”` : "", W / 2, 740, 880, 70);
  if (r.temperature) {
    const tt = TEMP[r.temperature.level] || TEMP["too early"];
    g.fillStyle = "#c9cfcb"; g.font = `500 46px ${font}`;
    g.fillText(`Chat temperature: ${tt.icon} ${tt.name}`, W / 2, Math.max(y + 140, 960));
  }
  g.fillStyle = "#f2f4f1"; g.font = `700 48px ${font}`; g.fillText("Saywell", W / 2, 1210);
  g.fillStyle = "#8b938e"; g.font = `500 34px ${font}`; g.fillText("gosaywell.com", W / 2, 1262);
  g.fillStyle = "#ff6a52"; g.beginPath(); g.arc(W / 2 - 110, 1194, 12, 0, Math.PI * 2); g.fill();
  return new Promise((res) => c.toBlob(res, "image/png"));
}
async function shareScore() {
  if (!lastDating || !lastDating.score) return;
  return shareCard(lastDating, "MY TEXTING SCORE", "My texting score");
}
async function shareCard(r, title, words) {
  const blob = await scoreCard(r, title);
  const file = new File([blob], words.toLowerCase().replace(/\s+/g, "-") + ".png", { type: "image/png" });
  const text = `${words}: ${r.score.value.toFixed(1)}/10. Get yours at gosaywell.com`;
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text }); return; }
  } catch (e) { if (e && e.name === "AbortError") return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast("Saved your score card. Only the score is on it, nothing from the chat.");
}

/* ---------- How you did: the same score card at the end of every conversation ---------- */
const HYD_TITLE = { meeting: ["MY MEETING SCORE", "My meeting score"], interview: ["MY INTERVIEW SCORE", "My interview score"], tricky: ["MY TRICKY TALK SCORE", "My tricky talk score"] };
async function howYouDid() {
  const box = $("#howYouDid");
  box.hidden = true; box.innerHTML = "";
  const kind = convo === "interview" ? "interview" : convo === "tricky" ? "tricky" : convo === "listen" ? "listen" : "meeting";
  if (kind === "listen" || !M || M.limited || M.mode !== "call" && M.mode !== "room") return;
  const e = M.engine;
  if (!e.turns.length) return;
  box.hidden = false;
  box.innerHTML = `<div class="readouts"><div class="readout score"><span class="ro-k">How you did</span><span class="ro-l">Scoring your side of the conversation…</span></div></div>`;
  try {
    const r = await api("/api/howyoudid", { kind, brief: M.brief, transcript: e.plainTranscript(),
      stats: { share: M.mode === "call" ? e.share() : 0, questions: M.mode === "call" ? e.usQs : 0, cards: e.cards.length, moments: M.moments.length } });
    if (!r.score) { box.hidden = true; return; }
    M.score = r.score;
    histSave({ score: r.score });
    const [title, words] = HYD_TITLE[kind];
    box.innerHTML = readouts({ score: r.score }).replace("Your texting score", "How you did").replace('id="shareScore"', 'id="shareHyd"');
    $("#shareHyd", box).addEventListener("click", () => shareCard({ score: r.score }, title, words));
  } catch { box.hidden = true; }
}

function renderDating(r) {
  const card = (label, text, why, cls = "") => `<div class="reply-card ${cls}"><div class="rc-head"><span class="rc-style">${esc(label)}</span>${text ? `<button class="chip" type="button" data-copy="${esc(text)}">Copy</button>` : ""}</div>${text ? `<div class="rc-text">${esc(text)}</div>` : ""}${why ? `<div class="rc-why">${esc(why)}</div>` : ""}</div>`;
  const box = $("#datingSheet");
  lastDating = r;
  box.innerHTML = readouts(r) + (r.read ? `<div class="read">${esc(r.read)}</div>` : "")
    + (r.replies || []).map((x) => card(x.style || "Reply", x.text, x.why)).join("")
    + (r.askOut && (r.askOut.text || r.askOut.when) ? card("Asking them out", r.askOut.text, r.askOut.when, "ask") : "")
    + (r.avoid ? `<div class="read"><strong>Avoid:</strong> ${esc(r.avoid)}</div>` : "");
  $$("button[data-copy]", box).forEach((b) => b.addEventListener("click", () => copyText(b.dataset.copy)));
  const sh = $("#shareScore", box); if (sh) sh.addEventListener("click", shareScore);
  box.hidden = false;
  drawSteps("dating-done");
  histSave({ title: "Dating chat", dating: { read: r.read, replies: r.replies, askOut: r.askOut, temperature: r.temperature, score: r.score } });
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

function drawBriefList(selected = "") {
  const list = store.get("briefs", []);
  $("#briefList").innerHTML = `<option value="">${list.length ? "Saved briefs" : "No saved briefs yet"}</option>` +
    list.map((x) => `<option value="${esc(x.name)}"${x.name === selected ? " selected" : ""}>${esc(x.name)}</option>`).join("");
  $("#briefDelete").hidden = !selected;
}
function initBriefLibrary() {
  drawBriefList();
  $("#briefList").addEventListener("change", (e) => {
    const hit = store.get("briefs", []).find((x) => x.name === e.target.value);
    if (hit) { fillBrief(hit.brief); toast(`Loaded "${hit.name}".`); }
    $("#briefDelete").hidden = !hit;
  });
  $("#briefSave").addEventListener("click", () => {
    const b = brief();
    if (!b.goal && !b.notes) { toast("Add a goal or some notes first."); return; }
    const name = briefName(b, $("#briefList").value || $("#meetingTitle").value);
    store.set("briefs", upsertBrief(store.get("briefs", []), name, b));
    drawBriefList(name); toast(`Saved "${name}" in this browser.`);
  });
  $("#briefExport").addEventListener("click", () => {
    const b = brief();
    if (!b.goal && !b.notes) { toast("Add a goal or some notes first."); return; }
    const name = briefName(b, $("#briefList").value || $("#meetingTitle").value);
    download(fileNameFor(name), briefToFile(name, b));
  });
  $("#briefImport").addEventListener("click", () => $("#briefFile").click());
  $("#briefFile").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    if (f.size > 64 * 1024) { toast("That file is too big to be a Saywell brief."); return; }
    try {
      const { name, brief: b } = briefFromFile(await f.text());
      fillBrief(b);
      store.set("briefs", upsertBrief(store.get("briefs", []), name, b));
      drawBriefList(name); toast(`Opened "${name}".`);
    } catch (err) { toast(err.message); }
  });
  $("#briefDelete").addEventListener("click", () => {
    const name = $("#briefList").value;
    store.set("briefs", store.get("briefs", []).filter((x) => x.name !== name));
    drawBriefList(); toast(`Deleted "${name}".`);
  });
}

/* ---------- setup ---------- */
export function initLive(me) {
  account = me;
  const saved = store.get("brief", null);
  if (saved) {
    $("#goal").value = saved.goal || ""; $("#audience").value = saved.audience || "mixed"; $("#notes").value = saved.notes || "";
    $("#ourSide").value = saved.ourSide || ""; $("#theirSide").value = saved.theirSide || ""; $("#rememberBrief").checked = true;
  }
  $("#briefFill").addEventListener("click", autoBrief);
  wireDrops(); restoreCv();
  setAfMode(store.get("afMode", "meeting"));
  $$("#afMode button").forEach((b) => b.addEventListener("click", () => setAfMode(b.dataset.m)));
  $("#prepBtn").addEventListener("click", prepInterview);
  $("#trBtn").addEventListener("click", trickyPrep);
  $$("#tiles .tile").forEach((t) => t.addEventListener("click", () => pickConvo(t.dataset.c)));
  $("#backHome").addEventListener("click", goHome);
  const homeTab = $('.tabs a[data-tab="live"]');
  if (homeTab) homeTab.addEventListener("click", () => { if (!M) goHome(); else if (M.state === "done") reset(); });
  $("#histClose").addEventListener("click", () => $("#histDialog").close());
  $("#histCopy").addEventListener("click", () => { if (openHist) copyText(histText(openHist)); });
  $("#histDelete").addEventListener("click", () => {
    if (!openHist) return;
    histWrite(histAll().filter((x) => x.id !== openHist.id)); openHist = null; $("#histDialog").close(); drawHistory();
  });
  $("#histClear").addEventListener("click", () => { if (confirm("Delete every conversation kept in this browser?")) { store.del("history"); drawHistory(); } });
  $("#historyOn").addEventListener("change", (e) => {
    store.set("historyOn", e.target.checked);
    if (!e.target.checked && histAll().length && confirm("Also delete the conversations already kept in this browser?")) store.del("history");
    drawHistory();
  });
  drawHistory();
  $("#dtBtn").addEventListener("click", datingReplies);
  $("#dtAbout").value = store.get("datingAbout", "");
  applyPro(me);
  $("#prepUndo").addEventListener("click", () => {
    if (prepBefore) fillBrief(prepBefore);
    prepBefore = null; $("#prepUndo").hidden = true; $("#prepNote").textContent = "Put the brief back as it was. Your prep is still below.";
  });
  $("#prepCopy").addEventListener("click", (e) => { e.preventDefault(); if (lastPrep) copyText(prepText(lastPrep)); });
  $("#rememberCv").addEventListener("change", rememberCv);
  $("#prepCv").addEventListener("input", () => { if ($("#rememberCv").checked) rememberCv(); });
  $("#briefUndo").addEventListener("click", () => {
    if (briefBefore) fillBrief(briefBefore);
    briefBefore = null; $("#briefUndo").hidden = true; $("#briefFillNote").textContent = "Put back what was there before.";
  });
  $("#rememberBrief").addEventListener("change", (e) => { if (!e.target.checked) store.del("brief"); else store.set("brief", brief()); });
  ["#goal", "#audience", "#notes", "#ourSide", "#theirSide"].forEach((s) => $(s).addEventListener("input", () => { if ($("#rememberBrief").checked) store.set("brief", brief()); }));
  initBriefLibrary();

  const bindSens = (root) => $$("button", root).forEach((b) => b.addEventListener("click", () => {
    sens = b.dataset.s;
    $$("#sensSeg button, #sensSegLive button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.s === sens)));
    if (M) M.engine.setSensitivity(sens);
  }));
  bindSens($("#sensSeg")); bindSens($("#sensSegLive"));

  $$('input[name="mode"]').forEach((r) => r.addEventListener("change", () => { $("#callTip").hidden = mode() !== "call"; }));
  // Phones and tablets can't share another app's audio, so default them to "In the room".
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    const call = $('input[name="mode"][value="call"]'), room = $('input[name="mode"][value="room"]');
    room.checked = true; call.disabled = true;
    call.closest("label").querySelector("span").textContent = "Needs Chrome or Edge on a computer.";
    $("#callTip").hidden = true;
  }
  if (me.edition === "client") {
    $("#titleField").hidden = false;
    $('input[name="engine"][value="cloud"]').closest("label").querySelector("b").textContent = "Office speech server";
    $(".privacy").innerHTML = "<b>This meeting will be saved for management.</b> Speech and AI run on your organisation's own server, so nothing leaves your network. The transcript, cards and debrief are saved to Open WebUI's Meetings knowledge base, visible to management only, and deleted after 12 months unless kept.";
    $("#consentText").textContent = "Everyone taking part knows an AI assistant is listening and that the meeting is being recorded.";
  }
  $("#speechLang").addEventListener("change", refreshSpeechStatus);
  refreshSpeechStatus();
  $("#startBtn").addEventListener("click", start);
  $("#shareGo").addEventListener("click", () => { if ($("#shareSkip").checked) store.set("skipShareGuide", true); start({ guided: true }); });
  $("#shareBack").addEventListener("click", () => { $("#shareGuide").hidden = true; $("#startBtn").hidden = false; $("#startBtn").focus(); });
  $("#endBtn").addEventListener("click", () => end());
  $("#popBtn").addEventListener("click", togglePip);
  $("#popPromptBtn").addEventListener("click", togglePip);
  $("#starBtn").addEventListener("click", saveMoment);
  for (const ev of ["mouseup", "keyup", "touchend"]) $("#transcript").addEventListener(ev, () => setTimeout(placeAskBubble, 0));
  $("#transcript").addEventListener("scroll", () => { if (!$("#askBubble").hidden) placeAskBubble(); });
  document.addEventListener("selectionchange", () => { if (!transcriptPick()) $("#askBubble").hidden = true; });
  $("#askBubble").addEventListener("pointerdown", (e) => e.preventDefault());   // keep the selection while clicking
  $("#askBubble").addEventListener("click", askAboutPick);
  document.addEventListener("keydown", (e) => {
    if ((e.key === "s" || e.key === "S") && !e.metaKey && !e.ctrlKey && !e.altKey && M && M.state === "live" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) saveMoment();
  });
  $("#newMeeting").addEventListener("click", reset);
  $("#copyDebrief").addEventListener("click", () => copyText(M && M.debrief ? M.debrief : $("#debrief").textContent));
  $("#copyTranscript").addEventListener("click", () => M && copyText(M.engine.plainTranscript()));
  $("#dlAll").addEventListener("click", () => {
    if (!M) return;
    const stamp = new Date(M.startedAt).toISOString().slice(0, 16).replace("T", " ");
    download(`Saywell meeting ${stamp.replace(/[: ]/g, "-")}.txt`, M.limited
      ? `Saywell meeting debrief, ${stamp}\n\n${$("#debrief").textContent}\n`
      : `Saywell meeting debrief, ${stamp}\n\n${$("#debrief").textContent}\n\n---\nTranscript\n\n${M.engine.plainTranscript()}\n`);
  });
  $("#redoDebrief").addEventListener("click", writeDebrief);
  window.addEventListener("beforeunload", (e) => { if (M && (M.state === "live" || M.state === "done")) { e.preventDefault(); e.returnValue = ""; } });
  usageLine();
  openFromLink();
}

// Opening Saywell from the "Dating replies" shortcut, or with screenshots shared from another app.
async function openFromLink() {
  const shared = new URLSearchParams(location.search).has("shared");
  if (location.hash !== "#dating" && !shared) { await pickUpShared(); return; }
  history.replaceState(null, "", "/app#live");
  pickConvo("dating");
  await pickUpShared();
}
async function pickUpShared() {
  if (!("caches" in window)) return;
  try {
    if (!(await caches.has("saywell-share"))) return;
    const cache = await caches.open("saywell-share");
    const keys = await cache.keys();
    if (!keys.length) return;
    const files = [];
    let text = "";
    for (const req of keys) {
      const res = await cache.match(req);
      if (new URL(req.url).pathname === "/shared/text") text = await res.text();
      else files.push(new File([await res.blob()], decodeURIComponent(res.headers.get("x-name") || "screenshot.png"), { type: res.headers.get("content-type") || "image/png" }));
    }
    await caches.delete("saywell-share");
    if (convo !== "dating") pickConvo("dating");
    if (files.length) await addFiles("dtFiles", files);
    if (text && !$("#dtChat").value.trim()) $("#dtChat").value = text;
    $("#dtNote").textContent = files.length ? `Got ${files.length === 1 ? "your screenshot" : `${files.length} screenshots`}. Add the other side of the chat if it's missing, then tap Get replies.` : "Got what you shared. Tap Get replies.";
  } catch { /* nothing to pick up */ }
}

export function usageLine(me = account) {
  account = me;
  const u = me.usage.live;
  if (u.kind === "unlimited") { $("#liveUsage").textContent = ""; return; }
  const f = me.fairUse && !me.fairUse.unlimited ? me.fairUse : null;
  $("#liveUsage").textContent = (u.kind === "sessions"
    ? `Free plan: ${Math.max(0, u.limit - u.used)} of ${u.limit} conversations left this month, up to ${u.sessionMinutes} minutes each.`
    : `${Math.max(0, u.limit - u.used)} of ${u.limit} minutes of live help left this month.`)
    + (f && f.percent >= 100 ? ` You've used this month's AI allowance; it resets on ${new Date(f.resetsOn).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.`
      : f && f.warn ? ` You've used ${f.percent}% of this month's AI allowance.` : "");
}

const show = (state) => {
  $("#live-setup").hidden = state !== "setup";
  $("#live-run").hidden = state !== "live";
  $("#live-done").hidden = state !== "done";
  drawSteps(state);
  window.scrollTo(0, 0);
};

/* ---------- home: what's coming up? Every conversation follows Prepare, Live, Debrief ---------- */
const CONVOS = {
  meeting: { panel: "meeting", eyebrow: "Meeting", h1: "Prepare for your meeting", start: "Start meeting", ended: "Meeting ended" },
  interview: { panel: "interview", eyebrow: "Job interview", h1: "Prepare for your interview", start: "Start interview", ended: "Interview ended" },
  tricky: { panel: "tricky", eyebrow: "Tricky talk", h1: "Prepare for the conversation", start: "Start the conversation", ended: "Conversation ended" },
  dating: { panel: "dating", eyebrow: "Dating", h1: "Get help with your chat", steps: ["Add the chat", "Replies", "Your score"] },
  listen: { panel: "meeting", eyebrow: "Listen and learn", h1: "Get ready to listen", start: "Start listening", ended: "Finished listening" }
};
let convo = null;
function drawSteps(state) {
  const el = $("#steps");
  if (!el) return;
  const c = convo && CONVOS[convo];
  $("#trail").hidden = !c;
  $("#backHome").hidden = state !== "setup" && state !== "dating-done";
  if (!c) return;
  const names = c.steps || ["Prepare", "Live", "Debrief"];
  const order = ["setup", "live", "done"];
  const at = c.steps ? (state === "dating-done" ? 3 : 0) : order.indexOf(state);
  $$("li", el).forEach((li, i) => {
    li.querySelector("span").textContent = names[i];
    li.classList.toggle("now", i === at);
    li.classList.toggle("done", i < at);
  });
}
/* ---------- your conversations: kept in this browser only ---------- */
const HIST_ICON = Object.fromEntries(["meeting", "interview", "tricky", "dating", "listen"].map((k) => [k, `<svg class="t-svg" aria-hidden="true"><use href="/icons/sprite.svg#i-${k}"/></svg>`]));
let curHist = null, openHist = null;
const histOn = () => store.get("historyOn", true) && !(account && account.edition === "client");
const histAll = () => { const h = store.get("history", []); return Array.isArray(h) ? h : []; };
function histWrite(all) {
  let list = all.slice(0, 40);
  while (list.length > 1 && JSON.stringify(list).length > 1500000) list = list.slice(0, -1);   // browsers keep ~5 MB per site
  store.set("history", list);
}
function histSave(patch) {
  if (!histOn()) return;
  const all = histAll();
  let e = curHist && all.find((x) => x.id === curHist);
  if (!e) {
    e = { id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())), kind: convo || "meeting", date: Date.now() };
    all.unshift(e); curHist = e.id;
  }
  Object.assign(e, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined && v !== null && v !== "")), { updated: Date.now() });
  histWrite(all);
  drawHistory();
}
function histTitle(fallback) {
  const t = ($("#meetingTitle") && $("#meetingTitle").value.trim()) || $("#goal").value.trim();
  return (t || fallback).replace(/\s+/g, " ").slice(0, 80);
}
function drawHistory() {
  const sec = $("#history");
  if (!sec) return;
  const all = histAll();
  $("#historyOn").checked = store.get("historyOn", true);
  sec.hidden = !(account && account.edition !== "client") || (!all.length && store.get("historyOn", true));
  const when = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + ", " + new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  $("#histList").innerHTML = all.map((e) => {
    const score = e.score || (e.dating && e.dating.score);
    const sub = [CONVOS[e.kind] ? CONVOS[e.kind].eyebrow : "Conversation", when(e.date), e.debrief ? "debrief" : e.prep ? "prep" : e.dating ? "replies" : ""].filter(Boolean).join(" · ");
    return `<li><button type="button" data-h="${esc(e.id)}"><span class="h-icon">${HIST_ICON[e.kind] || HIST_ICON.meeting}</span><span><span class="h-title">${esc(e.title || "Conversation")}</span><br><span class="h-sub">${esc(sub)}</span></span>${score ? `<span class="h-score">${esc(score.value.toFixed(1))}</span>` : "<span></span>"}</button></li>`;
  }).join("");
  $$("#histList button[data-h]").forEach((b) => b.addEventListener("click", () => showHistory(b.dataset.h)));
}
function histText(e) {
  const out = [e.title || "Conversation", new Date(e.date).toLocaleString("en-GB"), ""];
  const score = e.score || (e.dating && e.dating.score);
  if (score) { out.push(`Score: ${score.value.toFixed(1)}/10. ${score.verdict}`); score.good.forEach((g) => out.push(`+ ${g}`)); score.work.forEach((g) => out.push(`- ${g}`)); out.push(""); }
  if (e.prep) out.push(prepText(e.prep), "");
  if (e.dating) {
    const d = e.dating;
    if (d.read) out.push(d.read, "");
    (d.replies || []).forEach((r) => out.push(`${r.style}: ${r.text}`));
    if (d.askOut && d.askOut.text) out.push(`Asking them out: ${d.askOut.text}`);
    out.push("");
  }
  if (e.debrief) out.push(e.debrief);
  return out.join("\n").trim();
}
function showHistory(id) {
  const e = histAll().find((x) => x.id === id);
  if (!e) return;
  openHist = e;
  const score = e.score || (e.dating && e.dating.score);
  const body = $("#histBody");
  body.innerHTML = `<span class="eyebrow">${esc(CONVOS[e.kind] ? CONVOS[e.kind].eyebrow : "Conversation")} · ${esc(new Date(e.date).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }))}</span><h2>${esc(e.title || "Conversation")}</h2>`
    + (e.dating ? readouts({ temperature: e.dating.temperature, score: e.dating.score }) : score ? readouts({ score }).replace("Your texting score", "How you did") : "")
    + (e.dating && (e.dating.replies || []).length ? `<h4>Replies</h4><div class="plain">${esc(e.dating.replies.map((r) => `${r.style}: ${r.text}`).join("\n"))}${e.dating.askOut && e.dating.askOut.text ? esc(`\nAsking them out: ${e.dating.askOut.text}`) : ""}</div>` : "")
    + (e.prep ? `<h4>${e.prep.kind === "tricky" ? "Your conversation prep" : "Your interview prep"}</h4><div class="plain">${esc(prepText(e.prep))}</div>` : "")
    + (e.debrief ? `<h4>Debrief</h4><div class="debrief" id="histDebrief"></div>` : "");
  if (e.debrief) renderDebrief($("#histDebrief"), e.debrief);
  const sh = $("#shareScore", body);
  if (sh) sh.addEventListener("click", () => {
    const k = e.kind === "dating" ? ["MY TEXTING SCORE", "My texting score"] : (HYD_TITLE[e.kind] || HYD_TITLE.meeting);
    shareCard(e.dating ? e.dating : { score }, k[0], k[1]);
  });
  $("#histDialog").showModal();
}

function pickConvo(key) {
  const c = CONVOS[key];
  if (!c) return;
  convo = key; store.set("convo", key); curHist = null;
  $("#homePick").hidden = true; $("#prepHead").hidden = false; $("#setupGrid").hidden = false;
  $("#prepEyebrow").textContent = c.eyebrow; $("#prepH1").textContent = c.h1;
  if (c.start) $("#startBtn").textContent = c.start;
  $("#doneEyebrow").textContent = c.ended || "Finished";
  setAfMode(c.panel);
  if (!(account && account.edition === "client")) $("#consentText").textContent = key === "listen"
    ? "It's a recording or a talk, or everyone taking part knows an AI assistant is listening."
    : "Everyone taking part knows an AI assistant is listening.";
  if (key === "listen") {
    $("#briefPaste").placeholder = "Paste the podcast, video or talk description. Saywell fills in the brief below.";
    if (!$("#goal").value.trim()) $("#goal").value = "I'm listening along. Suggest questions worth asking, and help me capture the ideas, people and books mentioned.";
    if (!$("#ourSide").value.trim()) $("#ourSide").value = "You (listening)";
  } else {
    $("#briefPaste").placeholder = "Paste a calendar invite, an email thread, someone's profile or a podcast description, or add files. Saywell fills in the brief below.";
  }
  drawSteps("setup");
  window.scrollTo(0, 0);
}
function goHome() {
  convo = null; curHist = null;
  drawHistory();
  $("#homePick").hidden = false; $("#prepHead").hidden = true; $("#setupGrid").hidden = true;
  drawSteps("setup");
  window.scrollTo(0, 0);
}

/* ---------- start ---------- */
async function start(opts = {}) {
  const msg = $("#startMsg"); msg.textContent = "";
  if (!$("#consent").checked) { msg.textContent = "Tick the box to confirm everyone knows an AI assistant is listening."; return; }
  const m = mode();
  // Chrome's share picker comes as a surprise, so show what it looks like first (until the person says they know).
  if (m === "call" && !opts.guided && !store.get("skipShareGuide", false)) {
    $("#shareGuide").hidden = false; $("#startBtn").hidden = true;
    $("#shareGo").focus();
    return;
  }
  $("#shareGuide").hidden = true; $("#startBtn").hidden = false;
  let tab = null, mic = null;
  $("#startBtn").disabled = true;
  try {
    // Language-pack downloads and screen sharing both need the click, so start the download without waiting for it.
    const wantLocal = speechChoice() === "local";
    const localReady = wantLocal ? ensureLocal(speechLang()) : Promise.resolve(false);
    if (m === "call") {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw Object.assign(new Error("Sharing a meeting tab needs Chrome or Edge on a computer. Use “In the room” on this device."), { friendly: true });
      tab = await getMeetingTab();
    }
    mic = await getMic();
    const session = await api("/api/sessions/start", { kind: "live" });
    const useLocal = wantLocal && (await localReady);
    // A browser with on-device speech never falls back to the paid service: wait for the speech pack instead.
    if (wantLocal && !useLocal) throw Object.assign(new Error(account.edition === "client" ? "On-device speech isn't ready in this browser. Choose your organisation's speech server instead." : "The free speech pack is still downloading. Try again in a minute."), { friendly: true });
    await begin({ m, tab, mic, session, engineName: useLocal ? "local" : "cloud" });
  } catch (e) {
    [tab, mic].forEach((s) => s && s.getTracks().forEach((t) => t.stop()));
    $("#startBtn").disabled = false;
    if (e.code === "no-audio") msg.textContent = "No meeting audio came through. Share the meeting tab again and tick “Also share tab audio”.";
    else if (e.name === "NotAllowedError") msg.textContent = m === "call" ? "Sharing was cancelled or blocked. Click Start and choose the meeting tab." : "Microphone access was blocked. Allow it in the address bar and try again.";
    else if (e.status === 402) { msg.innerHTML = `${esc(e.message)} <a href="#account">See plans</a>`; }
    else msg.textContent = e.friendly || e.status ? e.message : "Couldn't start. Check your mic and try again.";
  }
}

async function begin({ m, tab, mic, session, engineName }) {
  const b = brief();
  const engine = new AdvisorEngine({ sensitivity: sens, audience: b.audience, mode: m });
  const ctx = await audioContext();
  const t0 = performance.now();
  M = { state: "live", mode: m, brief: b, engine, ctx, tab, mic, sessionId: session.id, startedAt: Date.now(), t0,
        streams: {}, partial: {}, thinking: false, timers: [], pip: null, ended: false, debrief: "", engineName,
        summary: null, summaryAt: 0, summaryTurns: 0, summarising: false, explainCache: new Map(),
        moments: [], pipClosedByUser: false };
  const now = () => (performance.now() - t0) / 1000;
  M.now = now;

  $("#transcript").innerHTML = `<li class="empty">Listening. The transcript appears here as people speak.</li>`;
  $("#log").innerHTML = ""; renderHud(); renderStats();
  $("#sofarPoints").innerHTML = ""; $("#explainBox").hidden = true; $("#sofarWhen").textContent = "Summary appears after a minute or two.";
  $("#lvlThemWrap").hidden = m !== "call";
  $("#engineBadge").textContent = engineName === "local" ? "On-device speech" : account.edition === "client" ? "Office speech server" : "Cloud speech";
  show("live");

  const us = firstName(b.ourSide);
  const callbacks = (side, label) => ({
    onLevel: (rms) => { const el = $(side === "them" ? "#lvlThem" : "#lvlUs"); if (el) el.style.width = Math.min(100, rms * 600) + "%"; },
    onPartial: (text) => { M.partial[side] = text; if (text) engine.activity(side, now()); renderPartials(); },
    onTurn: ({ text, speaker, durationMs }) => {
      const end = now(), start = Math.max(0, end - (durationMs ? durationMs / 1000 : text.split(/\s+/).length / 2.6));
      const who = side === "us" ? us : side === "room" ? (speaker ? `Speaker ${speaker}` : "Room") : (speaker ? `${label} ${speaker}` : label);
      onTurn({ side, who, text, start, end });
    },
    onState: (s, detail, code) => {
      // If on-device speech can't handle this stream (for example two recognisers at once), move it to the cloud.
      if (s === "error" && M && M.state === "live" && M.streams[side] instanceof LocalSpeechStream && account.speech && account.speech.cloud) {
        swapToCloud(side, label, media(side));
        return;
      }
      setConn(side, s, detail);
    }
  });
  const media = (side) => (side === "them" ? tab : mic);
  const make = (kind, side, label) => kind === "local"
    ? new LocalSpeechStream({ media: media(side), lang: speechLang(), ctx, ...callbacks(side, label) })
    : new SpeechStream({ ctx, media: media(side), sessionId: session.id, stream: side, ...callbacks(side, label) });

  async function swapToCloud(side, label) {
    const old = M.streams[side];
    await old.stop();
    M.streams[side] = make("cloud", side, label);
    toast(`${side === "us" ? "Your mic" : side === "them" ? "Meeting audio" : "The room mic"} switched to cloud speech.`);
    $("#engineBadge").textContent = "Mixed speech";
    await M.streams[side].start();
  }
  M.labels = { us: undefined, them: "Them", room: undefined };

  const sides = m === "call" ? ["us", "them"] : ["room"];
  for (const side of sides) M.streams[side] = make(engineName, side, M.labels[side]);
  if (m === "call") tab.getVideoTracks().concat(tab.getAudioTracks()).forEach((t) => t.addEventListener("ended", () => M && M.state === "live" && end("Screen sharing stopped, so the meeting ended.")));
  for (const side of sides) await M.streams[side].start();

  // The adviser floats above the meeting by default, so cards are seen when they matter.
  $("#popPrompt").hidden = true;
  if (store.get("autoPop", true) && "documentPictureInPicture" in window) {
    openPip().catch(() => { if (M && M.state === "live" && !M.pip) $("#popPrompt").hidden = false; });
  }
  M.hb = startHeartbeat(session.id, (e) => { if (M && M.state === "live") end(e.message || "Session limit reached."); });
  M.timers.push(setInterval(() => {
    const t = now();
    $("#clock").textContent = mmss(t);
    const pc = M.pip && M.pip.document.getElementById("pClock"); if (pc) pc.textContent = mmss(t);
    const c = engine.tick(t);
    if (c) addCard(c);
    renderStats();
    maybeSummarise(t);
  }, 1000));
}

const conn = {};
function setConn(side, s, detail) {
  conn[side] = s;
  const vals = Object.values(conn);
  const text = vals.includes("error") ? (detail || "Speech connection lost.") : vals.includes("reconnecting") ? "Reconnecting…" : vals.includes("connecting") ? "Connecting…" : "";
  $("#connState").textContent = text;
  if (s === "error" && M && M.state === "live") toast(detail || "Speech connection lost.");
}

/* ---------- turns, cards, AI ---------- */
function onTurn(turn) {
  const r = M.engine.addTurn(turn);
  if (r.echo) return;
  const ol = $("#transcript");
  const empty = $(".empty", ol); if (empty) empty.remove();
  const li = document.createElement("li");
  li.className = turn.side;
  li.innerHTML = `<time>${mmss(turn.start)}</time><div><div class="who">${esc(turn.who)}</div><div>${esc(turn.text)}</div></div>`;
  const firstPartial = $("li.partial", ol);
  ol.insertBefore(li, firstPartial);
  autoscroll();
  r.cards.forEach(addCard);
  if (r.askLLM) askAdviser(r.hint);
  renderStats();
}

function renderPartials() {
  const ol = $("#transcript");
  $$("li.partial", ol).forEach((li) => li.remove());
  for (const [side, text] of Object.entries(M.partial)) {
    if (!text) continue;
    const li = document.createElement("li"); li.className = `${side} partial`;
    li.innerHTML = `<time>${mmss(M.now())}</time><div><div class="who">${side === "us" ? esc(firstName(M.brief.ourSide)) : side === "room" ? "Room" : "Them"}</div><div>${esc(text)}</div></div>`;
    ol.appendChild(li);
  }
  autoscroll();
}
function autoscroll() { if (transcriptPick()) return; /* don't move text out from under a selection */ const ol = $("#transcript"); if (ol.scrollHeight - ol.scrollTop - ol.clientHeight < 160) ol.scrollTop = ol.scrollHeight; }

// What kind of conversation this is, so the live coach and the debrief coach for it.
const convoKind = () => (convo === "interview" ? "interview" : convo === "tricky" ? "tricky" : convo === "listen" ? "listen" : "meeting");
// How OUR SIDE is talking: their share of the conversation and how long they've been going without a break.
function delivery() {
  if (!M || M.mode !== "call") return undefined;
  const turns = M.engine.turns;
  let i = turns.length;
  while (i > 0 && turns[i - 1].side === "us") i--;
  const run = turns.slice(i);
  return { share: M.engine.share(), streak: run.length ? Math.max(0, run[run.length - 1].end - run[0].start) : 0 };
}
async function askAdviser(hint) {
  if (M.thinking) return;
  const t = M.now();
  M.engine.markLLM(t);
  M.thinking = true; renderHud();
  try {
    const { card, skipped } = await api("/api/advise", {
      sessionId: M.sessionId, brief: M.brief, mode: M.mode, kind: convoKind(),
      transcript: M.engine.transcript(60), shown: M.engine.cards.map((c) => c.text), hint, delivery: delivery()
    });
    if (skipped === "fair-use" && M && !M.fairUseNoted) { M.fairUseNoted = true; toast("You've reached this month's AI allowance, so AI cards have paused. The transcript and rule-based nudges carry on."); }
    if (M && M.state === "live") { const c = M.engine.acceptAICard(card, M.now()); if (c) addCard(c); }
  } catch (e) {
    if (e.status === 503) toast("AI cards aren't available right now. Rule-based nudges still work.");
  } finally {
    if (M) { M.thinking = false; renderHud(); }
  }
}

/* ---------- running summary ("So far") and term look-ups ---------- */
const SUMMARY_EVERY = 75;          // seconds between refreshes, once there's something new
function maybeSummarise(t) {
  if (!M || M.state !== "live" || M.summarising) return;
  const turns = M.engine.turns;
  const fresh = turns.slice(M.summaryTurns);
  const words = fresh.reduce((n, x) => n + x.w, 0);
  if (words < 40 || t - M.summaryAt < (M.summary ? SUMMARY_EVERY : 45)) return;
  M.summarising = true;
  const upto = turns.length;
  const recent = fresh.map((x) => `${mmss(x.start)} ${x.who}: ${x.text}`).join("\n");
  api("/api/summary", { sessionId: M.sessionId, brief: M.brief, previous: M.summary, recent })
    .then(({ summary }) => {
      if (!M || !summary) return;
      M.summary = summary; M.summaryAt = M.now(); M.summaryTurns = upto;
      renderSummary();
    })
    .catch(() => {})
    .finally(() => { if (M) { M.summarising = false; if (!M.summary) M.summaryAt = M.now(); } });
}

function highlight(point, terms) {
  // Escape first, then wrap each term (longest first) in a button the person can click.
  let html = esc(point);
  const sorted = [...terms].sort((a, b) => b.term.length - a.term.length);
  const used = new Set();
  for (const t of sorted) {
    const safe = esc(t.term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[^\\w>"=])(${safe})(?![\\w<"])`, "i");   // never inside a tag or attribute
    if (used.has(t.term.toLowerCase()) || !re.test(html)) continue;
    html = html.replace(re, (m, pre, word) => `${pre}<button type="button" class="term" data-term="${esc(t.term)}" data-kind="${esc(t.kind)}">${word}</button>`);
    used.add(t.term.toLowerCase());
  }
  return html;
}

function renderSummary() {
  const { points, terms } = M.summary;
  const old = new Set($$("#sofarPoints li").map((li) => li.dataset.p));
  $("#sofarPoints").innerHTML = points.map((p) => `<li data-p="${esc(p)}" class="${old.has(p) ? "" : "fresh"}">${highlight(p, terms)}</li>`).join("");
  $("#sofarWhen").textContent = `Updated ${mmss(M.now())}. Tap an underlined term to learn more.`;
  renderPipSofar();
  $$("#sofarPoints .term").forEach((b) => b.addEventListener("click", () => explain(b.dataset.term, b.dataset.kind)));
}

/* ---------- look up any word or phrase in the transcript ---------- */
function transcriptPick() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0), tx = $("#transcript");
  if (!tx.contains(r.commonAncestorContainer)) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim().replace(/^[^\p{L}\p{N}$£€]+|[^\p{L}\p{N}%]+$/gu, "");
  if (text.length < 2 || text.length > 60) return null;
  const node = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
  const li = node && node.closest("li");
  const line = li ? li.innerText.replace(/\s+/g, " ").trim().slice(0, 600) : "";
  return { text, rect: r.getBoundingClientRect(), line };
}
let picked = null;
function placeAskBubble() {
  const b = $("#askBubble");
  picked = M && M.state === "live" ? transcriptPick() : null;
  if (!picked) { b.hidden = true; return; }
  b.textContent = `? Look up “${picked.text.length > 24 ? picked.text.slice(0, 23) + "…" : picked.text}”`;
  b.hidden = false;
  const w = b.offsetWidth;
  b.style.left = Math.max(8, Math.min(innerWidth - w - 8, picked.rect.left + picked.rect.width / 2 - w / 2)) + "px";
  b.style.top = Math.max(8, picked.rect.top - 44) + "px";
}
function askAboutPick() {
  if (!picked || !M) return;
  const { text, line } = picked;
  $("#askBubble").hidden = true;
  window.getSelection().removeAllRanges();
  explain(text, /^[\d\s$£€%.,kKmMbB]+$/.test(text) ? "number" : "other", line);
}

async function explain(term, kind, focus) {
  const box = $("#explainBox");
  box.hidden = false;
  $("#sofarBox").open = true;
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  const key = term.toLowerCase();
  const head = `<div class="x-head"><strong>${esc(term)}</strong><button class="chip" type="button" id="explainClose">Close</button></div>`;
  const wire = () => { const c = $("#explainClose"); if (c) c.addEventListener("click", () => { box.hidden = true; }); };
  if (M.explainCache.has(key)) { box.innerHTML = head + M.explainCache.get(key); wire(); return; }
  box.innerHTML = head + `<div class="muted">Looking it up…</div>`; wire();
  try {
    const recent = M.engine.turns.slice(-12).map((x) => `${x.who}: ${x.text}`).join("\n");
    const context = focus ? `The line it was picked from: ${focus}\n\n${recent}` : recent;
    const r = await api("/api/explain", { sessionId: M.sessionId, brief: M.brief, term, kind, context });
    const body = `${r.what ? `<div>${esc(r.what)}</div>` : ""}${r.why ? `<div class="muted">${esc(r.why)}</div>` : ""}`
      + (r.ask ? `<div class="x-ask"><span class="eyebrow">You could ask</span><div>${esc(r.ask)}</div></div>` : "")
      + (r.sources && r.sources.length ? `<div class="x-src">From the web: ${r.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`).join("")}</div>` : "")
      + (r.docs && r.docs.length ? `<div class="x-src">From: ${r.docs.map((d) => esc(d)).join(", ")}</div>` : "");
    M.explainCache.set(key, body);
    if (!box.hidden && box.querySelector("strong") && box.querySelector("strong").textContent === term) { box.innerHTML = head + body; wire(); }
  } catch (e) {
    box.innerHTML = head + `<div class="muted">${esc(e.message || "Couldn't look that up just now.")}</div>`; wire();
  }
}

function addCard(c) {
  renderHud(c, true);
  const li = document.createElement("li");
  li.innerHTML = `<div class="meta"><span><span class="dot d-${c.type}"></span>${KINDS[c.type] || c.type}${c.origin === "ai" ? " · AI" : ""}</span><span>${mmss(c.t)}</span></div>
    <div>${esc(c.text)}</div>${c.why ? `<div class="why">${esc(c.why)}</div>` : ""}${c.source ? `<div class="why">${c.fromDocs ? "From" : "From your notes"}: ${esc(c.source)}</div>` : ""}
    <div style="display:flex;gap:6px"><button class="chip" type="button" data-v="up" aria-pressed="false">Useful</button><button class="chip" type="button" data-v="down" aria-pressed="false">Noise</button></div>`;
  li.dataset.card = c.id;
  $$("button[data-v]", li).forEach((b) => b.addEventListener("click", () => giveFeedback(c, b.dataset.v)));
  $("#log").prepend(li);
  if (navigator.vibrate) navigator.vibrate(30);
}

function giveFeedback(c, v) {
  const before = c.fb;
  M.engine.feedback(c.id, v);
  const li = $(`#log li[data-card="${c.id}"]`);
  if (li) $$("button[data-v]", li).forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.v === c.fb)));
  if (c.fb && c.fb !== before) api("/api/feedback", { type: c.type, origin: c.origin === "ai" ? "ai" : "rule", value: c.fb }).catch(() => {});
  renderStats(); renderPipFeedback();
}

/* ---------- saved moments (the star) ---------- */
function saveMoment() {
  if (!M || M.state !== "live") return;
  const t = M.now();
  const said = M.engine.turns.slice(-3).map((x) => `${x.who}: ${x.text}`).join(" / ").slice(-500)
    || Object.values(M.partial).filter(Boolean).join(" ").slice(-300);
  const card = M.engine.cards.length ? M.engine.cards[M.engine.cards.length - 1].text : "";
  M.moments.push({ t, said, card });
  const li = document.createElement("li");
  li.className = "moment";
  li.innerHTML = `<div class="meta"><span>★ Saved moment</span><span>${mmss(t)}</span></div><div>${esc(said || "Saved here.")}</div>`;
  $("#log").prepend(li);
  const n = M.moments.length;
  for (const doc of [document, M.pip && M.pip.document]) {
    const b = doc && doc.getElementById(doc === document ? "starBtn" : "pStar");
    if (!b) continue;
    b.textContent = `★ Saved (${n})`; b.classList.add("saved");
    setTimeout(() => { b.textContent = doc === document ? "★ Save moment" : "★ Save"; b.classList.remove("saved"); }, 1400);
  }
  if (navigator.vibrate) navigator.vibrate(20);
}

function hudHtml(card) {
  if (M && M.thinking && !card) return { cls: "hud thinking", html: `<span class="kind"><i></i>Adviser · AI</span><span class="txt">Reading the room</span>` };
  if (!card) return { cls: "hud idle", html: `<span class="kind"><i></i>Adviser</span><span class="txt">Listening. Quiet until something matters.</span>` };
  return { cls: "hud", html: `<span class="kind k-${card.type}"><i></i>${KINDS[card.type] || "Adviser"}${card.origin === "ai" ? " · AI" : ""}</span><span class="txt">${esc(card.text)}</span>${card.why ? `<span class="why">${esc(card.why)}</span>` : ""}` };
}
function renderHud(card, fresh) {
  const latest = card || (M && M.engine.cards[M.engine.cards.length - 1]);
  const { cls, html } = hudHtml(M && M.thinking && !card ? null : latest);
  for (const el of [$("#hud"), M && M.pip && M.pip.document.getElementById("hud")]) {
    if (!el) continue;
    el.className = cls + (fresh ? " fresh" : ""); el.innerHTML = html;
  }
  renderPipFeedback();
}

function renderStats() {
  if (!M) return;
  const e = M.engine;
  const share = e.share();
  $("#stShare").textContent = M.mode === "call" ? share + "%" : "n/a";
  $("#shareBar").style.width = (M.mode === "call" ? share : 0) + "%";
  $("#stQs").textContent = M.mode === "call" ? e.usQs : "n/a";
  $("#stCards").textContent = e.cards.length;
  $("#stFb").textContent = `${e.fb.up} / ${e.fb.down}`;
  const ol = $("#openq"), open = e.openQuestions();
  ol.innerHTML = open.length ? "" : `<li style="border-color:var(--rule);color:var(--muted)">${M.mode === "call" ? "None right now." : "Tracked on calls only."}</li>`;
  open.slice(-5).forEach((q) => { const li = document.createElement("li"); li.innerHTML = `${esc(q.text)}<small>${esc(q.by)} · ${mmss(q.t)} · ${q.turns} of your turns since</small>`; ol.appendChild(li); });
}

/* ---------- floating adviser over the meeting (Chrome's Document Picture-in-Picture) ---------- */
const PIP_CSS = `
  body { margin: 0; background: #121414; color: #f2f4f1; font-family: var(--font-body, system-ui); display: flex; flex-direction: column; height: 100vh; }
  .p-top { display: flex; align-items: center; gap: 10px; padding: 10px 14px 0; font: 500 11px/1 var(--font-mono, monospace); letter-spacing: .1em; text-transform: uppercase; color: #8b938e; }
  .p-top .rec { display: inline-flex; gap: 6px; align-items: center; color: #ff6a52; }
  .p-top .rec i { width: 7px; height: 7px; border-radius: 50%; background: currentColor; animation: blink 1.6s infinite; }
  @keyframes blink { 50% { opacity: .35; } }
  .p-star { margin-left: auto; font: 600 13px/1 var(--font-body, system-ui); letter-spacing: 0; text-transform: none; color: #121414; background: #f2f4f1; border: 0; border-radius: 999px; padding: 7px 12px; cursor: pointer; }
  .p-star.saved { background: #f5c451; }
  #hud { box-shadow: none; border: 0; border-radius: 0; background: transparent; padding: 10px 14px 6px; min-height: 0; }
  #hud .txt { font-size: 19px; }
  .p-fb { display: flex; gap: 6px; padding: 0 14px 8px; }
  .p-fb button { font: 500 12px/1 var(--font-body, system-ui); background: transparent; color: #a9b0ab; border: 1px solid rgba(255,255,255,.16); border-radius: 999px; padding: 5px 10px; cursor: pointer; }
  .p-fb button[aria-pressed="true"] { background: #f2f4f1; color: #121414; }
  .p-sofar { margin-top: auto; border-top: 1px solid rgba(255,255,255,.1); padding: 8px 14px 12px; font-size: 13px; color: #c9cfcb; }
  .p-sofar b { display: block; font: 500 10px/1 var(--font-mono, monospace); letter-spacing: .12em; text-transform: uppercase; color: #8b938e; margin-bottom: 6px; }
  .p-sofar ul { margin: 0; padding-left: 16px; display: grid; gap: 3px; }
  [hidden] { display: none !important; }
`;

async function openPip() {
  if (!M || M.pip) return;
  const pip = await window.documentPictureInPicture.requestWindow({ width: 400, height: 300 });
  // Copy the page's own CSS rules in (more reliable than re-linking the stylesheet), then the window's layout.
  let css = "";
  for (const sheet of document.styleSheets) { try { css += [...sheet.cssRules].map((r) => r.cssText).join("\n"); } catch { /* cross-origin font CSS */ } }
  const st = pip.document.createElement("style"); st.textContent = css + "\n" + PIP_CSS; pip.document.head.appendChild(st);
  pip.document.title = "Saywell";
  pip.document.body.innerHTML = `
    <div class="p-top"><span class="rec"><i></i>Live</span><span id="pClock">${mmss(M.now())}</span>
      <button class="p-star" id="pStar" type="button" title="Save this moment for the debrief (S)">★ Save</button></div>
    <div id="hud" class="hud idle"></div>
    <div class="p-fb" id="pFb" hidden><button type="button" data-v="up">Useful</button><button type="button" data-v="down">Noise</button></div>
    <div class="p-sofar" id="pSofar" hidden><b>So far</b><ul id="pSofarList"></ul></div>`;
  pip.document.getElementById("pStar").addEventListener("click", saveMoment);
  pip.document.querySelectorAll("#pFb button").forEach((b) => b.addEventListener("click", () => {
    const c = M && M.engine.cards[M.engine.cards.length - 1]; if (c) giveFeedback(c, b.dataset.v);
  }));
  pip.document.addEventListener("keydown", (e) => { if (e.key === "s" || e.key === "S") saveMoment(); });
  M.pip = pip; renderHud(); renderPipSofar();
  $("#popBtn").textContent = "Close floating adviser"; $("#popPrompt").hidden = true;
  pip.addEventListener("pagehide", () => {
    if (!M) return;
    M.pip = null; $("#popBtn").textContent = "Float the adviser";
    if (M.state === "live") M.pipClosedByUser = true;
  });
}

function renderPipFeedback() {
  const fb = M && M.pip && M.pip.document.getElementById("pFb");
  if (!fb) return;
  const c = M.engine.cards[M.engine.cards.length - 1];
  fb.hidden = !c;
  if (c) fb.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === c.fb)));
}

function renderPipSofar() {
  const box = M && M.pip && M.pip.document.getElementById("pSofar");
  if (!box) return;
  const pts = M.summary ? M.summary.points.slice(-2) : [];
  box.hidden = !pts.length;
  M.pip.document.getElementById("pSofarList").innerHTML = pts.map((p) => `<li>${esc(p)}</li>`).join("");
}

async function togglePip() {
  if (!M) return;
  if (!("documentPictureInPicture" in window)) { toast("The floating adviser needs Chrome or Edge on a computer."); return; }
  if (M.pip) { M.pip.close(); store.set("autoPop", false); return; }
  store.set("autoPop", true);
  try { await openPip(); } catch { toast("Couldn't open the floating adviser. Try the button again."); }
}

/* ---------- end, debrief, reset ---------- */
async function end(reason) {
  if (!M || M.state !== "live") return;
  M.state = "done";
  M.timers.forEach(clearInterval);
  await Promise.all(Object.values(M.streams).map((s) => s.stop()));
  [M.tab, M.mic].forEach((s) => s && s.getTracks().forEach((t) => t.stop()));
  if (M.pip) M.pip.close();
  M.ctx.close().catch(() => {});
  M.hb && M.hb.stop();
  if (reason) toast(reason);
  const logDone = $("#logDone"); logDone.innerHTML = "";
  M.engine.cards.forEach((c) => { const li = document.createElement("li"); li.innerHTML = `<div class="meta"><span><span class="dot d-${c.type}"></span>${KINDS[c.type]}</span><span>${mmss(c.t)}</span></div><div>${esc(c.text)}</div>`; logDone.appendChild(li); });
  show("done");
  // Client edition: people outside management keep their own debrief only.
  const limited = account.edition === "client" && !account.isManager;
  $("#copyTranscript").hidden = limited;
  $("#dlAll").textContent = limited ? "Download debrief" : "Download debrief and transcript";
  M.limited = limited;
  if (!limited && histOn()) $("#doneNotice").textContent = "Saywell doesn't keep this conversation on its servers. Your debrief and score are saved in this browser under Your conversations. The transcript isn't, so copy or download it now if you want it.";
  writeDebrief();
  howYouDid();
  api("/api/me").then((me) => usageLine(me)).catch(() => {});
}

// Models sometimes add markdown (**Heading**, # Heading) despite being asked for plain text.
export function plainDebrief(t) {
  return String(t).replace(/^#{1,6}\s+/gm, "").replace(/\*\*(.+?)\*\*/g, "$1").replace(/^\*\s+/gm, "- ");
}
function renderDebrief(box, text) {
  const lines = plainDebrief(text).split("\n");
  box.innerHTML = lines.map((l) => {
    const t = l.trim();
    if (!t) return "<br>";
    if (/^- /.test(t)) return `<div class="db-item">${esc(t.slice(2))}</div>`;
    const heading = t.length < 60 && !/[.?!]$/.test(t) && !/:\s/.test(t);
    return heading ? `<div class="db-head">${esc(t)}</div>` : `<div>${esc(t)}</div>`;
  }).join("");
}

async function writeDebrief() {
  const box = $("#debrief");
  if (!M || !M.engine.turns.length) { box.innerHTML = `<span class="muted">Nothing was said, so there's nothing to debrief.</span>`; return; }
  box.textContent = "Writing the debrief…";
  $("#redoDebrief").disabled = true;
  try {
    const res = await fetch("/api/debrief", {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
      body: JSON.stringify({ brief: M.brief, transcript: M.engine.plainTranscript(), cards: M.engine.cards.map((c) => `${mmss(c.t)} ${c.text}`),
        summary: M.summary ? M.summary.points : undefined,
        moments: M.moments.length ? M.moments.map((x) => ({ t: mmss(x.t), said: x.said, card: x.card })) : undefined, kind: convoKind(),
        // Client edition: the server saves the meeting for management once the debrief is written (only the first time).
        save: account.edition === "client" && !M.saved, title: $("#meetingTitle").value.trim() })
    });
    if (!res.ok || !res.body) { let m = "Couldn't write the debrief. Try again."; try { m = (await res.json()).error || m; } catch { /* keep default */ } box.textContent = m; return; }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let text = "";
    for (;;) { const { done, value } = await reader.read(); if (done) break; text += dec.decode(value, { stream: true }); renderDebrief(box, text); }
    if (!text.trim()) { box.textContent = "The debrief came back empty. Press “Write the debrief again”."; return; }
    text = plainDebrief(text);
    M.debrief = text;
    if (text.trim()) histSave({ title: (histAll().find((x) => x.id === curHist) || {}).title || histTitle(CONVOS[convo] ? CONVOS[convo].eyebrow : "Meeting"), debrief: text });
    if (/\[Saved for management\]/.test(text)) M.saved = true;
  } catch { box.textContent = "Couldn't write the debrief. Check your connection and try again."; }
  finally { $("#redoDebrief").disabled = false; }
}

function reset() {
  M = null;   // drop the meeting from memory
  $("#transcript").innerHTML = ""; $("#log").innerHTML = ""; $("#logDone").innerHTML = ""; $("#debrief").textContent = "";
  $("#startBtn").disabled = false; $("#startMsg").textContent = ""; $("#consent").checked = false;
  show("setup");
  goHome();
}
