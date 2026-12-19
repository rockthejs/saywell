// App shell: one account, several tools.
import { api, $, $$, esc, toast, store } from "./api.js";
import { initLive, usageLine } from "./live.js";
import { initDictate, usage as dictateUsage } from "./dictate.js";
import { initMeetings, showMeetings } from "./meetings.js";
import { initInstallTip } from "./install.js";

let me = null;
const PLAN_COPY = {
  free: { name: "Free", price: "£0", per: "", bullets: ["2 live conversations a month, up to 20 minutes each", "Dating replies and your texting score, 5 a day", "1 job interview prep a month, with company news", "3 Tricky talk preps a month", "Debrief and score after every conversation", "60 minutes of dictation"] },
  pro:  { name: "Pro", price: "£19", per: "a month", yearly: "£120", bullets: ["20 hours of live help a month", "Unlimited interview prep, Tricky talk and Dating replies", "Sharper AI for Dating replies", "20 hours of dictation", "A generous monthly AI allowance (fair use)"] }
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
    $("#plans").innerHTML = ""; $("#planTerms").hidden = true; $("#manageBilling").hidden = true; $("#dataLink").hidden = true;
    return;
  }
  const live = me.usage.live, dict = me.usage.dictate;
  const pct = (used, limit) => Math.min(100, limit ? Math.round(used / limit * 100) : 0);
  const meter = (label, value, used, limit, foot) => `<div class="u-meter"><div class="u-label">${label}</div><div class="meter-num">${value}</div><div class="usage-bar"><i style="width:${pct(used, limit)}%"></i></div><div class="note">${foot}</div></div>`;
  const fu = me.fairUse && !me.fairUse.unlimited ? me.fairUse : null;
  const resets = fu ? new Date(fu.resetsOn).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) : "";
  $("#usagePanel").innerHTML = `<div class="usage-head"><h3>This month</h3>${me.periodEnd ? `<span class="note">Renews ${new Date(me.periodEnd).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}</span>` : resets ? `<span class="note">Resets ${resets}</span>` : ""}</div>
    <div class="u-meters">
      ${live.kind === "sessions" ? meter("Conversations", `${live.used}<small> of ${live.limit}</small>`, live.used, live.limit, `Up to ${live.sessionMinutes || 20} minutes each`) : meter("Live help", `${Math.round(live.used / 60 * 10) / 10}<small> of ${live.limit / 60} hrs</small>`, live.used, live.limit, `${live.used} minutes used`)}
      ${(dict.limit >= 600 ? meter("Dictation", `${Math.round(dict.used / 6) / 10}<small> of ${Math.round(dict.limit / 60)} hrs</small>`, dict.used, dict.limit, `${dict.used} minutes used`) : meter("Dictation", `${dict.used}<small> of ${dict.limit} min</small>`, dict.used, dict.limit, "Speak, get clean text"))}
      ${fu ? meter("AI allowance", `${fu.percent}<small>%</small>`, fu.percent, 100, "Cards, prep, replies, debriefs") : meter("AI allowance", "No limit", 0, 1, "Admin account")}
    </div>`;
  $("#adminLink").hidden = !me.isAdmin;
  const plans = $("#plans"); plans.innerHTML = "";
  const tick = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const gotPro = me.plan === "pro" || me.pro;
  for (const key of ["free", "pro"]) {
    const p = PLAN_COPY[key];
    const current = key === "pro" ? gotPro : !gotPro;
    const div = document.createElement("div");
    div.className = "plan-card " + key + (current ? " current" : "");
    div.innerHTML = `<div class="plan-top"><h3>${key === "pro" ? '<span class="strike">Free</span> ' : ""}${p.name}</h3>${current ? '<span class="plan-flag">Your plan</span>' : key === "pro" ? '<span class="plan-flag">Everything unlocked</span>' : ""}</div>
      <div class="price">${p.price}<small> ${p.per || "forever"}</small></div>${p.yearly ? `<p class="price-alt">or ${p.yearly} a year, just £10 a month</p>` : ""}
      <ul>${p.bullets.map((b) => `<li>${tick}<span>${esc(b)}</span></li>`).join("")}</ul>`;
    if (key === "pro") {
      const foot = document.createElement("div"); foot.className = "plan-foot";
      if (me.plan === "pro") foot.innerHTML = '<p>Thanks for backing Saywell. Manage or cancel any time below.</p>';
      else if (me.pro) foot.innerHTML = '<p>You have everything in Pro through your admin account.</p>';
      else {
        const ready = !!(me.paddle.pricePro && me.paddle.clientToken);
        const b = document.createElement("button"); b.className = "btn plan-cta"; b.type = "button";
        b.textContent = ready ? "Get Pro for £19 a month" : "Pro opens soon";
        b.disabled = !ready;
        b.addEventListener("click", () => checkout(me.paddle.pricePro));
        foot.append(b);
        if (ready && me.paddle.priceProYearly) {
          const y = document.createElement("button"); y.className = "btn ghost plan-cta-alt"; y.type = "button";
          y.textContent = "Or £120 a year (save £108)";
          y.addEventListener("click", () => checkout(me.paddle.priceProYearly));
          foot.append(y);
        }
        const n = document.createElement("p"); n.textContent = "14-day money-back guarantee on your first payment. Cancel any time."; foot.append(n);
      }
      div.append(foot);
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
  if (me.edition !== "client") initInstallTip();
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
