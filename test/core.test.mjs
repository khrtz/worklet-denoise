// Core DSP tests. No browser, no AudioWorklet: `node --test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FFT } from '../src/fft.js';
import { DenoiseCore, strengthToParams, wienerGain, smoothGain, TUNING } from '../src/core.js';
import { SR, makeRng, white, pink, voice, rms, db, run, lagOf, measure } from './helpers.mjs';

test('FFT matches a naive DFT', () => {
  const n = 64;
  const { gauss } = makeRng(1);
  const re = new Float64Array(n).map(() => gauss());
  const im = new Float64Array(n).map(() => gauss());
  const R = re.slice(), I = im.slice();
  new FFT(n).transform(R, I, false);
  for (let k = 0; k < n; k++) {
    let sr = 0, si = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      sr += re[t] * Math.cos(a) - im[t] * Math.sin(a);
      si += re[t] * Math.sin(a) + im[t] * Math.cos(a);
    }
    assert.ok(Math.abs(sr - R[k]) < 1e-9 && Math.abs(si - I[k]) < 1e-9, `bin ${k}`);
  }
});

test('FFT inverse restores the input', () => {
  const n = 1024;
  const { gauss } = makeRng(2);
  const re = new Float64Array(n).map(() => gauss());
  const im = new Float64Array(n).map(() => gauss());
  const R = re.slice(), I = im.slice();
  const f = new FFT(n);
  f.transform(R, I, false);
  f.transform(R, I, true);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(R[i] - re[i]) < 1e-10 && Math.abs(I[i] - im[i]) < 1e-10);
});

test('FFT rejects sizes that are not a power of two', () => {
  assert.throws(() => new FFT(1000), RangeError);
});

test('packed stereo: one FFT of L + iR separates into the two real spectra', () => {
  const n = 256;
  const { gauss } = makeRng(3);
  const l = new Float64Array(n).map(() => gauss());
  const r = new Float64Array(n).map(() => gauss());
  const f = new FFT(n);
  const Z = [l.slice(), r.slice()];
  f.transform(Z[0], Z[1], false);
  const Lre = l.slice(), Lim = new Float64Array(n);
  f.transform(Lre, Lim, false);
  for (let k = 1; k < n / 2; k++) {
    const j = n - k;
    // L_k = (Z_k + conj(Z_{N-k})) / 2
    const lr = 0.5 * (Z[0][k] + Z[0][j]);
    const li = 0.5 * (Z[1][k] - Z[1][j]);
    assert.ok(Math.abs(lr - Lre[k]) < 1e-9 && Math.abs(li - Lim[k]) < 1e-9);
  }
});

test('wienerGain and smoothGain', () => {
  assert.equal(wienerGain(0), 0);
  assert.equal(wienerGain(1), 0.5);
  assert.ok(wienerGain(1e3) > 0.998);
  const flat = new Float64Array(9).fill(0.4);
  const out = new Float64Array(9);
  smoothGain(flat, out);
  for (const v of out) assert.ok(Math.abs(v - 0.4) < 1e-12);
  const spike = new Float64Array(9);
  spike[4] = 1;
  smoothGain(spike, out);
  assert.equal(out[4], 0.5);
  assert.equal(out[3], 0.25);
});

test('strengthToParams: 0 disables, 60 is about 20 dB, 100 is 30 dB', () => {
  assert.equal(strengthToParams(0).enabled, false);
  assert.ok(Math.abs(strengthToParams(60).reductionDb - 20.4) < 1e-9);
  assert.equal(strengthToParams(100).reductionDb, 30);
  assert.equal(strengthToParams(500).reductionDb, 30);
  assert.equal(strengthToParams(NaN).enabled, false);
});

test('disabled core: delay of one frame, output equals input', () => {
  const x = white(SR, 0.1, makeRng(4).gauss);
  const { oL, core } = run(x, x, { enabled: false });
  const lag = lagOf(x, oL);
  assert.equal(lag, TUNING.frame);
  assert.equal(core.latency, TUNING.frame);
  const err = new Float32Array(x.length - lag - 10000);
  for (let i = 0; i < err.length; i++) err[i] = oL[10000 + i + lag] - x[10000 + i];
  assert.ok(db(rms(err) / 0.1) < -100, 'bypass error ' + db(rms(err) / 0.1));
});

test('minimum-statistics tracker bias (mean power / floor) stays near TRACKER_BIAS', () => {
  // geometric mean of psd/floor on stationary noise, an upper-level check of the calibration
  for (const [name, gen] of [['white', white], ['pink', pink]]) {
    const x = gen(SR * 4, 0.05, makeRng(5).gauss);
    const { core } = run(x, x, { enabled: false });
    let r = 0, c = 0;
    for (let k = 5; k < core.BINS - 5; k++) { r += Math.log(core.psd[k] / core.noise[k]); c++; }
    const ratio = Math.exp(r / c);
    assert.ok(ratio > 1.3 && ratio < 3.5, `${name}: ${ratio.toFixed(2)}`);
  }
});

test('L = R input gives L = R output; the left/right level ratio survives', () => {
  const { gauss } = makeRng(6);
  const { a } = voice(SR * 4);
  const n = a.length;
  const nz = white(n, 0.01, gauss);
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = a[i] + nz[i]; R[i] = 0.5 * a[i] + 0.5 * nz[i]; }
  const mono = run(L, L, { enabled: true, reductionDb: 20, overSub: 1.6 });
  let d = 0;
  for (let i = 0; i < n; i++) d = Math.max(d, Math.abs(mono.oL[i] - mono.oR[i]));
  assert.ok(d < 1e-6, 'max |L-R| ' + d);
  const st = run(L, R, { enabled: true, reductionDb: 20, overSub: 1.6 });
  const ratio = rms(st.oR) / rms(st.oL);
  assert.ok(Math.abs(ratio - 0.5) < 0.02, 'level ratio ' + ratio);
});

test('SNR never gets worse (white and pink noise, 20/10/5 dB, strength 30/60/90)', () => {
  const n = SR * 10;
  const { a: v, on } = voice(n);
  const vr = rms(v, on, 1);
  const { gauss } = makeRng(12345);
  const rows = [];
  for (const [cname, gen] of [['white', white], ['pink', pink]]) {
    for (const snr of [20, 10, 5]) {
      for (const strength of [30, 60, 90]) {
        const m = measure(v, gen(n, vr / 10 ** (snr / 20), gauss), on, strengthToParams(strength));
        rows.push({ cname, snr, strength, ...m });
        assert.ok(m.snrOut >= m.snrIn, `${cname} ${snr} dB str ${strength}: ${m.snrIn.toFixed(1)} -> ${m.snrOut.toFixed(1)}`);
        assert.ok(m.pauseCutDb < -3, `${cname} ${snr} dB str ${strength}: pauses ${m.pauseCutDb.toFixed(1)} dB`);
      }
    }
  }
  if (process.env.PRINT_SNR) for (const r of rows) console.log(JSON.stringify(r));
});

test('the floor follows a +15 dB noise step within a few seconds', () => {
  const n = SR * 10;
  const x = new Float32Array(n);
  const nz = white(n, 0.003, makeRng(7).gauss);
  for (let i = 0; i < n; i++) x[i] = nz[i] * (i < SR * 5 ? 1 : 5.6);
  const { oL, core } = run(x, x, { enabled: true, reductionDb: 20, overSub: 1.6 });
  const LAT = core.latency;
  const seg = (t0, t1) => db(rms(oL.subarray(Math.round(t0 * SR) + LAT, Math.round(t1 * SR) + LAT)) / rms(x.subarray(Math.round(t0 * SR), Math.round(t1 * SR))));
  assert.ok(seg(3, 5) < -12, 'before the step ' + seg(3, 5));
  assert.ok(seg(8, 10) < -12, 'after recovery ' + seg(8, 10));
});

test('start-up: noise is already reduced within the first second', () => {
  const x = white(SR * 2, 0.01, makeRng(8).gauss);
  const { oL, core } = run(x, x, { enabled: true, reductionDb: 20, overSub: 1.6 });
  const a = Math.round(0.5 * SR);
  const b = Math.round(1.5 * SR);
  const cut = db(rms(oL.subarray(a + core.latency, b + core.latency)) / rms(x.subarray(a, b)));
  assert.ok(cut < -10, 'cut ' + cut);
});
