/**
 * Self-contained HTML/CSS/JS UI for the Cosmew Local Web Companion (ADR 0190).
 *
 * Security invariants:
 * - Zero external scripts, stylesheets, fonts, or CDN URLs.
 * - Never embeds the bearer token in HTML; reads `#token=` from the URL fragment once,
 *   strips it immediately via `history.replaceState`, and keeps it in closure memory only.
 * - Uses `fetch()` streaming with `Authorization: Bearer <token>` for SSE (never `?token=`).
 * - Never uses `innerHTML` / `outerHTML` / `insertAdjacentHTML`; all dynamic data renders via `textContent`.
 */
export function renderWebCompanionHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Cosmew · Local Web Companion</title>
<style>
  :root {
    --bg: #0c0e12;
    --bg-panel: #12151c;
    --bg-elev: #181c26;
    --bg-hover: #1f2533;
    --border: #252b38;
    --border-strong: #343d50;
    --fg: #e7ebf2;
    --fg-muted: #939cad;
    --fg-subtle: #667085;
    --accent: #66c2ff;
    --accent-dim: rgba(102, 194, 255, 0.14);
    --ok: #4fd18b;
    --ok-dim: rgba(79, 209, 139, 0.14);
    --warn: #f0b44c;
    --warn-dim: rgba(240, 180, 76, 0.14);
    --danger: #ff6070;
    --danger-dim: rgba(255, 96, 112, 0.16);
    --diff-add-bg: rgba(79, 209, 139, 0.12);
    --diff-add-fg: #7ce8ad;
    --diff-del-bg: rgba(255, 96, 112, 0.14);
    --diff-del-fg: #ff8f9a;
    --diff-hunk-fg: #7cc4fa;
    --font-sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font-sans);
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  .app {
    display: grid;
    grid-template-rows: 52px 1fr;
    height: 100vh;
    overflow: hidden;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 16px;
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border);
    min-width: 0;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .brand-mark {
    font-family: var(--font-mono);
    font-weight: 700;
    letter-spacing: 0.08em;
    font-size: 13px;
    color: var(--fg);
  }
  .workspace-label {
    color: var(--fg-muted);
    font-family: var(--font-mono);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 280px;
  }
  .meta-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: nowrap;
    overflow: hidden;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg-elev);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-muted);
    white-space: nowrap;
  }
  .badge.ok { border-color: rgba(79, 209, 139, 0.35); background: var(--ok-dim); color: var(--ok); }
  .badge.warn { border-color: rgba(240, 180, 76, 0.35); background: var(--warn-dim); color: var(--warn); }
  .badge.danger { border-color: rgba(255, 96, 112, 0.45); background: var(--danger-dim); color: var(--danger); }
  .badge.accent { border-color: rgba(102, 194, 255, 0.35); background: var(--accent-dim); color: var(--accent); }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--fg-subtle);
  }
  .dot.live { background: var(--ok); }
  .dot.busy { background: var(--accent); }
  .dot.err { background: var(--danger); }
  button {
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg-elev);
    color: var(--fg);
    padding: 5px 11px;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease;
  }
  button:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--fg-subtle); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  button.primary {
    background: var(--accent);
    color: #07111a;
    border-color: var(--accent);
    font-weight: 600;
  }
  button.primary:hover:not(:disabled) { filter: brightness(1.06); }
  button.danger {
    background: var(--danger-dim);
    color: var(--danger);
    border-color: rgba(255, 96, 112, 0.45);
  }
  button.danger:hover:not(:disabled) { background: rgba(255, 96, 112, 0.25); }
  button.ok {
    background: var(--ok-dim);
    color: var(--ok);
    border-color: rgba(79, 209, 139, 0.4);
  }
  button.ok:hover:not(:disabled) { background: rgba(79, 209, 139, 0.22); }
  main {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr) 360px;
    min-height: 0;
    overflow: hidden;
  }
  aside.sidebar {
    display: flex;
    flex-direction: column;
    background: var(--bg-panel);
    border-right: 1px solid var(--border);
    min-height: 0;
  }
  .pane-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-muted);
  }
  .session-list {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .session-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    text-align: left;
    width: 100%;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--fg);
  }
  .session-item:hover { background: var(--bg-elev); border-color: var(--border); }
  .session-item.active { background: var(--accent-dim); border-color: rgba(102, 194, 255, 0.4); }
  .session-title {
    font-size: 13px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .session-meta {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-subtle);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  section.chat-column {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    background: var(--bg);
  }
  .auth-banner {
    display: none;
    align-items: center;
    gap: 8px;
    padding: 10px 16px;
    background: var(--warn-dim);
    border-bottom: 1px solid rgba(240, 180, 76, 0.35);
    color: var(--warn);
    font-size: 12px;
  }
  .auth-banner.visible { display: flex; }
  .auth-banner input {
    flex: 1;
    max-width: 360px;
    padding: 5px 8px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: 12px;
  }
  .messages {
    flex: 1;
    overflow-y: auto;
    padding: 18px 22px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .empty-state {
    margin: auto;
    text-align: center;
    color: var(--fg-subtle);
    max-width: 380px;
  }
  .msg {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-panel);
  }
  .msg.user {
    background: var(--bg-elev);
    border-color: var(--border-strong);
  }
  .msg.error {
    background: var(--danger-dim);
    border-color: rgba(255, 96, 112, 0.45);
    color: var(--danger);
  }
  .msg-role {
    font-family: var(--font-mono);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-subtle);
  }
  .msg-body {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 14px;
  }
  details.reasoning {
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 10px;
    background: rgba(255, 255, 255, 0.02);
  }
  details.reasoning summary {
    cursor: pointer;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-muted);
  }
  details.reasoning pre {
    margin: 8px 0 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--fg-muted);
  }
  .tool-card {
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 10px;
    background: var(--bg);
    font-family: var(--font-mono);
    font-size: 12px;
  }
  .tool-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .tool-output {
    margin: 6px 0 0;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--fg-muted);
    max-height: 180px;
    overflow-y: auto;
  }
  .composer {
    padding: 12px 16px 14px;
    border-top: 1px solid var(--border);
    background: var(--bg-panel);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .composer textarea {
    width: 100%;
    min-height: 68px;
    max-height: 220px;
    resize: vertical;
    padding: 10px 12px;
    border-radius: 7px;
    border: 1px solid var(--border-strong);
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font-sans);
    font-size: 14px;
    line-height: 1.45;
  }
  .composer textarea:focus { outline: none; border-color: var(--accent); }
  .composer-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 12px;
    color: var(--fg-subtle);
  }
  aside.inspector {
    display: flex;
    flex-direction: column;
    background: var(--bg-panel);
    border-left: 1px solid var(--border);
    min-height: 0;
    min-width: 0;
  }
  .tabs {
    display: flex;
    border-bottom: 1px solid var(--border);
  }
  .tab-btn {
    flex: 1;
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    background: transparent;
    padding: 11px 10px;
    font-size: 12px;
    font-weight: 600;
    color: var(--fg-muted);
  }
  .tab-btn.active {
    color: var(--fg);
    border-bottom-color: var(--accent);
    background: rgba(102, 194, 255, 0.05);
  }
  .tab-panel {
    display: none;
    flex: 1;
    min-height: 0;
    flex-direction: column;
    overflow: hidden;
  }
  .tab-panel.active { display: flex; }
  .panel-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .perm-card {
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    padding: 12px;
    background: var(--bg-elev);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .perm-card.danger-card {
    border-color: rgba(255, 96, 112, 0.65);
  }
  .perm-alert {
    padding: 6px 8px;
    border-radius: 5px;
    background: var(--danger-dim);
    border: 1px solid rgba(255, 96, 112, 0.5);
    color: var(--danger);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }
  .perm-title {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 600;
    word-break: break-word;
  }
  .perm-detail {
    font-size: 12px;
    color: var(--fg-muted);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .perm-preview {
    margin: 0;
    padding: 8px;
    border-radius: 5px;
    background: var(--bg);
    border: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 11px;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 160px;
    overflow-y: auto;
  }
  .perm-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .diff-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-muted);
  }
  .diff-file {
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
    background: var(--bg);
  }
  .diff-file-header {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    background: var(--bg-elev);
    border-bottom: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 11px;
    word-break: break-all;
  }
  .diff-lines {
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.45;
    overflow-x: auto;
  }
  .diff-line {
    padding: 0 8px;
    white-space: pre;
  }
  .diff-line.add { background: var(--diff-add-bg); color: var(--diff-add-fg); }
  .diff-line.del { background: var(--diff-del-bg); color: var(--diff-del-fg); }
  .diff-line.hunk { color: var(--diff-hunk-fg); padding-top: 4px; }
  .diff-line.context { color: var(--fg-muted); }
  .muted-note { color: var(--fg-subtle); font-size: 12px; }
  @media (max-width: 1040px) {
    main { grid-template-columns: 200px minmax(0, 1fr) 300px; }
  }
  @media (max-width: 820px) {
    main { grid-template-columns: 1fr; grid-template-rows: auto 1fr auto; }
    aside.sidebar, aside.inspector { max-height: 220px; border: none; border-bottom: 1px solid var(--border); }
  }
</style>
</head>
<body>
<div class="app">
  <header>
    <div class="brand">
      <span class="brand-mark">COSMEW</span>
      <span class="badge accent">WEB COMPANION</span>
      <span class="workspace-label" id="workspace-label">loading...</span>
    </div>
    <div class="meta-bar">
      <span class="badge" id="model-badge">model: —</span>
      <span class="badge" id="perm-badge">mode: —</span>
      <span class="badge" id="sandbox-badge">sandbox: —</span>
      <span class="badge" id="conn-badge"><span class="dot" id="conn-dot"></span><span id="conn-text">connecting</span></span>
      <button id="cancel-btn" class="danger" disabled>Cancel</button>
    </div>
  </header>

  <main>
    <aside class="sidebar">
      <div class="pane-header">
        <span>Sessions</span>
        <button id="new-session-btn" class="primary">+ New</button>
      </div>
      <div class="session-list" id="session-list"></div>
    </aside>

    <section class="chat-column">
      <div class="auth-banner" id="auth-banner">
        <span>Session token required (kept in memory only):</span>
        <input id="token-input" type="password" placeholder="Paste bearer token from cosmew web output" autocomplete="off">
        <button id="token-apply-btn" class="primary">Connect</button>
      </div>
      <div class="messages" id="messages">
        <div class="empty-state">Start a prompt below. All tool calls and approvals stay mediated by the Cosmew ToolDispatcher.</div>
      </div>
      <div class="composer">
        <textarea id="prompt-input" placeholder="Send a prompt... (Enter to send, Shift+Enter for newline)"></textarea>
        <div class="composer-actions">
          <span id="usage-label">Loopback-only · Bearer authenticated</span>
          <button id="send-btn" class="primary">Send</button>
        </div>
      </div>
    </section>

    <aside class="inspector">
      <div class="tabs">
        <button class="tab-btn active" id="tab-perms" data-tab="perms">Permissions (<span id="perm-count">0</span>)</button>
        <button class="tab-btn" id="tab-diff" data-tab="diff">Diff</button>
      </div>
      <div class="tab-panel active" id="panel-perms">
        <div class="panel-scroll" id="perm-list">
          <div class="muted-note">No pending permission approvals.</div>
        </div>
      </div>
      <div class="tab-panel" id="panel-diff">
        <div class="diff-toolbar">
          <span id="diff-summary">Not loaded</span>
          <button id="refresh-diff-btn">Refresh</button>
        </div>
        <div class="panel-scroll" id="diff-content">
          <div class="muted-note">Click Refresh to inspect current workspace changes.</div>
        </div>
      </div>
    </aside>
  </main>
</div>

<script>
(() => {
  'use strict';

  // Extract token from URL fragment and immediately scrub it from the address bar.
  let bearerToken = '';
  const rawHash = window.location.hash || '';
  if (rawHash.length > 1) {
    const hashParams = new URLSearchParams(rawHash.slice(1));
    const fragmentToken = hashParams.get('token');
    if (fragmentToken) bearerToken = fragmentToken.trim();
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {}
  }

  const els = {
    workspace: document.getElementById('workspace-label'),
    model: document.getElementById('model-badge'),
    permMode: document.getElementById('perm-badge'),
    sandbox: document.getElementById('sandbox-badge'),
    connDot: document.getElementById('conn-dot'),
    connText: document.getElementById('conn-text'),
    cancelBtn: document.getElementById('cancel-btn'),
    newSessionBtn: document.getElementById('new-session-btn'),
    sessionList: document.getElementById('session-list'),
    authBanner: document.getElementById('auth-banner'),
    tokenInput: document.getElementById('token-input'),
    tokenApplyBtn: document.getElementById('token-apply-btn'),
    messages: document.getElementById('messages'),
    promptInput: document.getElementById('prompt-input'),
    sendBtn: document.getElementById('send-btn'),
    usageLabel: document.getElementById('usage-label'),
    tabPerms: document.getElementById('tab-perms'),
    tabDiff: document.getElementById('tab-diff'),
    panelPerms: document.getElementById('panel-perms'),
    panelDiff: document.getElementById('panel-diff'),
    permCount: document.getElementById('perm-count'),
    permList: document.getElementById('perm-list'),
    diffSummary: document.getElementById('diff-summary'),
    diffContent: document.getElementById('diff-content'),
    refreshDiffBtn: document.getElementById('refresh-diff-btn'),
  };

  let state = {
    sessionId: null,
    busy: false,
    sessions: [],
    pendingPermissions: new Map(),
    streamBubble: null,
    streamBody: null,
    reasoningPre: null,
    toolCards: new Map(),
    sseAbort: null,
    reconnectTimer: null,
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function setConnectionState(kind, label) {
    els.connDot.className = 'dot ' + kind;
    els.connText.textContent = label;
  }

  function showAuthBanner(show) {
    els.authBanner.classList.toggle('visible', show);
  }

  function selectTab(name) {
    const isPerms = name === 'perms';
    els.tabPerms.classList.toggle('active', isPerms);
    els.tabDiff.classList.toggle('active', !isPerms);
    els.panelPerms.classList.toggle('active', isPerms);
    els.panelDiff.classList.toggle('active', !isPerms);
    if (!isPerms) void loadDiff();
  }

  async function apiFetch(path, options) {
    const headers = new Headers((options && options.headers) || {});
    if (bearerToken) headers.set('Authorization', 'Bearer ' + bearerToken);
    if (options && options.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(path, { ...(options || {}), headers });
    if (res.status === 401) {
      showAuthBanner(true);
      setConnectionState('err', 'unauthorized');
      throw new Error('Unauthorized');
    }
    return res;
  }

  function applyStatus(status) {
    if (!status) return;
    state.sessionId = status.sessionId || null;
    state.busy = Boolean(status.busy);
    els.workspace.textContent = status.workspace || '—';
    els.workspace.title = status.workspace || '';
    const modelText = status.model ? (status.provider ? status.provider + '/' + status.model : status.model) : 'no model';
    els.model.textContent = 'model: ' + modelText;
    els.permMode.textContent = 'mode: ' + (status.permissionMode || 'default');
    els.sandbox.textContent = status.sandboxEnabled ? 'sandbox: ON' : 'sandbox: OFF';
    els.sandbox.className = 'badge ' + (status.sandboxEnabled ? 'ok' : 'warn');
    els.cancelBtn.disabled = !state.busy;
    els.sendBtn.disabled = state.busy || !bearerToken;
    els.newSessionBtn.disabled = state.busy || !bearerToken;
    if (status.usage && status.usage.totals) {
      const t = status.usage.totals;
      els.usageLabel.textContent =
        'Tokens in: ' + (t.input || 0) + ' · out: ' + (t.output || 0) +
        (typeof t.costUSD === 'number' ? ' · est $' + t.costUSD.toFixed(4) : '');
    }
    if (Array.isArray(status.pendingPermissions)) {
      state.pendingPermissions.clear();
      for (const req of status.pendingPermissions) {
        if (req && req.approvalId) state.pendingPermissions.set(req.approvalId, req);
      }
      renderPermissions();
    }
    renderSessions();
  }

  function renderSessions() {
    clearNode(els.sessionList);
    if (!state.sessions.length) {
      els.sessionList.appendChild(el('div', 'muted-note', 'No saved sessions yet.'));
      return;
    }
    for (const s of state.sessions) {
      const btn = el('button', 'session-item' + (s.id === state.sessionId ? ' active' : ''));
      btn.appendChild(el('div', 'session-title', s.title || s.preview || s.id.slice(0, 8)));
      btn.appendChild(el('div', 'session-meta', (s.messageCount || 0) + ' msgs · ' + s.id.slice(0, 8)));
      btn.addEventListener('click', () => {
        if (!state.busy) void openSession(s.id);
      });
      els.sessionList.appendChild(btn);
    }
  }

  function appendMessage(role, text, extraClass) {
    const empty = els.messages.querySelector('.empty-state');
    if (empty) empty.remove();
    const card = el('div', 'msg ' + (extraClass || role));
    card.appendChild(el('div', 'msg-role', role));
    const body = el('div', 'msg-body', text || '');
    card.appendChild(body);
    els.messages.appendChild(card);
    els.messages.scrollTop = els.messages.scrollHeight;
    return { card, body };
  }

  function ensureStreamBubble() {
    if (!state.streamBubble) {
      const created = appendMessage('assistant', '');
      state.streamBubble = created.card;
      state.streamBody = created.body;
      state.reasoningPre = null;
      state.toolCards.clear();
    }
    return state.streamBubble;
  }

  function renderMessages(messages) {
    clearNode(els.messages);
    state.streamBubble = null;
    state.streamBody = null;
    state.reasoningPre = null;
    state.toolCards.clear();
    if (!messages || !messages.length) {
      els.messages.appendChild(el('div', 'empty-state', 'Empty session. Send a prompt below to begin.'));
      return;
    }
    for (const msg of messages) {
      if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
      appendMessage(msg.role, msg.content || '');
    }
  }

  function renderPermissions() {
    const items = Array.from(state.pendingPermissions.values());
    els.permCount.textContent = String(items.length);
    clearNode(els.permList);
    if (!items.length) {
      els.permList.appendChild(el('div', 'muted-note', 'No pending permission approvals.'));
      return;
    }
    for (const req of items) {
      const isNoSandbox = req.commandSandbox === 'escape';
      const isOutside = Boolean(req.review && req.review.outsideWorkspace);
      const card = el('div', 'perm-card' + (isNoSandbox || isOutside ? ' danger-card' : ''));
      if (isNoSandbox) {
        card.appendChild(el('div', 'perm-alert', 'NO SANDBOX · Command requested unsandboxed execution'));
      }
      if (isOutside) {
        card.appendChild(el('div', 'perm-alert', 'OUTSIDE WORKSPACE · Target is outside working directories'));
      }
      card.appendChild(el('div', 'perm-title', (req.action || 'tool') + ' → ' + (req.target || '')));
      const lines = [];
      if (req.reason) lines.push(req.reason);
      if (req.capability) lines.push('Capability: ' + req.capability + ' · Risk: ' + (req.riskLevel || 'medium'));
      if (req.review && req.review.cwd) lines.push('CWD: ' + req.review.cwd);
      if (req.review && req.review.arguments) lines.push('Args: ' + req.review.arguments);
      if (req.review && req.review.justification) lines.push('Justification: ' + req.review.justification);
      if (lines.length) card.appendChild(el('div', 'perm-detail', lines.join('\\n')));
      if (req.diffPreview) card.appendChild(el('pre', 'perm-preview', req.diffPreview));

      const actions = el('div', 'perm-actions');
      const allowed = Array.isArray(req.decisions) ? req.decisions : ['once'];
      if (allowed.includes('once')) {
        const b = el('button', 'ok', 'Allow once');
        b.addEventListener('click', () => void resolvePermission(req.approvalId, 'once'));
        actions.appendChild(b);
      }
      if (allowed.includes('session')) {
        const b = el('button', '', 'Allow session');
        b.addEventListener('click', () => void resolvePermission(req.approvalId, 'session'));
        actions.appendChild(b);
      }
      const denyBtn = el('button', 'danger', 'Deny');
      denyBtn.addEventListener('click', () => void resolvePermission(req.approvalId, 'deny'));
      actions.appendChild(denyBtn);
      card.appendChild(actions);
      els.permList.appendChild(card);
    }
  }

  async function resolvePermission(approvalId, decision) {
    try {
      const res = await apiFetch('/api/permissions/' + encodeURIComponent(approvalId), {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        appendMessage('error', err.error || ('Permission resolution failed (' + res.status + ')'), 'error');
      } else {
        state.pendingPermissions.delete(approvalId);
        renderPermissions();
      }
    } catch (err) {
      appendMessage('error', String(err && err.message ? err.message : err), 'error');
    }
  }

  async function loadStatus() {
    const res = await apiFetch('/api/status');
    if (!res.ok) return;
    const status = await res.json();
    applyStatus(status);
    if (status.sessionId) await loadMessages(status.sessionId);
  }

  async function loadSessions() {
    const res = await apiFetch('/api/sessions');
    if (!res.ok) return;
    const data = await res.json();
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    if (data.activeSessionId) state.sessionId = data.activeSessionId;
    renderSessions();
  }

  async function loadMessages(sessionId) {
    if (!sessionId) return;
    const res = await apiFetch('/api/sessions/' + encodeURIComponent(sessionId) + '/messages');
    if (!res.ok) return;
    const data = await res.json();
    renderMessages(data.messages || []);
  }

  async function openSession(sessionId) {
    const res = await apiFetch('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ action: 'open', sessionId }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.status) applyStatus(data.status);
    await loadMessages(sessionId);
    await loadSessions();
  }

  async function createSession() {
    const res = await apiFetch('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ action: 'new' }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      appendMessage('error', err.error || 'Could not create session', 'error');
      return;
    }
    const data = await res.json();
    if (data.status) applyStatus(data.status);
    renderMessages([]);
    await loadSessions();
  }

  async function loadDiff() {
    els.diffSummary.textContent = 'Refreshing...';
    try {
      const res = await apiFetch('/api/diff');
      if (!res.ok) {
        els.diffSummary.textContent = 'Error ' + res.status;
        return;
      }
      const report = await res.json();
      clearNode(els.diffContent);
      if (report.state !== 'ready') {
        els.diffSummary.textContent = report.state || 'unavailable';
        els.diffContent.appendChild(el('div', 'muted-note', report.message || 'Diff unavailable.'));
        return;
      }
      const files = Array.isArray(report.files) ? report.files : [];
      els.diffSummary.textContent =
        files.length + ' file(s) · +' + (report.totalAdditions || 0) + ' / -' + (report.totalDeletions || 0) +
        (report.truncated ? ' (truncated)' : '');
      if (!files.length) {
        els.diffContent.appendChild(el('div', 'muted-note', 'Working tree is clean.'));
        return;
      }
      for (const file of files) {
        const box = el('div', 'diff-file');
        const head = el('div', 'diff-file-header');
        head.appendChild(el('span', '', file.path));
        head.appendChild(el('span', '', '+' + (file.additions || 0) + ' -' + (file.deletions || 0)));
        box.appendChild(head);
        const linesWrap = el('div', 'diff-lines');
        const lines = Array.isArray(file.lines) ? file.lines : [];
        for (const line of lines) {
          const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '';
          linesWrap.appendChild(el('div', 'diff-line ' + (line.type || 'context'), prefix + (line.content || '')));
        }
        box.appendChild(linesWrap);
        els.diffContent.appendChild(box);
      }
    } catch (err) {
      els.diffSummary.textContent = 'Failed';
    }
  }

  function handleSseEvent(eventName, payload) {
    switch (eventName) {
      case 'status':
        applyStatus(payload);
        break;
      case 'textDelta':
        ensureStreamBubble();
        state.streamBody.textContent += payload.text || '';
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      case 'reasoningDelta': {
        const bubble = ensureStreamBubble();
        if (!state.reasoningPre) {
          const details = el('details', 'reasoning');
          details.appendChild(el('summary', '', 'Reasoning'));
          const pre = el('pre', '', '');
          details.appendChild(pre);
          bubble.insertBefore(details, state.streamBody);
          state.reasoningPre = pre;
        }
        state.reasoningPre.textContent += payload.text || '';
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      }
      case 'toolStart': {
        const bubble = ensureStreamBubble();
        const card = el('div', 'tool-card');
        const head = el('div', 'tool-head');
        head.appendChild(el('span', '', 'tool · ' + (payload.name || 'unknown')));
        const badge = el('span', 'badge accent', 'running');
        head.appendChild(badge);
        card.appendChild(head);
        const out = el('pre', 'tool-output', payload.inputPreview || '');
        card.appendChild(out);
        bubble.appendChild(card);
        state.toolCards.set(payload.callId, { card, badge, out });
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      }
      case 'toolEnd': {
        const existing = state.toolCards.get(payload.callId);
        if (existing) {
          const ok = payload.status === 'ok';
          existing.badge.textContent = payload.status || 'done';
          existing.badge.className = 'badge ' + (ok ? 'ok' : 'danger');
          if (payload.summary) existing.out.textContent = payload.summary;
        }
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      }
      case 'permissionRequest':
        if (payload && payload.approvalId) {
          state.pendingPermissions.set(payload.approvalId, payload);
          renderPermissions();
          selectTab('perms');
        }
        break;
      case 'permissionResolved':
        if (payload && payload.approvalId) {
          state.pendingPermissions.delete(payload.approvalId);
          renderPermissions();
        }
        break;
      case 'error':
        appendMessage('error', (payload && payload.message) || 'Unknown error', 'error');
        break;
      case 'turnEnd':
        state.streamBubble = null;
        state.streamBody = null;
        state.reasoningPre = null;
        state.toolCards.clear();
        void loadSessions();
        break;
      case 'ping':
        break;
    }
  }

  async function connectSse() {
    if (state.sseAbort) state.sseAbort.abort();
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (!bearerToken) {
      showAuthBanner(true);
      setConnectionState('err', 'locked');
      return;
    }
    const controller = new AbortController();
    state.sseAbort = controller;
    setConnectionState('busy', 'connecting');
    try {
      const res = await fetch('/api/events', {
        method: 'GET',
        headers: {
          Authorization: 'Bearer ' + bearerToken,
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        showAuthBanner(true);
        setConnectionState('err', res.status === 401 ? 'unauthorized' : 'forbidden');
        return;
      }
      if (!res.ok || !res.body) throw new Error('SSE HTTP ' + res.status);
      showAuthBanner(false);
      setConnectionState('live', 'live');
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let eventName = 'message';
      let dataLines = [];

      const flushFrame = () => {
        if (!dataLines.length) {
          eventName = 'message';
          return;
        }
        const raw = dataLines.join('\\n');
        const currentEvent = eventName;
        eventName = 'message';
        dataLines = [];
        try {
          handleSseEvent(currentEvent, JSON.parse(raw));
        } catch {}
      };

      while (true) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf('\\n')) !== -1) {
          let line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.endsWith('\\r')) line = line.slice(0, -1);
          if (line === '') {
            flushFrame();
          } else if (line.startsWith(':')) {
            // Comment / keepalive
          } else if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
    }
    setConnectionState('err', 'reconnecting');
    state.reconnectTimer = setTimeout(() => void connectSse(), 1500);
  }

  async function sendPrompt() {
    const text = els.promptInput.value.trim();
    if (!text || state.busy || !bearerToken) return;
    els.promptInput.value = '';
    appendMessage('user', text);
    try {
      const res = await apiFetch('/api/prompt', {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        appendMessage('error', err.error || ('Request failed (' + res.status + ')'), 'error');
      }
    } catch (err) {
      appendMessage('error', String(err && err.message ? err.message : err), 'error');
    }
  }

  async function cancelTurn() {
    try {
      await apiFetch('/api/cancel', { method: 'POST' });
    } catch {}
  }

  async function bootstrap() {
    if (!bearerToken) {
      showAuthBanner(true);
      setConnectionState('err', 'locked');
      els.sendBtn.disabled = true;
      els.newSessionBtn.disabled = true;
      return;
    }
    try {
      await loadStatus();
      await loadSessions();
      void connectSse();
    } catch {
      showAuthBanner(true);
    }
  }

  els.sendBtn.addEventListener('click', () => void sendPrompt());
  els.cancelBtn.addEventListener('click', () => void cancelTurn());
  els.newSessionBtn.addEventListener('click', () => void createSession());
  els.refreshDiffBtn.addEventListener('click', () => void loadDiff());
  els.tabPerms.addEventListener('click', () => selectTab('perms'));
  els.tabDiff.addEventListener('click', () => selectTab('diff'));
  els.tokenApplyBtn.addEventListener('click', () => {
    const next = els.tokenInput.value.trim();
    if (!next) return;
    bearerToken = next;
    els.tokenInput.value = '';
    showAuthBanner(false);
    void bootstrap();
  });
  els.promptInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendPrompt();
    }
  });

  void bootstrap();
})();
</script>
</body>
</html>
`;
}
