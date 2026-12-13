export interface DenoiseParams {
  enabled: boolean;
  /** How far noise-only bins are pushed down, in dB. */
  reductionDb: number;
  /** Noise over-estimation factor (1 = none). */
  overSub: number;
}

export interface DenoiseStats {
  /** Energy change of the spectral stage in dB (negative = removed). */
  reductionDb: number;
  /** Mean input power per frame in dB. About -200 for silence. */
  inputDb: number;
}

export const TUNING: Readonly<{
  frame: number;
  hop: number;
  trackerBias: number;
  psdSmooth: number;
  subWindowSec: number;
  subWindows: number;
  ddAlpha: number;
  xiMin: number;
}>;
export const DEFAULT_PARAMS: Readonly<DenoiseParams>;

/** Map a 0..100 strength to denoiser parameters. */
export function strengthToParams(strength: number): DenoiseParams;
/** Wiener gain xi / (1 + xi). */
export function wienerGain(xi: number): number;
/** [1 2 1]/4 smoothing across frequency. `out` must have the same length as `gain`. */
export function smoothGain(gain: Float64Array, out: Float64Array): void;

export class DenoiseCore {
  constructor(opts: { sampleRate: number; onStats?: (s: DenoiseStats) => void });
  /** Algorithmic delay in samples. */
  readonly latency: number;
  readonly N: number;
  readonly H: number;
  readonly BINS: number;
  setParams(p: Partial<DenoiseParams>): void;
  /** Process a block of any length. Pass null for silence. Output is delayed by `latency` samples. */
  process(iL: Float32Array | null, iR: Float32Array | null, oL: Float32Array, oR: Float32Array | null): void;
}
