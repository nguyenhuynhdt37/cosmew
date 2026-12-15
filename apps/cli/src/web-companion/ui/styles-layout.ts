export const WEB_COMPANION_LAYOUT_STYLES = `  :root {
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
  .hidden { display: none !important; }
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
    gap: 10px;
    padding: 0 14px;
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border);
    min-width: 0;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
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
    max-width: 240px;
  }
  .meta-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: nowrap;
    overflow-x: auto;
    min-width: 0;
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
  select, input[type="text"], input[type="password"] {
    font-family: var(--font-mono);
    font-size: 11px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    background: var(--bg-elev);
    color: var(--fg);
    padding: 4px 7px;
  }
  select:disabled, input:disabled { opacity: 0.5; cursor: not-allowed; }
  .header-select {
    max-width: 170px;
  }
  button {
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg-elev);
    color: var(--fg);
    padding: 5px 10px;
    cursor: pointer;
    white-space: nowrap;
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
  button.ghost {
    background: transparent;
    border-color: transparent;
    color: var(--fg-muted);
    padding: 3px 6px;
    font-size: 11px;
  }
  button.ghost:hover:not(:disabled) { background: var(--bg-hover); color: var(--fg); }
  button.compact-btn {
    padding: 4px 8px;
    font-size: 11px;
  }
  .mobile-nav {
    display: none;
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border);
  }
  .mobile-nav-btn {
    flex: 1;
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    background: transparent;
    padding: 10px 8px;
    font-size: 12px;
    font-weight: 600;
    color: var(--fg-muted);
  }
  .mobile-nav-btn.active {
    color: var(--fg);
    border-bottom-color: var(--accent);
    background: rgba(102, 194, 255, 0.06);
  }
  main {
    display: grid;
    grid-template-columns: 250px minmax(0, 1fr) 390px;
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
    gap: 8px;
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
  .session-row {
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: 6px;
    border: 1px solid transparent;
    padding: 2px 4px 2px 0;
  }
  .session-row:hover { background: var(--bg-elev); border-color: var(--border); }
  .session-row.active { background: var(--accent-dim); border-color: rgba(102, 194, 255, 0.4); }
  .session-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    text-align: left;
    flex: 1;
    min-width: 0;
    padding: 6px 8px;
    border: none;
    background: transparent;
    color: var(--fg);
  }
  .session-item:hover:not(:disabled) { background: transparent; border-color: transparent; }
  .session-row-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    opacity: 0.75;
  }
  .session-row:hover .session-row-actions { opacity: 1; }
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
  .sidebar-controls {
    padding: 10px 12px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--bg-panel);
  }
  .control-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 11px;
    color: var(--fg-muted);
  }
  .control-row select {
    flex: 1;
    min-width: 0;
  }
  .control-buttons {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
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
    flex-wrap: wrap;
  }
  .auth-banner.visible { display: flex; }
  .auth-banner input {
    flex: 1;
    min-width: 180px;
    max-width: 360px;
    padding: 5px 8px;
    font-size: 12px;
  }
  .messages {
    flex: 1;
    overflow-y: auto;
    padding: 18px 20px;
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
  .notice-banner {
    padding: 8px 12px;
    border-radius: 6px;
    border: 1px solid rgba(240, 180, 76, 0.35);
    background: var(--warn-dim);
    color: var(--warn);
    font-size: 12px;
  }
  .msg {
    display: flex;
    flex-direction: column;
    gap: 8px;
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
  .msg.info {
    background: var(--accent-dim);
    border-color: rgba(102, 194, 255, 0.35);
    color: var(--fg);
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
  .md-body {
    white-space: normal;
    word-break: break-word;
    font-size: 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .md-body p { margin: 0; }
  .md-body h1, .md-body h2, .md-body h3, .md-body h4, .md-body h5, .md-body h6 {
    margin: 4px 0 0;
    line-height: 1.3;
    color: var(--fg);
  }
  .md-body h1 { font-size: 18px; }
  .md-body h2 { font-size: 16px; }
  .md-body h3 { font-size: 15px; }
  .md-body ul, .md-body ol {
    margin: 0;
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .md-body blockquote {
    margin: 0;
    padding: 4px 10px;
    border-left: 3px solid var(--accent);
    background: rgba(102, 194, 255, 0.06);
    color: var(--fg-muted);
    border-radius: 0 4px 4px 0;
  }`;
