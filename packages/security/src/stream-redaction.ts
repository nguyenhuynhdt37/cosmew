interface RedactionStage {
  push(chunk: string): string;
  finish(): string;
}

const REDACTED = '[REDACTED]';
const key = 'sk-';
const whitespace = /\s/;
const wordCharacter = /\w/;
const MAX_PEM_HEADER_LABEL_CHARS = 64;
const MAX_PEM_HEADER_CHARS = '-----BEGIN '.length + MAX_PEM_HEADER_LABEL_CHARS + 'PRIVATE KEY-----'.length;
const MAX_PEM_BODY_CHARS = 16 * 1024;
const PRIVATE_KEY_HEADER_RE = /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----/g;
const PRIVATE_KEY_END_RE = /-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----/;
const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----)?/g;
const PEM_HEADER_PARTIAL_RE =
  /(?:-----BEGIN [A-Z0-9 ]{0,64}(?:P(?:R(?:I(?:V(?:A(?:T(?:E(?: (?:K(?:E(?:Y(?:-{1,4})?)?)?)?)?)?)?)?)?)?)?)?|-----B(?:E(?:G(?:I(?:N)?)?)?)?|-{1,5})$/;

const STRUCTURED_SECRET_RE = new RegExp(
  [
    '\\bghp_[A-Za-z0-9]{36,}',
    '\\bgithub_pat_[A-Za-z0-9_]{22,}',
    '\\bglpat-[A-Za-z0-9_-]{20,}',
    '\\bxox[abprs]-[A-Za-z0-9-]{10,}',
    '\\bnpm_[A-Za-z0-9]{30,}',
    '\\bpypi-AgEI[A-Za-z0-9_-]{20,}',
    '\\bAIza[0-9A-Za-z_-]{35,}',
    '\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b',
    '\\beyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b',
  ].join('|'),
  'g',
);

const STRUCTURED_PREFIX_LITERALS = [
  'ghp_',
  'github_pat_',
  'glpat-',
  'npm_',
  'pypi-AgEI',
  'AIza',
  'AKIA',
  'ASIA',
  'eyJ',
] as const;

const GREEDY_STRUCTURED_SWALLOWERS: readonly {match: RegExp; cont: RegExp}[] = [
  {match: /^ghp_[A-Za-z0-9]{36,}$/, cont: /[A-Za-z0-9]/},
  {match: /^github_pat_[A-Za-z0-9_]{22,}$/, cont: /[A-Za-z0-9_]/},
  {match: /^glpat-[A-Za-z0-9_-]{20,}$/, cont: /[A-Za-z0-9_-]/},
  {match: /^xox[abprs]-[A-Za-z0-9-]{10,}$/, cont: /[A-Za-z0-9-]/},
  {match: /^npm_[A-Za-z0-9]{30,}$/, cont: /[A-Za-z0-9]/},
  {match: /^pypi-AgEI[A-Za-z0-9_-]{20,}$/, cont: /[A-Za-z0-9_-]/},
  {match: /^AIza[0-9A-Za-z_-]{35,}$/, cont: /[0-9A-Za-z_-]/},
];

const JWT_VIABLE_TAIL_RE =
  /^eyJ(?:[A-Za-z0-9_-]*|[A-Za-z0-9_-]{10,}\.(?:e(?:y(?:J(?:[A-Za-z0-9_-]*|[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*))?)?)?)$/;
const TOKEN_CHAR_RE = /[A-Za-z0-9_.-]/;
const MAX_JWT_HOLD_CHARS = 16 * 1024;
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

/** Applies all built-in dynamic secret redaction rules in the exact same order as `streamRedaction()`. */
export function redactDynamicSecrets(value: string): string {
  return value
    .replace(/\b(Bearer\s+)([^\s"']+)/gi, (match, prefix: string, token: string) =>
      isBearerSecretToken(token) ? `${prefix}${REDACTED}` : match,
    )
    .replace(PRIVATE_KEY_BLOCK_RE, REDACTED)
    .replace(STRUCTURED_SECRET_RE, REDACTED)
    .replace(/\bsk-[\w-]+/g, REDACTED);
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

function pemHeaderTailReserve(text: string): number {
  const maxLen = Math.min(text.length, MAX_PEM_HEADER_CHARS - 1);
  if (maxLen === 0) return 0;
  const slice = text.slice(text.length - maxLen);
  const match = PEM_HEADER_PARTIAL_RE.exec(slice);
  return match ? match[0].length : 0;
}

function redactPrivateKeyBlocks(): RedactionStage {
  let phase: 'scan' | 'body' = 'scan';
  let pending = '';
  let body = '';
  return {
    push(chunk) {
      let text = phase === 'scan' ? pending + chunk : chunk;
      if (phase === 'scan') pending = '';
      const output: string[] = [];
      let pos = 0;
      while (pos < text.length) {
        if (phase === 'body') {
          body += text.slice(pos);
          pos = text.length;
          const endMatch = PRIVATE_KEY_END_RE.exec(body);
          if (endMatch && endMatch.index <= MAX_PEM_BODY_CHARS) {
            output.push(REDACTED);
            text = body.slice(endMatch.index + endMatch[0].length);
            body = '';
            phase = 'scan';
            pos = 0;
            continue;
          }
          if (body.length > MAX_PEM_BODY_CHARS + MAX_PEM_HEADER_CHARS) {
            output.push(REDACTED);
            text = body;
            body = '';
            phase = 'scan';
            pos = 0;
            continue;
          }
          break;
        }
        PRIVATE_KEY_HEADER_RE.lastIndex = pos;
        const headerMatch = PRIVATE_KEY_HEADER_RE.exec(text);
        if (!headerMatch) {
          const tail = text.slice(pos);
          const reserve = pemHeaderTailReserve(tail);
          output.push(tail.slice(0, tail.length - reserve));
          pending = tail.slice(tail.length - reserve);
          break;
        }
        output.push(text.slice(pos, headerMatch.index));
        pos = headerMatch.index + headerMatch[0].length;
        phase = 'body';
        body = '';
      }
      return output.join('');
    },
    finish() {
      if (phase === 'body') {
        const rest = body;
        body = '';
        phase = 'scan';
        pending = '';
        return REDACTED + rest.replace(PRIVATE_KEY_BLOCK_RE, REDACTED);
      }
      const result = pending;
      pending = '';
      return result;
    },
  };
}

function isPartialStructuredPrefix(text: string): boolean {
  for (const prefix of STRUCTURED_PREFIX_LITERALS) {
    if (text.length < prefix.length && prefix.startsWith(text)) return true;
  }
  return text === 'x' || text === 'xo' || text === 'xox' || /^xox[abprs]$/.test(text);
}

function isViableStructuredTail(text: string): boolean {
  if (!text) return false;
  if (isPartialStructuredPrefix(text)) return true;
  if (/^ghp_[A-Za-z0-9]*$/.test(text)) return true;
  if (/^github_pat_[A-Za-z0-9_]*$/.test(text)) return true;
  if (/^glpat-[A-Za-z0-9_-]*$/.test(text)) return true;
  if (/^xox[abprs]-[A-Za-z0-9-]*$/.test(text)) return true;
  if (/^npm_[A-Za-z0-9]*$/.test(text)) return true;
  if (/^pypi-AgEI[A-Za-z0-9_-]*$/.test(text)) return true;
  if (/^AIza[0-9A-Za-z_-]*$/.test(text)) return true;
  if (/^(?:AKIA|ASIA)[0-9A-Z]{0,16}$/.test(text)) return true;
  if (JWT_VIABLE_TAIL_RE.test(text)) return true;
  return false;
}

function findStructuredHoldIndex(tail: string): number {
  for (let i = 0; i < tail.length; i++) {
    if (i > 0 && tail[i - 1] !== '-' && tail[i - 1] !== '.') continue;
    if (isViableStructuredTail(tail.slice(i))) return i;
  }
  return tail.length;
}

function redactStructuredTokens(): RedactionStage {
  let pending = '';
  let previousWord = false;
  let swallow: RegExp | null = null;
  return {
    push(chunk) {
      if (!chunk) return '';
      const output: string[] = [];
      let index = 0;
      if (swallow) {
        while (index < chunk.length && swallow.test(chunk[index]!)) {
          previousWord = wordCharacter.test(chunk[index]!);
          index++;
        }
        if (index === chunk.length) return '';
        swallow = null;
      }
      if (!pending && previousWord) {
        const start = index;
        while (index < chunk.length && wordCharacter.test(chunk[index]!)) index++;
        if (index > start) {
          output.push(chunk.slice(start, index));
          previousWord = true;
        }
        if (index === chunk.length) return output.join('');
      }
      const text = pending + chunk.slice(index);
      pending = '';
      let lastDelim = -1;
      for (let i = text.length - 1; i >= 0; i--) {
        if (!TOKEN_CHAR_RE.test(text[i]!)) {
          lastDelim = i;
          break;
        }
      }
      let tail = text;
      if (lastDelim >= 0) {
        output.push(text.slice(0, lastDelim + 1).replace(STRUCTURED_SECRET_RE, REDACTED));
        tail = text.slice(lastDelim + 1);
      }
      const holdIndex = findStructuredHoldIndex(tail);
      if (holdIndex > 0) {
        output.push(tail.slice(0, holdIndex).replace(STRUCTURED_SECRET_RE, REDACTED));
      }
      const held = tail.slice(holdIndex);
      if (held) {
        const swallower = GREEDY_STRUCTURED_SWALLOWERS.find(rule => rule.match.test(held));
        if (swallower) {
          output.push(REDACTED);
          swallow = swallower.cont;
          previousWord = wordCharacter.test(held[held.length - 1]!);
        } else if (held.length > MAX_JWT_HOLD_CHARS) {
          output.push(held.replace(STRUCTURED_SECRET_RE, REDACTED));
          previousWord = wordCharacter.test(held[held.length - 1]!);
        } else {
          pending = held;
          previousWord = false;
        }
      } else {
        previousWord = text.length > 0 ? wordCharacter.test(text[text.length - 1]!) : previousWord;
      }
      return output.join('');
    },
    finish() {
      const result = pending ? pending.replace(STRUCTURED_SECRET_RE, REDACTED) : '';
      pending = '';
      previousWord = false;
      swallow = null;
      return result;
    },
  };
}

export function streamRedaction(secrets: ReadonlySet<string>, preserveLineBreaks = false): RedactionStage {
  const dynamic = [redactBearer(), redactPrivateKeyBlocks(), redactStructuredTokens(), redactKey()];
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
