// AudioWorkletGlobalScope entry. Load it with audioWorklet.addModule(); see registerDenoise().
import { DenoiseCore } from './core.js';

export const PROCESSOR_NAME = 'worklet-denoise';

class DenoiseProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.core = new DenoiseCore({ sampleRate, onStats: (s) => this.port.postMessage({ type: 'stats', ...s }) });
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d && d.type === 'params') this.core.setParams(d);
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const out = outputs[0];
    const iL = (input && input[0]) || null;
    const iR = (input && (input[1] || input[0])) || null;
    this.core.process(iL, iR, out[0], out[1] || null);
    return true;
  }
}

registerProcessor(PROCESSOR_NAME, DenoiseProcessor);
