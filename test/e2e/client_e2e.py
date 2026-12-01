"""
Client edition in headless Chrome against test/e2e/fake-services.mjs (see that file for how to start both).
Fake mic and tab produce tone bursts, so audio really flows through Saywell's WebSocket and the segmenter.
"""
import os
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:8799")
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
FAKES = r"""
(() => {
  const mkStream = () => { const c = new AudioContext(); const o = c.createOscillator(); o.frequency.value = 220; const g = c.createGain(); g.gain.value = 0;
    const d = c.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start();
    let on = false; setInterval(() => { on = !on; g.gain.setValueAtTime(on ? 0.4 : 0, c.currentTime); }, 1500); return d.stream; };
  navigator.mediaDevices.getUserMedia = async () => mkStream();
  navigator.mediaDevices.getDisplayMedia = async () => { const s = mkStream(); const v = document.createElement('canvas').captureStream(1).getVideoTracks()[0]; s.addTrack(v); return s; };
  window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined;
})();
"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--autoplay-policy=no-user-gesture-required"])
    errs = []
    def page(email):
        ctx = b.new_context(viewport={"width": 1320, "height": 900}); ctx.add_init_script(FAKES)
        pg = ctx.new_page(); pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(BASE + "/"); pg.fill("#email", email); pg.fill("#password", "demo"); pg.click("#go"); pg.wait_for_url("**/app*"); pg.wait_for_timeout(600)
        return pg
    sam = page("sam@example.com")
    print("sam meetings tab hidden:", sam.is_hidden('.tabs a[data-tab="meetings"]'), "badge:", sam.inner_text("#planBadge"))
    sam.fill("#meetingTitle", "Acme pilot pitch"); sam.fill("#goal", "Pilot approval")
    sam.check("#consent"); sam.click("#startBtn"); sam.wait_for_selector("#live-run:not([hidden])", timeout=8000)
    sam.wait_for_timeout(9000)
    print("engine:", sam.inner_text("#engineBadge"))
    print("transcript:", sam.eval_on_selector_all("#transcript li", "els=>els.slice(0,4).map(e=>e.className+': '+e.innerText.replace(/\\n/g,' '))"))
    print("cards:", sam.eval_on_selector_all("#log li", "els=>els.map(e=>e.children[1].innerText)"))
    sam.screenshot(path="/tmp/c_live.png")
    sam.click("#endBtn"); sam.wait_for_selector("#live-done:not([hidden])"); sam.wait_for_timeout(2500)
    print("debrief tail:", sam.inner_text("#debrief")[-60:].replace("\n", " | "))
    print("sam copy transcript hidden:", sam.is_hidden("#copyTranscript"), "dl label:", sam.inner_text("#dlAll"))
    helen = page("helen@example.com")
    helen.click('.tabs a[data-tab="meetings"]'); helen.wait_for_timeout(800)
    print("helen list:", helen.eval_on_selector_all("#meetingList li", "els=>els.map(e=>e.innerText.replace(/\\n/g,' | '))"))
    helen.click('#meetingList li [data-a="open"]'); helen.wait_for_timeout(800)
    print("opened:", helen.inner_text("#mvText")[:80].replace("\n", " | "))
    print("audit:", helen.eval_on_selector_all("#auditList li", "els=>els.map(e=>e.innerText.replace(/\\n/g,' '))"))
    helen.screenshot(path="/tmp/c_meetings.png")
    print("errors:", errs)
    b.close()
