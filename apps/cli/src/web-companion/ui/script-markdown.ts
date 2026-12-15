export const WEB_COMPANION_SCRIPT_MARKDOWN = `  // ---- Pure DOM Markdown Renderer (zero HTML injection) ----
  function appendInlineMarkdown(parent, text) {
    const tokenRe = /(\`[^\`]+\`|\\*\\*[^*]+\\*\\*|__[^_]+__|\\*[^*\\n]+\\*|_[^_\\n]+_)/g;
    let last = 0;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > last) {
        parent.appendChild(document.createTextNode(text.slice(last, match.index)));
      }
      const token = match[0];
      if (token.startsWith('\`') && token.endsWith('\`') && token.length >= 2) {
        parent.appendChild(el('code', 'md-inline-code', token.slice(1, -1)));
      } else if ((token.startsWith('**') && token.endsWith('**')) || (token.startsWith('__') && token.endsWith('__'))) {
        const strong = document.createElement('strong');
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else if ((token.startsWith('*') && token.endsWith('*')) || (token.startsWith('_') && token.endsWith('_'))) {
        const em = document.createElement('em');
        em.textContent = token.slice(1, -1);
        parent.appendChild(em);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
      last = tokenRe.lastIndex;
    }
    if (last < text.length) {
      parent.appendChild(document.createTextNode(text.slice(last)));
    }
  }

  function renderMarkdown(container, raw) {
    clearNode(container);
    const source = String(raw || '').replace(/\\r\\n/g, '\\n');
    if (!source) return;
    const lines = source.split('\\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fenceMatch = /^\`\`\`([A-Za-z0-9_+.-]*)\\s*$/.exec(line);
      if (fenceMatch) {
        const lang = fenceMatch[1] || 'code';
        const codeLines = [];
        i++;
        while (i < lines.length && !/^\`\`\`\\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const codeText = codeLines.join('\\n');
        const block = el('div', 'md-code-block');
        const head = el('div', 'md-code-head');
        head.appendChild(el('span', '', lang));
        const copyBtn = el('button', 'ghost', 'Copy');
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => {
          const markCopied = () => {
            copyBtn.textContent = 'Copied';
            setTimeout(() => {
              copyBtn.textContent = 'Copy';
            }, 1200);
          };
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(codeText).then(markCopied, () => {});
          }
        });
        head.appendChild(copyBtn);
        block.appendChild(head);
        const pre = document.createElement('pre');
        const codeEl = document.createElement('code');
        codeEl.textContent = codeText;
        pre.appendChild(codeEl);
        block.appendChild(pre);
        container.appendChild(block);
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      // Headings
      const headingMatch = /^(#{1,6})\\s+(.+)$/.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const h = document.createElement('h' + level);
        appendInlineMarkdown(h, headingMatch[2]);
        container.appendChild(h);
        i++;
        continue;
      }

      // Blockquote
      if (/^>\\s?/.test(line)) {
        const bq = document.createElement('blockquote');
        let first = true;
        while (i < lines.length && /^>\\s?/.test(lines[i])) {
          if (!first) bq.appendChild(document.createElement('br'));
          first = false;
          appendInlineMarkdown(bq, lines[i].replace(/^>\\s?/, ''));
          i++;
        }
        container.appendChild(bq);
        continue;
      }

      // Unordered list
      if (/^\\s*[-*+]\\s+/.test(line)) {
        const ul = document.createElement('ul');
        while (i < lines.length && /^\\s*[-*+]\\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^\\s*[-*+]\\s+/, ''));
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }

      // Ordered list
      if (/^\\s*\\d+\\.\\s+/.test(line)) {
        const ol = document.createElement('ol');
        while (i < lines.length && /^\\s*\\d+\\.\\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^\\s*\\d+\\.\\s+/, ''));
          ol.appendChild(li);
          i++;
        }
        container.appendChild(ol);
        continue;
      }

      // Paragraph
      const p = document.createElement('p');
      let firstLine = true;
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^\`\`\`/.test(lines[i]) &&
        !/^(#{1,6})\\s+/.test(lines[i]) &&
        !/^>\\s?/.test(lines[i]) &&
        !/^\\s*[-*+]\\s+/.test(lines[i]) &&
        !/^\\s*\\d+\\.\\s+/.test(lines[i])
      ) {
        if (!firstLine) p.appendChild(document.createElement('br'));
        firstLine = false;
        appendInlineMarkdown(p, lines[i]);
        i++;
      }
      container.appendChild(p);
    }
  }`;
