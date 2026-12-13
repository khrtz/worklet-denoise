import type { DenoiseStats } from './core.js';
export { DenoiseCore, DenoiseParams, DenoiseStats, DEFAULT_PARAMS, TUNING, strengthToParams, wienerGain, smoothGain } from './core.js';

export interface DenoiseOptions {
  /** 0..100. 0 disables the spectral stage. Default 60. */
  strength: number;
  /** Cut rumble below `highpassHz`. Default true. */
  highpass: boolean;
  /** Default 80. */
  highpassHz: number;
  /** Mains hum notches at f, 2f, 3f, 4f. Default 'off'. */
  hum: 'off' | 50 | 60 | '50' | '60' | number | false;
  /** Presence boost for speech. Default false. */
  voice: boolean;
  /** Default 2800. */
  presenceHz: number;
  /** Default 4. */
  presenceDb: number;
  /** Compressor with makeup gain. Default false. */
  level: boolean;
  /** Called about 4 times per second. */
  onStats?: (s: DenoiseStats) => void;
}

export const DEFAULT_OPTIONS: Readonly<DenoiseOptions>;
export const workletUrl: URL;
export const DENOISE_LATENCY_SAMPLES: 1024;
export const COMPRESSOR_LOOKAHEAD_SEC: 0.006;

/** Load the worklet module. Call once per context. */
export function registerDenoise(ctx: BaseAudioContext, url?: string | URL): Promise<void>;

export class DenoiseChain {
  constructor(ctx: BaseAudioContext, options?: Partial<DenoiseOptions>);
  readonly ctx: BaseAudioContext;
  /** Connect your source here. */
  readonly input: GainNode;
  /** Connect this to your destination. */
  readonly output: GainNode;
  readonly denoise: AudioWorkletNode;
  readonly options: DenoiseOptions;
  stats: DenoiseStats;
  /** Delay of the wet path in seconds. The dry (bypass) path has the same delay. */
  readonly latencySeconds: number;
  update(patch?: Partial<DenoiseOptions>): void;
  setBypass(on: boolean): void;
  dispose(): void;
}

export function createDenoiseChain(ctx: BaseAudioContext, options?: Partial<DenoiseOptions>): DenoiseChain;
