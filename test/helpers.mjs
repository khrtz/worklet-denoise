// Synthetic signals and a block runner shared by the tests and scripts/.
import { DenoiseCore } from '../src/core.js';

export const SR = 48000;
export const BLOCK = 128;

/** Deterministic RNG (LCG) so results are reproducible. */
export function makeRng(seed = 12345) {
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  return { rnd, gauss };
}

export function white(n, rms, gauss) {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = gauss() * rms;
  return a;
}

export function pink(n, rms, gauss) {
  // Paul Kellet's filter
  const a = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = gauss();
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    a[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  const r = Math.sqrt(a.reduce((s, x) => s + x * x, 0) / n);
  for (let i = 0; i < n; i++) a[i] *= rms / r;
  return a;
}

/** Voice-like: harmonic stack with a gliding f0 and formant-ish weights, 0.5 s on / 0.3 s off. Returns signal and on-mask. */
export function voice(n, sr = SR) {
  const a = new Float32Array(n);
  const on = new Uint8Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const cyc = t % 0.8;
    if (cyc > 0.5) continue;
    on[i] = 1;
    const env = Math.sin((Math.PI * cyc) / 0.5) ** 0.5;
    const f0 = 210 + 40 * Math.sin(2 * Math.PI * 1.3 * t);
    ph += (2 * Math.PI * f0) / sr;
    let s = 0;
    for (let h = 1; h <= 20; h++) {
      const f = f0 * h;
      const w = Math.exp(-((f - 700) ** 2) / 2e5) + 0.6 * Math.exp(-((f - 1800) ** 2) / 4e5) + 0.3 * Math.exp(-((f - 3000) ** 2) / 8e5) + 0.05;
      s += (w * Math.sin(h * ph)) / h ** 0.3;
    }
    a[i] = 0.08 * env * s;
  }
  return { a, on };
}

export const rms = (x, mask, want = 1, off = 0) => {
  let s = 0, c = 0;
  for (let i = 0; i < x.length - off; i++) if (!mask || mask[i] === want) { s += x[i + off] ** 2; c++; }
  return Math.sqrt(s / Math.max(c, 1));
};
export const db = (x) => 20 * Math.log10(x + 1e-12);

/** Run the core over a stereo signal in 128-sample blocks, like an AudioWorklet would. */
export function run(L, R, params, sr = SR) {
  const core = new DenoiseCore({ sampleRate: sr });
  if (params) core.setParams(params);
  const n = L.length;
  const oL = new Float32Array(n);
  const oR = new Float32Array(n);
  const bL = new Float32Array(BLOCK);
  const bR = new Float32Array(BLOCK);
  for (let i = 0; i + BLOCK <= n; i += BLOCK) {
    core.process(L.subarray(i, i + BLOCK), R.subarray(i, i + BLOCK), bL, bR);
    oL.set(bL, i);
    oR.set(bR, i);
  }
  return { oL, oR, core };
}

/** Lag (samples) of y relative to x by cross-correlation. */
export function lagOf(x, y, max = 3000) {
  let best = -Infinity, lag = 0;
  for (let l = 0; l < max; l++) {
    let s = 0;
    for (let i = 0; i < 20000; i++) s += x[10000 + i] * y[10000 + i + l];
    if (s > best) { best = s; lag = l; }
  }
  return lag;
}

/** SNR before and after processing a clean signal plus noise. Skips `skipSec` for the floor tracker to settle. */
export function measure(clean, noise, on, params, skipSec = 2) {
  const n = clean.length;
  const mix = new Float32Array(n);
  for (let i = 0; i < n; i++) mix[i] = clean[i] + noise[i];
  const { oL, core } = run(mix, mix, params);
  const LAT = core.latency;
  const start = Math.round(SR * skipSec);
  const m = on.subarray(start, n - LAT);
  const c = clean.subarray(start, n - LAT);
  const y = oL.subarray(start + LAT, n);
  const xin = mix.subarray(start, n - LAT);
  const eIn = new Float32Array(c.length);
  const eOut = new Float32Array(c.length);
  for (let i = 0; i < c.length; i++) { eIn[i] = xin[i] - c[i]; eOut[i] = y[i] - c[i]; }
  return {
    snrIn: db(rms(c) / rms(eIn)),
    snrOut: db(rms(c) / rms(eOut)),
    pauseCutDb: db(rms(y, m, 0) / rms(xin, m, 0)),
    voiceLevelDb: db(rms(y, m, 1) / rms(c, m, 1)),
  };
}
