/**
 * GGV Dialer — content script (WhatsApp Web)
 *
 * Estratégia: PASSIVA. Não toca na árvore do WA Web com MutationObserver
 * global (isso quebra o React). O painel é aberto/fechado só sob comando
 * do background (toolbar click ou Ctrl+Shift+L). Dentro do painel, o
 * SDR cola uma lista CSV de contatos e dispara o power dialer.
 *
 * Fluxo do power dialer:
 *   1. SDR cola lista nome,telefone (1 por linha)
 *   2. Clica ▶ Iniciar
 *   3. Content manda chrome.runtime.sendMessage({type:'GGV_PLACE_CALL'})
 *   4. Background chama POST /api/sessions/{id}/calls/outgoing no OpenWA
 *   5. OpenWA (patcheado) faz pupPage.evaluate() que dispara chamada via
 *      Store.Cmd.call no WA Web → cliente recebe ligação de voz
 *   6. Quando SDR marca "Chamada encerrada", próximo contato é discado
 */

(() => {
  if (window.__GGV_DIALER_LOADED__) return;
  window.__GGV_DIALER_LOADED__ = true;

  const PANEL_ID = 'ggv-dialer-panel-root';
  const OPENWA_BASE_DEFAULT = 'http://localhost:2785';

  // -------- Storage helpers (inlined — content scripts não suportam ES modules) ----
  const DEFAULTS = { openwaBase: OPENWA_BASE_DEFAULT, sessionId: 'ggv-main', apiKey: '' };
  function loadConfig() {
    return new Promise(r => chrome.storage.local.get(DEFAULTS, c => r({ ...DEFAULTS, ...c })));
  }

  // -------- Utilities ----
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]),
    );
  }
  function normalizePhone(phone) {
    return String(phone).replace(/\D/g, '');
  }

  // -------- Build HTML ----
  function buildPanelHTML() {
    return `
      <div class="ggv-panel-header">
        <h2>📞 GGV Dialer</h2>
        <button class="ggv-panel-close" id="ggv-close-panel">×</button>
      </div>
      <div class="ggv-panel-body">
        <div id="ggv-status-area"></div>

        <div class="ggv-stats">
          <span><strong id="ggv-stat-remaining">0</strong> restantes</span>
          <span><strong id="ggv-stat-called">0</strong> ligados</span>
          <span><strong id="ggv-stat-current">—</strong> atual</span>
        </div>

        <div class="ggv-section">
          <h3>Importar lista</h3>
          <p class="ggv-hint">1 por linha: <code>nome,telefone</code></p>
          <textarea class="ggv-textarea" id="ggv-csv-input"
            placeholder="João Silva,5511999999999&#10;Maria Santos,5511988887777"></textarea>
          <button class="ggv-btn-primary" id="ggv-load-list">Carregar lista</button>
        </div>

        <div class="ggv-section" id="ggv-power-section" style="display:none">
          <button class="ggv-btn-primary" id="ggv-start-sequence">
            ▶ Iniciar power dialer
          </button>
          <button class="ggv-btn-danger" id="ggv-stop-sequence" style="display:none">
            ■ Parar
          </button>
          <button class="ggv-btn-success" id="ggv-call-next" style="display:none">
            ✓ Chamada encerrada — próximo
          </button>
        </div>

        <div class="ggv-section">
          <h3>Contatos na fila</h3>
          <div id="ggv-contact-list" class="ggv-contact-list">
            <em class="ggv-empty">Nenhum contato carregado.</em>
          </div>
        </div>

        <div class="ggv-section">
          <h3>Configuração</h3>
          <div class="ggv-row">
            <label>OpenWA URL</label>
            <input class="ggv-input" id="ggv-openwa-base" placeholder="http://localhost:2785" />
          </div>
          <div class="ggv-row">
            <label>Sessão</label>
            <input class="ggv-input" id="ggv-session-id" placeholder="ggv-main" />
          </div>
          <div class="ggv-row">
            <label>API Key</label>
            <input class="ggv-input" id="ggv-api-key" type="password" placeholder="opcional" />
          </div>
          <button class="ggv-btn-primary" id="ggv-save-config">Salvar config</button>
        </div>
      </div>
    `;
  }

  const STYLES = `
    #${PANEL_ID} {
      position: fixed;
      top: 0; right: 0;
      width: 360px; height: 100vh;
      background: #fff;
      border-left: 1px solid #ddd;
      box-shadow: -4px 0 20px rgba(0,0,0,.08);
      z-index: 999999;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      transform: translateX(100%);
      transition: transform .25s ease;
      overflow-y: auto;
      color: #222;
    }
    #${PANEL_ID}.open { transform: translateX(0); }
    .ggv-panel-header {
      display: flex; justify-content: space-between; align-items: center;
      padding: 14px 16px; background: #002060; color: #fff;
      position: sticky; top: 0; z-index: 10;
    }
    .ggv-panel-header h2 { font-size: 16px; margin: 0; font-weight: 600; }
    .ggv-panel-close {
      background: transparent; border: none; color: #fff;
      font-size: 24px; cursor: pointer; padding: 0 6px; line-height: 1;
    }
    .ggv-panel-body { padding: 12px 16px 60px; }
    .ggv-stats {
      display: flex; gap: 12px; padding: 10px; background: #f5f5f9;
      border-radius: 6px; margin-bottom: 14px; font-size: 13px;
    }
    .ggv-stats span { flex: 1; }
    .ggv-stats strong { display: block; font-size: 16px; color: #002060; }
    .ggv-section { margin-bottom: 16px; }
    .ggv-section h3 {
      font-size: 13px; font-weight: 600; margin: 0 0 6px;
      color: #002060; text-transform: uppercase; letter-spacing: .04em;
    }
    .ggv-hint { font-size: 12px; color: #666; margin: 4px 0 6px; }
    .ggv-hint code {
      background: #f0f0f4; padding: 1px 4px; border-radius: 3px; font-size: 11px;
    }
    .ggv-textarea {
      width: 100%; min-height: 100px; padding: 8px; border: 1px solid #ddd;
      border-radius: 4px; font-family: ui-monospace, monospace; font-size: 12px;
      resize: vertical; box-sizing: border-box;
    }
    .ggv-input {
      width: 100%; padding: 8px; border: 1px solid #ddd;
      border-radius: 4px; font-size: 13px; box-sizing: border-box;
    }
    .ggv-btn-primary {
      background: #002060; color: #fff; border: none; padding: 8px 12px;
      border-radius: 4px; cursor: pointer; font-size: 13px; font-weight: 600;
      width: 100%; margin-top: 6px;
    }
    .ggv-btn-primary:hover { background: #001a4d; }
    .ggv-btn-success {
      background: #00BA8A; color: #fff; border: none; padding: 10px 12px;
      border-radius: 4px; cursor: pointer; font-size: 14px; font-weight: 600;
      width: 100%; margin-top: 6px;
    }
    .ggv-btn-success:hover { background: #00a37a; }
    .ggv-btn-danger {
      background: #c0392b; color: #fff; border: none; padding: 8px 12px;
      border-radius: 4px; cursor: pointer; font-size: 13px; font-weight: 600;
      width: 100%; margin-top: 6px;
    }
    .ggv-row { margin-bottom: 8px; }
    .ggv-row label {
      display: block; font-size: 11px; color: #555;
      margin-bottom: 3px; font-weight: 500;
    }
    .ggv-contact-list {
      max-height: 200px; overflow-y: auto; border: 1px solid #eee;
      border-radius: 4px; padding: 4px;
    }
    .ggv-contact {
      display: flex; justify-content: space-between; align-items: center;
      padding: 6px 8px; border-bottom: 1px solid #f0f0f4; font-size: 13px;
    }
    .ggv-contact:last-child { border-bottom: none; }
    .ggv-contact.called { background: #f0fff7; }
    .ggv-contact.current {
      background: #fff8e1; border-left: 3px solid #f39c12; font-weight: 600;
    }
    .ggv-contact button {
      background: #00BA8A; color: #fff; border: none; padding: 3px 8px;
      border-radius: 3px; cursor: pointer; font-size: 11px;
    }
    .ggv-contact.called button { background: #ccc; cursor: not-allowed; }
    .ggv-empty { color: #999; font-size: 12px; padding: 10px; display: block; }
    .ggv-status-banner {
      padding: 10px 12px; background: #fff3cd; border: 1px solid #ffe69c;
      border-radius: 4px; font-size: 13px; margin-bottom: 12px; color: #856404;
    }
    .ggv-status-banner-ok {
      padding: 10px 12px; background: #d4edda; border: 1px solid #c3e6cb;
      border-radius: 4px; font-size: 13px; margin-bottom: 12px; color: #155724;
    }
    .ggv-status-banner-err {
      padding: 10px 12px; background: #f8d7da; border: 1px solid #f5c6cb;
      border-radius: 4px; font-size: 13px; margin-bottom: 12px; color: #721c24;
    }
  `;

  // -------- State ----
  let panelEl = null;
  let contacts = []; // [{name, phone, called: false, current: false}]
  let currentIdx = -1;
  let running = false;

  function setStatus(msg, kind = 'warn') {
    const area = panelEl?.querySelector('#ggv-status-area');
    if (!area) return;
    const cls = kind === 'ok' ? 'ggv-status-banner-ok'
              : kind === 'err' ? 'ggv-status-banner-err'
              : 'ggv-status-banner';
    area.innerHTML = msg
      ? `<div class="${cls}">${escapeHtml(msg)}</div>`
      : '';
  }

  function updateStats() {
    const remaining = contacts.filter(c => !c.called).length;
    const called = contacts.filter(c => c.called).length;
    const current = currentIdx >= 0 && contacts[currentIdx]
      ? contacts[currentIdx].name
      : '—';
    const sRem = panelEl?.querySelector('#ggv-stat-remaining');
    const sCal = panelEl?.querySelector('#ggv-stat-called');
    const sCur = panelEl?.querySelector('#ggv-stat-current');
    if (sRem) sRem.textContent = remaining;
    if (sCal) sCal.textContent = called;
    if (sCur) sCur.textContent = current;
  }

  function renderContacts() {
    const list = panelEl?.querySelector('#ggv-contact-list');
    if (!list) return;
    if (contacts.length === 0) {
      list.innerHTML = '<em class="ggv-empty">Nenhum contato carregado.</em>';
      return;
    }
    list.innerHTML = contacts.map((c, i) => {
      const classes = ['ggv-contact'];
      if (c.called) classes.push('called');
      if (i === currentIdx) classes.push('current');
      return `
        <div class="${classes.join(' ')}" data-idx="${i}">
          <span>${escapeHtml(c.name)} <small style="color:#999">${escapeHtml(c.phone)}</small></span>
          <button ${c.called ? 'disabled' : ''} data-call-idx="${i}">
            ${c.called ? '✓' : '📞'}
          </button>
        </div>
      `;
    }).join('');
    list.querySelectorAll('button[data-call-idx]').forEach(btn => {
      btn.addEventListener('click', e => {
        const idx = +e.target.getAttribute('data-call-idx');
        manualCall(idx);
      });
    });
  }

  function parseCsv(text) {
    return text.split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const [name, ...rest] = line.split(',').map(s => s.trim());
        return { name: name || '(sem nome)', phone: rest.join(','), raw: line };
      })
      .filter(c => normalizePhone(c.phone).length >= 8);
  }

  function loadListFromTextarea() {
    const ta = panelEl.querySelector('#ggv-csv-input');
    const parsed = parseCsv(ta.value);
    if (parsed.length === 0) {
      setStatus('Nenhum contato válido. Use linhas como "Nome,5511999999999".');
      return;
    }
    contacts = parsed.map(c => ({
      name: c.name,
      phone: normalizePhone(c.phone),
      called: false,
    }));
    currentIdx = -1;
    panelEl.querySelector('#ggv-power-section').style.display = 'block';
    renderContacts();
    updateStats();
    setStatus(`✓ ${contacts.length} contatos carregados`, 'ok');
    setTimeout(() => setStatus(''), 2500);
  }

  async function placeCall(contact) {
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'GGV_PLACE_CALL',
        payload: { phone: contact.phone, video: false },
      });
      if (!response?.ok) {
        throw new Error(response?.error ?? 'OpenWA recusou a chamada');
      }
      return response;
    } catch (e) {
      setStatus(`Erro ao ligar para ${contact.name}: ${e.message}`, 'err');
      throw e;
    }
  }

  async function manualCall(idx) {
    if (contacts[idx]?.called) return;
    currentIdx = idx;
    contacts[idx].called = true;
    renderContacts();
    updateStats();
    const contact = contacts[idx];
    setStatus(`Ligando para ${contact.name} (${contact.phone})…`, 'warn');
    try {
      const r = await placeCall(contact);
      setStatus(`✓ Chamada originada para ${contact.name}. callId: ${r.callId ?? '(?)'}`, 'ok');
      showNextButton();
    } catch (e) {
      // já mostra erro no placeCall
    }
  }

  async function startSequence() {
    const next = contacts.findIndex(c => !c.called);
    if (next < 0) {
      setStatus('Todos os contatos já foram ligados.', 'ok');
      return;
    }
    running = true;
    panelEl.querySelector('#ggv-start-sequence').style.display = 'none';
    panelEl.querySelector('#ggv-stop-sequence').style.display = 'block';
    panelEl.querySelector('#ggv-call-next').style.display = 'none';
    await manualCall(next);
  }

  function showNextButton() {
    if (!running) return;
    const btn = panelEl.querySelector('#ggv-call-next');
    btn.style.display = 'block';
    btn.textContent = '✓ Chamada encerrada — próximo';
    btn.scrollIntoView({ block: 'nearest' });
  }

  async function callNext() {
    if (!running) return;
    const next = contacts.findIndex((c, i) => !c.called && i > currentIdx);
    if (next < 0) {
      // wrap-around to first not-called
      const wrap = contacts.findIndex(c => !c.called);
      if (wrap < 0) {
        setStatus('🏁 Power dialer concluído — todos os contatos ligados.', 'ok');
        stopSequence();
        return;
      }
      currentIdx = wrap - 1;
    }
    panelEl.querySelector('#ggv-call-next').style.display = 'none';
    await manualCall(next < 0 ? contacts.findIndex(c => !c.called) : next);
  }

  function stopSequence() {
    running = false;
    panelEl.querySelector('#ggv-start-sequence').style.display = 'block';
    panelEl.querySelector('#ggv-stop-sequence').style.display = 'none';
    panelEl.querySelector('#ggv-call-next').style.display = 'none';
  }

  function wirePanel(root) {
    root.querySelector('#ggv-close-panel').addEventListener('click', () => {
      root.classList.remove('open');
      if (running) stopSequence();
    });
    root.querySelector('#ggv-load-list').addEventListener('click', loadListFromTextarea);
    root.querySelector('#ggv-start-sequence').addEventListener('click', startSequence);
    root.querySelector('#ggv-stop-sequence').addEventListener('click', stopSequence);
    root.querySelector('#ggv-call-next').addEventListener('click', callNext);

    // Carrega config no painel
    loadConfig().then(cfg => {
      const baseInput = root.querySelector('#ggv-openwa-base');
      const sessionInput = root.querySelector('#ggv-session-id');
      const apiInput = root.querySelector('#ggv-api-key');
      if (baseInput) baseInput.value = cfg.openwaBase ?? '';
      if (sessionInput) sessionInput.value = cfg.sessionId ?? '';
      if (apiInput) apiInput.value = cfg.apiKey ?? '';
    });

    root.querySelector('#ggv-save-config').addEventListener('click', async () => {
      const openwaBase = root.querySelector('#ggv-openwa-base').value.trim();
      const sessionId = root.querySelector('#ggv-session-id').value.trim();
      const apiKey = root.querySelector('#ggv-api-key').value.trim();
      await chrome.storage.local.set({ openwaBase, sessionId, apiKey });
      setStatus('✓ Configuração salva', 'ok');
      setTimeout(() => setStatus(''), 2000);
    });
  }

  function ensurePanel() {
    if (panelEl) return panelEl;
    const styleEl = document.createElement('style');
    styleEl.id = 'ggv-dialer-styles';
    styleEl.textContent = STYLES;
    document.head.appendChild(styleEl);

    panelEl = document.createElement('div');
    panelEl.id = PANEL_ID;
    panelEl.innerHTML = buildPanelHTML();
    document.body.appendChild(panelEl);
    wirePanel(panelEl);
    return panelEl;
  }

  function togglePanel() {
    const p = ensurePanel();
    p.classList.toggle('open');
  }

  // Listen to background's toggle request
  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type === 'GGV_TOGGLE_PANEL') {
      togglePanel();
    }
  });
})();