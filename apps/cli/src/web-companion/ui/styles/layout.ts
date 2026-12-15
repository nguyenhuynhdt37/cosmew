export const WEB_COMPANION_LAYOUT_STYLES = `  .mobile-nav {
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
  }`;
