export const WEB_COMPANION_SCRIPT_ATTACHMENTS_DIFF = `  async function uploadImageFile(file) {
    if (!file) return;
    if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
      appendMessage('error', 'Unsupported image format. Use PNG, JPEG, GIF, or WebP.', 'error');
      return;
    }
    if (file.size > MAX_UPLOAD_IMAGE_BYTES) {
      appendMessage('error', 'Image exceeds 2 MiB size limit.', 'error');
      return;
    }
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : '');
      };
      reader.onerror = () => reject(new Error('Failed to read image file'));
      reader.readAsDataURL(file);
    });
    const res = await apiFetch('/api/attachments', {
      method: 'POST',
      body: JSON.stringify({ mediaType: file.type, data: base64 }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      appendMessage('error', data.error || 'Image attachment failed', 'error');
      return;
    }
    if (Array.isArray(data.attachments)) {
      state.attachments = data.attachments;
      renderAttachments();
    }
  }

  async function removeAttachment(id) {
    const res = await apiFetch('/api/attachments/' + encodeURIComponent(id), { method: 'DELETE' });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      state.attachments = Array.isArray(data.attachments) ? data.attachments : state.attachments.filter(a => a.id !== id);
      renderAttachments();
    }
  }

  async function loadDiff() {
    const base = els.diffBaseSelect.value || 'uncommitted';
    els.diffSummary.textContent = 'Refreshing...';
    try {
      const res = await apiFetch('/api/diff?base=' + encodeURIComponent(base));
      if (!res.ok) {
        els.diffSummary.textContent = 'Error ' + res.status;
        return;
      }
      const report = await res.json();
      clearNode(els.diffContent);
      if (report.state !== 'ready') {
        els.diffSummary.textContent = report.state || 'unavailable';
        els.diffContent.appendChild(el('div', 'muted-note', report.message || 'Diff unavailable.'));
        return;
      }
      const files = Array.isArray(report.files) ? report.files : [];
      els.diffSummary.textContent =
        files.length + ' file(s) · +' + (report.totalAdditions || 0) + ' / -' + (report.totalDeletions || 0) +
        (report.truncated ? ' (truncated)' : '');
      if (!files.length) {
        els.diffContent.appendChild(el('div', 'muted-note', 'Working tree is clean.'));
        return;
      }
      for (const file of files) {
        const box = el('div', 'diff-file');
        const head = el('div', 'diff-file-header');
        head.appendChild(el('span', '', file.path));
        head.appendChild(el('span', '', file.binary ? 'binary' : '+' + (file.additions || 0) + ' -' + (file.deletions || 0)));
        box.appendChild(head);
        const linesWrap = el('div', 'diff-lines');
        if (file.binary) {
          linesWrap.appendChild(el('div', 'muted-note diff-binary', 'Binary file changed'));
        } else {
          const lines = Array.isArray(file.lines) ? file.lines : [];
          for (const line of lines) {
            const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '';
            linesWrap.appendChild(el('div', 'diff-line ' + (line.type || 'context'), prefix + (line.content || '')));
          }
        }
        box.appendChild(linesWrap);
        els.diffContent.appendChild(box);
      }
    } catch {
      els.diffSummary.textContent = 'Failed';
    }
  }`;
