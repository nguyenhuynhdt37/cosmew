export const WEB_COMPANION_SCRIPT_MESSAGES = `  async function apiFetch(path, options) {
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
  }`;
