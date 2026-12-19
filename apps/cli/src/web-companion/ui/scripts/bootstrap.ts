export const WEB_COMPANION_SCRIPT_BOOTSTRAP = `  async function sendPrompt() {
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
  if (els.voiceBtn) els.voiceBtn.addEventListener('click', () => void toggleWebVoice());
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

  window.addEventListener('keydown', e => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'm' || e.key === 'M' || e.code === 'KeyM')) {
      e.preventDefault();
      void toggleWebVoice();
      return;
    }
    if (e.key === 'Escape' && webVoiceSession) {
      e.preventDefault();
      void cancelWebVoice();
    }
  });

  els.promptInput.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (webVoiceSession) void toggleWebVoice();
      else void sendPrompt();
    }
  });

  void bootstrap();
})();`;
