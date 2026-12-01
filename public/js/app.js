// App shell: one account, several tools.
import { api, $, $$, esc, toast } from "./api.js";
import { initLive, usageLine } from "./live.js";
import { initDictate, usage as dictateUsage } from "./dictate.js";

let me = null;
const PLAN_COPY = {
  free: { name: "Free", price: "£0", per: "", bullets: ["3 meetings a month, 45 minutes each", "60 minutes of dictation", "Debrief after every meeting"] },
  pro:  { name: "Pro", price: "£12", per: "a month", bullets: ["Up to 20 hours of meetings a month", "20 hours of dictation", "High-accuracy speech option", "Pop-out card over your call"] },
  team: { name: "Team", price: "£20", per: "per seat a month", bullets: ["Everything in Pro", "Shared briefs for pitches", "Priority support"] }
};

function route() {
  const tab = (location.hash || "#live").slice(1);
  const view = ["live", "dictate", "account"].includes(tab) ? tab : "live";
  for (const v of ["live", "dictate", "account"]) $(`#view-${v}`).hidden = v !== view;
  $$(".tabs a").forEach((a) => a.setAttribute("aria-current", a.dataset.tab === view ? "page" : "false"));
  if (view === "account") renderAccount();
}

function renderAccount() {
  $("#acctEmail").textContent = me.email;
  const live = me.usage.live, dict = me.usage.dictate;
  const bar = (used, limit) => `<div class="usage-bar"><i style="width:${Math.min(100, limit ? used / limit * 100 : 0)}%"></i></div>`;
  $("#usagePanel").innerHTML = `<h3>This month</h3>
    <div class="label">Meetings</div>${bar(live.used, live.limit)}<div class="note" style="margin:0 0 12px">${live.kind === "sessions" ? `${live.used} of ${live.limit} free meetings used` : `${live.used} of ${live.limit} minutes used`}</div>
    <div class="label">Dictation</div>${bar(dict.used, dict.limit)}<div class="note" style="margin:0">${dict.used} of ${dict.limit} minutes used</div>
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

function refresh() {
  $("#planBadge").textContent = PLAN_COPY[me.plan].name;
  $("#planBadge").className = "badge" + (me.plan !== "free" ? " pro" : "");
  usageLine(me); dictateUsage(me);
  if (location.hash === "#account") renderAccount();
}

/* ---------- boot ---------- */
async function boot() {
  me = await api("/api/me");
  $$("[data-appname]").forEach((el) => { el.textContent = me.appName; });
  document.title = me.appName;
  initLive(me); initDictate(me);
  refresh();
  route();
  window.addEventListener("hashchange", route);

  $("#manageBilling").addEventListener("click", async () => {
    try { const { url } = await api("/api/billing/portal", {}); window.location.href = url; }
    catch (e) { $("#billMsg").className = "msg err"; $("#billMsg").textContent = e.message; }
  });
  $("#signOut").addEventListener("click", async () => { await api("/api/auth/logout", {}); location.href = "/"; });
  $("#deleteAcct").addEventListener("click", () => { $("#deleteConfirm").hidden = false; });
  $("#deleteNo").addEventListener("click", () => { $("#deleteConfirm").hidden = true; });
  $("#deleteYes").addEventListener("click", async () => {
    try { await api("/api/account", undefined, "DELETE"); location.href = "/?deleted=1"; }
    catch (e) { $("#deleteConfirm").hidden = true; $("#billMsg").className = "msg err"; $("#billMsg").textContent = e.message; }
  });
}

boot().catch((e) => { if (e.status !== 401) toast(e.message); });
