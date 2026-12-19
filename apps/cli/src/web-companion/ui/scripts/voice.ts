import {WEB_COMPANION_SCRIPT_VOICE_VAD} from './voice-vad';

export const WEB_COMPANION_SCRIPT_VOICE = `${WEB_COMPANION_SCRIPT_VOICE_VAD}
  let webVoiceSession = null;

  function insertTextAtPromptCursor(spoken) {
    const clean = String(spoken || '').replace(/\\s+/g, ' ').trim();
    if (!clean) return;
    const input = els.promptInput;
    const val = input.value || '';
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : val.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
    const before = val.slice(0, start);
    const after = val.slice(end);
    const lead = before.length > 0 && !/[\\s([{"'\`]$/.test(before) ? ' ' : '';
    const trail = after.length > 0 && !/^[\\s)\\]}.,;:!?"'\`]/.test(after) ? ' ' : '';
    const piece = lead + clean + trail;
    input.value = before + piece + after;
    const nextPos = before.length + piece.length;
    input.focus();
    try {
      input.setSelectionRange(nextPos, nextPos);
    } catch {}
  }

  function formatVoiceSec(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }

  function updateVoiceButtonUi() {
    if (!els.voiceBtn) return;
    if (state.voiceTranscribing) {
      els.voiceBtn.textContent = 'Finalizing...';
      els.voiceBtn.classList.add('voice-recording');
      els.voiceBtn.disabled = true;
      return;
    }
    if (webVoiceSession) {
      const elapsed = formatVoiceSec(Date.now() - webVoiceSession.startedAt);
      const liveMark = webVoiceSession.inFlight > 0 ? ' ⟳' : '';
      els.voiceBtn.textContent = '● Live ' + elapsed + liveMark;
      els.voiceBtn.classList.add('voice-recording');
      els.voiceBtn.disabled = !state.authenticated;
      return;
    }
    els.voiceBtn.textContent = 'Mic';
    els.voiceBtn.classList.remove('voice-recording');
    els.voiceBtn.disabled = !state.authenticated;
  }

  function createWebLiveQueue(session) {
    const pending = [];
    const completed = new Map();
    const controllers = new Set();
    const waiters = [];
    let nextSeq = 0;
    let nextCommit = 0;
    let committed = '';
    let cancelled = false;

    const notify = () => {
      session.inFlight = controllers.size + pending.length;
      updateVoiceButtonUi();
    };
    const checkWaiters = () => {
      if (pending.length === 0 && controllers.size === 0) {
        while (waiters.length) waiters.shift()();
      }
    };
    const flush = () => {
      while (!cancelled && completed.has(nextCommit)) {
        const raw = completed.get(nextCommit) || '';
        completed.delete(nextCommit);
        nextCommit++;
        const piece = dedupeWebOverlap(committed.slice(-180), raw);
        if (!piece) continue;
        committed = committed ? committed + ' ' + piece : piece;
        insertTextAtPromptCursor(piece);
      }
    };
    const pump = () => {
      while (!cancelled && controllers.size < 2 && pending.length > 0) {
        const job = pending.shift();
        const ctrl = new AbortController();
        controllers.add(ctrl);
        notify();
        apiFetch('/api/voice/transcribe', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({ audioBase64: job.audioBase64 }),
        })
          .then(async res => {
            const payload = await res.json().catch(() => ({}));
            if (cancelled || ctrl.signal.aborted) return;
            if (!res.ok) {
              completed.set(job.seq, '');
              flush();
              appendMessage('error', payload.error || ('Voice transcription failed (' + res.status + ')'), 'error', false);
              return;
            }
            completed.set(job.seq, payload.text || '');
            flush();
          })
          .catch(err => {
            if (cancelled || ctrl.signal.aborted) return;
            completed.set(job.seq, '');
            flush();
            appendMessage('error', String(err && err.message ? err.message : err), 'error', false);
          })
          .finally(() => {
            controllers.delete(ctrl);
            notify();
            pump();
            checkWaiters();
          });
      }
      checkWaiters();
    };

    return {
      enqueue(audioBase64) {
        if (cancelled || !audioBase64) return;
        pending.push({ seq: nextSeq++, audioBase64 });
        notify();
        pump();
      },
      drain() {
        if (cancelled || (pending.length === 0 && controllers.size === 0)) return Promise.resolve();
        return new Promise(r => waiters.push(r));
      },
      cancelAll() {
        cancelled = true;
        pending.length = 0;
        completed.clear();
        for (const c of controllers) { try { c.abort(); } catch {} }
        controllers.clear();
        notify();
        checkWaiters();
      },
      hasWork() { return pending.length > 0 || controllers.size > 0; },
    };
  }

  async function teardownWebVoiceSession() {
    const cur = webVoiceSession;
    webVoiceSession = null;
    if (!cur) return null;
    if (cur.clockTimer) clearInterval(cur.clockTimer);
    try { cur.processor.disconnect(); } catch {}
    try { cur.source.disconnect(); } catch {}
    try { cur.stream.getTracks().forEach(t => t.stop()); } catch {}
    try { await cur.ctx.close(); } catch {}
    return cur;
  }

  async function cancelWebVoice() {
    if (!webVoiceSession) return false;
    const cur = await teardownWebVoiceSession();
    if (cur && cur.queue) cur.queue.cancelAll();
    state.voiceTranscribing = false;
    updateVoiceButtonUi();
    return true;
  }

  async function toggleWebVoice() {
    if (!state.authenticated || state.voiceTranscribing) return;
    if (webVoiceSession) {
      const cur = await teardownWebVoiceSession();
      if (!cur) { updateVoiceButtonUi(); return; }
      if (Date.now() - cur.startedAt >= 180) cur.vad.flushFinal();
      if (cur.queue.hasWork()) {
        state.voiceTranscribing = true;
        updateVoiceButtonUi();
        try { await cur.queue.drain(); } finally {
          state.voiceTranscribing = false;
          updateVoiceButtonUi();
        }
      } else {
        updateVoiceButtonUi();
      }
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      appendMessage('error', 'Browser microphone API is unavailable (requires localhost or HTTPS).', 'error', false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const session = { stream, ctx, source, processor, startedAt: Date.now(), inFlight: 0, clockTimer: null, queue: null, vad: null };
      session.queue = createWebLiveQueue(session);
      session.vad = createWebVad(ctx.sampleRate || 48000, b64 => session.queue.enqueue(b64));
      processor.onaudioprocess = ev => {
        if (webVoiceSession !== session) return;
        session.vad.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(ctx.destination);
      session.clockTimer = setInterval(() => { if (webVoiceSession === session) updateVoiceButtonUi(); }, 500);
      webVoiceSession = session;
      updateVoiceButtonUi();
    } catch (err) {
      appendMessage('error', 'Microphone permission denied or unavailable: ' + String(err && err.message ? err.message : err), 'error', false);
    }
  }
`;
