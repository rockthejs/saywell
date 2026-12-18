import { api, $ } from "./api.js";

const msg = $("#msg");
const params = new URLSearchParams(location.search);
if (params.get("link") === "expired") { msg.className = "msg err"; msg.textContent = "That sign-in link has expired or was already used. Enter your email for a new one."; }
if (params.get("deleted")) { msg.className = "msg ok"; msg.textContent = "Your account has been deleted."; }

// Already signed in? Go straight to the app.
fetch("/api/me", { credentials: "same-origin" }).then((r) => { if (r.ok) location.href = "/app"; }).catch(() => {});

$("#signin").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#email").value.trim();
  msg.className = "msg";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg.className = "msg err"; msg.textContent = "That email doesn't look right. Check it and try again."; return; }
  $("#go").disabled = true;
  try {
    const r = await api("/api/auth/start", { email });
    msg.className = "msg ok";
    msg.textContent = `Check your inbox. We've sent a sign-in link to ${email}. It expires in 15 minutes.`;
    if (r.devLink) { const a = document.createElement("a"); a.href = r.devLink; a.textContent = " Dev mode: open the link."; msg.appendChild(a); }
  } catch (err) {
    msg.className = "msg err"; msg.textContent = err.message;
  } finally { $("#go").disabled = false; }
});

// "Sign in" and "Start free" both use the same email link: jump to the form and put the cursor in it.
document.querySelectorAll("[data-focus-email]").forEach((a) => a.addEventListener("click", () => {
  setTimeout(() => { const el = document.getElementById("email"); if (el) el.focus({ preventScroll: true }); }, 350);
}));
