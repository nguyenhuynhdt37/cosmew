interface RedactionStage {
  push(chunk: string): string;
  finish(): string;
}

const REDACTED = '[REDACTED]';
const key = 'sk-';
const whitespace = /\s/;
const wordCharacter = /\w/;
const BEARER_STOPWORD_MAX_LEN = 6;
const BEARER_ENGLISH_STOPWORDS = new Set([
  'about',
  'and',
  'any',
  'are',
  'around',
  'but',
  'can',
  'could',
  'for',
  'from',
  'had',
  'has',
  'have',
  'her',
  'his',
  'into',
  'its',
  'may',
  'might',
  'must',
  'not',
  'off',
  'onto',
  'our',
  'out',
  'over',
  'per',
  'shall',
  'should',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'too',
  'under',
  'upon',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'whom',
  'whose',
  'will',
  'with',
  'would',
  'your',
]);

/** True when a token after `Bearer ` looks like a credential rather than ordinary English prose. */
export function isBearerSecretToken(token: string): boolean {
  if (!token) return false;
  if (token.length < 3 && /^[a-z]+$/i.test(token)) return false;
  return !BEARER_ENGLISH_STOPWORDS.has(token.toLowerCase());
}

function redactLiteral(secret: string, preserveLineBreaks: boolean): RedactionStage {
  // Failure links keep a partial literal match linear, even with repeated prefixes.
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
      // After all complete substitutions, only a viable prefix at the end could grow into a secret.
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

function redactBearer(): RedactionStage {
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
          while (start < text.length && !whitespace.test(text[start]!) && text[start] !== '"' && text[start] !== "'") {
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
          while (start < text.length && whitespace.test(text[start]!)) start++;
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
            ? wordCharacter.test(text[text.length - prefix.length - 1] ?? '')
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

function redactKey(): RedactionStage {
  const candidate = /\bsk-[\w-]*|\bs(?:k)?(?![\s\S])/g;
  const delimiter = /[^\w-]/g;
  let previousWord = false;
  let prefix = '';
  let inValue = false;
  return {
    push(chunk) {
      // Supply the previous word boundary to the regex without emitting the sentinel.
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
        if (match[0].length <= key.length && start === text.length) {
          prefix = match[0];
          break;
        }
        output.push(match[0].length > key.length ? REDACTED : match[0]);
        inValue = match[0].length > key.length && start === text.length;
      }
      output.push(text.slice(start));
      previousWord = wordCharacter.test(text[text.length - prefix.length - 1] ?? '');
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

export function streamRedaction(secrets: ReadonlySet<string>, preserveLineBreaks = false): RedactionStage {
  const dynamic = [redactBearer(), redactKey()];
  let knownSecrets = 0;
  let literals: RedactionStage[] = [];
  const run = (stages: readonly RedactionStage[], chunk: string) =>
    stages.reduce((text, stage) => stage.push(text), chunk);
  const push = (chunk: string) => {
    if (secrets.size !== knownSecrets) {
      // A downstream stage holds text older than its upstream stage's pending prefix.
      const pending = literals
        .map(stage => stage.finish())
        .reverse()
        .join('');
      literals = [...secrets]
        .sort((a, b) => b.length - a.length)
        .map(secret => redactLiteral(secret, preserveLineBreaks));
      knownSecrets = secrets.size;
      chunk = pending + chunk;
    }
    // Follow the same literal, Bearer and key substitution order as Redactor.text().
    return run(dynamic, run(literals, chunk));
  };
  return {
    push,
    finish() {
      const emitted = push('');
      const literalTail = literals.reduce((tail, stage) => stage.push(tail) + stage.finish(), '');
      return emitted + dynamic.reduce((tail, stage) => stage.push(tail) + stage.finish(), literalTail);
    },
  };
}
