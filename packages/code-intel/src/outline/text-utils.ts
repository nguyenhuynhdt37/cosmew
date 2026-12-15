export const MAX_SIGNATURE_CHARS = 120;
export const MAX_LINE_SCAN_CHARS = 4096;

export const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'catch',
  'try',
  'finally',
  'return',
  'throw',
  'new',
  'super',
  'typeof',
  'instanceof',
  'delete',
  'void',
  'await',
  'yield',
  'import',
  'export',
  'from',
  'default',
  'in',
  'of',
  'break',
  'continue',
  'with',
  'debugger',
  'static',
  'constructor',
  'using',
  'typedef',
  'sizeof',
  'decltype',
  'co_return',
  'co_await',
  'co_yield',
  'namespace',
  'when',
  'guard',
  'repeat',
  'assert',
]);

export const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'yield',
  'await',
  'new',
  'else',
  'do',
  'instanceof',
]);

export function compactSignature(line: string): string {
  const trimmed = line.trim().replace(/\s+/g, ' ');
  return trimmed.length <= MAX_SIGNATURE_CHARS ? trimmed : `${trimmed.slice(0, MAX_SIGNATURE_CHARS - 1)}…`;
}

export function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

export function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

export function isHex(ch: string | undefined): boolean {
  return ch !== undefined && ((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F'));
}

export function codePointColumnAt(raw: string, rawIndex: number): number {
  if (rawIndex <= 0) return 1;
  return [...raw.slice(0, rawIndex)].length + 1;
}

export function findWordColumn(raw: string, name: string, fromIndex = 0): number {
  if (!name) return 1;
  const checkStart = isIdentChar(name[0]);
  const checkEnd = isIdentChar(name[name.length - 1]);
  let pos = Math.max(0, fromIndex);
  while (pos <= raw.length - name.length) {
    const idx = raw.indexOf(name, pos);
    if (idx < 0) break;
    const prevOk = !checkStart || !isIdentChar(raw[idx - 1]);
    const nextOk = !checkEnd || !isIdentChar(raw[idx + name.length]);
    if (prevOk && nextOk) return codePointColumnAt(raw, idx);
    pos = idx + 1;
  }
  const fallback = raw.indexOf(name, Math.max(0, fromIndex));
  if (fallback >= 0) return codePointColumnAt(raw, fallback);
  const anywhere = raw.indexOf(name);
  return anywhere >= 0 ? codePointColumnAt(raw, anywhere) : 1;
}

export function columnFromCodeOffset(
  raw: string,
  rawOffsets: readonly number[],
  codeIndex: number,
  fallbackName: string,
): number {
  const rawIndex = rawOffsets[codeIndex];
  if (rawIndex !== undefined) return codePointColumnAt(raw, rawIndex);
  return findWordColumn(raw, fallbackName, rawOffsets[0] ?? 0);
}

export function columnOfGroup(
  raw: string,
  rawOffsets: readonly number[],
  baseCodeOffset: number,
  match: RegExpExecArray,
  groupIndex: number,
): number {
  const span = match.indices?.[groupIndex];
  if (span) {
    const rawPos = rawOffsets[baseCodeOffset + span[0]];
    if (rawPos !== undefined) return codePointColumnAt(raw, rawPos);
  }
  const name = match[groupIndex] ?? '';
  const searchFrom = rawOffsets[baseCodeOffset + match.index] ?? rawOffsets[baseCodeOffset] ?? 0;
  return findWordColumn(raw, name, searchFrom);
}

export function stripHashCommentsAndStrings(rawLine: string): {code: string; rawOffsets: number[]} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  let quote: '"' | "'" | null = null;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '#') break;
    if (ch === '"' || ch === "'") {
      quote = ch;
      chars.push(ch);
      rawOffsets.push(i);
      continue;
    }
    chars.push(ch);
    rawOffsets.push(i);
  }
  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {code: chars.slice(start, end).join(''), rawOffsets: rawOffsets.slice(start, end)};
}
