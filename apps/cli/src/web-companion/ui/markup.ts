export const WEB_COMPANION_BODY_MARKUP = `<div class="app">
  <header>
    <div class="brand">
      <span class="brand-mark">COSMEW</span>
      <span class="badge accent">WEB COMPANION</span>
      <span class="workspace-label" id="workspace-label">loading...</span>
    </div>
    <div class="meta-bar">
      <span class="badge" id="model-badge">model: —</span>
      <select id="mode-select" class="header-select" aria-label="Permission mode" disabled>
        <option value="default">mode: default</option>
        <option value="acceptEdits">mode: acceptEdits</option>
        <option value="plan">mode: plan</option>
      </select>
      <span class="badge" id="sandbox-badge">sandbox: —</span>
      <span class="badge" id="conn-badge"><span class="dot" id="conn-dot"></span><span id="conn-text">connecting</span></span>
      <button id="cancel-btn" class="danger" disabled>Cancel</button>
      <button id="logout-btn" class="ghost hidden">Sign out</button>
    </div>
  </header>

  <nav class="mobile-nav" id="mobile-nav">
    <button class="mobile-nav-btn" data-mobile-view="sessions" id="mobile-nav-sessions">Sessions</button>
    <button class="mobile-nav-btn active" data-mobile-view="chat" id="mobile-nav-chat">Chat</button>
    <button class="mobile-nav-btn" data-mobile-view="inspector" id="mobile-nav-inspector">Inspector (<span id="mobile-action-count">0</span>)</button>
  </nav>

  <main>
    <aside class="sidebar" id="pane-sessions">
      <div class="pane-header">
        <span>Sessions</span>
        <button id="new-session-btn" class="primary">+ New</button>
      </div>
      <div class="session-list" id="session-list"></div>
      <div class="sidebar-controls">
        <div class="control-row">
          <label for="model-select">Model</label>
          <select id="model-select" disabled><option value="">Loading...</option></select>
        </div>
        <div class="control-row" id="effort-row">
          <label for="effort-select">Effort</label>
          <select id="effort-select" disabled><option value="default">default</option></select>
        </div>
        <div class="control-buttons">
          <button id="fast-mode-btn" class="compact-btn" disabled>Fast: OFF</button>
          <button id="compact-btn" class="compact-btn" disabled>Compact</button>
        </div>
      </div>
    </aside>

    <section class="chat-column mobile-active" id="pane-chat">
      <div class="auth-banner" id="folder-trust-banner">
        <span>Chat-only. Trust this folder to enable workspace tools.</span>
        <button id="trust-folder-session">Trust for this session</button>
        <button id="trust-folder-always">Trust this folder and remember</button>
      </div>
      <div class="auth-banner" id="auth-banner">
        <span>Session token required (exchanged for an HttpOnly cookie):</span>
        <input id="token-input" type="password" placeholder="Paste bearer token from cosmew web output" autocomplete="off">
        <button id="token-apply-btn" class="primary">Connect</button>
      </div>
      <div class="messages" id="messages">
        <div class="empty-state">Start a prompt below. All tool calls and approvals stay mediated by the Cosmew ToolDispatcher.</div>
      </div>
      <div class="composer">
        <div class="attachment-bar hidden" id="attachment-bar"></div>
        <textarea id="prompt-input" placeholder="Send a prompt... (Enter to send, Shift+Enter for newline)"></textarea>
        <div class="composer-actions">
          <span id="usage-label">Loopback-only · Authenticated</span>
          <div class="composer-right">
            <input type="file" id="image-file-input" class="hidden" accept="image/png,image/jpeg,image/gif,image/webp">
            <button id="voice-btn" type="button" title="Voice dictation (Alt+M)" disabled>Mic</button>
            <button id="attach-btn" disabled>Attach image</button>
            <button id="send-btn" class="primary" disabled>Send</button>
          </div>
        </div>
      </div>
    </section>

    <aside class="inspector" id="pane-inspector">
      <div class="tabs">
        <button class="tab-btn active" id="tab-actions" data-tab="actions">Actions (<span id="action-count">0</span>)</button>
        <button class="tab-btn" id="tab-plan" data-tab="plan">Plan</button>
        <button class="tab-btn" id="tab-tasks" data-tab="tasks">Tasks (<span id="tasks-count">0</span>)</button>
        <button class="tab-btn" id="tab-diff" data-tab="diff">Diff</button>
      </div>

      <div class="tab-panel active" id="panel-actions">
        <div class="panel-scroll" id="actions-list">
          <div class="muted-note">No pending permissions, questions, or plan approvals.</div>
        </div>
      </div>

      <div class="tab-panel" id="panel-plan">
        <div class="panel-scroll" id="plan-content">
          <div class="muted-note">No plan or checklist for the active session.</div>
        </div>
      </div>

      <div class="tab-panel" id="panel-tasks">
        <div class="diff-toolbar">
          <span id="tasks-summary">Background shells &amp; subagents</span>
          <button id="refresh-tasks-btn">Refresh</button>
        </div>
        <div class="panel-scroll" id="tasks-content">
          <div class="muted-note">No background tasks or subagents.</div>
        </div>
      </div>

      <div class="tab-panel" id="panel-diff">
        <div class="diff-toolbar">
          <span id="diff-summary">Not loaded</span>
          <div class="diff-toolbar-controls">
            <select id="diff-base-select" aria-label="Diff base">
              <option value="uncommitted">uncommitted</option>
              <option value="session">session</option>
              <option value="branch">branch</option>
            </select>
            <button id="refresh-diff-btn">Refresh</button>
          </div>
        </div>
        <div class="panel-scroll" id="diff-content">
          <div class="muted-note">Click Refresh to inspect current workspace changes.</div>
        </div>
      </div>
    </aside>
  </main>
</div>`;
