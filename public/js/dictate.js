// Saywell Dictate in the browser: speak, get clean text, copy it anywhere.
import { api, $, esc, toast, store, copyText } from "./api.js";
import { clean, DEFAULT_DICT, DEFAULT_SNIPS } from "./cleanup.js";
import { audioContext, getMic, SpeechStream, startHeartbeat } from "./capture.js";
import { LocalSpeechStream, ensureLocal, localAvailability } from "./local-speech.js";

let D = null, showEdits = false, account = null;
const opts = () => ({ dict: $("#dDict").value, snips: $("#dSnips").value, fillers: true, numbers: true, caps: true });

export function initDictate(me) {
  account = me;
  $("#dDict").value = store.get("dict", DEFAULT_DICT);
  $("#dSnips").value = store.get("snips", DEFAULT_SNIPS);
  $("#dDict").addEventListener("input", (e) => { store.set("dict", e.target.value); render(); });
  $("#dSnips").addEventListener("input", (e) => { store.set("snips", e.target.value); render(); });
  $("#dRaw").addEventListener("input", render);
  $("#dMic").addEventListener("click", toggle);
  document.addEventListener("keydown", (e) => { if (e.altKey && e.code === "KeyD" && location.hash === "#dictate") { e.preventDefault(); toggle(); } });
  $("#dEdits").addEventListener("click", (e) => { showEdits = !showEdits; e.currentTarget.setAttribute("aria-pressed", String(showEdits)); render(); });
  $("#dCopy").addEventListener("click", () => { const t = clean($("#dRaw").value, opts()).text; t ? copyText(t) : toast("Nothing to copy yet"); });
  $("#dClear").addEventListener("click", () => { $("#dRaw").value = ""; render(); });
  usage(me);
  render();
}

export function usage(me = account) {
  account = me;
  const u = me.usage.dictate;
  $("#dUsage").textContent = `${Math.max(0, u.limit - u.used)} of ${u.limit} dictation minutes left this month.`;
}

function render() {
  const r = clean($("#dRaw").value, opts());
  const out = $("#dOut");
  if (!$("#dRaw").value.trim()) out.innerHTML = `<span class="muted">Your clean text appears here.</span>`;
  else if (showEdits) out.innerHTML = r.html;
  else out.textContent = r.text;
}

async function toggle() {
  if (D) return stop();
  $("#dStatus").textContent = "Starting…";
  try {
    const localReady = ensureLocal(navigator.language && navigator.language.startsWith("en-US") ? "en-US" : "en-GB");
    const mic = await getMic();
    const session = await api("/api/sessions/start", { kind: "dictate" });
    const ctx = await audioContext();
    const useLocal = await localReady;
    // On-device speech whenever the browser has it; the paid speech service only when it doesn't.
    if (!useLocal && account.edition !== "client" && (await localAvailability(navigator.language && navigator.language.startsWith("en-US") ? "en-US" : "en-GB")) !== "unavailable") throw new Error("The free speech pack is still downloading. Try again in a minute.");
    if (!useLocal && !(account.speech && account.speech.cloud)) throw new Error("Dictation needs Chrome or Edge on a computer.");
    const Engine = useLocal ? LocalSpeechStream : SpeechStream;
    const stream = new Engine({
      ctx, media: mic, sessionId: session.id, stream: "dictate", lang: navigator.language && navigator.language.startsWith("en-US") ? "en-US" : "en-GB",
      onPartial: (t) => { $("#dPartial").textContent = t; },
      onTurn: ({ text }) => {
        const raw = $("#dRaw");
        raw.value = (raw.value.trim() ? raw.value.replace(/\s+$/, "") + " " : "") + text.trim();
        $("#dPartial").textContent = ""; render();
      },
      onState: (s, detail) => {
        if (s === "listening") $("#dStatus").textContent = "Listening. Tap again to stop.";
        if (s === "error") { toast(detail || "Lost the connection."); stop(); }
      }
    });
    D = { mic, ctx, stream, hb: startHeartbeat(session.id, (e) => { toast(e.message); stop(); }) };
    $("#dMic").classList.add("live"); $("#dMic").setAttribute("aria-label", "Stop dictation");
    await stream.start();
  } catch (e) {
    if (D) await stop(); else $("#dStatus").textContent = "Tap the mic and talk";
    if (e.name === "NotAllowedError") toast("Microphone access was blocked. Allow it in the address bar.");
    else if (e.status === 402) toast(e.message);
    else toast(e.message || "Couldn't start dictation.");
  }
}

async function stop() {
  if (!D) return;
  const d = D; D = null;
  await d.stream.stop();
  d.mic.getTracks().forEach((t) => t.stop());
  d.ctx.close().catch(() => {});
  await d.hb.stop();
  $("#dMic").classList.remove("live"); $("#dMic").setAttribute("aria-label", "Start dictation");
  $("#dStatus").textContent = "Tap the mic and talk";
  $("#dPartial").textContent = "";
  api("/api/me").then(usage).catch(() => {});
}
