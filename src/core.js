// Spectral noise reduction core: STFT + minimum-statistics noise floor +
// decision-directed Wiener gain. Plain JavaScript with no AudioWorklet globals,
// so it runs in Node for tests and offline rendering.
//
// Stereo is packed into one complex FFT (re = L, im = R). A real, symmetric gain
// applied to the packed spectrum scales both channels by the same factor.

import { FFT } from './fft.js';

/** Named tuning values. The measured ones come from test/dsp.test.mjs. */
export const TUNING = Object.freeze({
  /** Frame length in samples. */
  frame: 1024,
  /** Hop in samples (75 % overlap). */
  hop: 256,
  /**
   * The minimum of the smoothed power under-reads the noise mean. This is
   * mean |X|^2 / minimum, measured on stationary noise (white and pink) with a
   * 1.6 s window.
   */
  trackerBias: 2.7,
  /** One-pole smoothing of the per-bin power before taking minima. */
  psdSmooth: 0.85,
  /** Sub-window length in seconds. The tracking window is subWindows * subWindowSec. */
  subWindowSec: 0.2,
  subWindows: 8,
  /** Decision-directed smoothing of the a priori SNR (Ephraim and Malah). */
  ddAlpha: 0.97,
  /** Lower bound of the a priori SNR. */
  xiMin: 1e-3,
});

/** Defaults of the runtime parameters. */
export const DEFAULT_PARAMS = Object.freeze({
  enabled: true,
  /** How far noise-only bins are pushed down, in dB. */
  reductionDb: 18,
  /** Noise over-estimation factor (1 = none). */
  overSub: 1.5,
});

/**
 * Map a 0..100 strength to the denoiser parameters.
 * 0 disables the stage, 60 gives about 20 dB reduction, 100 gives 30 dB.
 * @param {number} strength
 */
export function strengthToParams(strength) {
  const s = Math.min(Math.max(Number(strength) || 0, 0), 100) / 100;
  return {
    enabled: s > 0,
    reductionDb: 6 + 24 * s,
    overSub: 1 + s,
  };
}

/**
 * Wiener gain from a priori SNR: xi / (1 + xi).
 * Exported for testing.
 * @param {number} xi
 */
export function wienerGain(xi) {
  return xi / (1 + xi);
}

/**
 * Smooth a gain curve across frequency with a [1 2 1]/4 kernel (edges use a
 * 2:1 weighting). Suppresses isolated bins that cause "musical noise".
 * @param {Float64Array} gain input
 * @param {Float64Array} out output, same length
 */
export function smoothGain(gain, out) {
  const bins = gain.length;
  out[0] = (2 * gain[0] + gain[1]) / 3;
  for (let k = 1; k < bins - 1; k++) out[k] = 0.25 * gain[k - 1] + 0.5 * gain[k] + 0.25 * gain[k + 1];
  out[bins - 1] = (gain[bins - 2] + 2 * gain[bins - 1]) / 3;
}

export class DenoiseCore {
  /**
   * @param {object} opts
   * @param {number} opts.sampleRate
   * @param {(s: {reductionDb: number, inputDb: number}) => void} [opts.onStats] called about 4 times per second
   */
  constructor({ sampleRate, onStats } = {}) {
    if (!(sampleRate > 0)) throw new RangeError('sampleRate is required');
    const N = TUNING.frame;
    const H = TUNING.hop;
    const BINS = N / 2 + 1;
    this.N = N;
    this.H = H;
    this.BINS = BINS;
    this.fifoSize = 8192;
    this.onStats = onStats;

    this.fft = new FFT(N);
    this.win = new Float64Array(N);
    for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    let ola = 0;
    for (let m = 0; m < N; m += H) ola += this.win[m] * this.win[m];
    this.olaNorm = 1 / ola;

    this.inL = new Float32Array(N);
    this.inR = new Float32Array(N);
    this.fill = 0;
    this.accL = new Float64Array(N);
    this.accR = new Float64Array(N);
    this.re = new Float64Array(N);
    this.im = new Float64Array(N);

    this.fifoL = new Float32Array(this.fifoSize);
    this.fifoR = new Float32Array(this.fifoSize);
    this.rd = 0;
    this.wr = H; // prefill: the first block reads zeros

    this.pow = new Float64Array(BINS);
    this.psd = new Float64Array(BINS);
    this.noise = new Float64Array(BINS);
    this.curMin = new Float64Array(BINS).fill(Infinity);
    this.subMin = [];
    for (let d = 0; d < TUNING.subWindows; d++) this.subMin.push(new Float64Array(BINS).fill(Infinity));
    this.subPos = 0;
    this.subFrames = 0;
    this.prevClean = new Float64Array(BINS);
    this.gain = new Float64Array(BINS);
    this.gs = new Float64Array(BINS);
    this.frames = 0;

    const framesPerSec = sampleRate / H;
    this.subLen = Math.max(1, Math.round(TUNING.subWindowSec * framesPerSec));

    this.enabled = DEFAULT_PARAMS.enabled;
    this.floor = Math.pow(10, -DEFAULT_PARAMS.reductionDb / 20);
    this.overSub = DEFAULT_PARAMS.overSub;

    this.statIn = 0;
    this.statOut = 0;
    this.statFrames = 0;
    this.statEvery = Math.round(framesPerSec / 4);
  }

  /** Algorithmic delay in samples (frame length). */
  get latency() {
    return this.N;
  }

  /** @param {{enabled?: boolean, reductionDb?: number, overSub?: number}} p */
  setParams(p) {
    if (!p) return;
    if (typeof p.enabled === 'boolean') this.enabled = p.enabled;
    if (typeof p.reductionDb === 'number') this.floor = Math.pow(10, -p.reductionDb / 20);
    if (typeof p.overSub === 'number') this.overSub = p.overSub;
  }

  frame() {
    const { N, BINS, re, im, win, inL, inR, pow, psd, noise, prevClean, gain, gs } = this;
    for (let i = 0; i < N; i++) {
      re[i] = inL[i] * win[i];
      im[i] = inR[i] * win[i];
    }
    this.fft.transform(re, im, false);

    // Per-bin power summed over the two channels: (|Z_k|^2 + |Z_{N-k}|^2) / 2
    for (let k = 0; k < BINS; k++) {
      const j = (N - k) % N;
      pow[k] = 0.5 * (re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j]) + 1e-20;
    }

    // The first frames hold fewer than N real samples (the buffer starts as zeros), so their power
    // is too low to seed the floor tracker. Follow the input during warm-up and start tracking
    // minima from the first full frame.
    const warm = this.frames < this.N / this.H;
    if (warm) {
      for (let k = 0; k < BINS; k++) {
        psd[k] = pow[k];
        noise[k] = pow[k];
        prevClean[k] = 0;
      }
    }
    this.frames++;

    // minimum statistics over the sub-windows
    const { curMin, subMin } = this;
    const subs = TUNING.subWindows;
    for (let k = 0; k < BINS && !warm; k++) {
      const s = TUNING.psdSmooth * psd[k] + (1 - TUNING.psdSmooth) * pow[k];
      psd[k] = s;
      if (s < curMin[k]) curMin[k] = s;
      let m = curMin[k];
      for (let d = 0; d < subs; d++) if (subMin[d][k] < m) m = subMin[d][k];
      noise[k] = m;
    }
    if (++this.subFrames >= this.subLen) {
      subMin[this.subPos].set(curMin);
      this.subPos = (this.subPos + 1) % subs;
      curMin.fill(Infinity);
      this.subFrames = 0;
    }

    const scale = TUNING.trackerBias * this.overSub;
    const floor = this.floor;
    let sumIn = 0;
    let sumOut = 0;

    for (let k = 0; k < BINS; k++) {
      if (!this.enabled) {
        gain[k] = 1;
        continue;
      }
      const p = pow[k];
      const ne = noise[k] * scale;
      const post = p / ne;
      let xi = TUNING.ddAlpha * (prevClean[k] / ne) + (1 - TUNING.ddAlpha) * Math.max(post - 1, 0);
      if (xi < TUNING.xiMin) xi = TUNING.xiMin;
      const g = wienerGain(xi);
      gain[k] = g;
      prevClean[k] = g * g * p;
    }

    if (this.enabled) {
      smoothGain(gain, gs);
      for (let k = 0; k < BINS; k++) {
        const g = gs[k] > floor ? gs[k] : floor;
        gain[k] = g;
        sumIn += pow[k];
        sumOut += g * g * pow[k];
      }
      for (let k = 0; k < BINS; k++) {
        const g = gain[k];
        re[k] *= g;
        im[k] *= g;
        if (k > 0 && k < N / 2) {
          re[N - k] *= g;
          im[N - k] *= g;
        }
      }
    } else {
      for (let k = 0; k < BINS; k++) {
        sumIn += pow[k];
        sumOut += pow[k];
      }
    }

    this.fft.transform(re, im, true);

    const { accL, accR, olaNorm, H, fifoSize } = this;
    for (let i = 0; i < N; i++) {
      const w = win[i] * olaNorm;
      accL[i] += re[i] * w;
      accR[i] += im[i] * w;
    }
    for (let i = 0; i < H; i++) {
      this.fifoL[this.wr] = accL[i];
      this.fifoR[this.wr] = accR[i];
      this.wr = (this.wr + 1) % fifoSize;
    }
    accL.copyWithin(0, H);
    accR.copyWithin(0, H);
    accL.fill(0, N - H);
    accR.fill(0, N - H);
    inL.copyWithin(0, H);
    inR.copyWithin(0, H);

    this.statIn += sumIn;
    this.statOut += sumOut;
    if (++this.statFrames >= this.statEvery) {
      const db = this.statIn > 1e-12 ? 10 * Math.log10(this.statOut / this.statIn + 1e-12) : 0;
      if (this.onStats) this.onStats({ reductionDb: db, inputDb: 10 * Math.log10(this.statIn / this.statFrames + 1e-20) });
      this.statIn = 0;
      this.statOut = 0;
      this.statFrames = 0;
    }
  }

  /**
   * Process a block. Output is delayed by `latency` samples.
   * Pass null for silence; pass the same array for iR to treat mono input as dual mono.
   * @param {Float32Array|null} iL
   * @param {Float32Array|null} iR
   * @param {Float32Array} oL
   * @param {Float32Array|null} oR
   */
  process(iL, iR, oL, oR) {
    const n = oL.length;
    const { N, H, fifoSize } = this;
    for (let i = 0; i < n; i++) {
      const pos = N - H + this.fill;
      this.inL[pos] = iL ? iL[i] : 0;
      this.inR[pos] = iR ? iR[i] : 0;
      if (++this.fill === H) {
        this.frame();
        this.fill = 0;
      }
    }
    for (let i = 0; i < n; i++) {
      oL[i] = this.fifoL[this.rd];
      if (oR) oR[i] = this.fifoR[this.rd];
      this.rd = (this.rd + 1) % fifoSize;
    }
  }
}
