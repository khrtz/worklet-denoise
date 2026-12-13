// Renders the demo signals for the figures with the real DSP core (no browser).
// usage: node scripts/render_demo.mjs [outDir]   (default scripts/.out)
// Writes demo_clean.f32, demo_noisy.f32, demo_denoised.f32 (mono float32, 48 kHz) and results.json.
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { SR, makeRng, white, pink, voice, rms, db, run, measure } from '../test/helpers.mjs';
import { strengthToParams } from '../src/core.js';

const outDir = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + sep) : new URL('.out/', import.meta.url);
mkdirSync(outDir, { recursive: true });

// RBJ biquads, the same formulas Web Audio uses for BiquadFilterNode.
function biquad(type, f0, Q, gainDb = 0) {
  const w = (2 * Math.PI * f0) / SR, c = Math.cos(w), s = Math.sin(w), al = s / (2 * Q), A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'highpass') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
  return { b: [b0 / a0, b1 / a0, b2 / a0], a: [1, a1 / a0, a2 / a0] };
}
function filt(x, { b, a }) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

// 1) hero demo: 8 s of voice-like harmonics + white noise (8 dB SNR) + 50 Hz hum with harmonics
const n = SR * 8;
const { gauss } = makeRng(2024);
const { a: clean, on } = voice(n);
const vr = rms(clean, on, 1);
const nz = white(n, vr / 10 ** (8 / 20), gauss);
const noisy = new Float32Array(n);
for (let i = 0; i < n; i++) {
  let hum = 0;
  for (let h = 1; h <= 4; h++) hum += (0.012 / h) * Math.sin((2 * Math.PI * 50 * h * i) / SR);
  noisy[i] = clean[i] + nz[i] + hum;
}
let y = filt(noisy, biquad('highpass', 80, 0.707));
for (let h = 1; h <= 4; h++) y = filt(y, biquad('peaking', 50 * h, 18, -30));
const { oL, core } = run(y, y, strengthToParams(60));
const LAT = core.latency;
const den = new Float32Array(n);
den.set(oL.subarray(LAT));
const cleanD = clean;
for (const [name, a] of [['clean', cleanD], ['noisy', noisy], ['denoised', den]]) writeFileSync(new URL(`demo_${name}.f32`, outDir), Buffer.from(a.buffer));

// 2) SNR table (same conditions as test/core.test.mjs)
const N10 = SR * 10;
const { a: v, on: von } = voice(N10);
const vr2 = rms(v, von, 1);
const g2 = makeRng(12345).gauss;
const rows = [];
for (const [noise, gen] of [['white', white], ['pink', pink]]) {
  for (const snr of [20, 10, 5]) {
    for (const strength of [30, 60, 90]) {
      const m = measure(v, gen(N10, vr2 / 10 ** (snr / 20), g2), von, strengthToParams(strength));
      rows.push({ noise, inputSnrDb: snr, strength, ...m });
    }
  }
}
writeFileSync(new URL('results.json', outDir), JSON.stringify({ sampleRate: SR, demoSnrDb: 8, rows }, null, 1));
console.log(`wrote ${outDir.href}`);
for (const r of rows) console.log(`${r.noise} in ${r.inputSnrDb} dB str ${r.strength}: ${r.snrIn.toFixed(1)} -> ${r.snrOut.toFixed(1)} dB, pauses ${r.pauseCutDb.toFixed(1)} dB, voice ${r.voiceLevelDb.toFixed(1)} dB`);
