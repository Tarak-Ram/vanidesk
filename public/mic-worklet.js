// Captures mic audio, downsamples to 16 kHz PCM16 and posts ~40 ms chunks.
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.buf = [];
    this.pos = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let level = 0;
    // Simple averaging decimator.
    while (this.pos < ch.length) {
      const start = Math.floor(this.pos);
      const end = Math.min(Math.floor(this.pos + this.ratio), ch.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += ch[i];
      const s = sum / Math.max(1, end - start);
      level = Math.max(level, Math.abs(s));
      this.buf.push(Math.max(-1, Math.min(1, s)));
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    if (this.buf.length >= 640) {
      const pcm = new Int16Array(this.buf.length);
      for (let i = 0; i < this.buf.length; i++) pcm[i] = this.buf[i] * 0x7fff;
      this.port.postMessage({ pcm: pcm.buffer, level }, [pcm.buffer]);
      this.buf = [];
    }
    return true;
  }
}
registerProcessor('mic-processor', MicProcessor);
