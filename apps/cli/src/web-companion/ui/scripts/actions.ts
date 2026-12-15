export const WEB_COMPANION_SCRIPT_ACTIONS = `  async function resolvePermission(approvalId, decision, buttons) {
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
  }`;
