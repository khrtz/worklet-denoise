// Web Audio side: registers the worklet and builds the processing chain.
//
//   input -> highpass -> hum notches x4 -> denoise (worklet) -> presence -> compressor -> makeup -> wet -+
//         \-> delay (same latency as wet) -> dry ------------------------------------------------------+-> output

import { strengthToParams } from './core.js';

export { strengthToParams, DEFAULT_PARAMS, TUNING, DenoiseCore, wienerGain, smoothGain } from './core.js';

const PROCESSOR_NAME = 'worklet-denoise';

/** URL of the AudioWorklet module. Pass your own to `registerDenoise` if you bundle or host it elsewhere. */
export const workletUrl = new URL('./worklet.js', import.meta.url);

/** Algorithmic delay of the denoise stage in samples (one 1024-sample frame). */
export const DENOISE_LATENCY_SAMPLES = 1024;
/** Look-ahead of Chrome's DynamicsCompressorNode in seconds. Other browsers may differ. */
export const COMPRESSOR_LOOKAHEAD_SEC = 0.006;

/** Default chain options. */
export const DEFAULT_OPTIONS = Object.freeze({
  /** 0..100. 0 disables the spectral stage. 60 is about 20 dB, 100 about 30 dB of reduction on noise-only bands. */
  strength: 60,
  /** Cut rumble below `highpassHz`. */
  highpass: true,
  highpassHz: 80,
  /** Mains hum notches at f, 2f, 3f, 4f. `'off'`, `50`, `60` (numbers or numeric strings). */
  hum: 'off',
  /** +`presenceDb` dB around `presenceHz` to bring speech forward. */
  voice: false,
  presenceHz: 2800,
  presenceDb: 4,
  /** Compressor (-30 dB threshold, 4:1) with +6 dB makeup. */
  level: false,
  /** Called about 4 times per second with `{ reductionDb, inputDb }`. */
  onStats: undefined,
});

/**
 * Load the worklet module into an AudioContext or OfflineAudioContext.
 * Call once per context before `createDenoiseChain`.
 * @param {BaseAudioContext} ctx
 * @param {string | URL} [url]
 */
export async function registerDenoise(ctx, url = workletUrl) {
  await ctx.audioWorklet.addModule(url);
}

function humHz(hum) {
  if (hum === 'off' || hum === false || hum == null || hum === 0) return 0;
  const f = Number(hum);
  return f > 0 ? f : 0;
}

export class DenoiseChain {
  /**
   * @param {BaseAudioContext} ctx a context on which `registerDenoise` has completed
   * @param {Partial<typeof DEFAULT_OPTIONS>} [options]
   */
  constructor(ctx, options = {}) {
    this.ctx = ctx;
    this.options = { ...DEFAULT_OPTIONS };
    this.onStats = options.onStats;

    this.input = new GainNode(ctx, { gain: 1 });
    this.output = new GainNode(ctx, { gain: 1 });

    this.hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: DEFAULT_OPTIONS.highpassHz, Q: 0.707 });
    this.hum = [1, 2, 3, 4].map(() => new BiquadFilterNode(ctx, { type: 'peaking', frequency: 50, Q: 18, gain: 0 }));
    this.denoise = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    this.presence = new BiquadFilterNode(ctx, { type: 'peaking', frequency: DEFAULT_OPTIONS.presenceHz, Q: 0.8, gain: 0 });
    this.comp = new DynamicsCompressorNode(ctx, { threshold: 0, ratio: 1, knee: 0, attack: 0.005, release: 0.2 });
    this.makeup = new GainNode(ctx, { gain: 1 });
    this.wet = new GainNode(ctx, { gain: 1 });
    this.delay = new DelayNode(ctx, { maxDelayTime: 1, delayTime: this.latencySeconds });
    this.dry = new GainNode(ctx, { gain: 0 });

    let node = this.input.connect(this.hp);
    for (const f of this.hum) node = node.connect(f);
    node.connect(this.denoise).connect(this.presence).connect(this.comp).connect(this.makeup).connect(this.wet).connect(this.output);
    this.input.connect(this.delay).connect(this.dry).connect(this.output);

    /** Latest `{ reductionDb, inputDb }` from the worklet. reductionDb is the energy removed (negative). */
    this.stats = { reductionDb: 0, inputDb: -200 };
    this.denoise.port.onmessage = (e) => {
      if (e.data?.type === 'stats') {
        this.stats = { reductionDb: e.data.reductionDb, inputDb: e.data.inputDb };
        if (this.onStats) this.onStats(this.stats);
      }
    };
    this.update(options);
  }

  /** Total delay of the wet path in seconds (denoise frame plus compressor look-ahead). */
  get latencySeconds() {
    return DENOISE_LATENCY_SAMPLES / this.ctx.sampleRate + COMPRESSOR_LOOKAHEAD_SEC;
  }

  /**
   * Change options at runtime. Only the keys you pass change.
   * @param {Partial<typeof DEFAULT_OPTIONS>} patch
   */
  update(patch = {}) {
    const { onStats, ...rest } = patch;
    if (onStats !== undefined) this.onStats = onStats;
    const o = Object.assign(this.options, rest);
    const t = this.ctx.currentTime;
    const ramp = (param, v) => param.setTargetAtTime(v, t, 0.02);

    this.denoise.port.postMessage({ type: 'params', ...strengthToParams(o.strength) });
    this.hp.frequency.setValueAtTime(o.highpassHz, t);
    ramp(this.hp.frequency, o.highpass ? o.highpassHz : 10);
    const f0 = humHz(o.hum);
    this.hum.forEach((f, i) => {
      if (f0) f.frequency.setValueAtTime(f0 * (i + 1), t);
      ramp(f.gain, f0 ? -30 : 0);
    });
    this.presence.frequency.setValueAtTime(o.presenceHz, t);
    ramp(this.presence.gain, o.voice ? o.presenceDb : 0);
    if (o.level) {
      this.comp.threshold.setValueAtTime(-30, t);
      this.comp.knee.setValueAtTime(10, t);
      this.comp.ratio.setValueAtTime(4, t);
      ramp(this.makeup.gain, 2); // +6 dB
    } else {
      this.comp.threshold.setValueAtTime(0, t);
      this.comp.knee.setValueAtTime(0, t);
      this.comp.ratio.setValueAtTime(1, t);
      ramp(this.makeup.gain, 1);
    }
  }

  /** true: hear the untouched signal with the same latency, for A/B comparison. */
  setBypass(on) {
    const t = this.ctx.currentTime;
    this.wet.gain.setTargetAtTime(on ? 0 : 1, t, 0.015);
    this.dry.gain.setTargetAtTime(on ? 1 : 0, t, 0.015);
  }

  dispose() {
    this.input.disconnect();
    this.output.disconnect();
    this.denoise.port.onmessage = null;
  }
}

/**
 * Create the chain. Connect with `source.connect(chain.input); chain.output.connect(destination)`.
 * @param {BaseAudioContext} ctx
 * @param {Partial<typeof DEFAULT_OPTIONS>} [options]
 */
export function createDenoiseChain(ctx, options = {}) {
  return new DenoiseChain(ctx, options);
}
