// Standalone check: can this browser run two on-device recognisers at once (mic + shared tab)?
import { localAvailability, ensureLocal, LocalSpeechStream } from "./local-speech.js";
import { getMic, getMeetingTab } from "./capture.js";

const $ = (s) => document.querySelector(s);
let streams = [], media = [];
const heard = { mic: 0, tab: 0 };

async function showAvail() {
  const s = await localAvailability($("#lang").value);
  $("#avail").textContent = { available: "On-device speech: ready", downloadable: "On-device speech: will download a speech pack", downloading: "On-device speech: downloading", unavailable: "On-device speech: not available in this browser" }[s];
}
$("#lang").addEventListener("change", showAvail);
showAvail();

function verdict() {
  const v = $("#verdict");
  if (heard.mic && heard.tab) v.textContent = "Both streams are transcribing at once. Free on-device speech works for calls in this browser.";
  else if (heard.mic || heard.tab) v.textContent = `Only the ${heard.mic ? "mic" : "shared tab"} has produced text so far. Keep talking and playing audio for 30 seconds.`;
}

function run(kind, m) {
  const out = $(`#${kind}Out`), state = $(`#${kind}State`);
  let partialEl = null;
  const s = new LocalSpeechStream({
    media: m, lang: $("#lang").value,
    onPartial: (t) => { if (!partialEl) { partialEl = document.createElement("div"); partialEl.style.opacity = ".6"; out.appendChild(partialEl); } partialEl.textContent = t; if (!t) { partialEl.remove(); partialEl = null; } },
    onTurn: ({ text }) => { const d = document.createElement("div"); d.textContent = text; out.insertBefore(d, partialEl); heard[kind]++; verdict(); },
    onState: (st, detail, code) => { state.textContent = st; if (st === "error") { out.insertAdjacentHTML("beforeend", `<div style="color:var(--strike)">${detail} (${code || "error"})</div>`); } }
  });
  streams.push(s);
  return s.start();
}

$("#start").addEventListener("click", async () => {
  $("#start").disabled = true;
  try {
    const ready = ensureLocal($("#lang").value);
    const tab = await getMeetingTab();
    const mic = await getMic();
    media = [tab, mic];
    if (!(await ready)) { $("#verdict").textContent = "On-device speech isn't available here. Saywell will use cloud speech in this browser."; return; }
    await run("mic", mic);
    await run("tab", tab);
    $("#stop").disabled = false;
  } catch (e) {
    $("#verdict").textContent = e.code === "no-audio" ? "No tab audio came through. Share a tab and tick “Also share tab audio”." : `Couldn't start: ${e.message}`;
    $("#start").disabled = false;
  }
});
$("#stop").addEventListener("click", () => {
  streams.forEach((s) => s.stop()); streams = [];
  media.forEach((m) => m.getTracks().forEach((t) => t.stop())); media = [];
  $("#start").disabled = false; $("#stop").disabled = true;
});
