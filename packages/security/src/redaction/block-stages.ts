import {
  GREEDY_STRUCTURED_SWALLOWERS,
  JWT_VIABLE_TAIL_RE,
  MAX_JWT_HOLD_CHARS,
  MAX_PEM_BODY_CHARS,
  MAX_PEM_HEADER_CHARS,
  PEM_HEADER_PARTIAL_RE,
  PRIVATE_KEY_BLOCK_RE,
  PRIVATE_KEY_END_RE,
  PRIVATE_KEY_HEADER_RE,
  REDACTED,
  STRUCTURED_PREFIX_LITERALS,
  STRUCTURED_SECRET_RE,
  TOKEN_CHAR_RE,
  WORD_CHAR_RE,
  type RedactionStage,
} from './patterns';
import {redactBearer, redactKey, redactLiteral} from './token-stages';

function pemHeaderTailReserve(text: string): number {
  const maxLen = Math.min(text.length, MAX_PEM_HEADER_CHARS - 1);
  if (maxLen === 0) return 0;
  const slice = text.slice(text.length - maxLen);
  const match = PEM_HEADER_PARTIAL_RE.exec(slice);
  return match ? match[0].length : 0;
}

export function redactPrivateKeyBlocks(): RedactionStage {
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

export function redactStructuredTokens(): RedactionStage {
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
          previousWord = WORD_CHAR_RE.test(chunk[index]!);
          index++;
        }
        if (index === chunk.length) return '';
        swallow = null;
      }
      if (!pending && previousWord) {
        const start = index;
        while (index < chunk.length && WORD_CHAR_RE.test(chunk[index]!)) index++;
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
          previousWord = WORD_CHAR_RE.test(held[held.length - 1]!);
        } else if (held.length > MAX_JWT_HOLD_CHARS) {
          output.push(held.replace(STRUCTURED_SECRET_RE, REDACTED));
          previousWord = WORD_CHAR_RE.test(held[held.length - 1]!);
        } else {
          pending = held;
          previousWord = false;
        }
      } else {
        previousWord = text.length > 0 ? WORD_CHAR_RE.test(text[text.length - 1]!) : previousWord;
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
