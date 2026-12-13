const $ = (id) => document.getElementById(id);
const send = async (msg) => {
  const res = await chrome.runtime.sendMessage({ ...msg, target: 'bg' });
  if (res?.error) throw new Error(res.error);
  return res;
};

let tab = null;
let active = false;
let settings = null;

function showError(e) {
  const el = $('err');
  if (!e) {
    el.hidden = true;
    return;
  }
  const m = String(e.message || e);
  el.textContent = /chrome:\/\/|Chrome pages|cannot be captured|webstore/i.test(m)
    ? 'このページの音は取り込めません'
    : /active stream/i.test(m)
      ? 'このタブは別の拡張機能などが取り込み中です'
      : m;
  el.hidden = false;
}

function renderActive() {
  $('power').setAttribute('aria-pressed', String(active));
  $('power').textContent = active ? 'ON' : 'OFF';
  $('ab').disabled = !active;
  if (!active) {
    $('cut').textContent = '— dB';
    $('cutbar').style.width = '0';
  }
}

function renderSettings() {
  $('strength').value = settings.strength;
  $('strengthVal').textContent = settings.strength;
  $('highpass').checked = settings.highpass;
  $('voice').checked = settings.voice;
  $('level').checked = settings.level;
  for (const b of document.querySelectorAll('[data-hum]')) b.setAttribute('aria-checked', String(b.dataset.hum === settings.hum));
}

async function update(patch) {
  settings = { ...settings, ...patch };
  renderSettings();
  try {
    settings = await send({ type: 'settings', settings: patch });
  } catch (e) {
    showError(e);
  }
}

async function poll() {
  try {
    const st = await send({ type: 'status', tabId: tab.id });
    if (st.active !== active) {
      active = st.active;
      renderActive();
    }
    if (active) {
      // reductionDb is the share of energy removed; show it while sound is playing
      const playing = st.inputDb > -150;
      const cut = playing ? Math.max(0, -st.reductionDb) : 0;
      $('cut').textContent = playing ? `−${cut.toFixed(1)} dB` : '無音';
      $('cutbar').style.width = `${Math.min(100, (cut / 30) * 100)}%`;
    }
  } catch {
    // service worker restarting; next tick
  }
}

async function toggle() {
  showError(null);
  $('power').disabled = true;
  try {
    if (active) {
      await send({ type: 'stop', tabId: tab.id });
      active = false;
    } else {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      await send({ type: 'start', tabId: tab.id, streamId });
      active = true;
    }
  } catch (e) {
    showError(e);
  } finally {
    $('power').disabled = false;
    renderActive();
  }
}

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    $('host').textContent = tab.url ? new URL(tab.url).host || tab.url : '';
  } catch {
    $('host').textContent = '';
  }
  settings = await send({ type: 'getSettings' });
  renderSettings();
  const st = await send({ type: 'status', tabId: tab.id });
  active = !!st.active;
  renderActive();

  $('power').addEventListener('click', toggle);
  $('strength').addEventListener('input', (e) => update({ strength: Number(e.target.value) }));
  $('highpass').addEventListener('change', (e) => update({ highpass: e.target.checked }));
  $('voice').addEventListener('change', (e) => update({ voice: e.target.checked }));
  $('level').addEventListener('change', (e) => update({ level: e.target.checked }));
  for (const b of document.querySelectorAll('[data-hum]')) b.addEventListener('click', () => update({ hum: b.dataset.hum }));

  const ab = $('ab');
  const hold = (on) => {
    if (!active) return;
    ab.classList.toggle('held', on);
    send({ type: 'bypass', tabId: tab.id, on }).catch(showError);
  };
  ab.addEventListener('pointerdown', (e) => {
    ab.setPointerCapture(e.pointerId);
    hold(true);
  });
  ab.addEventListener('pointerup', () => hold(false));
  ab.addEventListener('pointercancel', () => hold(false));
  window.addEventListener('blur', () => ab.classList.contains('held') && hold(false));

  // the service worker turns A/B off if the popup closes while the button is held
  chrome.runtime.connect({ name: `popup:${tab.id}` });
  setInterval(poll, 250);
  poll();
}

init().catch(showError);
