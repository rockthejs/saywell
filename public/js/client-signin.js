import { api, $ } from "./api.js";

fetch("/api/me", { credentials: "same-origin" }).then((r) => { if (r.ok) location.href = "/app"; }).catch(() => {});

$("#f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("#msg"); msg.className = "msg"; msg.textContent = "";
  $("#go").disabled = true;
  try {
    await api("/api/auth/owui", { email: $("#email").value.trim(), password: $("#password").value });
    location.href = "/app";
  } catch (err) {
    msg.className = "msg err"; msg.textContent = err.message;
  } finally { $("#go").disabled = false; }
});
