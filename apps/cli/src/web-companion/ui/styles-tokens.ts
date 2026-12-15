export const WEB_COMPANION_TOKEN_STYLES = `  :root {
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
  }`;
