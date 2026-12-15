export const WEB_COMPANION_SCRIPT_RENDERERS = `  function formatCountdown(expiresAt) {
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
  }`;
