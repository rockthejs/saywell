"""
Optional end-to-end check in headless Chrome with a fake mic, fake meeting tab, fake on-device speech
and a fake cloud speech socket. Needs Python Playwright and Chrome:
    SAYWELL_DEV=1 PORT=8799 ASSEMBLYAI_API_KEY=x ANTHROPIC_API_KEY=x npm start   # in another terminal
    python3 test/e2e/browser_e2e.py
"""
import os, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:8799")
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")

FAKES = r"""
(() => {
  const mkStream = () => { const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0.02; const d = c.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start(); return d.stream; };
  navigator.mediaDevices.getUserMedia = async () => mkStream();
  navigator.mediaDevices.getDisplayMedia = async () => { const s = mkStream(); const v = document.createElement('canvas').captureStream(1).getVideoTracks()[0]; s.addTrack(v); return s; };
  class FakeWS { constructor(url){ this.url=url; this.readyState=0; FakeWS.all.push(this); setTimeout(()=>{ this.readyState=1; this.onopen && this.onopen(); }, 30); }
    send(){} close(){ this.readyState=3; this.onclose && this.onclose({code:1000}); } }
  FakeWS.all=[]; FakeWS.OPEN=1; window.WebSocket = FakeWS; window.__ws = FakeWS;
  window.__sayCloud = (i, text) => { const ws = FakeWS.all[i]; ws.onmessage({data: JSON.stringify({type:'Turn', turn_order: Math.random(), end_of_turn:true, turn_is_formatted:true, transcript:text, words:[{start:0,end:text.split(' ').length*380}]})}); };
  class FakeSR {
    static available() { return Promise.resolve(window.__srAvail || 'available'); }
    static install() { return Promise.resolve(true); }
    start(track) { FakeSR.all.push(this); this.track = track;
      if (window.__failSecond && FakeSR.all.length === 2) { setTimeout(() => { this.onerror && this.onerror({error:'audio-capture'}); this.onend && this.onend(); }, 50); return; }
      setTimeout(() => this.onstart && this.onstart(), 10); }
    stop() { this.onend && this.onend(); }
  }
  FakeSR.all = []; window.SpeechRecognition = FakeSR; window.__sr = FakeSR;
  window.__sayLocal = (i, text) => { const r = FakeSR.all[i]; const res = [Object.assign([{transcript:text}], {isFinal:true})]; r.onresult({resultIndex:0, results: res}); };
})();
"""

def run(fail_second):
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--autoplay-policy=no-user-gesture-required"])
        ctx = b.new_context(viewport={"width": 1320, "height": 900})
        ctx.add_init_script(FAKES + (";window.__failSecond=true;" if fail_second else ""))
        pg = ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.route("**/api/stt-token", lambda r: r.fulfill(json={"url": "wss://fake/ws"}))
        pg.route("**/api/advise", lambda r: r.fulfill(json={"card": None}))
        pg.goto(BASE + "/")
        pg.fill("#email", "e2e@example.com"); pg.click("#go"); pg.wait_for_selector("#msg a")
        pg.goto(pg.get_attribute("#msg a", "href")); pg.wait_for_url("**/app*"); pg.wait_for_timeout(600)
        status = pg.inner_text("#speechStatus")
        pg.select_option("#audience", "non-technical")
        pg.check("#consent"); pg.click("#startBtn"); pg.wait_for_selector("#live-run:not([hidden])", timeout=8000); pg.wait_for_timeout(600)
        result = {"status": status, "badge": pg.inner_text("#engineBadge"), "local_recognisers": pg.evaluate("window.__sr.all.length"), "cloud_sockets": pg.evaluate("window.__ws.all.length")}
        if fail_second:
            pg.evaluate("window.__sayLocal(0, 'thanks everyone for joining')")
            pg.evaluate("window.__sayCloud(0, 'What does it cost?')")
        else:
            pg.evaluate("window.__sayLocal(0, 'thanks everyone for joining')")
            pg.evaluate("window.__sayLocal(1, 'what does it cost')")
        pg.wait_for_timeout(400)
        result["transcript"] = pg.eval_on_selector_all("#transcript li", "els=>els.map(e=>e.className+': '+e.innerText.replace(/\\n/g,' '))")
        result["open_questions"] = pg.inner_text("#openq")
        result["errors"] = errs
        b.close()
        return result

if __name__ == "__main__":
    a = run(False); print("both on-device:", a)
    assert a["local_recognisers"] == 2 and a["cloud_sockets"] == 0, a
    assert any("What does it cost?" in t for t in a["transcript"]), "on-device question punctuated"
    c = run(True); print("second fails, falls back:", c)
    assert c["cloud_sockets"] == 1, c
    assert not a["errors"] and not c["errors"], (a["errors"], c["errors"])
    print("OK")
