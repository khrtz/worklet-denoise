export class FFT {
  constructor(n: number);
  readonly n: number;
  transform(re: Float64Array, im: Float64Array, inverse?: boolean): void;
}
