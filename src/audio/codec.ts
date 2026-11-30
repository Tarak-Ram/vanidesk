/**
 * Audio helpers for the phone line.
 * Twilio Media Streams: G.711 μ-law, 8 kHz, mono.
 * Gemini Live: PCM16 LE, 16 kHz in / 24 kHz out.
 */

const BIAS = 0x84;
const CLIP = 32635;

const MULAW_DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  MULAW_DECODE[i] = sign ? -sample : sample;
}

export function mulawToPcm16(mulaw: Buffer): Int16Array {
  const out = new Int16Array(mulaw.length);
  for (let i = 0; i < mulaw.length; i++) out[i] = MULAW_DECODE[mulaw[i]];
  return out;
}

function linearToMulaw(sample: number): number {
  let sign = (sample >> 8) & 0x80;
  if (sign) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export function pcm16ToMulaw(pcm: Int16Array): Buffer {
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = linearToMulaw(pcm[i]);
  return out;
}

/** Linear-interpolation resampler. Fine for speech. */
export function resample(input: Int16Array, fromRate: number, toRate: number): Int16Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Int16Array(outLen);
  if (toRate < fromRate) {
    // Downsample: average the window to reduce aliasing.
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(Math.floor((i + 1) * ratio), input.length);
      let sum = 0;
      for (let j = start; j < end; j++) sum += input[j];
      out[i] = Math.round(sum / Math.max(1, end - start));
    }
  } else {
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(i0 + 1, input.length - 1);
      const frac = pos - i0;
      out[i] = Math.round(input[i0] * (1 - frac) + input[i1] * frac);
    }
  }
  return out;
}

export function bufferToInt16(buf: Buffer): Int16Array {
  // Copy so alignment is always valid.
  const copy = Buffer.from(buf);
  return new Int16Array(copy.buffer, copy.byteOffset, Math.floor(copy.length / 2));
}

export function int16ToBuffer(pcm: Int16Array): Buffer {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
}

/** Twilio μ-law 8k (base64) → PCM16 16k Buffer for Gemini. */
export function twilioToGemini(payloadB64: string): Buffer {
  const pcm8k = mulawToPcm16(Buffer.from(payloadB64, 'base64'));
  return int16ToBuffer(resample(pcm8k, 8000, 16000));
}

/** Gemini PCM16 24k Buffer → Twilio μ-law 8k base64. */
export function geminiToTwilio(pcm24k: Buffer): string {
  const pcm8k = resample(bufferToInt16(pcm24k), 24000, 8000);
  return pcm16ToMulaw(pcm8k).toString('base64');
}
