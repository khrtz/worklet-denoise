import { DEFAULTS } from './settings.js';

const OFFSCREEN = 'offscreen.html';
const ACCENT = '#00D26A';
let creating = null;

async function hasOffscreen() {
  const ctxs = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return ctxs.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({ url: OFFSCREEN, reasons: ['USER_MEDIA'], justification: 'Process captured tab audio to reduce noise' })
      .finally(() => (creating = null));
  }
  await creating;
}

async function toOffscreen(msg) {
  const res = await chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
  if (res?.error) throw new Error(res.error);
  return res;
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...settings };
}

async function activeTabs() {
  const { active = [] } = await chrome.storage.session.get('active');
  return active;
}
async function setActive(tabId, on) {
  const set = new Set(await activeTabs());
  if (on) set.add(tabId);
  else set.delete(tabId);
  await chrome.storage.session.set({ active: [...set] });
  await badge(tabId, on);
  if (!on && set.size === 0 && (await hasOffscreen())) await chrome.offscreen.closeDocument();
}

async function badge(tabId, on) {
  try {
    await chrome.action.setBadgeText({ tabId, text: on ? 'ON' : '' });
    if (on) await chrome.action.setBadgeBackgroundColor({ tabId, color: ACCENT });
  } catch {
    // tab already gone
  }
}

async function handle(msg) {
  switch (msg.type) {
    case 'start': {
      await ensureOffscreen();
      await toOffscreen({ type: 'start', tabId: msg.tabId, streamId: msg.streamId, settings: await getSettings() });
      await setActive(msg.tabId, true);
      return { ok: true };
    }
    case 'stop': {
      if (await hasOffscreen()) await toOffscreen({ type: 'stop', tabId: msg.tabId });
      await setActive(msg.tabId, false);
      return { ok: true };
    }
    case 'ended':
      await setActive(msg.tabId, false);
      return { ok: true };
    case 'status': {
      if (!(await hasOffscreen())) return { active: false };
      return toOffscreen({ type: 'status', tabId: msg.tabId });
    }
    case 'getSettings':
      return getSettings();
    case 'settings': {
      const settings = { ...(await getSettings()), ...msg.settings };
      await chrome.storage.local.set({ settings });
      if (await hasOffscreen()) await toOffscreen({ type: 'settings', settings });
      return settings;
    }
    case 'bypass':
      if (await hasOffscreen()) await toOffscreen({ type: 'bypass', tabId: msg.tabId, on: msg.on });
      return { ok: true };
    default:
      return { error: `unknown message ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'bg') return;
  handle(msg).then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  const m = /^popup:(\d+)$/.exec(port.name);
  if (!m) return;
  const tabId = Number(m[1]);
  port.onDisconnect.addListener(async () => {
    if (await hasOffscreen()) await toOffscreen({ type: 'bypass', tabId, on: false }).catch(() => {});
  });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (!(await activeTabs()).includes(tabId)) return;
  if (await hasOffscreen()) await toOffscreen({ type: 'stop', tabId }).catch(() => {});
  await setActive(tabId, false);
});

// per-tab badges are cleared on navigation; capture keeps running, so put it back
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status === 'loading' && (await activeTabs()).includes(tabId)) await badge(tabId, true);
});

// offscreen document (and every capture) is gone after a browser restart
chrome.runtime.onStartup.addListener(() => chrome.storage.session.set({ active: [] }));
