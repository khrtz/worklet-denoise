# Chrome extension example

Captures the audio of a tab with `tabCapture`, runs it through `createDenoiseChain` in an offscreen document, and plays it back. The popup (Japanese UI) sets strength, rumble filter, hum filter (50/60 Hz), presence, and compressor, and has a hold-to-compare button.

```
npm run build:example      # from the repository root; copies src/ into lib/
```

Then open `chrome://extensions`, turn on Developer mode, choose "Load unpacked", and select this folder. Pin the extension, open a tab that is playing sound, and press the button.

The library calls are in `offscreen.js` (`registerDenoise`, `createDenoiseChain`, `chain.update`, `chain.setBypass`).
