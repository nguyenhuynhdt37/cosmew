import {readSync} from 'node:fs';
import type {Attachment} from '@cosmew/contracts';
import type {ReadCursorReceipt} from '../context/types';
import {LIMITS} from '../limits';

export type ReadOutcome =
  | {
      ok: true;
      content: string;
      truncated: boolean;
      bytes?: Uint8Array;
      attachments?: Attachment[];
      readCursor?: ReadCursorReceipt;
    }
  | {
      ok: false;
      code: 'BINARY_FILE' | 'FILE_TOO_LARGE' | 'INVALID_INPUT' | 'SECRET_IN_MEDIA' | 'READ_CURSOR_UNAVAILABLE';
      message?: string;
    };

export type Utf16Encoding = 'utf-16le' | 'utf-16be';

export const READ_CHUNK_BYTES = 64 * 1024;
export const MAX_LARGE_FILE_SCAN_BYTES = 128 * 1024 * 1024;
export const MAX_TAIL_SCAN_BYTES = 8 * 1024 * 1024;

export function clipReadLine(line: string): string {
  return line.length > LIMITS.lineChars
    ? line.slice(0, LIMITS.lineChars).replace(/[\uD800-\uDBFF]$/, '') + '… [line truncated]'
    : line;
}

export function pastEndOutcome(total: number, offset: number): {ok: true; content: string; truncated: false} {
  return {ok: true, content: `[file has ${total} lines; offset ${offset} is past the end]`, truncated: false};
}

/** Fill a bounded positional read, including when readSync returns fewer bytes than requested. */
export function readAt(fd: number, buffer: Buffer, length: number, position: number): number {
  let filled = 0;
  while (filled < length) {
    const read = readSync(fd, buffer, filled, length - filled, position + filled);
    if (!read) break;
    filled += read;
  }
  return filled;
}

export function hasUtf16Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
}

/** Validate a UTF-16LE/BE BOM prefix on a bounded file sample without falsely rejecting a split trailing surrogate. */
export function detectUtf16Head(head: Uint8Array, totalSize: number): Utf16Encoding | undefined {
  if (totalSize < 2 || totalSize % 2 !== 0 || head.length < 2) return undefined;
  const encoding: Utf16Encoding | undefined =
    head[0] === 0xff && head[1] === 0xfe ? 'utf-16le' : head[0] === 0xfe && head[1] === 0xff ? 'utf-16be' : undefined;
  if (!encoding) return undefined;
  let sampleEnd = head.length & ~1;
  if (sampleEnd >= 4 && sampleEnd < totalSize) {
    const lastUnit =
      encoding === 'utf-16le'
        ? head[sampleEnd - 2]! | (head[sampleEnd - 1]! << 8)
        : (head[sampleEnd - 2]! << 8) | head[sampleEnd - 1]!;
    if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) sampleEnd -= 2;
  }
  try {
    const sample = new TextDecoder(encoding, {fatal: true, ignoreBOM: true}).decode(head.subarray(2, sampleEnd));
    if (sample.includes('\0')) return undefined;
    return encoding;
  } catch {
    return undefined;
  }
}

/** Decode a complete UTF-16LE/BE BOM file strictly (even size, valid UTF-16, no NUL code units). */
export function decodeUtf16Bom(
  bytes: Uint8Array,
  totalSize = bytes.length,
): {text: string; encoding: Utf16Encoding} | undefined {
  if (totalSize < 2 || totalSize % 2 !== 0 || bytes.length !== totalSize) return undefined;
  const encoding: Utf16Encoding | undefined =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : undefined;
  if (!encoding) return undefined;
  try {
    const text = new TextDecoder(encoding, {fatal: true, ignoreBOM: true}).decode(bytes.subarray(2));
    if (text.includes('\0')) return undefined;
    return {text, encoding};
  } catch {
    return undefined;
  }
}

function isUtf16Ascii(bytes: Uint8Array, offset: number, code: number, le: boolean): boolean {
  return le ? bytes[offset] === code && bytes[offset + 1] === 0 : bytes[offset] === 0 && bytes[offset + 1] === code;
}

export function findUtf16Tail(
  fd: number,
  size: number,
  count: number,
  encoding: Utf16Encoding,
): {position: number; lines: number; limited: boolean} | undefined {
  const le = encoding === 'utf-16le';
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const floor = Math.max(2, (size - MAX_TAIL_SCAN_BYTES) & ~1);
  let lines = 0;
  let start = size;
  for (let end = size; end > floor;) {
    const position = Math.max(floor, end - chunk.length);
    const length = end - position;
    if (readAt(fd, chunk, length, position) !== length) return undefined;
    const bytes = chunk.subarray(0, length);
    let cursor = length - 2;
    if (end === size && cursor >= 0 && isUtf16Ascii(bytes, cursor, 0x0a, le)) cursor -= 2;
    for (; cursor >= 0; cursor -= 2) {
      if (!isUtf16Ascii(bytes, cursor, 0x0a, le)) continue;
      start = position + cursor + 2;
      if (++lines === count) return {position: start, lines, limited: false};
    }
    end = position;
  }
  if (floor === 2) return {position: 2, lines: size > 2 ? lines + 1 : 0, limited: false};
  return {position: start, lines, limited: true};
}

export function streamUtf16Page(
  fd: number,
  size: number,
  position: number,
  offset: number,
  limit: number,
  encoding: Utf16Encoding,
  tailLimited = false,
): ReadOutcome {
  const le = encoding === 'utf-16le';
  const scanEnd = Math.min(size, position + MAX_LARGE_FILE_SCAN_BYTES) & ~1;
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const prefix = Buffer.allocUnsafe((LIMITS.lineChars + 2) * 2);
  let bytes = chunk.subarray(0, 0);
  let cursor = 0;
  let nextChunk = position;
  let eof = false;
  const scanLimited = () => !eof && nextChunk === scanEnd && scanEnd < size && cursor === bytes.length;
  const hasUnit = (): boolean => {
    if (cursor < bytes.length) return true;
    if (eof || nextChunk >= scanEnd) return false;
    const wanted = Math.min(chunk.length, scanEnd - nextChunk);
    const read = readAt(fd, chunk, wanted, nextChunk) & ~1;
    bytes = chunk.subarray(0, read);
    cursor = 0;
    nextChunk += read;
    eof = read === 0;
    return !eof;
  };
  const takeLine = (keep: boolean): string => {
    let used = 0;
    let completePrefix = true;
    let newline = -1;
    while (hasUnit()) {
      newline = -1;
      for (let i = cursor; i + 1 < bytes.length; i += 2) {
        if (isUtf16Ascii(bytes, i, 0x0a, le)) {
          newline = i;
          break;
        }
      }
      const end = newline < 0 ? bytes.length : newline;
      if (keep) {
        const copy = Math.min(prefix.length - used, end - cursor);
        bytes.copy(prefix, used, cursor, cursor + copy);
        used += copy;
        completePrefix &&= copy === end - cursor;
      }
      cursor = newline < 0 ? end : newline + 2;
      if (newline >= 0) break;
    }
    if (!keep) return '';
    if (newline >= 0 && completePrefix && used >= 2 && isUtf16Ascii(prefix, used - 2, 0x0d, le)) used -= 2;
    const decoder = new TextDecoder(encoding, {ignoreBOM: true});
    return decoder.decode(prefix.subarray(0, used), {stream: newline < 0 && scanLimited() && completePrefix});
  };

  let line = 1;
  while (line < offset && hasUnit()) {
    takeLine(false);
    line++;
  }
  if (!hasUnit()) {
    if (scanLimited())
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: `Offset ${offset} exceeds the 128 MiB streaming scan limit. Use a negative offset or grep to locate lines.`,
      };
    return pastEndOutcome(line - 1, offset);
  }

  const rows: string[] = [];
  let width = 0;
  let textBytes = 0;
  let lineClipped = false;
  let budgetReached = false;
  while (rows.length < limit && hasUnit()) {
    const nextWidth = Math.max(width, String(offset + rows.length).length);
    const overhead = nextWidth * (rows.length + 1) + 1 + (rows.length ? 1 : 0);
    if (textBytes + overhead > LIMITS.readOutputBytes) {
      budgetReached = true;
      break;
    }
    const lineText = takeLine(true);
    const text = clipReadLine(lineText);
    const cost = Buffer.byteLength(text, 'utf8') + 1 + (rows.length ? 1 : 0);
    if (textBytes + nextWidth * (rows.length + 1) + cost > LIMITS.readOutputBytes) {
      budgetReached = true;
      break;
    }
    rows.push(text);
    width = nextWidth;
    textBytes += cost;
    lineClipped ||= text !== lineText;
  }
  const more = budgetReached || hasUnit();
  const limited = scanLimited();
  const notes = [];
  if (offset < 0) notes.push('line numbers relative to EOF');
  if (tailLimited) notes.push('tail scan limited to 8 MiB');
  if (limited) notes.push('forward scan limited to 128 MiB');
  else if (more) notes.push(`continue with offset ${offset + rows.length}`);
  const footer = notes.length ? `\n\n[${notes.join('; ')}]` : '';
  const content = rows.map((text, index) => `${String(offset + index).padStart(width)}\t${text}`).join('\n');
  return {ok: true, content: content + footer, truncated: more || lineClipped || limited || tailLimited};
}
