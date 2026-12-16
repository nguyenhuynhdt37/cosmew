import {PatchError} from '../../patch/parser';

interface EditMatch {
  start: number;
  end: number;
  replacement: string;
}

function ambiguous(count: number): PatchError {
  return new PatchError(
    'EDIT_AMBIGUOUS',
    `old_string matches ${count} places. Include more surrounding lines to make it unique, or set replace_all.`,
  );
}

function selectMatches(matches: Iterable<EditMatch>, replaceAll: boolean): EditMatch[] {
  const selected: EditMatch[] = [];
  let count = 0;
  for (const match of matches) {
    count++;
    if (!replaceAll && count > 1) continue;
    if (replaceAll && match.start < (selected.at(-1)?.end ?? 0)) {
      throw new PatchError('EDIT_AMBIGUOUS', 'old_string matches overlapping blocks. Include more surrounding lines.');
    }
    selected.push(match);
  }
  if (!replaceAll && count > 1) throw ambiguous(count);
  return selected;
}

function* substringMatches(source: string, search: string, replacement: string, step = search.length) {
  for (let start = source.indexOf(search); start !== -1; start = source.indexOf(search, start + step)) {
    yield {start, end: start + search.length, replacement};
  }
}

/** Thuật toán Knuth–Morris–Pratt trên khóa dòng, bao gồm cả các cửa sổ chồng lấn. */
function* lineStarts(source: string[], search: string[], limit: number): Generator<number> {
  const prefixes = new Uint32Array(search.length);
  let length = 0;
  for (let i = 1; i < search.length; i++) {
    while (length && search[i] !== search[length]) length = prefixes[length - 1]!;
    if (search[i] === search[length]) length++;
    prefixes[i] = length;
  }
  length = 0;
  for (let i = 0; i < limit; i++) {
    while (length && source[i] !== search[length]) length = prefixes[length - 1]!;
    if (source[i] === search[length]) length++;
    if (length === search.length) {
      yield i + 1 - length;
      length = prefixes[length - 1]!;
    }
  }
}

function indent(line: string): string {
  return line.match(/^\s*/u)![0];
}

function commonPrefixLength(left: string, right: string): number {
  let end = 0;
  while (end < left.length && left[end] === right[end]) end++;
  return end;
}

function baseIndent(lines: string[]): string {
  let base: string | undefined;
  for (const line of lines) {
    if (!line) continue; // Các dòng input đã được cắt khoảng trắng bên phải.
    const leading = indent(line);
    base = base === undefined ? leading : base.slice(0, commonPrefixLength(base, leading));
    if (!base) break;
  }
  return base ?? '';
}

function reindent(replacement: string, from: string, to: string): string {
  if (from === to) return replacement;
  return replacement
    .split('\n')
    .map(line => {
      if (!line.trim()) return line;
      const shared = commonPrefixLength(line, from);
      // Một dòng có thể bắt đầu bên trong mức thụt lề gốc, vd khi đoạn thay thế giảm thụt lề.
      const missing = shared === indent(line).length ? from.length - shared : 0;
      return to.slice(0, Math.max(0, to.length - missing)) + line.slice(shared);
    })
    .join('\n');
}

function similarity(left: string, right: string): number {
  if (left === right) return 1;
  const length = Math.max(left.length, right.length);
  // Phần đầu/cuối giống nhau không tính vào khoảng cách chỉnh sửa, giúp lỗi gõ nhỏ tốn ít chi phí kể cả trên dòng dài.
  const prefix = commonPrefixLength(left, right);
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (leftEnd > prefix && rightEnd > prefix && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd--;
    rightEnd--;
  }
  left = left.slice(prefix, leftEnd);
  right = right.slice(prefix, rightEnd);
  if (left.length < right.length) [left, right] = [right, left];
  if (!right.length) return 1 - left.length / length;

  const distances = new Uint32Array(right.length + 1);
  for (let j = 0; j <= right.length; j++) distances[j] = j;
  for (let i = 1; i <= left.length; i++) {
    let diagonal = distances[0]!;
    distances[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const above = distances[j]!;
      distances[j] = Math.min(above + 1, distances[j - 1]! + 1, diagonal + Number(left[i - 1] !== right[j - 1]));
      diagonal = above;
    }
  }
  return 1 - distances[right.length]! / length;
}

const IDENT_START = /^[\p{L}\p{N}_$]/u;
const IDENT_END = /[\p{L}\p{N}_$]$/u;

function hasWordBoundaries(source: string, start: number, end: number, needle: string): boolean {
  if (start > 0 && IDENT_START.test(needle) && IDENT_END.test(source.slice(Math.max(0, start - 2), start)))
    return false;
  if (end < source.length && IDENT_END.test(needle) && IDENT_START.test(source.slice(end, end + 2))) return false;
  return true;
}

function blockAnchor(source: string[], search: string[], limit: number): number | undefined {
  const last = search.length - 1;
  if (last < 2 || !search[0] || !search[last]) return;
  let count = 0;
  let bestStart: number | undefined;
  let best = -Infinity;
  let runnerUp = -Infinity;
  for (let start = 0; start + last < limit; start++) {
    if (source[start] !== search[0] || source[start + last] !== search[last]) continue;
    count++;
    let score = 0;
    for (let i = 1; i < last; i++) score += similarity(source[start + i]!, search[i]!);
    score /= last - 1;
    if (score > best) {
      runnerUp = best;
      best = score;
      bestStart = start;
    } else {
      runnerUp = Math.max(runnerUp, score);
    }
  }
  if (count <= 1) return best >= 0.6 ? bestStart : undefined;
  if (best >= 0.6 && best >= runnerUp + 0.15) return bestStart;
  throw new PatchError(
    'EDIT_AMBIGUOUS',
    `old_string has ${count} similarly anchored blocks. Copy the exact text to select one.`,
  );
}

/** Tìm các đoạn theo thứ tự trên góc nhìn LF. Hỗ trợ góc nhìn thô khi bật exactOnly. */
export function findEditMatches(
  source: string,
  search: string,
  replacement: string,
  {replaceAll = false, exactOnly = false}: {replaceAll?: boolean; exactOnly?: boolean} = {},
): EditMatch[] {
  if (!search) return [];
  const exact = selectMatches(substringMatches(source, search, replacement), replaceAll);
  const trimmed = search.trim();
  if (
    exact.length ||
    exactOnly ||
    !trimmed ||
    /^.$/su.test(trimmed) ||
    search.replace(/\s/gu, '') === replacement.replace(/\s/gu, '')
  )
    return exact;

  const includesEnding = search.endsWith('\n');
  const searchLines = search.split('\n').map(line => line.trimEnd());
  if (includesEnding) searchLines.pop(); // Ký tự LF cuối cùng kết thúc dòng cuối trong đoạn.
  const sourceLines = source.split('\n');
  const offsets = [0];
  for (const line of sourceLines) offsets.push(offsets.at(-1)! + line.length + 1);
  const limit = sourceLines.length - Number(includesEnding);
  const sourceTrailingTrimmed = sourceLines.map(line => line.trimEnd());

  function span(start: number, text: string): EditMatch {
    const end = offsets[start + searchLines.length]! - Number(!includesEnding);
    return {start: offsets[start]!, end, replacement: text};
  }

  function* lineMatches(starts: Iterable<number>, from = '', indentAt = (_start: number) => from) {
    for (const start of starts) yield span(start, reindent(replacement, from, indentAt(start)));
  }

  const trailing = selectMatches(lineMatches(lineStarts(sourceTrailingTrimmed, searchLines, limit)), replaceAll);
  if (trailing.length) return trailing;

  const searchTrimmed = searchLines.map(line => line.trim());
  const sourceTrimmed = sourceTrailingTrimmed.map(line => line.trim());
  const fromIndent = baseIndent(searchLines);
  const dedented = searchLines.map(line => line.slice(fromIndent.length));

  function* indentationMatches() {
    let uniformIndent: string | undefined;
    for (const start of lineStarts(sourceTrimmed, searchTrimmed, limit)) {
      const lines = sourceTrailingTrimmed.slice(start, start + searchLines.length);
      const toIndent = baseIndent(lines);
      if (!lines.every((line, i) => line.slice(toIndent.length) === dedented[i])) continue;
      if (replaceAll && uniformIndent !== undefined && uniformIndent !== toIndent) {
        throw new PatchError(
          'EDIT_AMBIGUOUS',
          'old_string matches blocks with different indentation. Edit each block separately.',
        );
      }
      uniformIndent = toIndent;
      yield span(start, reindent(replacement, fromIndent, toIndent));
    }
  }

  const indented = selectMatches(indentationMatches(), replaceAll);
  if (indented.length) return indented;

  const firstNonEmpty = searchTrimmed.findIndex(Boolean);
  const afterFirst = searchTrimmed.findIndex((line, i) => i > firstNonEmpty && !!line);
  const firstIndent = indent(searchLines[firstNonEmpty]!);
  const indentAtFirst = (start: number) => indent(sourceLines[start + firstNonEmpty]!);
  if (afterFirst !== -1) {
    const lines = lineMatches(lineStarts(sourceTrimmed, searchTrimmed, limit), firstIndent, indentAtFirst);
    const lineTrimmed = selectMatches(lines, replaceAll);
    if (lineTrimmed.length) return lineTrimmed;
  }
  if (replaceAll) return [];

  const anchor = blockAnchor(sourceTrimmed, searchTrimmed, limit);
  if (anchor !== undefined) {
    const toIndent = baseIndent(sourceTrailingTrimmed.slice(anchor, anchor + searchLines.length));
    return [span(anchor, reindent(replacement, fromIndent, toIndent))];
  }

  if (trimmed !== search) {
    let text = replacement;
    if (search !== search.trimStart()) text = text.trimStart();
    if (search !== search.trimEnd()) text = text.trimEnd();
    const bounded = function* () {
      for (const match of substringMatches(source, trimmed, text, 1)) {
        if (hasWordBoundaries(source, match.start, match.end, trimmed)) yield match;
      }
    };
    const boundary = selectMatches(bounded(), false);
    if (boundary.length) return boundary;
  }

  const normalizeSpacing = (line: string) => line.replace(/[ \t]+/g, ' ');
  const searchSpaced = searchTrimmed.map(normalizeSpacing);
  if (trimmed.length < 8 || !searchSpaced.some(line => line.includes(' '))) return [];
  const starts = lineStarts(sourceTrimmed.map(normalizeSpacing), searchSpaced, limit);
  return selectMatches(lineMatches(starts, firstIndent, indentAtFirst), false);
}
