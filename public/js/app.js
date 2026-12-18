// App shell: one account, several tools.
import { api, $, $$, esc, toast, store } from "./api.js";
import { initLive, usageLine } from "./live.js";
import { initDictate, usage as dictateUsage } from "./dictate.js";
import { initMeetings, showMeetings } from "./meetings.js";

let me = null;
const PLAN_COPY = {
  free: { name: "Free", price: "£0", per: "", bullets: ["3 conversations a month, up to 30 minutes each", "Job interview prep with company news", "Debrief and score after every conversation", "60 minutes of dictation"] },
  pro:  { name: "Pro", price: "£12", per: "a month", bullets: ["Up to 20 hours of live help a month", "Tricky talk and Dating, with chat temperature and texting score", "High-accuracy speech option", "20 hours of dictation", "A generous monthly AI allowance (fair use)"] },
  team: { name: "Team", price: "£20", per: "per seat a month", bullets: ["Everything in Pro", "Shared briefs for pitches", "Priority support"] }
};

function route() {
  const tab = (location.hash || "#live").slice(1);
  const views = ["live", "dictate", "account"].concat(me.isManager ? ["meetings"] : [], me.edition === "client" ? [] : ["data"]);
  const view = views.includes(tab) ? tab : "live";
  for (const v of ["live", "dictate", "account", "meetings", "data"]) { const el = $(`#view-${v}`); if (el) el.hidden = v !== view; }
  if (view === "meetings") showMeetings();
  const tabFor = view === "data" ? "account" : view;
  $$(".tabs a").forEach((a) => a.setAttribute("aria-current", a.dataset.tab === tabFor ? "page" : "false"));
  window.scrollTo(0, 0);
  if (view === "account") renderAccount();
}

function renderAccount() {
  $("#acctEmail").textContent = me.email;
  if (me.edition === "client") {
    $("#usagePanel").innerHTML = `<h3>${esc(me.displayName || me.email)}</h3><p class="muted" style="margin:0">Signed in with your organisation's Open WebUI account${me.isManager ? ", with management access to saved meetings" : ""}. There are no plans or limits on this installation.</p>`;
    $("#plans").innerHTML = ""; $("#manageBilling").hidden = true; $("#deleteAcct").hidden = true;
    return;
  }
  const live = me.usage.live, dict = me.usage.dictate;
  const bar = (used, limit) => `<div class="usage-bar"><i style="width:${Math.min(100, limit ? used / limit * 100 : 0)}%"></i></div>`;
  $("#usagePanel").innerHTML = `<h3>This month</h3>
    <div class="label">Conversations</div>${bar(live.used, live.limit)}<div class="note" style="margin:0 0 12px">${live.kind === "sessions" ? `${live.used} of ${live.limit} free conversations used` : `${live.used} of ${live.limit} minutes used`}</div>
    <div class="label">Dictation</div>${bar(dict.used, dict.limit)}<div class="note" style="margin:0">${dict.used} of ${dict.limit} minutes used</div>
    ${me.fairUse && !me.fairUse.unlimited ? `<div class="label" style="margin-top:12px">AI allowance</div>${bar(me.fairUse.percent, 100)}<div class="note" style="margin:0">${me.fairUse.percent}% used. Covers cards, summaries, prep, replies and debriefs. Resets on ${new Date(me.fairUse.resetsOn).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.</div>` : ""}
    ${me.periodEnd ? `<p class="note">Your plan renews on ${new Date(me.periodEnd).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.</p>` : ""}`;
  const plans = $("#plans"); plans.innerHTML = "";
  for (const key of ["free", "pro", "team"]) {
    const p = PLAN_COPY[key], current = me.plan === key;
    const priceId = key === "pro" ? me.paddle.pricePro : key === "team" ? me.paddle.priceTeam : "";
    const div = document.createElement("div");
    div.className = "panel plan" + (current ? " current" : "");
    div.innerHTML = `<h3>${p.name}${current ? ' <span class="badge pro">Your plan</span>' : ""}</h3>
      <div class="price">${p.price}<small> ${p.per}</small></div><ul>${p.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`;
    if (!current && key !== "free") {
      const b = document.createElement("button"); b.className = "btn"; b.type = "button"; b.textContent = `Upgrade to ${p.name}`;
      b.disabled = !priceId || !me.paddle.clientToken;
      if (b.disabled) b.title = "Payments aren't set up on this server yet.";
      b.addEventListener("click", () => checkout(priceId));
      div.appendChild(b);
    }
    plans.appendChild(div);
  }
  $("#manageBilling").hidden = !me.canManageBilling;
}

/* ---------- Paddle checkout ---------- */
let paddleReady = null;
function loadPaddle() {
  if (paddleReady) return paddleReady;
  paddleReady = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    s.onload = () => {
      if (me.paddle.env === "sandbox") window.Paddle.Environment.set("sandbox");
      window.Paddle.Initialize({ token: me.paddle.clientToken, eventCallback: (e) => { if (e && e.name === "checkout.completed") afterCheckout(); } });
      resolve(window.Paddle);
    };
    s.onerror = () => { paddleReady = null; reject(new Error("Couldn't load checkout. Check your connection.")); };
    document.head.appendChild(s);
  });
  return paddleReady;
}
async function checkout(priceId) {
  try {
    const Paddle = await loadPaddle();
    Paddle.Checkout.open({ items: [{ priceId, quantity: 1 }], customer: { email: me.email }, customData: { user_id: me.userId }, settings: { displayMode: "overlay", theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" } });
  } catch (e) { $("#billMsg").className = "msg err"; $("#billMsg").textContent = e.message; }
}
async function afterCheckout() {
  $("#billMsg").className = "msg ok"; $("#billMsg").textContent = "Payment received. Switching on your plan…";
  for (let i = 0; i < 15; i++) {   // the webhook usually lands within a few seconds
    await new Promise((r) => setTimeout(r, 2000));
    const fresh = await api("/api/me").catch(() => null);
    if (fresh && fresh.plan !== "free") { me = fresh; refresh(); $("#billMsg").textContent = `You're on ${PLAN_COPY[me.plan].name}. Thank you.`; return; }
  }
  $("#billMsg").textContent = "Payment received. Your plan will switch on within a minute; refresh if it hasn't.";
}

/* ---------- greeting: the home page says hello like it knows you ---------- */
// The name is kept in this browser only, so the server still holds nothing but email, plan and usage.
const KIND_WORDS = { meeting: "a meeting", interview: "a job interview", tricky: "a tricky talk", dating: "dating replies", listen: "a listen and learn" };
function dayWord(d) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((today - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return "earlier today";
  if (days === 1) return "yesterday";
  if (days < 7) return "on " + new Date(d).toLocaleDateString("en-GB", { weekday: "long" });
  return "on " + new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}
function greet() {
  if (!$("#greet")) return;
  const now = new Date(), h = now.getHours();
  const name = store.get("name", "");
  const hello = h < 5 ? "Burning the midnight oil" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : h < 22 ? "Good evening" : "Late one";
  $("#readyLine").textContent = "Ready · " + now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  $("#whenWord").textContent = h >= 17 || h < 5 ? "next" : "today";
  const g = $("#greet");
  g.innerHTML = "";
  if (name) {
    g.append(hello + ", ");
    const n = document.createElement("button");
    n.type = "button"; n.className = "greet-name"; n.textContent = name; n.title = "Change what I call you";
    n.addEventListener("click", () => { $("#nameIn").value = name; $("#nameAsk").hidden = false; g.hidden = true; $("#nameIn").focus(); });
    g.append(n, ". Welcome back.");
  } else g.append(hello + ". Welcome back.");
  const asking = !name && !store.get("nameSkipped", false);
  $("#nameAsk").hidden = !asking;
  $('#nameAsk label').textContent = hello + ". What should I call you?";
  g.hidden = asking;
  const last = (store.get("history", []) || [])[0];
  $("#lastTime").hidden = !last;
  if (last) $("#lastTime").textContent = `Last time it was ${KIND_WORDS[last.kind] || "a conversation"} ${dayWord(last.date)}. Your notes are below.`;
  $("#whoAv").textContent = (name || me.email || "?").trim()[0].toUpperCase();
}

function refresh() {
  $("#whoEmail").textContent = me.email || "";
  greet();
  if (me.edition === "client") {
    $("#planBadge").textContent = me.isManager ? "Management" : "Team";
    $("#planBadge").className = "badge pro";
    return;
  }
  // An admin gets Pro without paying, so say Pro rather than a misleading Free.
  const shownPlan = me.plan === "free" && me.pro ? "pro" : me.plan;
  $("#planBadge").textContent = PLAN_COPY[shownPlan].name;
  $("#planBadge").className = "badge" + (shownPlan !== "free" ? " pro" : "");
  usageLine(me); dictateUsage(me);
  if (location.hash === "#account") renderAccount();
}

/* ---------- boot ---------- */
async function boot() {
  me = await api("/api/me");
  $$("[data-appname]").forEach((el) => { el.textContent = me.appName; });
  document.title = me.appName;
  initLive(me); initDictate(me);
  $("#nameAsk").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("#nameIn").value.trim().replace(/\s+/g, " ").slice(0, 30);
    if (v) store.set("name", v[0].toUpperCase() + v.slice(1));
    greet();
  });
  $("#nameSkip").addEventListener("click", () => { store.set("nameSkipped", true); greet(); });
  if (me.edition === "client") {
    $('.tabs a[data-tab="meetings"]').hidden = !me.isManager;
    if (me.isManager) initMeetings();
  }
  refresh();
  route();
  window.addEventListener("hashchange", route);

  $("#manageBilling").addEventListener("click", async () => {
    try { const { url } = await api("/api/billing/portal", {}); window.location.href = url; }
    catch (e) { $("#billMsg").className = "msg err"; $("#billMsg").textContent = e.message; }
  });
  $("#signOut").addEventListener("click", async () => { await api("/api/auth/logout", {}); location.href = "/"; });
  // Deleting an account lives on its own page and needs DELETE typed, so it can't happen by accident.
  $("#deleteType").addEventListener("input", (e) => { $("#deleteYes").disabled = e.target.value.trim().toUpperCase() !== "DELETE"; });
  $("#deleteYes").addEventListener("click", async () => {
    $("#deleteYes").disabled = true;
    try { await api("/api/account", undefined, "DELETE"); location.href = "/?deleted=1"; }
    catch (e) { $("#deleteMsg").className = "msg err"; $("#deleteMsg").textContent = e.message; $("#deleteYes").disabled = false; }
  });
  $("#clearDevice").addEventListener("click", () => {
    if (!confirm("Clear your conversation history, saved briefs and remembered CV from this browser?")) return;
    for (const k of ["history", "cv", "briefs", "brief", "datingAbout", "name", "nameSkipped"]) store.del(k);
    $("#deviceMsg").className = "msg ok"; $("#deviceMsg").textContent = "Cleared from this browser.";
  });
}

boot().catch((e) => { if (e.status !== 401) toast(e.message); });

// Installable app. The worker caches code only, never meeting content.
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
