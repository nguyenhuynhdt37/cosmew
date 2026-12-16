import {safeText} from '../../ui/primitives/text-layout';
import {transcriptParts, type TranscriptItem} from './model';
import {toolDisplay} from './tool-display';

export type SearchIndex = string[];
export interface SearchMatch {
  itemIndex: number;
  start: number;
  end: number;
}
/** Văn bản nội dung hiển thị được, không bao gồm byte điều khiển terminal hay JSON tool ẩn. */
export function searchableText(item: TranscriptItem): string {
  if (item.role !== 'assistant') return safeText([item.content, ...(item.notices ?? [])].join('\n'));
  const lines: string[] = [];
  for (const part of transcriptParts(item)) {
    if (part.kind === 'text' || part.kind === 'reasoning') lines.push(part.text);
    else if (part.kind === 'hook') lines.push(`${part.event.name} says: ${part.event.summary}`);
    else
      for (const id of part.callIds) {
        const call = item.toolCalls?.find(call => call.id === id);
        if (!call) continue;
        const display = toolDisplay(
          call,
          item.toolResults?.find(result => result.callId === id),
          !!item.streaming,
          true,
          item.toolOutput?.[id],
        );
        lines.push(display.title, ...display.lines);
      }
  }
  if (item.errorText) lines.push(item.errorText);
  lines.push(...(item.notices ?? []));
  return safeText(lines.join('\n'));
}
export function buildSearchIndex(items: TranscriptItem[]): SearchIndex {
  return items.map(searchableText);
}
/** Chỉ làm ấm phiên bản khi có nhu cầu; chia nhỏ từng khối để đầu vào terminal vẫn chạy chen giữa các lô. */
export async function buildSearchIndexAsync(
  items: readonly TranscriptItem[],
  signal?: AbortSignal,
): Promise<SearchIndex | null> {
  const index: SearchIndex = [];
  for (let at = 0; at < items.length;) {
    await new Promise<void>(resolve => setImmediate(resolve));
    if (signal?.aborted) return null;
    const deadline = performance.now() + 4;
    let count = 0;
    do {
      index.push(searchableText(items[at++]!));
    } while (at < items.length && ++count < 32 && performance.now() < deadline);
  }
  return signal?.aborted ? null : index;
}
const COMBINING_MARK = /\p{M}/u;

function codePointLengthAt(text: string, index: number): number {
  const cp = text.codePointAt(index);
  return cp !== undefined && cp > 0xffff ? 2 : 1;
}

function stepBackCodePoint(text: string, index: number): number {
  if (index <= 0) return 0;
  const prev = text.charCodeAt(index - 1);
  return prev >= 0xdc00 && prev <= 0xdfff && index >= 2 ? index - 2 : index - 1;
}

function isCombiningMarkAt(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  const cp = text.codePointAt(index);
  return cp !== undefined && COMBINING_MARK.test(String.fromCodePoint(cp));
}

function expandCombiningBounds(text: string, start: number, end: number): {start: number; end: number} {
  let left = start;
  while (left > 0 && isCombiningMarkAt(text, left)) {
    left = stepBackCodePoint(text, left);
  }
  let right = end;
  while (right < text.length && isCombiningMarkAt(text, right)) {
    right += codePointLengthAt(text, right);
  }
  return {start: left, end: right};
}

function collectMatches(
  text: string,
  itemIndex: number,
  needle: string,
  matches: SearchMatch[],
  needleNfc = needle.normalize('NFC'),
): void {
  if (/^[\x00-\x7f]*$/.test(text)) {
    const folded = text.toLowerCase();
    let at = 0;
    while ((at = folded.indexOf(needle, at)) >= 0) {
      matches.push({itemIndex, start: at, end: at + needle.length});
      at += needle.length;
    }
    return;
  }
  // Ánh xạ offset UTF-16 đã chuẩn hóa chữ thường ngược về văn bản gốc (ví dụ chữ I hoa có chấm và chuỗi dấu tổ hợp).
  let folded = '';
  const offsets: number[] = [];
  let original = 0;
  let hasCombining = false;
  for (const character of text) {
    if (COMBINING_MARK.test(character)) hasCombining = true;
    const lower = character.toLowerCase();
    folded += lower;
    for (let n = 0; n < lower.length; n++) offsets.push(original);
    original += character.length;
  }
  const found: SearchMatch[] = [];
  let at = 0;
  while ((at = folded.indexOf(needle, at)) >= 0) {
    const rawStart = offsets[at]!;
    const last = offsets[at + needle.length - 1]!;
    const rawEnd = last + codePointLengthAt(text, last);
    const {start, end} = expandCombiningBounds(text, rawStart, rawEnd);
    if (!found.length || start >= found.at(-1)!.end) {
      found.push({itemIndex, start, end});
    }
    let nextAt = at + needle.length;
    while (nextAt < offsets.length && offsets[nextAt]! < end) nextAt++;
    at = nextAt;
  }
  if (!hasCombining && needleNfc === needle) {
    for (const match of found) matches.push(match);
    return;
  }
  // Khớp xuyên ranh giới chuẩn hóa NFC/NFD bằng cách gom ký tự gốc cùng các dấu tổ hợp đi kèm.
  let clusterFolded = '';
  const clusterStarts: number[] = [];
  const clusterEnds: number[] = [];
  let pos = 0;
  while (pos < text.length) {
    const start = pos;
    pos += codePointLengthAt(text, pos);
    while (pos < text.length && isCombiningMarkAt(text, pos)) {
      pos += codePointLengthAt(text, pos);
    }
    const normalized = text.slice(start, pos).toLowerCase().normalize('NFC');
    clusterFolded += normalized;
    for (let n = 0; n < normalized.length; n++) {
      clusterStarts.push(start);
      clusterEnds.push(pos);
    }
  }
  const nfcMatches: SearchMatch[] = [];
  let nfcAt = 0;
  while ((nfcAt = clusterFolded.indexOf(needleNfc, nfcAt)) >= 0) {
    const start = clusterStarts[nfcAt]!;
    const end = clusterEnds[nfcAt + needleNfc.length - 1]!;
    nfcMatches.push({itemIndex, start, end});
    let nextAt = nfcAt + needleNfc.length;
    while (nextAt < clusterStarts.length && clusterStarts[nextAt]! < end) nextAt++;
    nfcAt = nextAt;
  }
  if (!nfcMatches.length) {
    for (const match of found) matches.push(match);
    return;
  }
  if (!found.length) {
    for (const match of nfcMatches) matches.push(match);
    return;
  }
  const merged = [...nfcMatches, ...found].sort((a, b) => a.start - b.start || b.end - a.end);
  let lastEnd = -1;
  for (const match of merged) {
    if (match.start < lastEnd) continue;
    matches.push(match);
    lastEnd = match.end;
  }
}
export function findMatches(index: SearchIndex, query: string): SearchMatch[] {
  if (!query) return [];
  const needle = query.toLowerCase();
  const needleNfc = needle.normalize('NFC');
  const matches: SearchMatch[] = [];
  index.forEach((text, itemIndex) => collectMatches(text, itemIndex, needle, matches, needleNfc));
  return matches;
}
export function searchStatus(state: {
  building: boolean;
  ms?: number;
  query: string;
  count: number;
  current: number;
}): string | null {
  if (state.building) return 'indexing…';
  if (state.ms !== undefined) return `indexed in ${state.ms}ms`;
  if (state.count > 0) return `${state.current} of ${state.count}`;
  return state.query ? 'no matches' : null;
}

/** Quá trình quét truy vấn cũng nhường nhịp: thay đổi văn bản không bao giờ quét đồng bộ toàn bộ lịch sử. */
export async function findMatchesAsync(
  index: SearchIndex,
  query: string,
  signal: AbortSignal,
): Promise<SearchMatch[] | null> {
  const matches: SearchMatch[] = [];
  if (!query) return matches;
  const needle = query.toLowerCase();
  const needleNfc = needle.normalize('NFC');
  for (let at = 0; at < index.length;) {
    await new Promise<void>(resolve => setImmediate(resolve));
    if (signal.aborted) return null;
    const deadline = performance.now() + 4;
    do {
      collectMatches(index[at]!, at, needle, matches, needleNfc);
      at++;
    } while (at < index.length && performance.now() < deadline);
  }
  return matches;
}

/** Giữ phạm vi tô sáng và tiền tố cần đo trong giới hạn ngay cả khi kết quả khớp nằm trong đầu ra tool khổng lồ. */
export function searchExcerpt(text: string, match: SearchMatch, width: number): SearchMatch & {text: string} {
  const budget = Math.max(120, width * 4);
  const head = Math.max(0, match.start - budget);
  let tail = Math.min(text.length, match.end + budget);
  const firstNewline = text.indexOf('\n', head);
  let start = head && firstNewline >= 0 && firstNewline < match.start ? firstNewline + 1 : head;
  // Đoạn trích không được bắt đầu hoặc kết thúc giữa chừng một cặp surrogate hay chuỗi dấu tổ hợp.
  if (/[\udc00-\udfff]/.test(text[start] ?? '')) start--;
  while (start > 0 && text[start - 1] !== '\n' && isCombiningMarkAt(text, start))
    start = stepBackCodePoint(text, start);
  if (/[\ud800-\udbff]/.test(text[tail - 1] ?? '')) tail = Math.min(text.length, tail + 1);
  while (tail < text.length && isCombiningMarkAt(text, tail)) tail += codePointLengthAt(text, tail);

  const omitted = start ? '…\n' : '';
  return {
    ...match,
    start: match.start - start + omitted.length,
    end: match.end - start + omitted.length,
    text: omitted + text.slice(start, tail) + (tail < text.length ? '\n…' : ''),
  };
}

export function findTextMatches(text: string, query: string): Array<{start: number; end: number}> {
  if (!query || !text) return [];
  const matches: SearchMatch[] = [];
  const needle = query.toLowerCase();
  collectMatches(text, 0, needle, matches, needle.normalize('NFC'));
  return matches.map(({start, end}) => ({start, end}));
}

export function textMatchesQuery(text: string, query: string): boolean {
  return findTextMatches(text, query).length > 0;
}

export function splitSearchHighlights(text: string, query: string): Array<{text: string; match: boolean}> {
  if (!text) return [];
  const found = findTextMatches(text, query);
  if (!found.length) return [{text, match: false}];
  const parts: Array<{text: string; match: boolean}> = [];
  let cursor = 0;
  for (const hit of found) {
    if (hit.start > cursor) parts.push({text: text.slice(cursor, hit.start), match: false});
    parts.push({text: text.slice(hit.start, hit.end), match: true});
    cursor = hit.end;
  }
  if (cursor < text.length) parts.push({text: text.slice(cursor), match: false});
  return parts;
}

/** Trích một đoạn tóm tắt một dòng quanh `[start, end)` mà không cắt đôi cặp surrogate hay dấu tổ hợp. */
export function singleLineSearchExcerpt(
  text: string,
  start: number,
  end: number,
  maxWidth = 80,
): {before: string; hit: string; after: string} {
  const lineStart = Math.max(0, text.lastIndexOf('\n', Math.max(0, start - 1)) + 1);
  const nextNewline = text.indexOf('\n', end);
  const lineEnd = nextNewline < 0 ? text.length : nextNewline;
  const line = text.slice(lineStart, lineEnd);
  const localStart = Math.max(0, start - lineStart);
  const localEnd = Math.min(line.length, Math.max(localStart, end - lineStart));
  const budget = Math.max(24, maxWidth - 10);
  if (line.length <= budget) {
    return {
      before: line.slice(0, localStart),
      hit: line.slice(localStart, localEnd),
      after: line.slice(localEnd),
    };
  }
  const matchLen = localEnd - localStart;
  const context = Math.max(8, Math.floor((budget - matchLen) / 2));
  let sliceStart = Math.max(0, localStart - context);
  let sliceEnd = Math.min(line.length, localEnd + context);
  if (/[\udc00-\udfff]/.test(line[sliceStart] ?? '')) sliceStart--;
  while (sliceStart > 0 && isCombiningMarkAt(line, sliceStart)) sliceStart = stepBackCodePoint(line, sliceStart);
  if (/[\ud800-\udbff]/.test(line[sliceEnd - 1] ?? '')) sliceEnd = Math.min(line.length, sliceEnd + 1);
  while (sliceEnd < line.length && isCombiningMarkAt(line, sliceEnd)) sliceEnd += codePointLengthAt(line, sliceEnd);
  return {
    before: (sliceStart > 0 ? '…' : '') + line.slice(sliceStart, localStart),
    hit: line.slice(localStart, localEnd),
    after: line.slice(localEnd, sliceEnd) + (sliceEnd < line.length ? '…' : ''),
  };
}
