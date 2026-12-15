export const WEB_COMPANION_MESSAGE_STYLES = `  .notice-banner {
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
  }`;
