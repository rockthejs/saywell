// "Put Saywell on your home screen" tip for phones. Android Chrome offers a one-tap install;
// on iPhone and iPad we explain the two taps, since Safari has no install button for websites.
import { $, store } from "./api.js";

const WAIT_DAYS = 30;
let deferred = null;

const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const ios = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const snoozed = () => Date.now() - Number(store.get("installSnoozed", 0)) < WAIT_DAYS * 864e5;

function show(text, canInstall) {
  const tip = $("#installTip");
  if (!tip || standalone() || snoozed()) return;
  $("#installText").textContent = text;
  $("#installBtn").hidden = !canInstall;
  tip.hidden = false;
}
const hide = () => { const tip = $("#installTip"); if (tip) tip.hidden = true; };

// Chrome fires this early, sometimes before the page has drawn, so listen straight away.
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferred = e;
  show("Put Saywell on your home screen. It opens like an app, and you can share dating screenshots straight to it from any app.", true);
});
addEventListener("appinstalled", () => { deferred = null; hide(); });

export function initInstallTip() {
  const tip = $("#installTip");
  if (!tip) return;
  $("#installBtn").addEventListener("click", async () => {
    if (!deferred) return;
    deferred.prompt();
    const { outcome } = await deferred.userChoice.catch(() => ({ outcome: "dismissed" }));
    deferred = null;
    if (outcome === "accepted") hide(); else { store.set("installSnoozed", Date.now()); hide(); }
  });
  $("#installLater").addEventListener("click", () => { store.set("installSnoozed", Date.now()); hide(); });
  if (deferred) show("Put Saywell on your home screen. It opens like an app, and you can share dating screenshots straight to it from any app.", true);
  else if (ios() && !standalone()) show("Put Saywell on your home screen: tap the Share button, then Add to Home Screen. It opens like an app.", false);
}
