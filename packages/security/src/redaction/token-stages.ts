import {
  BEARER_STOPWORD_MAX_LEN,
  KEY_PREFIX,
  REDACTED,
  WHITESPACE_RE,
  WORD_CHAR_RE,
  isBearerSecretToken,
  type RedactionStage,
} from './patterns';

export function redactLiteral(secret: string, preserveLineBreaks: boolean): RedactionStage {
  // Liên kết thất bại (failure link) giữ khớp literal từng phần ở độ phức tạp tuyến tính, kể cả khi lặp tiền tố.
  const fallback = [0];
  for (let index = 1, prefixLength = 0; index < secret.length; index++) {
    while (prefixLength && secret[index] !== secret[prefixLength]) prefixLength = fallback[prefixLength - 1]!;
    if (secret[index] === secret[prefixLength]) prefixLength++;
    fallback.push(prefixLength);
  }
  let pending = '';
  const replacement = preserveLineBreaks ? REDACTED + (secret.match(/\r?\n/g) ?? []).join('') : REDACTED;
  return {
    push(chunk) {
      const value = pending + chunk;
      let start = 0;
      const output: string[] = [];
      for (let match = value.indexOf(secret); match >= 0; match = value.indexOf(secret, start)) {
        output.push(value.slice(start, match), replacement);
        start = match + secret.length;
      }
      // Sau mọi phép thay thế hoàn chỉnh, chỉ còn tiền tố hợp lệ ở cuối mới có thể nối dài thành bí mật.
      let reserve = 0;
      for (let index = Math.max(start, value.length - secret.length + 1); index < value.length; index++) {
        while (reserve && value[index] !== secret[reserve]) reserve = fallback[reserve - 1]!;
        if (value[index] === secret[reserve]) reserve++;
      }
      const end = value.length - reserve;
      pending = value.slice(end);
      output.push(value.slice(start, end));
      return output.join('');
    },
    finish() {
      const result = pending;
      pending = '';
      return result;
    },
  };
}

export function redactBearer(): RedactionStage {
  const label = /\bbearer|\bb(?:e(?:a(?:r(?:e)?)?)?)?(?![\s\S])/gi;
  const delimiter = /[\s"']/g;
  let phase: 'scan' | 'label' | 'space' | 'candidate' | 'value' = 'scan';
  let previousWord = false;
  let prefix = '';
  let tokenBuffer = '';
  return {
    push(chunk) {
      const sentinel = phase === 'scan' || phase === 'label' ? (previousWord ? 'x' : ' ') : ' ';
      const text = sentinel + prefix + chunk;
      prefix = '';
      const output: string[] = [];
      let start = 1;
      while (start < text.length) {
        if (phase === 'value') {
          delimiter.lastIndex = start;
          const end = delimiter.exec(text);
          if (!end) {
            start = text.length;
            break;
          }
          phase = 'scan';
          start = end.index;
        } else if (phase === 'candidate') {
          while (
            start < text.length &&
            !WHITESPACE_RE.test(text[start]!) &&
            text[start] !== '"' &&
            text[start] !== "'"
          ) {
            tokenBuffer += text[start]!;
            start++;
            if (tokenBuffer.length > BEARER_STOPWORD_MAX_LEN) {
              output.push(REDACTED);
              tokenBuffer = '';
              phase = 'value';
              break;
            }
          }
          if (phase === 'value') continue;
          if (start === text.length) break;
          output.push(isBearerSecretToken(tokenBuffer) ? REDACTED : tokenBuffer);
          tokenBuffer = '';
          phase = 'scan';
        } else if (phase !== 'scan') {
          const afterLabel = start;
          while (start < text.length && WHITESPACE_RE.test(text[start]!)) start++;
          if (start > afterLabel) {
            output.push(text.slice(afterLabel, start));
            phase = 'space';
          }
          if (start === text.length) break;
          const char = text[start]!;
          if (phase === 'space' && char !== '"' && char !== "'") {
            phase = 'candidate';
            tokenBuffer = '';
            continue;
          }
          phase = 'scan';
        }
        label.lastIndex = start;
        const match = label.exec(text);
        if (!match) {
          output.push(text.slice(start));
          break;
        }
        output.push(text.slice(start, match.index));
        if (match[0].length < 'bearer'.length) {
          prefix = match[0];
          break;
        }
        output.push(match[0]);
        phase = 'label';
        start = label.lastIndex;
      }
      previousWord =
        phase === 'label'
          ? true
          : phase === 'scan'
            ? WORD_CHAR_RE.test(text[text.length - prefix.length - 1] ?? '')
            : false;
      return output.join('');
    },
    finish() {
      let result = prefix;
      if (phase === 'candidate' && tokenBuffer) {
        result += isBearerSecretToken(tokenBuffer) ? REDACTED : tokenBuffer;
      }
      prefix = '';
      tokenBuffer = '';
      previousWord = false;
      phase = 'scan';
      return result;
    },
  };
}

export function redactKey(): RedactionStage {
  const candidate = /\bsk-[\w-]*|\bs(?:k)?(?![\s\S])/g;
  const delimiter = /[^\w-]/g;
  let previousWord = false;
  let prefix = '';
  let inValue = false;
  return {
    push(chunk) {
      // Cung cấp ranh giới từ trước đó cho regex mà không xuất ký tự canh.
      const text = (previousWord ? 'x' : ' ') + prefix + chunk;
      prefix = '';
      const output: string[] = [];
      let start = 1;
      if (inValue) {
        delimiter.lastIndex = start;
        const end = delimiter.exec(text);
        if (!end) return '';
        start = end.index;
        inValue = false;
      }
      candidate.lastIndex = start;
      for (let match = candidate.exec(text); match; match = candidate.exec(text)) {
        output.push(text.slice(start, match.index));
        start = candidate.lastIndex;
        if (match[0].length <= KEY_PREFIX.length && start === text.length) {
          prefix = match[0];
          break;
        }
        output.push(match[0].length > KEY_PREFIX.length ? REDACTED : match[0]);
        inValue = match[0].length > KEY_PREFIX.length && start === text.length;
      }
      output.push(text.slice(start));
      previousWord = WORD_CHAR_RE.test(text[text.length - prefix.length - 1] ?? '');
      return output.join('');
    },
    finish() {
      const result = prefix;
      prefix = '';
      previousWord = false;
      inValue = false;
      return result;
    },
  };
}
