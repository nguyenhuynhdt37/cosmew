export const WEB_COMPANION_CONTROL_STYLES = `  aside.inspector {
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
  .voice-recording {
    border-color: rgba(255, 96, 112, 0.75);
    background: var(--danger-dim);
    color: var(--danger);
    font-weight: 600;
  }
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
  }`;
