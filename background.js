/**
 * GGV Dialer — background service worker (MV3 module)
 *
 * Responsabilidades:
 *   1. Clicar no ícone da extensão → toggle painel na aba WA Web
 *   2. Recarregar content script se WA Web já estava aberto quando a
 *      extensão foi instalada/atualizada
 *   3. Disparar chamada via OpenWA local (PATCHEADO)
 */

const WA_URL_PATTERNS = [
  'web.whatsapp.com',
  'business.whatsapp.com',
];

const OPENWA_BASE_DEFAULT = 'http://localhost:2785';
const DEFAULT_SESSION = 'ggv-main'; // ajuste se sua sessão tiver outro nome

function isWaWebTab(tab) {
  return tab?.url && WA_URL_PATTERNS.some(p => tab.url.includes(p));
}

async function togglePanelOnWaWeb() {
  const tabs = await chrome.tabs.query({
    url: WA_URL_PATTERNS.flatMap(p => [`*://${p}/*`]),
  });
  const waTab = tabs.find(isWaWebTab);
  if (!waTab) {
    await chrome.tabs.create({ url: 'https://web.whatsapp.com', active: true });
    return { ok: false, reason: 'opened-wa-web' };
  }
  try {
    await chrome.tabs.sendMessage(waTab.id, { type: 'GGV_TOGGLE_PANEL' });
    return { ok: true, tabId: waTab.id };
  } catch (e) {
    // Content script não carregou → reinjeta
    await chrome.scripting.executeScript({
      target: { tabId: waTab.id },
      files: ['content.js'],
    });
    await chrome.tabs.sendMessage(waTab.id, { type: 'GGV_TOGGLE_PANEL' });
    return { ok: true, tabId: waTab.id, reinjected: true };
  }
}

async function placeOutgoingCall({ phone, video = false }) {
  const cfg = await chrome.storage.local.get({
    openwaBase: OPENWA_BASE_DEFAULT,
    sessionId: DEFAULT_SESSION,
    apiKey: '',
  });

  const url = `${cfg.openwaBase.replace(/\/+$/, '')}/api/sessions/${encodeURIComponent(cfg.sessionId)}/calls/outgoing`;
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ phone, video }),
  });

  const text = await res.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { /* keep null */ }

  if (!res.ok) {
    const msg =
      payload?.message ||
      payload?.error ||
      `HTTP ${res.status}: ${text.slice(0, 200)}`;
    throw new Error(msg);
  }
  return { ok: true, callId: payload?.callId, raw: payload };
}

// Toolbar icon click — sem default_popup, este handler é chamado
chrome.action.onClicked.addListener(() => {
  togglePanelOnWaWeb();
});

// Mensagens do content script / popup
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'GGV_FORCE_TOGGLE') {
    togglePanelOnWaWeb().then(sendResponse);
    return true;
  }
  if (msg.type === 'GGV_PLACE_CALL') {
    placeOutgoingCall(msg.payload)
      .then(r => sendResponse({ ok: true, ...r }))
      .catch(e => sendResponse({ ok: false, error: e?.message ?? String(e) }));
    return true;
  }
  if (msg.type === 'GGV_GET_CONFIG') {
    chrome.storage.local.get(
      { openwaBase: OPENWA_BASE_DEFAULT, sessionId: DEFAULT_SESSION, apiKey: '' },
      cfg => sendResponse(cfg),
    );
    return true;
  }
  return false;
});

// Recarrega content scripts nas abas WA Web já abertas
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({
    url: WA_URL_PATTERNS.flatMap(p => [`*://${p}/*`]),
  });
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        files: ['content.js'],
      });
    } catch (e) { /* tab restrita, ignora */ }
  }
});

// Atalho de teclado opcional
try {
  chrome.commands?.onCommand.addListener((command) => {
    if (command === 'open-dialer') togglePanelOnWaWeb();
  });
} catch (e) { /* commands só funcionam em produção */ }