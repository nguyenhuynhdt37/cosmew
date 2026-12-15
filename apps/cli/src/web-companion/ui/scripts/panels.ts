export const WEB_COMPANION_SCRIPT_PANELS = `  function renderPlanPanel() {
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
