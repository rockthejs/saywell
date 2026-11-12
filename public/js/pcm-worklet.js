// Converts whatever the browser captures into 16 kHz mono 16-bit PCM in 100 ms chunks,
// the format AssemblyAI streaming expects. Also reports a level for the "mic is working" meter.
class PCM16Downsampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;   // sampleRate is the AudioContext rate, a worklet global
    this.pos = 0; this.acc = 0; this.cnt = 0;
    this.buf = new Int16Array(1600); this.n = 0;
    this.sq = 0; this.sqN = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const chans = input.length, len = input[0].length;
    for (let i = 0; i < len; i++) {
      let x = 0;
      for (let c = 0; c < chans; c++) x += input[c][i];
      x /= chans;
      this.acc += x; this.cnt++; this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.acc / this.cnt));
        this.acc = 0; this.cnt = 0;
        this.sq += s * s; this.sqN++;
        this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.n === this.buf.length) {
          const rms = Math.sqrt(this.sq / this.sqN);
          this.port.postMessage({ pcm: this.buf.buffer, rms }, [this.buf.buffer]);
          this.buf = new Int16Array(1600); this.n = 0; this.sq = 0; this.sqN = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("pcm16-downsampler", PCM16Downsampler);
