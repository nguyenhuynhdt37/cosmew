export const WEB_COMPANION_SCRIPT_SSE = `  function matchesActiveSession(payload) {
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
  }`;
