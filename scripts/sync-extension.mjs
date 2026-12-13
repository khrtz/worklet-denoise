// Copies src/ into examples/chrome-extension/lib/ (an extension cannot load files outside its folder).
import { cpSync, rmSync, mkdirSync } from 'node:fs';
const from = new URL('../src/', import.meta.url);
const to = new URL('../examples/chrome-extension/lib/', import.meta.url);
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const f of ['index.js', 'core.js', 'fft.js', 'worklet.js']) cpSync(new URL(f, from), new URL(f, to));
console.log('copied src/*.js to examples/chrome-extension/lib/');
