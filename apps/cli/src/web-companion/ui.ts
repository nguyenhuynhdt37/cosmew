/**
 * Self-contained HTML/CSS/JS UI for the Cosmew Local Web Companion (ADR 0190).
 *
 * Security invariants:
 * - Zero external scripts, stylesheets, fonts, or CDN URLs.
 * - Dynamic CSP nonces on inline style and script tags (no 'unsafe-inline').
 * - Never embeds the bearer token in HTML; reads `#token=` from the URL fragment once,
 *   strips it immediately via `history.replaceState`, exchanges it for an HttpOnly
 *   SameSite=Strict session cookie, and keeps any fallback token in closure memory only.
 * - Uses `fetch()` streaming with credentials / Authorization header for SSE (never `?token=`).
 * - Renders all text and Markdown purely via DOM APIs (`createElement` + `textContent`).
 */
export interface RenderWebCompanionHtmlOptions {
  scriptNonce?: string;
  styleNonce?: string;
}

const NONCE_PATTERN = /^[A-Za-z0-9+/=-]{16,128}$/;

function sanitizeNonce(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return NONCE_PATTERN.test(value) ? value : undefined;
}

export function renderWebCompanionHtml(options: RenderWebCompanionHtmlOptions = {}): string {
  const scriptNonce = sanitizeNonce(options.scriptNonce);
  const styleNonce = sanitizeNonce(options.styleNonce);
  const styleAttr = styleNonce ? ` nonce="${styleNonce}"` : '';
  const scriptAttr = scriptNonce ? ` nonce="${scriptNonce}"` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Cosmew · Local Web Companion</title>
<style${styleAttr}>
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
  }
  .md-inline-code {
    font-family: var(--font-mono);
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--bg);
    border: 1px solid var(--border);
    color: var(--accent);
  }
  .md-code-block {
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
    background: var(--bg);
  }
  .md-code-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 8px;
    background: var(--bg-elev);
    border-bottom: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-muted);
  }
  .md-code-block pre {
    margin: 0;
    padding: 10px;
    overflow-x: auto;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.45;
    color: var(--fg);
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
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .tool-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .tool-section {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .tool-section-label {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-subtle);
  }
  .tool-input, .tool-output {
    margin: 0;
    padding: 6px 8px;
    border-radius: 4px;
    background: var(--bg-panel);
    border: 1px solid var(--border);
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
  .attachment-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .attachment-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    background: var(--bg-elev);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg);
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
    flex-wrap: wrap;
  }
  .composer-right {
    display: flex;
    align-items: center;
    gap: 8px;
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
    padding: 11px 6px;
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
  .section-heading {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-subtle);
    margin-top: 4px;
  }
  .perm-card, .interactive-card {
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
  .perm-head-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .perm-title {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 600;
    word-break: break-word;
  }
  .perm-countdown {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--warn);
    white-space: nowrap;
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
  .question-block {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    border-radius: 6px;
    background: var(--bg);
    border: 1px solid var(--border);
  }
  .question-option {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 5px;
    border: 1px solid var(--border);
    cursor: pointer;
    font-size: 12px;
  }
  .question-option:hover { background: var(--bg-hover); }
  .question-option-desc {
    color: var(--fg-subtle);
    font-size: 11px;
  }
  .feedback-textarea {
    width: 100%;
    min-height: 54px;
    padding: 7px 9px;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font-sans);
    font-size: 12px;
    resize: vertical;
  }
  .plan-step {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg);
    font-size: 12px;
  }
  .plan-step-status {
    font-family: var(--font-mono);
    font-size: 11px;
    white-space: nowrap;
  }
  .task-card {
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 10px;
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
  }
  .task-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-family: var(--font-mono);
  }
  .diff-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-muted);
    flex-wrap: wrap;
  }
  .diff-toolbar-controls {
    display: flex;
    align-items: center;
    gap: 6px;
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
  .diff-binary { padding: 8px 10px; font-style: italic; }
  .muted-note { color: var(--fg-subtle); font-size: 12px; }
  @media (max-width: 1100px) {
    main { grid-template-columns: 220px minmax(0, 1fr) 320px; }
  }
  @media (max-width: 820px) {
    .app {
      grid-template-rows: 52px 40px 1fr;
    }
    .workspace-label { display: none; }
    .mobile-nav { display: flex; }
    main {
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    aside.sidebar, section.chat-column, aside.inspector {
      display: none;
      flex: 1;
      min-height: 0;
      max-height: none;
      border: none;
    }
    aside.sidebar.mobile-active,
    section.chat-column.mobile-active,
    aside.inspector.mobile-active {
      display: flex;
    }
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
</div>

<script${scriptAttr}>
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

  const MAX_UPLOAD_IMAGE_BYTES = 2 * 1024 * 1024;
  const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

  const els = {
    workspace: document.getElementById('workspace-label'),
    modelBadge: document.getElementById('model-badge'),
    modeSelect: document.getElementById('mode-select'),
    sandbox: document.getElementById('sandbox-badge'),
    connDot: document.getElementById('conn-dot'),
    connText: document.getElementById('conn-text'),
    cancelBtn: document.getElementById('cancel-btn'),
    logoutBtn: document.getElementById('logout-btn'),
    newSessionBtn: document.getElementById('new-session-btn'),
    sessionList: document.getElementById('session-list'),
    modelSelect: document.getElementById('model-select'),
    effortRow: document.getElementById('effort-row'),
    effortSelect: document.getElementById('effort-select'),
    fastModeBtn: document.getElementById('fast-mode-btn'),
    compactBtn: document.getElementById('compact-btn'),
    authBanner: document.getElementById('auth-banner'),
    folderTrustBanner: document.getElementById('folder-trust-banner'),
    trustFolderSession: document.getElementById('trust-folder-session'),
    trustFolderAlways: document.getElementById('trust-folder-always'),
    tokenInput: document.getElementById('token-input'),
    tokenApplyBtn: document.getElementById('token-apply-btn'),
    messages: document.getElementById('messages'),
    attachmentBar: document.getElementById('attachment-bar'),
    imageFileInput: document.getElementById('image-file-input'),
    attachBtn: document.getElementById('attach-btn'),
    promptInput: document.getElementById('prompt-input'),
    sendBtn: document.getElementById('send-btn'),
    usageLabel: document.getElementById('usage-label'),
    tabActions: document.getElementById('tab-actions'),
    tabPlan: document.getElementById('tab-plan'),
    tabTasks: document.getElementById('tab-tasks'),
    tabDiff: document.getElementById('tab-diff'),
    panelActions: document.getElementById('panel-actions'),
    panelPlan: document.getElementById('panel-plan'),
    panelTasks: document.getElementById('panel-tasks'),
    panelDiff: document.getElementById('panel-diff'),
    actionCount: document.getElementById('action-count'),
    mobileActionCount: document.getElementById('mobile-action-count'),
    actionsList: document.getElementById('actions-list'),
    planContent: document.getElementById('plan-content'),
    tasksCount: document.getElementById('tasks-count'),
    tasksSummary: document.getElementById('tasks-summary'),
    tasksContent: document.getElementById('tasks-content'),
    refreshTasksBtn: document.getElementById('refresh-tasks-btn'),
    diffBaseSelect: document.getElementById('diff-base-select'),
    diffSummary: document.getElementById('diff-summary'),
    diffContent: document.getElementById('diff-content'),
    refreshDiffBtn: document.getElementById('refresh-diff-btn'),
    paneSessions: document.getElementById('pane-sessions'),
    paneChat: document.getElementById('pane-chat'),
    paneInspector: document.getElementById('pane-inspector'),
    mobileNavSessions: document.getElementById('mobile-nav-sessions'),
    mobileNavChat: document.getElementById('mobile-nav-chat'),
    mobileNavInspector: document.getElementById('mobile-nav-inspector'),
  };

  const state = {
    needsFolderTrust: false,
    trustPending: false,
    authenticated: false,
    sessionId: null,
    busy: false,
    fastMode: false,
    fastModeSupported: false,
    sessions: [],
    models: [],
    activeModelId: null,
    reasoningEffort: null,
    attachments: [],
    pendingPermissions: new Map(),
    pendingQuestions: new Map(),
    pendingPlanApproval: null,
    plan: null,
    planProposal: null,
    backgroundTasks: [],
    subagents: [],
    inFlightPermissions: new Set(),
    inFlightQuestions: new Set(),
    inFlightPlanApproval: false,
    seenClientMessageIds: new Set(),
    streamBubble: null,
    currentTextEl: null,
    currentTextRaw: '',
    currentReasoningPre: null,
    currentReasoningDetails: null,
    toolCards: new Map(),
    sseAbort: null,
    reconnectTimer: null,
    reconnectAttempt: 0,
    hasConnectedOnce: false,
    lastEventId: null,
    countdownTimer: null,
    activeTab: 'actions',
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

  function makeClientId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function setConnectionState(kind, label) {
    els.connDot.className = 'dot ' + kind;
    els.connText.textContent = label;
  }

  function showAuthBanner(show) {
    els.authBanner.classList.toggle('visible', show);
    els.folderTrustBanner.classList.toggle('visible', state.authenticated && state.needsFolderTrust);
    els.logoutBtn.classList.toggle('hidden', !state.authenticated);
  }

  function syncActionButtons() {
    const disabled = state.busy || !state.authenticated;
    els.cancelBtn.disabled = !state.busy || !state.authenticated;
    els.sendBtn.disabled = disabled;
    els.newSessionBtn.disabled = disabled;
    els.attachBtn.disabled = disabled;
    els.modeSelect.disabled = !state.authenticated;
    els.folderTrustBanner.classList.toggle('visible', state.authenticated && state.needsFolderTrust);
    els.trustFolderSession.disabled = disabled || state.trustPending;
    els.trustFolderAlways.disabled = disabled || state.trustPending;
    els.modelSelect.disabled = disabled || !state.models.length;
    els.effortSelect.disabled = disabled || els.effortSelect.options.length <= 1;
    els.fastModeBtn.disabled = disabled || !state.fastModeSupported;
    els.compactBtn.disabled = disabled || !state.sessionId;
    els.logoutBtn.classList.toggle('hidden', !state.authenticated);
  }

  function selectMobileView(view) {
    els.paneSessions.classList.toggle('mobile-active', view === 'sessions');
    els.paneChat.classList.toggle('mobile-active', view === 'chat');
    els.paneInspector.classList.toggle('mobile-active', view === 'inspector');
    els.mobileNavSessions.classList.toggle('active', view === 'sessions');
    els.mobileNavChat.classList.toggle('active', view === 'chat');
    els.mobileNavInspector.classList.toggle('active', view === 'inspector');
  }

  function selectTab(name) {
    state.activeTab = name;
    els.tabActions.classList.toggle('active', name === 'actions');
    els.tabPlan.classList.toggle('active', name === 'plan');
    els.tabTasks.classList.toggle('active', name === 'tasks');
    els.tabDiff.classList.toggle('active', name === 'diff');
    els.panelActions.classList.toggle('active', name === 'actions');
    els.panelPlan.classList.toggle('active', name === 'plan');
    els.panelTasks.classList.toggle('active', name === 'tasks');
    els.panelDiff.classList.toggle('active', name === 'diff');
    if (name === 'diff') void loadDiff();
    if (name === 'tasks') void loadTasks();
  }

  // ---- Pure DOM Markdown Renderer (zero HTML injection) ----
  function appendInlineMarkdown(parent, text) {
    const tokenRe = /(\`[^\`]+\`|\\*\\*[^*]+\\*\\*|__[^_]+__|\\*[^*\\n]+\\*|_[^_\\n]+_)/g;
    let last = 0;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > last) {
        parent.appendChild(document.createTextNode(text.slice(last, match.index)));
      }
      const token = match[0];
      if (token.startsWith('\`') && token.endsWith('\`') && token.length >= 2) {
        parent.appendChild(el('code', 'md-inline-code', token.slice(1, -1)));
      } else if ((token.startsWith('**') && token.endsWith('**')) || (token.startsWith('__') && token.endsWith('__'))) {
        const strong = document.createElement('strong');
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else if ((token.startsWith('*') && token.endsWith('*')) || (token.startsWith('_') && token.endsWith('_'))) {
        const em = document.createElement('em');
        em.textContent = token.slice(1, -1);
        parent.appendChild(em);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
      last = tokenRe.lastIndex;
    }
    if (last < text.length) {
      parent.appendChild(document.createTextNode(text.slice(last)));
    }
  }

  function renderMarkdown(container, raw) {
    clearNode(container);
    const source = String(raw || '').replace(/\\r\\n/g, '\\n');
    if (!source) return;
    const lines = source.split('\\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fenceMatch = /^\`\`\`([A-Za-z0-9_+.-]*)\\s*$/.exec(line);
      if (fenceMatch) {
        const lang = fenceMatch[1] || 'code';
        const codeLines = [];
        i++;
        while (i < lines.length && !/^\`\`\`\\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const codeText = codeLines.join('\\n');
        const block = el('div', 'md-code-block');
        const head = el('div', 'md-code-head');
        head.appendChild(el('span', '', lang));
        const copyBtn = el('button', 'ghost', 'Copy');
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => {
          const markCopied = () => {
            copyBtn.textContent = 'Copied';
            setTimeout(() => {
              copyBtn.textContent = 'Copy';
            }, 1200);
          };
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(codeText).then(markCopied, () => {});
          }
        });
        head.appendChild(copyBtn);
        block.appendChild(head);
        const pre = document.createElement('pre');
        const codeEl = document.createElement('code');
        codeEl.textContent = codeText;
        pre.appendChild(codeEl);
        block.appendChild(pre);
        container.appendChild(block);
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      // Headings
      const headingMatch = /^(#{1,6})\\s+(.+)$/.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const h = document.createElement('h' + level);
        appendInlineMarkdown(h, headingMatch[2]);
        container.appendChild(h);
        i++;
        continue;
      }

      // Blockquote
      if (/^>\\s?/.test(line)) {
        const bq = document.createElement('blockquote');
        let first = true;
        while (i < lines.length && /^>\\s?/.test(lines[i])) {
          if (!first) bq.appendChild(document.createElement('br'));
          first = false;
          appendInlineMarkdown(bq, lines[i].replace(/^>\\s?/, ''));
          i++;
        }
        container.appendChild(bq);
        continue;
      }

      // Unordered list
      if (/^\\s*[-*+]\\s+/.test(line)) {
        const ul = document.createElement('ul');
        while (i < lines.length && /^\\s*[-*+]\\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^\\s*[-*+]\\s+/, ''));
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }

      // Ordered list
      if (/^\\s*\\d+\\.\\s+/.test(line)) {
        const ol = document.createElement('ol');
        while (i < lines.length && /^\\s*\\d+\\.\\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^\\s*\\d+\\.\\s+/, ''));
          ol.appendChild(li);
          i++;
        }
        container.appendChild(ol);
        continue;
      }

      // Paragraph
      const p = document.createElement('p');
      let firstLine = true;
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^\`\`\`/.test(lines[i]) &&
        !/^(#{1,6})\\s+/.test(lines[i]) &&
        !/^>\\s?/.test(lines[i]) &&
        !/^\\s*[-*+]\\s+/.test(lines[i]) &&
        !/^\\s*\\d+\\.\\s+/.test(lines[i])
      ) {
        if (!firstLine) p.appendChild(document.createElement('br'));
        firstLine = false;
        appendInlineMarkdown(p, lines[i]);
        i++;
      }
      container.appendChild(p);
    }
  }

  async function apiFetch(path, options) {
    const headers = new Headers((options && options.headers) || {});
    if (bearerToken) headers.set('Authorization', 'Bearer ' + bearerToken);
    if (options && options.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(path, { ...(options || {}), headers, credentials: 'same-origin' });
    if (res.status === 401) {
      state.authenticated = false;
      syncActionButtons();
      showAuthBanner(true);
      setConnectionState('err', 'unauthorized');
      throw new Error('Unauthorized');
    }
    return res;
  }

  function resetStreamState() {
    state.streamBubble = null;
    state.currentTextEl = null;
    state.currentTextRaw = '';
    state.currentReasoningPre = null;
    state.currentReasoningDetails = null;
    state.toolCards.clear();
  }

  function applyStatus(status) {
    if (!status) return;
    const prevSessionId = state.sessionId;
    const nextSessionId = status.sessionId || null;
    state.sessionId = nextSessionId;
    state.busy = Boolean(status.busy);
    state.needsFolderTrust = status.toolsEnabled === false;
    state.fastMode = Boolean(status.fastMode);
    state.fastModeSupported = Boolean(status.fastModeSupported);
    state.activeModelId = status.model || null;
    state.reasoningEffort = status.reasoningEffort || null;
    state.plan = status.plan || null;
    state.planProposal = status.planProposal || null;
    state.pendingPlanApproval = status.pendingPlanApproval || null;

    els.workspace.textContent = status.workspace || '—';
    els.workspace.title = status.workspace || '';
    const modelText = status.model ? (status.provider ? status.provider + '/' + status.model : status.model) : 'no model';
    els.modelBadge.textContent = 'model: ' + modelText;
    if (status.permissionMode && ['default', 'acceptEdits', 'plan'].includes(status.permissionMode)) {
      els.modeSelect.value = status.permissionMode;
    }
    els.sandbox.textContent = status.sandboxEnabled ? 'sandbox: ON' : 'sandbox: OFF';
    els.sandbox.className = 'badge ' + (status.sandboxEnabled ? 'ok' : 'warn');
    els.fastModeBtn.textContent = state.fastMode ? 'Fast: ON' : 'Fast: OFF';
    els.fastModeBtn.className = 'compact-btn' + (state.fastMode ? ' ok' : '');

    if (status.usage && status.usage.totals) {
      const t = status.usage.totals;
      els.usageLabel.textContent =
        'Tokens in: ' + (t.input || 0) + ' · out: ' + (t.output || 0) +
        (typeof t.costUSD === 'number' ? ' · est $' + t.costUSD.toFixed(4) : '');
    }

    if (Array.isArray(status.attachments)) {
      state.attachments = status.attachments;
      renderAttachments();
    }

    if (Array.isArray(status.pendingPermissions)) {
      state.pendingPermissions.clear();
      for (const req of status.pendingPermissions) {
        if (req && req.approvalId) state.pendingPermissions.set(req.approvalId, req);
      }
    }
    if (Array.isArray(status.pendingQuestions)) {
      state.pendingQuestions.clear();
      for (const q of status.pendingQuestions) {
        if (q && q.questionId) state.pendingQuestions.set(q.questionId, q);
      }
    }

    syncModelControls(status.reasoningEfforts);
    syncActionButtons();
    renderPendingActions();
    renderPlanPanel();
    renderSessions();

    if (prevSessionId !== nextSessionId) {
      resetStreamState();
      if (nextSessionId) {
        void loadMessages(nextSessionId);
      } else {
        renderMessages([], false);
      }
      void loadSessions();
      void loadTasks();
    }
  }

  function syncModelControls(effortsOverride) {
    if (state.models.length) {
      clearNode(els.modelSelect);
      for (const m of state.models) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.name && m.name !== m.id ? m.id + ' (' + m.name + ')' : m.id;
        els.modelSelect.appendChild(opt);
      }
      if (state.activeModelId) els.modelSelect.value = state.activeModelId;
    }
    const activeModel = state.models.find(m => m.id === state.activeModelId);
    const efforts = Array.isArray(effortsOverride)
      ? effortsOverride
      : activeModel && Array.isArray(activeModel.reasoningEfforts)
        ? activeModel.reasoningEfforts
        : [];
    clearNode(els.effortSelect);
    const defOpt = document.createElement('option');
    defOpt.value = 'default';
    defOpt.textContent = 'default';
    els.effortSelect.appendChild(defOpt);
    for (const level of efforts) {
      const opt = document.createElement('option');
      opt.value = level;
      opt.textContent = level;
      els.effortSelect.appendChild(opt);
    }
    els.effortSelect.value = state.reasoningEffort && efforts.includes(state.reasoningEffort) ? state.reasoningEffort : 'default';
  }

  function renderAttachments() {
    clearNode(els.attachmentBar);
    if (!state.attachments.length) {
      els.attachmentBar.classList.add('hidden');
      return;
    }
    els.attachmentBar.classList.remove('hidden');
    for (const item of state.attachments) {
      const chip = el('span', 'attachment-chip');
      chip.appendChild(el('span', '', (item.label || 'Image') + ' (' + item.mediaType + ')'));
      const removeBtn = el('button', 'ghost', '×');
      removeBtn.type = 'button';
      removeBtn.title = 'Remove image';
      removeBtn.addEventListener('click', () => void removeAttachment(item.id));
      chip.appendChild(removeBtn);
      els.attachmentBar.appendChild(chip);
    }
  }

  function renderSessions() {
    clearNode(els.sessionList);
    if (!state.sessions.length) {
      els.sessionList.appendChild(el('div', 'muted-note', 'No saved sessions yet.'));
      return;
    }
    for (const s of state.sessions) {
      const row = el('div', 'session-row' + (s.id === state.sessionId ? ' active' : ''));
      const btn = el('button', 'session-item');
      btn.type = 'button';
      btn.appendChild(el('div', 'session-title', s.title || s.preview || s.id.slice(0, 8)));
      btn.appendChild(el('div', 'session-meta', (s.messageCount || 0) + ' msgs · ' + s.id.slice(0, 8)));
      btn.addEventListener('click', () => {
        if (!state.busy) {
          void openSession(s.id);
          selectMobileView('chat');
        }
      });
      row.appendChild(btn);

      const actions = el('div', 'session-row-actions');
      const renameBtn = el('button', 'ghost', '✎');
      renameBtn.type = 'button';
      renameBtn.title = 'Rename session';
      renameBtn.disabled = state.busy;
      renameBtn.addEventListener('click', e => {
        e.stopPropagation();
        const nextTitle = window.prompt('Rename session:', s.title || '');
        if (nextTitle && nextTitle.trim()) void renameSession(s.id, nextTitle.trim());
      });
      actions.appendChild(renameBtn);

      const delBtn = el('button', 'ghost', '×');
      delBtn.type = 'button';
      delBtn.title = 'Delete session';
      delBtn.disabled = state.busy && s.id === state.sessionId;
      delBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (window.confirm('Delete this session?')) void deleteSession(s.id);
      });
      actions.appendChild(delBtn);

      row.appendChild(actions);
      els.sessionList.appendChild(row);
    }
  }

  function appendMessage(role, text, extraClass, useMarkdown) {
    const empty = els.messages.querySelector('.empty-state');
    if (empty) empty.remove();
    const card = el('div', 'msg ' + (extraClass || role));
    card.appendChild(el('div', 'msg-role', role));
    const body = el('div', useMarkdown ? 'md-body' : 'msg-body');
    if (useMarkdown) {
      renderMarkdown(body, text || '');
    } else {
      body.textContent = text || '';
    }
    card.appendChild(body);
    els.messages.appendChild(card);
    els.messages.scrollTop = els.messages.scrollHeight;
    return { card, body };
  }

  function createToolCard(name, statusLabel, badgeKind, inputPreview, outputSummary) {
    const card = el('div', 'tool-card');
    const head = el('div', 'tool-head');
    head.appendChild(el('span', '', 'tool · ' + (name || 'unknown')));
    const badge = el('span', 'badge ' + badgeKind, statusLabel);
    head.appendChild(badge);
    card.appendChild(head);

    if (inputPreview) {
      const inWrap = el('div', 'tool-section');
      inWrap.appendChild(el('div', 'tool-section-label', 'Input'));
      inWrap.appendChild(el('pre', 'tool-input', inputPreview));
      card.appendChild(inWrap);
    }

    const outWrap = el('div', 'tool-section' + (outputSummary ? '' : ' hidden'));
    outWrap.appendChild(el('div', 'tool-section-label', 'Output'));
    const outPre = el('pre', 'tool-output', outputSummary || '');
    outWrap.appendChild(outPre);
    card.appendChild(outWrap);
    return { card, badge, outWrap, outPre };
  }

  function ensureStreamBubble() {
    if (!state.streamBubble) {
      const empty = els.messages.querySelector('.empty-state');
      if (empty) empty.remove();
      const card = el('div', 'msg assistant');
      card.appendChild(el('div', 'msg-role', 'assistant'));
      els.messages.appendChild(card);
      state.streamBubble = card;
      state.currentTextEl = null;
      state.currentTextRaw = '';
      state.currentReasoningPre = null;
      state.currentReasoningDetails = null;
      state.toolCards.clear();
    }
    return state.streamBubble;
  }

  function renderMessages(messages, truncated) {
    clearNode(els.messages);
    resetStreamState();
    if (truncated) {
      els.messages.appendChild(
        el('div', 'notice-banner', 'Older messages were truncated to fit the 512 KiB session history limit.'),
      );
    }
    if (!messages || !messages.length) {
      els.messages.appendChild(el('div', 'empty-state', 'Empty session. Send a prompt below to begin.'));
      return;
    }
    for (const msg of messages) {
      if (!msg) continue;
      if (msg.role === 'user') {
        appendMessage('user', msg.content || '', 'user', false);
      } else if (msg.role === 'assistant') {
        const empty = els.messages.querySelector('.empty-state');
        if (empty) empty.remove();
        const card = el('div', 'msg assistant');
        card.appendChild(el('div', 'msg-role', 'assistant'));
        if (msg.reasoning) {
          const details = el('details', 'reasoning');
          details.appendChild(el('summary', '', 'Reasoning'));
          details.appendChild(el('pre', '', msg.reasoning));
          card.appendChild(details);
        }
        if (msg.content) {
          const body = el('div', 'md-body');
          renderMarkdown(body, msg.content);
          card.appendChild(body);
        }
        const resultsById = new Map();
        if (Array.isArray(msg.toolResults)) {
          for (const tr of msg.toolResults) {
            if (tr && tr.callId) resultsById.set(tr.callId, tr);
          }
        }
        if (Array.isArray(msg.toolCalls)) {
          for (const tc of msg.toolCalls) {
            const matched = resultsById.get(tc.id);
            const built = createToolCard(
              tc.name,
              matched ? 'done' : 'called',
              matched ? 'ok' : 'accent',
              tc.inputPreview || '',
              matched ? matched.content || '' : '',
            );
            card.appendChild(built.card);
            resultsById.delete(tc.id);
          }
        }
        for (const leftover of resultsById.values()) {
          const built = createToolCard(leftover.name || 'tool', 'done', 'ok', '', leftover.content || '');
          card.appendChild(built.card);
        }
        els.messages.appendChild(card);
      } else if (msg.role === 'tool') {
        const card = el('div', 'msg assistant');
        card.appendChild(el('div', 'msg-role', 'tool'));
        const built = createToolCard(msg.toolName || 'tool', 'done', 'ok', '', msg.content || '');
        card.appendChild(built.card);
        els.messages.appendChild(card);
      }
    }
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function formatCountdown(expiresAt) {
    const ms = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(ms)) return '';
    if (ms <= 0) return 'Expired';
    const secs = Math.ceil(ms / 1000);
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return mins > 0 ? 'Expires in ' + mins + 'm ' + rem + 's' : 'Expires in ' + rem + 's';
  }

  function updatePermissionCountdowns() {
    const nodes = els.actionsList.querySelectorAll('[data-expires-at]');
    if (!nodes.length) {
      if (state.countdownTimer) {
        clearInterval(state.countdownTimer);
        state.countdownTimer = null;
      }
      return;
    }
    for (const node of nodes) {
      const ts = node.getAttribute('data-expires-at');
      if (ts) node.textContent = formatCountdown(ts);
    }
  }

  function ensureCountdownTimer() {
    if (state.pendingPermissions.size > 0 && !state.countdownTimer) {
      state.countdownTimer = setInterval(updatePermissionCountdowns, 1000);
    } else if (state.pendingPermissions.size === 0 && state.countdownTimer) {
      clearInterval(state.countdownTimer);
      state.countdownTimer = null;
    }
  }

  function renderPendingActions() {
    const perms = Array.from(state.pendingPermissions.values());
    const questions = Array.from(state.pendingQuestions.values());
    const planReq = state.pendingPlanApproval;
    const total = perms.length + questions.length + (planReq ? 1 : 0);
    els.actionCount.textContent = String(total);
    els.mobileActionCount.textContent = String(total);
    clearNode(els.actionsList);
    ensureCountdownTimer();

    if (total === 0) {
      els.actionsList.appendChild(el('div', 'muted-note', 'No pending permissions, questions, or plan approvals.'));
      return;
    }

    // 1. Plan approval
    if (planReq) {
      els.actionsList.appendChild(el('div', 'section-heading', 'Plan Approval'));
      const card = el('div', 'interactive-card');
      card.appendChild(el('div', 'perm-title', planReq.title || 'Proposed Implementation Plan'));
      const mdWrap = el('div', 'md-body');
      renderMarkdown(mdWrap, planReq.plan || '');
      card.appendChild(mdWrap);

      const fbInput = el('textarea', 'feedback-textarea');
      fbInput.placeholder = 'Optional feedback or requested changes...';
      card.appendChild(fbInput);

      const actions = el('div', 'perm-actions');
      const approveManual = el('button', 'ok', 'Approve (Manual)');
      const approveAccept = el('button', 'primary', 'Approve (Accept Edits)');
      const sendFeedback = el('button', '', 'Send feedback');
      const cancelPlan = el('button', 'danger', 'Cancel');
      const allBtns = [approveManual, approveAccept, sendFeedback, cancelPlan];
      if (state.inFlightPlanApproval) allBtns.forEach(b => (b.disabled = true));

      approveManual.addEventListener('click', () => {
        const fb = fbInput.value.trim();
        void resolvePlanApproval({ action: 'approve', mode: 'manual', proposalId: planReq.id, ...(fb ? { feedback: fb } : {}) }, allBtns);
      });
      approveAccept.addEventListener('click', () => {
        const fb = fbInput.value.trim();
        void resolvePlanApproval({ action: 'approve', mode: 'acceptEdits', proposalId: planReq.id, ...(fb ? { feedback: fb } : {}) }, allBtns);
      });
      sendFeedback.addEventListener('click', () => {
        const fb = fbInput.value.trim();
        if (!fb) {
          fbInput.focus();
          return;
        }
        void resolvePlanApproval({ action: 'feedback', feedback: fb, proposalId: planReq.id }, allBtns);
      });
      cancelPlan.addEventListener('click', () => {
        void resolvePlanApproval({ action: 'cancel', proposalId: planReq.id }, allBtns);
      });

      actions.appendChild(approveManual);
      actions.appendChild(approveAccept);
      actions.appendChild(sendFeedback);
      actions.appendChild(cancelPlan);
      card.appendChild(actions);
      els.actionsList.appendChild(card);
    }

    // 2. Questions (request_user_input)
    if (questions.length) {
      els.actionsList.appendChild(el('div', 'section-heading', 'User Questions'));
      for (const req of questions) {
        const card = el('div', 'interactive-card');
        const inputsByQ = new Map();
        for (const q of req.questions || []) {
          const qBox = el('div', 'question-block');
          qBox.appendChild(el('div', 'perm-title', q.header + ': ' + q.question));
          const choiceInputs = [];
          const inputType = q.multiple ? 'checkbox' : 'radio';
          const groupName = 'q-' + req.questionId + '-' + q.id;
          for (const opt of q.options || []) {
            const label = el('label', 'question-option');
            const inp = document.createElement('input');
            inp.type = inputType;
            inp.name = groupName;
            inp.value = opt.label;
            label.appendChild(inp);
            const textWrap = el('div', '');
            textWrap.appendChild(el('div', '', opt.label));
            if (opt.description) textWrap.appendChild(el('div', 'question-option-desc', opt.description));
            label.appendChild(textWrap);
            qBox.appendChild(label);
            choiceInputs.push(inp);
          }
          const customInput = document.createElement('input');
          customInput.type = 'text';
          customInput.placeholder = 'Other (custom answer)...';
          qBox.appendChild(customInput);
          inputsByQ.set(q.id, { multiple: Boolean(q.multiple), choiceInputs, customInput });
          card.appendChild(qBox);
        }

        const actions = el('div', 'perm-actions');
        const submitBtn = el('button', 'primary', 'Submit answers');
        const dismissBtn = el('button', 'danger', 'Dismiss');
        const qBtns = [submitBtn, dismissBtn];
        if (state.inFlightQuestions.has(req.questionId)) qBtns.forEach(b => (b.disabled = true));

        submitBtn.addEventListener('click', () => {
          const answers = {};
          for (const [qId, ctl] of inputsByQ.entries()) {
            const picked = [];
            for (const inp of ctl.choiceInputs) {
              if (inp.checked) picked.push(inp.value);
            }
            const free = ctl.customInput.value.trim();
            if (free) {
              if (!ctl.multiple) picked.length = 0;
              picked.push(free);
            }
            if (!picked.length) {
              appendMessage('error', 'Please select or enter an answer for every question.', 'error');
              return;
            }
            answers[qId] = { answers: picked };
          }
          void resolveQuestion(req.questionId, { action: 'answer', answers }, qBtns);
        });
        dismissBtn.addEventListener('click', () => {
          void resolveQuestion(req.questionId, { action: 'dismiss' }, qBtns);
        });
        actions.appendChild(submitBtn);
        actions.appendChild(dismissBtn);
        card.appendChild(actions);
        els.actionsList.appendChild(card);
      }
    }

    // 3. Permissions
    if (perms.length) {
      els.actionsList.appendChild(el('div', 'section-heading', 'Permission Approvals'));
      for (const req of perms) {
        const isNoSandbox = req.commandSandbox === 'escape';
        const isOutside = Boolean(req.review && req.review.outsideWorkspace);
        const card = el('div', 'perm-card' + (isNoSandbox || isOutside ? ' danger-card' : ''));
        if (isNoSandbox) {
          card.appendChild(el('div', 'perm-alert', 'NO SANDBOX · Command requested unsandboxed execution'));
        }
        if (isOutside) {
          card.appendChild(el('div', 'perm-alert', 'OUTSIDE WORKSPACE · Target is outside working directories'));
        }
        const headRow = el('div', 'perm-head-row');
        headRow.appendChild(el('div', 'perm-title', (req.action || 'tool') + ' → ' + (req.target || '')));
        if (req.expiresAt) {
          const cd = el('span', 'perm-countdown', formatCountdown(req.expiresAt));
          cd.setAttribute('data-expires-at', req.expiresAt);
          headRow.appendChild(cd);
        }
        card.appendChild(headRow);

        const lines = [];
        if (req.reason) lines.push(req.reason);
        if (req.capability) lines.push('Capability: ' + req.capability + ' · Risk: ' + (req.riskLevel || 'medium'));
        if (req.review && req.review.cwd) lines.push('CWD: ' + req.review.cwd);
        if (req.review && req.review.arguments) lines.push('Args: ' + req.review.arguments);
        if (req.review && req.review.justification) lines.push('Justification: ' + req.review.justification);
        if (lines.length) card.appendChild(el('div', 'perm-detail', lines.join('\\n')));
        if (req.diffPreview) card.appendChild(el('pre', 'perm-preview', req.diffPreview));

        const actions = el('div', 'perm-actions');
        const allowed = Array.isArray(req.decisions) ? req.decisions : [];
        const pBtns = [];
        if (allowed.includes('once')) {
          const b = el('button', 'ok', 'Allow once');
          pBtns.push(b);
          actions.appendChild(b);
          b.addEventListener('click', () => void resolvePermission(req.approvalId, 'once', pBtns));
        }
        if (allowed.includes('session')) {
          const b = el('button', '', 'Allow session');
          pBtns.push(b);
          actions.appendChild(b);
          b.addEventListener('click', () => void resolvePermission(req.approvalId, 'session', pBtns));
        }
        const denyBtn = el('button', 'danger', 'Deny');
        pBtns.push(denyBtn);
        denyBtn.addEventListener('click', () => void resolvePermission(req.approvalId, 'deny', pBtns));
        actions.appendChild(denyBtn);

        if (state.inFlightPermissions.has(req.approvalId)) {
          pBtns.forEach(b => (b.disabled = true));
        }
        card.appendChild(actions);
        els.actionsList.appendChild(card);
      }
    }
  }

  function renderPlanPanel() {
    clearNode(els.planContent);
    const hasChecklist = state.plan && Array.isArray(state.plan.items) && state.plan.items.length > 0;
    const proposal = state.pendingPlanApproval || state.planProposal;
    if (!hasChecklist && !proposal) {
      els.planContent.appendChild(el('div', 'muted-note', 'No plan or checklist for the active session.'));
      return;
    }
    if (hasChecklist) {
      els.planContent.appendChild(el('div', 'section-heading', 'Checklist'));
      if (state.plan.explanation) {
        els.planContent.appendChild(el('div', 'perm-detail', state.plan.explanation));
      }
      for (const item of state.plan.items) {
        const row = el('div', 'plan-step');
        const icon =
          item.status === 'completed' ? '[x]' : item.status === 'in_progress' ? '[>]' : item.status === 'cancelled' ? '[-]' : '[ ]';
        const statusCls = item.status === 'completed' ? 'badge ok' : item.status === 'in_progress' ? 'badge accent' : 'badge';
        row.appendChild(el('span', statusCls + ' plan-step-status', icon + ' ' + item.status));
        row.appendChild(el('span', '', item.step));
        els.planContent.appendChild(row);
      }
    }
    if (proposal) {
      els.planContent.appendChild(el('div', 'section-heading', 'Plan Document (' + (proposal.status || 'draft') + ')'));
      const box = el('div', 'interactive-card');
      if (proposal.title) box.appendChild(el('div', 'perm-title', proposal.title));
      const md = el('div', 'md-body');
      renderMarkdown(md, proposal.plan || '');
      box.appendChild(md);
      els.planContent.appendChild(box);
    }
  }

  function renderTasks() {
    const bg = state.backgroundTasks || [];
    const subs = state.subagents || [];
    els.tasksCount.textContent = String(bg.length + subs.length);
    clearNode(els.tasksContent);
    if (!bg.length && !subs.length) {
      els.tasksContent.appendChild(el('div', 'muted-note', 'No background tasks or subagents.'));
      return;
    }
    if (bg.length) {
      els.tasksContent.appendChild(el('div', 'section-heading', 'Background Tasks'));
      for (const task of bg) {
        const card = el('div', 'task-card');
        const head = el('div', 'task-head');
        head.appendChild(el('span', '', task.kind + ' · ' + (task.description || task.id)));
        const badgeCls = task.status === 'running' ? 'accent' : task.status === 'done' ? 'ok' : 'danger';
        head.appendChild(el('span', 'badge ' + badgeCls, task.status));
        card.appendChild(head);
        if (task.outputTail) card.appendChild(el('pre', 'tool-output', task.outputTail));
        els.tasksContent.appendChild(card);
      }
    }
    if (subs.length) {
      els.tasksContent.appendChild(el('div', 'section-heading', 'Subagents'));
      for (const agent of subs) {
        const card = el('div', 'task-card');
        const head = el('div', 'task-head');
        head.appendChild(el('span', '', agent.agentType + ' · ' + (agent.description || agent.id.slice(0, 8))));
        const badgeCls = agent.status === 'running' ? 'accent' : agent.status === 'completed' ? 'ok' : 'danger';
        head.appendChild(el('span', 'badge ' + badgeCls, agent.status));
        card.appendChild(head);
        card.appendChild(el('div', 'session-meta', (agent.toolCount || 0) + ' tool call(s)' + (agent.background ? ' · background' : '')));
        if (agent.summary) card.appendChild(el('div', 'perm-detail', agent.summary));
        els.tasksContent.appendChild(card);
      }
    }
  }

  async function resolvePermission(approvalId, decision, buttons) {
    if (state.inFlightPermissions.has(approvalId)) return;
    state.inFlightPermissions.add(approvalId);
    if (buttons) buttons.forEach(b => (b.disabled = true));
    try {
      const res = await apiFetch('/api/permissions/' + encodeURIComponent(approvalId), {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 404) {
          state.pendingPermissions.delete(approvalId);
        } else {
          appendMessage('error', err.error || ('Permission resolution failed (' + res.status + ')'), 'error');
        }
      } else {
        state.pendingPermissions.delete(approvalId);
      }
    } catch (err) {
      appendMessage('error', String(err && err.message ? err.message : err), 'error');
    } finally {
      state.inFlightPermissions.delete(approvalId);
      renderPendingActions();
    }
  }

  async function resolveQuestion(questionId, payload, buttons) {
    if (state.inFlightQuestions.has(questionId)) return;
    state.inFlightQuestions.add(questionId);
    if (buttons) buttons.forEach(b => (b.disabled = true));
    try {
      const res = await apiFetch('/api/questions/' + encodeURIComponent(questionId), {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 404) {
          state.pendingQuestions.delete(questionId);
        } else {
          appendMessage('error', err.error || ('Question submission failed (' + res.status + ')'), 'error');
        }
      } else {
        state.pendingQuestions.delete(questionId);
      }
    } catch (err) {
      appendMessage('error', String(err && err.message ? err.message : err), 'error');
    } finally {
      state.inFlightQuestions.delete(questionId);
      renderPendingActions();
    }
  }

  async function resolvePlanApproval(payload, buttons) {
    if (state.inFlightPlanApproval) return;
    state.inFlightPlanApproval = true;
    if (buttons) buttons.forEach(b => (b.disabled = true));
    try {
      const res = await apiFetch('/api/plan/approval', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 404) {
          state.pendingPlanApproval = null;
        } else {
          appendMessage('error', err.error || ('Plan approval failed (' + res.status + ')'), 'error');
        }
      } else {
        const data = await res.json().catch(() => ({}));
        state.pendingPlanApproval = null;
        if (data.status) applyStatus(data.status);
      }
    } catch (err) {
      appendMessage('error', String(err && err.message ? err.message : err), 'error');
    } finally {
      state.inFlightPlanApproval = false;
      renderPendingActions();
      renderPlanPanel();
    }
  }

  async function loadStatus() {
    const res = await apiFetch('/api/status');
    if (!res.ok) return false;
    const status = await res.json();
    state.authenticated = true;
    showAuthBanner(false);
    const prevId = state.sessionId;
    applyStatus(status);
    if (status.sessionId && prevId === status.sessionId) {
      await loadMessages(status.sessionId);
    }
    return true;
  }

  async function loadSessions() {
    const res = await apiFetch('/api/sessions');
    if (!res.ok) return;
    const data = await res.json();
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    renderSessions();
  }

  async function loadModels() {
    const res = await apiFetch('/api/models');
    if (!res.ok) return;
    const data = await res.json();
    state.models = Array.isArray(data.models) ? data.models : [];
    state.activeModelId = data.activeModelId || state.activeModelId;
    state.reasoningEffort = data.reasoningEffort || null;
    state.fastMode = Boolean(data.fastMode);
    state.fastModeSupported = Boolean(data.fastModeSupported);
    syncModelControls();
    syncActionButtons();
  }

  async function loadTasks() {
    const res = await apiFetch('/api/tasks');
    if (!res.ok) return;
    const data = await res.json();
    state.backgroundTasks = Array.isArray(data.backgroundTasks) ? data.backgroundTasks : [];
    state.subagents = Array.isArray(data.subagents) ? data.subagents : [];
    renderTasks();
  }

  async function loadMessages(sessionId) {
    if (!sessionId) return;
    const res = await apiFetch('/api/sessions/' + encodeURIComponent(sessionId) + '/messages');
    if (!res.ok) return;
    const data = await res.json();
    if (state.sessionId && data.sessionId && state.sessionId !== data.sessionId) return;
    renderMessages(data.messages || [], Boolean(data.truncated));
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
    renderMessages([], false);
    await loadSessions();
  }

  async function renameSession(sessionId, title) {
    const res = await apiFetch('/api/sessions/' + encodeURIComponent(sessionId), {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      appendMessage('error', err.error || 'Could not rename session', 'error');
      return;
    }
    const data = await res.json();
    if (data.status) applyStatus(data.status);
    await loadSessions();
  }

  async function deleteSession(sessionId) {
    const res = await apiFetch('/api/sessions/' + encodeURIComponent(sessionId), {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      appendMessage('error', err.error || 'Could not delete session', 'error');
      return;
    }
    const data = await res.json();
    if (data.status) applyStatus(data.status);
    await loadSessions();
  }

  async function trustFolder(decision) {
    if (state.trustPending) return;
    state.trustPending = true;
    syncActionButtons();
    try {
      const res = await apiFetch('/api/trust', {method: 'POST', body: JSON.stringify({decision})});
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not trust this folder');
      applyStatus(data.status);
    } catch (error) {
      appendMessage('error', error.message || 'Could not trust this folder', 'error');
    } finally {
      state.trustPending = false;
      syncActionButtons();
    }
  }

  async function updatePermissionMode(mode) {
    const res = await apiFetch('/api/mode', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      appendMessage('error', err.error || 'Could not switch permission mode', 'error');
      await loadStatus();
      return;
    }
    const data = await res.json();
    if (data.status) applyStatus(data.status);
  }

  async function updateModelConfig(patch) {
    const res = await apiFetch('/api/model', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      appendMessage('error', err.error || 'Could not update model settings', 'error');
      await loadModels();
      return;
    }
    const data = await res.json();
    if (data.status) applyStatus(data.status);
    await loadModels();
  }

  async function runCompact() {
    if (state.busy || !state.sessionId) return;
    state.busy = true;
    syncActionButtons();
    try {
      const res = await apiFetch('/api/compact', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        appendMessage('error', data.error || 'Compaction failed', 'error');
      } else if (data.outcome) {
        const o = data.outcome;
        appendMessage(
          'info',
          o.compacted
            ? 'Context compacted (' + (o.strategy || 'model') + '): ' + o.tokensBefore + ' → ' + o.tokensAfter + ' tokens.'
            : 'Compaction skipped: ' + (o.reason || 'not needed'),
          'info',
        );
      }
      if (data.status) applyStatus(data.status);
    } catch (err) {
      appendMessage('error', String(err && err.message ? err.message : err), 'error');
    } finally {
      state.busy = false;
      syncActionButtons();
    }
  }

  async function uploadImageFile(file) {
    if (!file) return;
    if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
      appendMessage('error', 'Unsupported image format. Use PNG, JPEG, GIF, or WebP.', 'error');
      return;
    }
    if (file.size > MAX_UPLOAD_IMAGE_BYTES) {
      appendMessage('error', 'Image exceeds 2 MiB size limit.', 'error');
      return;
    }
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : '');
      };
      reader.onerror = () => reject(new Error('Failed to read image file'));
      reader.readAsDataURL(file);
    });
    const res = await apiFetch('/api/attachments', {
      method: 'POST',
      body: JSON.stringify({ mediaType: file.type, data: base64 }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      appendMessage('error', data.error || 'Image attachment failed', 'error');
      return;
    }
    if (Array.isArray(data.attachments)) {
      state.attachments = data.attachments;
      renderAttachments();
    }
  }

  async function removeAttachment(id) {
    const res = await apiFetch('/api/attachments/' + encodeURIComponent(id), { method: 'DELETE' });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      state.attachments = Array.isArray(data.attachments) ? data.attachments : state.attachments.filter(a => a.id !== id);
      renderAttachments();
    }
  }

  async function loadDiff() {
    const base = els.diffBaseSelect.value || 'uncommitted';
    els.diffSummary.textContent = 'Refreshing...';
    try {
      const res = await apiFetch('/api/diff?base=' + encodeURIComponent(base));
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
        head.appendChild(el('span', '', file.binary ? 'binary' : '+' + (file.additions || 0) + ' -' + (file.deletions || 0)));
        box.appendChild(head);
        const linesWrap = el('div', 'diff-lines');
        if (file.binary) {
          linesWrap.appendChild(el('div', 'muted-note diff-binary', 'Binary file changed'));
        } else {
          const lines = Array.isArray(file.lines) ? file.lines : [];
          for (const line of lines) {
            const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '';
            linesWrap.appendChild(el('div', 'diff-line ' + (line.type || 'context'), prefix + (line.content || '')));
          }
        }
        box.appendChild(linesWrap);
        els.diffContent.appendChild(box);
      }
    } catch {
      els.diffSummary.textContent = 'Failed';
    }
  }

  function matchesActiveSession(payload) {
    if (!payload || !payload.sessionId) return true;
    if (!state.sessionId) {
      state.sessionId = payload.sessionId;
      return true;
    }
    return payload.sessionId === state.sessionId;
  }

  function handleSseEvent(eventName, payload) {
    switch (eventName) {
      case 'status':
        applyStatus(payload);
        break;
      case 'userMessage': {
        if (!matchesActiveSession(payload)) break;
        if (payload && payload.clientMessageId && state.seenClientMessageIds.has(payload.clientMessageId)) {
          state.seenClientMessageIds.delete(payload.clientMessageId);
          break;
        }
        appendMessage('user', (payload && payload.text) || '', 'user', false);
        break;
      }
      case 'textDelta': {
        if (!matchesActiveSession(payload)) break;
        const bubble = ensureStreamBubble();
        if (!state.currentTextEl) {
          const body = el('div', 'md-body');
          bubble.appendChild(body);
          state.currentTextEl = body;
          state.currentTextRaw = '';
        }
        state.currentTextRaw += (payload && payload.text) || '';
        renderMarkdown(state.currentTextEl, state.currentTextRaw);
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      }
      case 'reasoningDelta': {
        if (!matchesActiveSession(payload)) break;
        const bubble = ensureStreamBubble();
        if (!state.currentReasoningPre) {
          const details = el('details', 'reasoning');
          details.appendChild(el('summary', '', 'Reasoning'));
          const pre = el('pre', '', '');
          details.appendChild(pre);
          if (state.currentTextEl && state.currentTextEl.parentNode === bubble) {
            bubble.insertBefore(details, state.currentTextEl);
          } else {
            bubble.appendChild(details);
          }
          state.currentReasoningDetails = details;
          state.currentReasoningPre = pre;
        }
        state.currentReasoningPre.textContent += (payload && payload.text) || '';
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      }
      case 'responseDiscarded': {
        if (!matchesActiveSession(payload)) break;
        if (state.currentTextEl) {
          state.currentTextEl.remove();
          state.currentTextEl = null;
          state.currentTextRaw = '';
        }
        if (state.currentReasoningDetails) {
          state.currentReasoningDetails.remove();
          state.currentReasoningDetails = null;
          state.currentReasoningPre = null;
        }
        if (state.streamBubble && state.streamBubble.children.length <= 1) {
          state.streamBubble.remove();
          state.streamBubble = null;
        }
        break;
      }
      case 'toolStart': {
        if (!matchesActiveSession(payload)) break;
        const bubble = ensureStreamBubble();
        // Close current text & reasoning segments so round 2 renders below this tool card.
        state.currentTextEl = null;
        state.currentTextRaw = '';
        state.currentReasoningPre = null;
        state.currentReasoningDetails = null;
        const built = createToolCard(payload.name, 'running', 'accent', payload.inputPreview || '', '');
        bubble.appendChild(built.card);
        state.toolCards.set(payload.callId, built);
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      }
      case 'toolEnd': {
        if (!matchesActiveSession(payload)) break;
        const existing = state.toolCards.get(payload.callId);
        if (existing) {
          const ok = payload.status === 'ok';
          existing.badge.textContent = payload.status || 'done';
          existing.badge.className = 'badge ' + (ok ? 'ok' : 'danger');
          if (payload.summary) {
            existing.outPre.textContent = payload.summary;
            existing.outWrap.classList.remove('hidden');
          }
        }
        els.messages.scrollTop = els.messages.scrollHeight;
        break;
      }
      case 'permissionRequest':
        if (payload && payload.approvalId) {
          state.pendingPermissions.set(payload.approvalId, payload);
          renderPendingActions();
          selectTab('actions');
        }
        break;
      case 'permissionResolved':
      case 'permissionExpired':
        if (payload && payload.approvalId) {
          state.pendingPermissions.delete(payload.approvalId);
          renderPendingActions();
        }
        break;
      case 'questionRequest':
        if (payload && payload.questionId) {
          state.pendingQuestions.set(payload.questionId, payload);
          renderPendingActions();
          selectTab('actions');
        }
        break;
      case 'questionResolved':
        if (payload && payload.questionId) {
          state.pendingQuestions.delete(payload.questionId);
          renderPendingActions();
        }
        break;
      case 'planApproval':
        if (payload && payload.id) {
          state.pendingPlanApproval = payload;
          renderPendingActions();
          renderPlanPanel();
          selectTab('actions');
        }
        break;
      case 'planApprovalResolved':
        state.pendingPlanApproval = null;
        if (payload && payload.proposal) state.planProposal = payload.proposal;
        renderPendingActions();
        renderPlanPanel();
        break;
      case 'planUpdated':
        if (!matchesActiveSession(payload)) break;
        state.plan = (payload && payload.plan) || null;
        if (payload && payload.proposal !== undefined) state.planProposal = payload.proposal;
        renderPlanPanel();
        break;
      case 'tasksUpdated':
        if (!matchesActiveSession(payload)) break;
        state.backgroundTasks = Array.isArray(payload && payload.backgroundTasks) ? payload.backgroundTasks : [];
        state.subagents = Array.isArray(payload && payload.subagents) ? payload.subagents : [];
        renderTasks();
        break;
      case 'error':
        appendMessage('error', (payload && payload.message) || 'Unknown error', 'error', false);
        break;
      case 'turnEnd':
        if (!matchesActiveSession(payload)) break;
        resetStreamState();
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
    if (!state.authenticated && !bearerToken) {
      showAuthBanner(true);
      setConnectionState('err', 'locked');
      return;
    }
    const controller = new AbortController();
    state.sseAbort = controller;
    setConnectionState('busy', 'connecting');
    try {
      const headers = { Accept: 'text/event-stream' };
      if (bearerToken) headers.Authorization = 'Bearer ' + bearerToken;
      if (state.lastEventId) headers['Last-Event-ID'] = state.lastEventId;
      const res = await fetch('/api/events', {
        method: 'GET',
        headers,
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        state.authenticated = false;
        syncActionButtons();
        showAuthBanner(true);
        setConnectionState('err', res.status === 401 ? 'unauthorized' : 'forbidden');
        return;
      }
      if (!res.ok || !res.body) throw new Error('SSE HTTP ' + res.status);
      const wasReconnect = state.hasConnectedOnce;
      state.hasConnectedOnce = true;
      state.reconnectAttempt = 0;
      state.authenticated = true;
      showAuthBanner(false);
      setConnectionState('live', 'live');
      if (wasReconnect) {
        void loadStatus();
        void loadSessions();
        void loadTasks();
      }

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
          } else if (line.startsWith('id:')) {
            const idVal = line.slice(3).trim();
            if (idVal) state.lastEventId = idVal;
          } else if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
    } catch {
      if (controller.signal.aborted) return;
    }
    const delay = Math.min(15000, 1500 * Math.pow(2, state.reconnectAttempt));
    state.reconnectAttempt = Math.min(state.reconnectAttempt + 1, 10);
    setConnectionState('err', 'reconnecting (' + Math.round(delay / 1000) + 's)');
    state.reconnectTimer = setTimeout(() => void connectSse(), delay);
  }

  async function sendPrompt() {
    const rawText = els.promptInput.value;
    const text = rawText.trim();
    const hasImages = state.attachments.length > 0;
    if ((!text && !hasImages) || state.busy || !state.authenticated) return;

    state.busy = true;
    syncActionButtons();
    els.promptInput.value = '';
    const clientMessageId = makeClientId();
    state.seenClientMessageIds.add(clientMessageId);
    const displayText = [text, ...state.attachments.map(a => a.label)].filter(Boolean).join('\\n');
    const optimistic = appendMessage('user', displayText, 'user', false);

    try {
      const res = await apiFetch('/api/prompt', {
        method: 'POST',
        body: JSON.stringify({ text, clientMessageId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        optimistic.card.remove();
        state.seenClientMessageIds.delete(clientMessageId);
        if (!els.promptInput.value) els.promptInput.value = rawText;
        state.busy = false;
        syncActionButtons();
        appendMessage('error', err.error || ('Request failed (' + res.status + ')'), 'error', false);
      } else {
        state.attachments = [];
        renderAttachments();
      }
    } catch (err) {
      optimistic.card.remove();
      state.seenClientMessageIds.delete(clientMessageId);
      if (!els.promptInput.value) els.promptInput.value = rawText;
      state.busy = false;
      syncActionButtons();
      appendMessage('error', String(err && err.message ? err.message : err), 'error', false);
    }
  }

  async function cancelTurn() {
    try {
      await apiFetch('/api/cancel', { method: 'POST' });
    } catch {}
  }

  async function exchangeBearerForCookie() {
    if (!bearerToken) return false;
    try {
      const res = await fetch('/api/auth/session', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + bearerToken,
          'Content-Type': 'application/json',
        },
        credentials: 'same-origin',
        body: '{}',
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function logout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: '{}' });
    } catch {}
    bearerToken = '';
    state.authenticated = false;
    if (state.sseAbort) state.sseAbort.abort();
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    syncActionButtons();
    showAuthBanner(true);
    setConnectionState('err', 'signed out');
  }

  async function bootstrap() {
    if (bearerToken) {
      await exchangeBearerForCookie();
    }
    try {
      const ok = await loadStatus();
      if (!ok) throw new Error('Unauthorized');
      await Promise.all([loadSessions(), loadModels(), loadTasks()]);
      void connectSse();
    } catch {
      state.authenticated = false;
      syncActionButtons();
      showAuthBanner(true);
      setConnectionState('err', 'locked');
    }
  }

  els.sendBtn.addEventListener('click', () => void sendPrompt());
  els.cancelBtn.addEventListener('click', () => void cancelTurn());
  els.logoutBtn.addEventListener('click', () => void logout());
  els.newSessionBtn.addEventListener('click', () => void createSession());
  els.refreshDiffBtn.addEventListener('click', () => void loadDiff());
  els.diffBaseSelect.addEventListener('change', () => void loadDiff());
  els.refreshTasksBtn.addEventListener('click', () => void loadTasks());
  els.tabActions.addEventListener('click', () => selectTab('actions'));
  els.tabPlan.addEventListener('click', () => selectTab('plan'));
  els.tabTasks.addEventListener('click', () => selectTab('tasks'));
  els.tabDiff.addEventListener('click', () => selectTab('diff'));
  els.mobileNavSessions.addEventListener('click', () => selectMobileView('sessions'));
  els.mobileNavChat.addEventListener('click', () => selectMobileView('chat'));
  els.mobileNavInspector.addEventListener('click', () => selectMobileView('inspector'));

  els.trustFolderSession.addEventListener('click', () => void trustFolder('allow_session'));
  els.trustFolderAlways.addEventListener('click', () => void trustFolder('allow_always'));
  els.modeSelect.addEventListener('change', () => {
    const mode = els.modeSelect.value;
    if (mode === 'default' || mode === 'acceptEdits' || mode === 'plan') {
      void updatePermissionMode(mode);
    }
  });
  els.modelSelect.addEventListener('change', () => {
    if (els.modelSelect.value) void updateModelConfig({ modelId: els.modelSelect.value });
  });
  els.effortSelect.addEventListener('change', () => {
    if (els.effortSelect.value) void updateModelConfig({ reasoningEffort: els.effortSelect.value });
  });
  els.fastModeBtn.addEventListener('click', () => {
    if (state.fastModeSupported) void updateModelConfig({ fastMode: !state.fastMode });
  });
  els.compactBtn.addEventListener('click', () => void runCompact());
  els.attachBtn.addEventListener('click', () => els.imageFileInput.click());
  els.imageFileInput.addEventListener('change', () => {
    const file = els.imageFileInput.files && els.imageFileInput.files[0];
    els.imageFileInput.value = '';
    if (file) void uploadImageFile(file);
  });

  els.tokenApplyBtn.addEventListener('click', () => {
    const next = els.tokenInput.value.trim();
    if (!next) return;
    bearerToken = next;
    els.tokenInput.value = '';
    showAuthBanner(false);
    void bootstrap();
  });

  els.promptInput.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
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
