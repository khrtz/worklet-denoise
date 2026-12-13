// Holds the captured tab streams and their processing chains.
import { createDenoiseChain, registerDenoise } from './lib/index.js';

let ctx = null;
let ready = null;
const tabs = new Map(); // tabId -> { stream, source, chain }

async function ensureContext() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    ready = registerDenoise(ctx);
  }
  await ready;
  if (ctx.state === 'suspended') await ctx.resume();
}

async function start(tabId, streamId, settings) {
  stop(tabId);
  await ensureContext();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  const source = ctx.createMediaStreamSource(stream);
  const chain = createDenoiseChain(ctx, settings);
  source.connect(chain.input);
  chain.output.connect(ctx.destination);
  tabs.set(tabId, { stream, source, chain });
  for (const track of stream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (tabs.get(tabId)?.stream === stream) {
        stop(tabId);
        chrome.runtime.sendMessage({ target: 'bg', type: 'ended', tabId });
      }
    });
  }
}

function stop(tabId) {
  const t = tabs.get(tabId);
  if (!t) return;
  tabs.delete(tabId);
  t.chain.dispose();
  t.source.disconnect();
  for (const track of t.stream.getTracks()) track.stop();
}

async function handle(msg) {
  switch (msg.type) {
    case 'start':
      await start(msg.tabId, msg.streamId, msg.settings);
      return { ok: true };
    case 'stop':
      stop(msg.tabId);
      return { ok: true, remaining: tabs.size };
    case 'settings':
      for (const t of tabs.values()) t.chain.update(msg.settings);
      return { ok: true };
    case 'bypass':
      tabs.get(msg.tabId)?.chain.setBypass(msg.on);
      return { ok: true };
    case 'status': {
      const t = tabs.get(msg.tabId);
      return t ? { active: true, ...t.chain.stats } : { active: false };
    }
    case 'list':
      return { tabIds: [...tabs.keys()] };
    default:
      return { error: `unknown message ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  handle(msg).then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
  return true;
});
