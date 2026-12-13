# worklet-denoise

[日本語](README.md)

Spectral noise reduction for the browser, in a dependency-free AudioWorklet. It tracks the noise floor on an STFT and attenuates with a Wiener gain. One call builds a chain with a rumble filter, hum notches, a presence boost, and a compressor around it.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![javascript](https://img.shields.io/badge/ESM-JavaScript-F7DF1E.svg)](package.json)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

![Spectrograms before and after](docs/images/hero_spectrogram.png)

*Synthetic signal (harmonic voice-like tone, white noise, 50 Hz hum, input SNR 8 dB) processed in Node with this library's DSP core and the same filters as the chain.*

## What it solves

It removes hiss, mains hum, and low rumble from live or playing audio, in real time.

- No dependencies. The FFT is included (`src/fft.js`). No wasm, no model.
- Unlike learned denoisers (RNNoise and similar), there are no weights to ship or build. In exchange it is a classic method: it works on fairly stationary noise, and struggles with voice-like or fast-changing noise (see Limitations).
- It follows a change in noise level in about 2 seconds.
- Stereo goes through one FFT with the same gain on both channels, so the stereo image is kept.
- The DSP core (`src/core.js`) uses no AudioWorklet globals, so it runs in Node for tests and offline rendering.

## Install

Not published to npm. Install from GitHub.

```
npm install github:khrtz/worklet-denoise
```

Without a bundler you can serve `src/` as it is (ESM).

## Minimal example

```js
import { registerDenoise, createDenoiseChain } from 'worklet-denoise';

const ctx = new AudioContext();
await registerDenoise(ctx); // loads the worklet, once per context

const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
const source = ctx.createMediaStreamSource(stream);

const chain = createDenoiseChain(ctx, { strength: 60, hum: 50 });
source.connect(chain.input);
chain.output.connect(ctx.destination);

chain.update({ strength: 80 }); // change at runtime
chain.setBypass(true); // hear the original with the same delay, for A/B
```

A runnable page is `examples/basic.html` (pick an audio file, play, move the sliders). Serve the repository root over http; `file://` cannot load the worklet.

```
python -m http.server 8000   # http://localhost:8000/examples/basic.html
```

## API

| Name | Description |
|---|---|
| `registerDenoise(ctx, url?)` | Loads the worklet module. Pass `url` if you bundle or host it elsewhere |
| `workletUrl` | Default worklet URL |
| `createDenoiseChain(ctx, options?)` | Builds the chain. Connect `input` and `output` (GainNodes) |
| `chain.update(patch)` | Change options at runtime |
| `chain.setBypass(on)` | Switch to the unprocessed signal (same delay) |
| `chain.stats` / `onStats` | `{ reductionDb, inputDb }`, about 4 times per second |
| `chain.latencySeconds` | Delay of the processed path in seconds |
| `chain.dispose()` | Disconnects |
| `DenoiseCore` (`worklet-denoise/core`) | The DSP core without AudioWorklet dependencies. Runs in Node |

### Options

| Name | Default | Description |
|---|---|---|
| `strength` | `60` | 0 to 100. 0 disables the denoiser. 60 pushes noise-only bands down about 20 dB, 100 about 30 dB |
| `highpass` / `highpassHz` | `true` / `80` | Cuts low rumble |
| `hum` | `'off'` | `50` or `60`. -30 dB notches at f, 2f, 3f, 4f |
| `voice` / `presenceHz` / `presenceDb` | `false` / `2800` / `4` | Lifts the speech band |
| `level` | `false` | Compressor (-30 dB threshold, 4:1) with +6 dB makeup |
| `onStats` | none | Stats callback |

Types are in `src/index.d.ts` and `src/core.d.ts`. `strength` is mapped by `strengthToParams()` to `reductionDb` and `overSub`, and sent to the worklet with `port.postMessage` (you can also pass these to `DenoiseCore.setParams` directly).

## Processing chain

![Processing chain](docs/images/chain.png)

The denoise stage runs on an STFT (1024 points, hop 256, Hann window, 75 % overlap).

1. Noise floor: per frequency bin, the minimum of the smoothed power over the last 1.6 s (8 sub-windows of 0.2 s), known as minimum statistics. The minimum reads lower than the noise mean, so it is corrected by `TRACKER_BIAS = 2.7` (mean power / minimum, measured on stationary white and pink noise).
2. Gain: the a priori SNR from the decision-directed method (Ephraim and Malah), then the Wiener gain `xi / (1 + xi)`.
3. The gain is smoothed across frequency with [1 2 1] / 4, which suppresses isolated tones ("musical noise").
4. The gain is floored at `reductionDb`.

### Stereo in one FFT

![Packing stereo into a complex FFT](docs/images/stereo_packing.png)

L is packed into the real part and R into the imaginary part of one complex FFT. A real, symmetric gain is applied and the inverse transform returns L in the real part and R in the imaginary part. Both channels get the same gain, so the left/right ratio at each frequency is unchanged (checked in `test/core.test.mjs`). It costs one forward and one inverse FFT per hop.

## Measurements

All numbers are **measured on synthetic signals**. The voice is a harmonic stack (f0 around 210 Hz, gliding) sounding for 0.5 s and pausing for 0.3 s, repeated. The noise is white or pink. 48 kHz, 10 s, and the first 2 s (while the floor settles) are excluded. Reproduce with `PRINT_SNR=1 npm test` or `node scripts/render_demo.mjs`.

![SNR improvement](docs/images/snr_improvement.png)

| Noise | Noise set relative to the voiced part (dB) | strength | SNR before (dB) | SNR after (dB) | Pause attenuation (dB) | Voice level change (dB) |
|---|---|---|---|---|---|---|
| white | 20 | 30 | 18.0 | 23.7 | -13.1 | -0.3 |
| white | 20 | 60 | 18.0 | 23.5 | -19.8 | -0.3 |
| white | 20 | 90 | 18.0 | 23.1 | -25.1 | -0.4 |
| white | 10 | 30 | 8.0 | 14.1 | -13.2 | -1.1 |
| white | 10 | 60 | 8.0 | 14.1 | -20.3 | -1.2 |
| white | 10 | 90 | 8.0 | 13.6 | -27.0 | -1.4 |
| white | 5 | 30 | 3.0 | 9.8 | -13.2 | -1.8 |
| white | 5 | 60 | 3.0 | 9.8 | -20.4 | -2.1 |
| white | 5 | 90 | 3.0 | 9.1 | -27.4 | -2.4 |
| pink | 20 | 30 | 17.9 | 20.7 | -12.7 | -0.5 |
| pink | 20 | 60 | 18.1 | 20.2 | -17.5 | -0.6 |
| pink | 20 | 90 | 18.0 | 19.5 | -21.7 | -0.7 |
| pink | 10 | 30 | 8.0 | 11.3 | -13.0 | -1.7 |
| pink | 10 | 60 | 8.0 | 10.8 | -18.5 | -2.0 |
| pink | 10 | 90 | 8.0 | 10.2 | -20.5 | -2.2 |
| pink | 5 | 30 | 3.0 | 7.1 | -12.8 | -3.2 |
| pink | 5 | 60 | 2.9 | 6.8 | -18.4 | -3.5 |
| pink | 5 | 90 | 3.0 | 6.2 | -23.7 | -4.2 |

"Noise set relative to the voiced part" refers to the RMS of the voiced segments; the SNR columns are measured over the whole signal including pauses. SNR improves in every case under these conditions (`npm test` fails if it gets worse). A higher strength lowers the pauses further, but the SNR gain saturates and then drops slightly (more for pink noise), and the voice level drops too. Use values near 100 when you want quiet pauses.

Other measurements (synthetic signals):

- Delay: 1024 samples for the denoiser (21 ms at 48 kHz). The whole chain is 27 ms with Chrome's 6 ms compressor look-ahead. In Chrome's OfflineAudioContext the processed path and the A/B path have the same delay (both 1312 samples).
- Noise level change: white noise stepped up by 15 dB at 5 s. Attenuation is -19.8 dB before the step, -1.2 dB in the first 0.5 s after, -6.3 dB at 1.5 to 2 s, and -20.0 dB at 3 to 5 s (`reductionDb` 20, `overSub` 1.6).
- Hum: a voice-like signal with 50 Hz hum (amplitude 0.05) and white noise at 10 dB SNR, rendered through the whole chain (`hum: 50`) in Chrome's OfflineAudioContext: the 50 Hz component drops by 53.5 dB and pauses by 24.2 dB (`test/offline.html`).

## Design decisions

- The noise floor uses minimum statistics, not a voice activity detector. There is no speech/no-speech decision, and the floor keeps following even when there are no pauses. The cost: sustained sounds can be treated as noise.
- The bias of the minimum is corrected with a measured constant (2.7) from stationary noise, not a derived formula.
- The gain is smoothed across frequency only. Smoothing across time slows the attack.
- There is no per-channel gain. That keeps the image, but noise that exists on one side only cannot be reduced separately.
- For the first few frames the floor is not tracked until the input buffer is full (the first frames contain zeros, read low, and would seed the floor too low).
- Hum and rumble are left to standard Web Audio nodes (notch, highpass) rather than spectral processing. A narrow line is cut deeper with less delay by an IIR filter.

## Limitations

- Sustained music or held vowels can be cut as noise. Lower `strength` or turn it off for music.
- Recordings where the noise itself keeps changing (crowds, a moving car): the floor estimate lags and the effect is weak.
- Voice-like noise (background speech) is not removed.
- The delay is 21 to 27 ms, which is unsuitable for monitoring your own voice while speaking.
- The compressor look-ahead (6 ms) is Chrome's value. In other browsers the A/B path delay may differ slightly.
- Verified in Chrome only.
- No listening tests on real recordings and no objective metrics such as PESQ. The numbers are from synthetic signals.

## Tests

```
npm test
```

Uses Node's `node:test`. It checks the FFT (against a naive DFT, inverse, size validation), stereo packing, Wiener gain and smoothing, `strengthToParams`, delay and pass-through when disabled, tracker bias, L = R in gives L = R out, the left/right ratio, that SNR never gets worse (18 conditions), following a change in noise level, and start-up behavior. To check the whole chain in a browser, serve the root over http and open `test/offline.html`.

## Regenerating the figures

```
pip install numpy matplotlib
npm run figures
```

## Example: Chrome extension

`examples/chrome-extension/` captures the audio of a tab and processes it. Run `npm run build:example` to copy `src/` into the extension's `lib/`, then load it from `chrome://extensions`. See [examples/chrome-extension/README.md](examples/chrome-extension/README.md).

## License

MIT. There are no dependencies, models, or datasets. The example extension's icons are part of this repository.

| Component | License |
|---|---|
| This repository | MIT |
| Dependencies | none |
| Trained models | not used |
