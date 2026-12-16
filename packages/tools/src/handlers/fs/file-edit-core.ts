import {z} from 'zod';
import {MAX_PATCH_FILE_BYTES} from '@cosmew/workspace';
import {clipBytes} from '../../limits';
import {PatchError} from '../../patch/parser';
import {findEditMatches} from './edit-match';

export const MAX_CONTENT_BYTES = MAX_PATCH_FILE_BYTES;
const MAX_MISS_HINT_LINES = 50_000;
const MAX_MISS_HINT_LINE_CHARS = 200;
const MAX_MISS_HINT_BYTES = 1_200;
const MISS_HINT_TOKEN_RE = /[a-z0-9_]{2,}/g;

export const editStepInput = z.strictObject({
  old_string: z.string().min(1).max(MAX_CONTENT_BYTES),
  new_string: z.string().max(MAX_CONTENT_BYTES),
  replace_all: z.boolean().optional(),
});

export type EditStep = z.infer<typeof editStepInput>;

export function editTooLarge(): PatchError {
  return new PatchError('FILE_TOO_LARGE', `The edited file exceeds ${MAX_CONTENT_BYTES} bytes.`);
}

function extractHintTokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(MISS_HINT_TOKEN_RE) ?? []);
}

/** Trả về cửa sổ đánh số dòng có giới hạn quanh các dòng khớp gần nhất khi thao tác sửa không khớp. */
export function buildEditMissHint(source: string, search: string): string | undefined {
  const sourceLines = source.split('\n');
  if (sourceLines.at(-1) === '') sourceLines.pop();
  if (!sourceLines.length || sourceLines.length > MAX_MISS_HINT_LINES) return undefined;

  const searchLines = search
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  if (!searchLines.length) return undefined;

  const anchor = searchLines[0]!;
  const anchorTokens = extractHintTokens(anchor);
  const searchTokens = extractHintTokens(search);
  const refTokens = anchorTokens.size > 0 ? anchorTokens : searchTokens;
  const lineTokens = refTokens.size > 0 ? sourceLines.map(line => extractHintTokens(line)) : [];

  let bestIdx = -1;
  let bestScore = 0;
  let bestTieBreak = -1;

  for (let i = 0; i < sourceLines.length; i++) {
    const trimmed = sourceLines[i]!.trim();
    if (!trimmed) continue;

    let score = 0;
    if (trimmed === anchor) {
      score = searchLines.length > 1 && anchor.length < 4 ? 0.35 : 1.0;
    } else if (anchor.length >= 4 && trimmed.length >= 4 && (trimmed.includes(anchor) || anchor.includes(trimmed))) {
      score = 0.75;
    }

    if (score < 1.0 && refTokens.size > 0) {
      const ownTokens = lineTokens[i]!;
      let ownHits = 0;
      let windowHits = 0;
      const winStart = Math.max(0, i - 1);
      const winEnd = Math.min(sourceLines.length - 1, i + 1);
      for (const token of refTokens) {
        if (ownTokens.has(token)) {
          ownHits++;
          windowHits++;
          continue;
        }
        for (let j = winStart; j <= winEnd; j++) {
          if (j !== i && lineTokens[j]!.has(token)) {
            windowHits++;
            break;
          }
        }
      }
      const overlap = (windowHits / refTokens.size) * 0.6 + (ownHits / refTokens.size) * 0.1;
      if (overlap > score) score = overlap;
    }

    if (score < 0.4) continue;

    let tieBreak = 0;
    if (searchTokens.size > 0) {
      const spanEnd = Math.min(sourceLines.length - 1, i + Math.max(2, searchLines.length));
      for (const token of searchTokens) {
        for (let j = i; j <= spanEnd; j++) {
          if (lineTokens[j]!.has(token)) {
            tieBreak++;
            break;
          }
        }
      }
    }

    if (score > bestScore || (score === bestScore && tieBreak > bestTieBreak)) {
      bestScore = score;
      bestTieBreak = tieBreak;
      bestIdx = i;
    }
  }

  if (bestIdx < 0 || bestScore < 0.4) return undefined;

  const start = Math.max(0, bestIdx - 3);
  const end = Math.min(sourceLines.length - 1, bestIdx + 6);
  const rendered: string[] = [];
  for (let n = start; n <= end; n++) {
    const rawLine = sourceLines[n]!;
    const clippedLine =
      rawLine.length > MAX_MISS_HINT_LINE_CHARS
        ? rawLine.slice(0, MAX_MISS_HINT_LINE_CHARS).replace(/[\uD800-\uDBFF]$/, '') + '…'
        : rawLine;
    rendered.push(`L${n + 1}: ${clippedLine}`);
  }
  const formatted = rendered.join('\n');
  const clipped = clipBytes(formatted, MAX_MISS_HINT_BYTES);
  return clipped.clipped ? `${clipBytes(formatted, MAX_MISS_HINT_BYTES - 3).text}…` : clipped.text;
}

/** Góc nhìn LF khớp với output của Read. Offset nguồn bảo toàn các byte không đụng tới và kiểu ngắt dòng của từng đoạn khớp. */
export function replaceText(before: string, input: EditStep, maxCodeUnits?: number): string {
  const {old_string: from, new_string: to} = input;
  if (from === to) throw new PatchError('EDIT_NO_CHANGE', 'old_string and new_string are identical; nothing to edit.');
  if (!from) throw new PatchError('EDIT_NO_MATCH', 'old_string cannot be empty. Use write to replace the whole file.');
  const bom = before.startsWith('\uFEFF') && !from.startsWith('\uFEFF') && !to.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? before.slice(1) : before;
  const normalize = (text: string) => text.replaceAll('\r\n', '\n');
  const fromLF = normalize(from);
  const toLF = normalize(to);
  // Chỉnh sửa tường minh chỉ đổi ký tự xuống dòng sẽ khớp theo byte thô để bên gọi đổi kiểu ngắt dòng.
  const endingsOnly = fromLF === toLF;
  const source = endingsOnly ? body : normalize(body);
  const search = endingsOnly ? from : fromLF;
  const matches = findEditMatches(source, search, endingsOnly ? to : toLF, {
    replaceAll: input.replace_all ?? false,
    exactOnly: endingsOnly,
  });
  if (!matches.length) {
    const hasLinePrefix = /^\s*\d+\t/m.test(from);
    const missHint = buildEditMissHint(normalize(body), fromLF);
    throw new PatchError(
      'EDIT_NO_MATCH',
      'old_string was not found in the file. Read the file again and copy the exact text, including whitespace, omitting Read line-number prefixes.' +
        (hasLinePrefix ? ' Detected a line-number prefix (e.g. "12\\t") in old_string; strip it before editing.' : '') +
        (toLF && normalize(body).includes(toLF) ? ' The replacement text is already present in the file.' : '') +
        (missHint ? `\nNearest matching lines in file:\n${missHint}` : ''),
    );
  }
  const normalizedCRLFOffsets = endingsOnly ? [] : Array.from(body.matchAll(/\r\n/g), (m, i) => m.index - i);
  let removed = 0;
  const rawOffset = (offset: number) => {
    while (normalizedCRLFOffsets[removed] !== undefined && normalizedCRLFOffsets[removed]! < offset) removed++;
    return offset + removed;
  };
  const parts: string[] = [];
  let length = bom.length;
  const append = (part: string) => {
    // Cận dưới kích thước UTF-8 nhằm ngăn replace_all tạo ra chuỗi quá cỡ.
    length += part.length;
    if (maxCodeUnits !== undefined && length > maxCodeUnits) throw editTooLarge();
    parts.push(part);
  };
  let end = 0;
  for (const match of matches) {
    const start = rawOffset(match.start);
    append(body.slice(end, start));
    end = rawOffset(match.end);
    if (endingsOnly || !match.replacement.includes('\n')) append(match.replacement);
    else {
      const regionEndings = body.slice(start, end).match(/\r?\n/g) ?? [];
      const adjacent = body.indexOf('\n', end);
      const nearest = adjacent === -1 ? body.lastIndexOf('\n', start - 1) : adjacent;
      const fallback = regionEndings[0] ?? (nearest > 0 && body[nearest - 1] === '\r' ? '\r\n' : '\n');
      let line = 0;
      append(match.replacement.replace(/\n/g, () => regionEndings[line++] ?? fallback));
    }
  }
  append(body.slice(end));
  const after = bom + parts.join('');
  if (after === before) throw new PatchError('EDIT_NO_CHANGE', 'The replacement leaves the file unchanged.');
  return after;
}

export function applyMultiEdit(before: string, edits: readonly EditStep[]): string {
  let current = before;
  for (const [index, step] of edits.entries()) {
    try {
      const next = replaceText(current, step, MAX_CONTENT_BYTES);
      if (Buffer.byteLength(next, 'utf8') > MAX_CONTENT_BYTES) throw editTooLarge();
      current = next;
    } catch (error) {
      if (error instanceof PatchError) throw new PatchError(error.code, `edit #${index + 1} failed: ${error.message}`);
      throw error;
    }
  }
  if (current === before) throw new PatchError('EDIT_NO_CHANGE', 'The edits leave the file unchanged.');
  return current;
}
