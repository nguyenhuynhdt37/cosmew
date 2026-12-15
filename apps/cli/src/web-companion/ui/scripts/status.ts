export const WEB_COMPANION_SCRIPT_STATUS = `  async function apiFetch(path, options) {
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
  }`;
