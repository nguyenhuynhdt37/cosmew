const MAX_PATTERN_LENGTH = 256;

interface RegexAtomClass {
  kind: 'any' | 'char' | 'class' | 'group';
  source: string;
  char?: string;
}

interface RegexQuantifier {
  min: number;
  max: number;
  end: number;
}

interface BranchState {
  repeats: {atom: RegexAtomClass; separatedBy: RegexAtomClass[]}[];
}

interface GroupFrame {
  hasAnyQuantifier: boolean;
  hasAlternation: boolean;
  branch: BranchState;
}

const SAMPLE_CHARS = [
  'a',
  'z',
  'A',
  'Z',
  '0',
  '9',
  '_',
  '-',
  '.',
  '/',
  ' ',
  '\t',
  '\n',
  '@',
  ':',
  '!',
  '?',
  '#',
  '$',
  '+',
  '=',
  ',',
  ';',
  'é',
  '中',
];

function parseRegexQuantifier(pattern: string, start: number): RegexQuantifier | 'none' | 'invalid' {
  const ch = pattern[start];
  if (ch === undefined) return 'none';
  let min: number;
  let max: number;
  let end = start + 1;
  if (ch === '?') {
    min = 0;
    max = 1;
  } else if (ch === '*') {
    min = 0;
    max = Infinity;
  } else if (ch === '+') {
    min = 1;
    max = Infinity;
  } else if (ch === '{') {
    const close = pattern.indexOf('}', start + 1);
    if (close === -1) return 'invalid';
    const body = pattern.slice(start + 1, close);
    const match = /^(\d{1,4})(?:,(\d{1,4})?)?$/.exec(body);
    if (!match) return 'invalid';
    min = Number(match[1]);
    if (body.includes(',')) {
      max = match[2] !== undefined ? Number(match[2]) : Infinity;
    } else {
      max = min;
    }
    if (min > 1000 || (Number.isFinite(max) && (max > 1000 || max < min))) return 'invalid';
    end = close + 1;
  } else {
    return 'none';
  }
  if (pattern[end] === '?') end++;
  const trailing = pattern[end];
  if (trailing === '*' || trailing === '+' || trailing === '?' || trailing === '{') return 'invalid';
  return {min, max, end};
}

function atomMatchesChar(atom: RegexAtomClass, ch: string): boolean {
  if (atom.kind === 'any') return ch !== '\n' && ch !== '\r';
  if (atom.kind === 'char') return atom.char === ch;
  if (atom.kind === 'group') return true;
  try {
    return new RegExp(`^(?:${atom.source})$`, 'u').test(ch);
  } catch {
    return true;
  }
}

function atomsMayOverlap(a: RegexAtomClass, b: RegexAtomClass): boolean {
  if (a.kind === 'any' || b.kind === 'any' || a.kind === 'group' || b.kind === 'group') return true;
  if (a.kind === 'char' && b.kind === 'char') return a.char === b.char;
  if (a.kind === 'char') return atomMatchesChar(b, a.char!);
  if (b.kind === 'char') return atomMatchesChar(a, b.char!);
  if (a.source === b.source) return true;
  try {
    const reA = new RegExp(`^(?:${a.source})$`, 'u');
    const reB = new RegExp(`^(?:${b.source})$`, 'u');
    return SAMPLE_CHARS.some(ch => reA.test(ch) && reB.test(ch));
  } catch {
    return true;
  }
}

function atomMatchesAllSeparators(atom: RegexAtomClass, separators: readonly RegexAtomClass[]): boolean {
  if (separators.length === 0) return true;
  return separators.every(sep => atomsMayOverlap(atom, sep));
}

function recordAtom(branch: BranchState, atom: RegexAtomClass, quant: RegexQuantifier | 'none'): boolean {
  const min = quant === 'none' ? 1 : quant.min;
  const max = quant === 'none' ? 1 : quant.max;
  const isBacktrackingRepeat = max >= 2 && max > min;
  if (isBacktrackingRepeat) {
    for (const prev of branch.repeats) {
      if (prev.separatedBy.length === 0) {
        if (atomsMayOverlap(prev.atom, atom)) return false;
      } else if (
        (prev.atom.kind === 'any' || atom.kind === 'any' || prev.separatedBy.length <= 2) &&
        atomsMayOverlap(prev.atom, atom) &&
        atomMatchesAllSeparators(prev.atom, prev.separatedBy)
      ) {
        return false;
      }
    }
    branch.repeats.push({atom, separatedBy: []});
    return true;
  }
  if (min >= 1) {
    for (const prev of branch.repeats) {
      prev.separatedBy.push(atom);
    }
  }
  return true;
}

const ESCAPED_CONTROL_CHARS: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
  f: '\f',
  v: '\v',
};

function openRegexGroup(pattern: string, i: number, stack: GroupFrame[]): number | null {
  if (pattern[i + 1] !== '?') {
    stack.push({hasAnyQuantifier: false, hasAlternation: false, branch: {repeats: []}});
    return i + 1;
  }
  const p2 = pattern[i + 2];
  if (p2 === '=' || p2 === '!') return null;
  if (p2 === '<' && (pattern[i + 3] === '=' || pattern[i + 3] === '!')) return null;
  if (p2 === ':') {
    stack.push({hasAnyQuantifier: false, hasAlternation: false, branch: {repeats: []}});
    return i + 3;
  }
  if (p2 === '<') {
    const close = pattern.indexOf('>', i + 3);
    if (close === -1) return null;
    stack.push({hasAnyQuantifier: false, hasAlternation: false, branch: {repeats: []}});
    return close + 1;
  }
  return null;
}

function closeRegexGroup(pattern: string, i: number, stack: GroupFrame[]): number | null {
  if (stack.length <= 1) return null;
  const frame = stack.pop()!;
  const parent = stack[stack.length - 1]!;
  const quant = parseRegexQuantifier(pattern, i + 1);
  if (quant === 'invalid') return null;

  const hasQuantifier = quant !== 'none';
  const isRepeating = hasQuantifier && quant.max >= 2;
  // Nhóm tùy chọn như `(https?:\/\/)?` có độ phức tạp tuyến tính trừ khi lồng trong nhóm lặp bên ngoài.
  if (isRepeating && (frame.hasAnyQuantifier || frame.hasAlternation)) return null;
  if (hasQuantifier || frame.hasAnyQuantifier) parent.hasAnyQuantifier = true;
  if (frame.hasAlternation) parent.hasAlternation = true;

  if (hasQuantifier) {
    return recordAtom(parent.branch, {kind: 'group', source: ''}, quant) ? quant.end : null;
  }
  if (!frame.hasAlternation && frame.branch.repeats.length > 0) {
    for (const repeat of frame.branch.repeats) {
      if (!recordAtom(parent.branch, repeat.atom, {min: 0, max: Infinity, end: i + 1})) return null;
      const pushed = parent.branch.repeats[parent.branch.repeats.length - 1];
      if (pushed) pushed.separatedBy.push(...repeat.separatedBy);
    }
  } else if (!frame.hasAlternation) {
    if (!recordAtom(parent.branch, {kind: 'group', source: ''}, 'none')) return null;
  }
  return i + 1;
}

function parseEscapeAtom(
  pattern: string,
  i: number,
): {kind: 'boundary'; nextIdx: number} | {kind: 'atom'; atom: RegexAtomClass; nextIdx: number} | null {
  const next = pattern[i + 1];
  if (next === undefined) return null;
  if (next >= '1' && next <= '9') return null;
  if (next === 'k' && pattern[i + 2] === '<') return null;
  if (next === 'b' || next === 'B') return {kind: 'boundary', nextIdx: i + 2};

  if ((next === 'p' || next === 'P' || next === 'u') && pattern[i + 2] === '{') {
    const close = pattern.indexOf('}', i + 3);
    if (close === -1) return null;
    const src = pattern.slice(i, close + 1);
    const atom: RegexAtomClass =
      next === 'u'
        ? {kind: 'char', source: src, char: String.fromCodePoint(parseInt(pattern.slice(i + 3, close), 16))}
        : {kind: 'class', source: src};
    return {kind: 'atom', atom, nextIdx: close + 1};
  }
  if (next === 'x' && i + 3 < pattern.length) {
    const src = pattern.slice(i, i + 4);
    return {
      kind: 'atom',
      atom: {kind: 'char', source: src, char: String.fromCharCode(parseInt(pattern.slice(i + 2, i + 4), 16))},
      nextIdx: i + 4,
    };
  }
  if (next === 'u' && i + 5 < pattern.length) {
    const src = pattern.slice(i, i + 6);
    return {
      kind: 'atom',
      atom: {kind: 'char', source: src, char: String.fromCharCode(parseInt(pattern.slice(i + 2, i + 6), 16))},
      nextIdx: i + 6,
    };
  }
  if ('dDwWsS'.includes(next)) {
    return {kind: 'atom', atom: {kind: 'class', source: `\\${next}`}, nextIdx: i + 2};
  }
  const literal = ESCAPED_CONTROL_CHARS[next] ?? next;
  return {kind: 'atom', atom: {kind: 'char', source: `\\${next}`, char: literal}, nextIdx: i + 2};
}

function parseCharClassAtom(pattern: string, i: number): {atom: RegexAtomClass; nextIdx: number} | null {
  let j = i + 1;
  while (j < pattern.length) {
    if (pattern[j] === '\\') {
      j += 2;
      continue;
    }
    if (pattern[j] === ']') break;
    j++;
  }
  if (j >= pattern.length) return null;
  return {atom: {kind: 'class', source: pattern.slice(i, j + 1)}, nextIdx: j + 1};
}

/** Từ chối backreference, lookaround, bộ lặp lồng nhau/luân phiên và các mẫu ReDoS đa thức. */
export function isSafeRegexPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) return false;
  try {
    new RegExp(pattern, 'u');
  } catch {
    return false;
  }

  const groupStack: GroupFrame[] = [{hasAnyQuantifier: false, hasAlternation: false, branch: {repeats: []}}];

  for (let i = 0; i < pattern.length;) {
    const current = groupStack[groupStack.length - 1]!;
    const ch = pattern[i]!;

    if (ch === '|') {
      current.hasAlternation = true;
      current.branch = {repeats: []};
      i++;
      continue;
    }
    if (ch === '^' || ch === '$') {
      i++;
      continue;
    }
    if (ch === '(') {
      const next = openRegexGroup(pattern, i, groupStack);
      if (next === null) return false;
      i = next;
      continue;
    }
    if (ch === ')') {
      const next = closeRegexGroup(pattern, i, groupStack);
      if (next === null) return false;
      i = next;
      continue;
    }
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') return false;

    let atom: RegexAtomClass;
    let nextIdx: number;
    if (ch === '\\') {
      const escaped = parseEscapeAtom(pattern, i);
      if (!escaped) return false;
      if (escaped.kind === 'boundary') {
        i = escaped.nextIdx;
        continue;
      }
      ({atom, nextIdx} = escaped);
    } else if (ch === '[') {
      const cls = parseCharClassAtom(pattern, i);
      if (!cls) return false;
      ({atom, nextIdx} = cls);
    } else if (ch === '.') {
      atom = {kind: 'any', source: '.'};
      nextIdx = i + 1;
    } else {
      atom = {kind: 'char', source: ch, char: ch};
      nextIdx = i + 1;
    }

    const quant = parseRegexQuantifier(pattern, nextIdx);
    if (quant === 'invalid') return false;
    if (quant !== 'none') current.hasAnyQuantifier = true;
    if (!recordAtom(current.branch, atom, quant)) return false;
    i = quant === 'none' ? nextIdx : quant.end;
  }

  return groupStack.length === 1;
}
