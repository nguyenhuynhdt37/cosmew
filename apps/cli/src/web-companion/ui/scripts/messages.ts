export const WEB_COMPANION_SCRIPT_MESSAGES = `  function appendMessage(role, text, extraClass, useMarkdown) {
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
