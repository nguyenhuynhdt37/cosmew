import {type BigIntStats, fstatSync, readSync} from 'node:fs';
import {extname} from 'node:path';
import {contentHash, looksBinary, MAX_PATCH_FILE_BYTES, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import type {z} from 'zod';
import type {readInput} from '../builtin/read';
import {sniffMedia} from '../builtin/read-media';
import {decodeUtf16Bom, detectUtf16Head, hasUtf16Bom, type ReadOutcome} from '../builtin/read-utf16';
import {LIMITS} from '../limits';
import {summarizeRemainingSymbols} from './read-outline';

export type TextReadInput = z.infer<typeof readInput> & {force?: boolean};
export type ReadLine = {number: number; text: string; rendered: string};

export interface TextReadPage {
  outcome: Extract<ReadOutcome, {ok: true}>;
  lines: ReadLine[];
  footer: string;
  stamp: string;
  fileHash?: string;
  totalLines?: number;
  diskBytesSaved: number;
  eligible: boolean;
}

const HEAD = 8192;
const CHUNK = 64 * 1024;
const MAX_SCAN = 128 * 1024 * 1024;
// Three bytes per UTF-16 code unit, plus room for BOM, CR and a split code point.
const LINE_PREFIX = (LIMITS.lineChars + 2) * 3 + 3;
const lineMarker = '… [line truncated]';

function stamp(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function readAt(fd: number, buffer: Buffer, length: number, position: number): Buffer {
  let filled = 0;
  while (filled < length) {
    const count = readSync(fd, buffer, filled, length - filled, position + filled);
    if (count === 0) break;
    filled += count;
  }
  return buffer.subarray(0, filled);
}

function clipLine(text: string): string {
  return text.length <= LIMITS.lineChars
    ? text
    : text.slice(0, LIMITS.lineChars).replace(/[\uD800-\uDBFF]$/, '') + lineMarker;
}

function pastEnd(total: number, start: number): Extract<ReadOutcome, {ok: true}> {
  return {ok: true, content: `[file has ${total} lines; offset ${start} is past the end]`, truncated: false};
}

/** undefined delegates media, directories, notebooks and large tail scans to the existing reader. */
export function readTextPage(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  input: TextReadInput,
  redact: (text: string) => string,
  signal?: AbortSignal,
): TextReadPage | ReadOutcome | undefined {
  if (file.kind !== 'file' || extname(file.relative).toLowerCase() === '.ipynb') return;
  return workspace.openReadVerified(file, fd => {
    const opened = fstatSync(fd, {bigint: true});
    const size = Number(opened.size);
    const offset = input.offset ?? 1;
    if (offset < 0 && size > LIMITS.readFileBytes) return;
    let bytesRead = 0;
    let shortRead = false;
    const read = (buffer: Buffer, length: number, position: number) => {
      signal?.throwIfAborted();
      const bytes = readAt(fd, buffer, length, position);
      bytesRead += bytes.length;
      shortRead ||= bytes.length !== length;
      return bytes;
    };
    const headSize = size <= CHUNK ? size : HEAD;
    const head = read(Buffer.allocUnsafe(headSize), headSize, 0);
    if (sniffMedia(head)) return;
    const utf16Bom = hasUtf16Bom(head);
    const utf16 = utf16Bom ? detectUtf16Head(head, size) : undefined;
    if (utf16Bom ? !utf16 : looksBinary(head)) return {ok: false, code: 'BINARY_FILE'};

    const snapshot = stamp(opened);
    let page: TextReadPage | ReadOutcome;
    const editSnapshot = size <= MAX_PATCH_FILE_BYTES;
    if (utf16) {
      if (size > LIMITS.readFileBytes) return;
      const bytes =
        size <= head.length
          ? head
          : Buffer.concat([head, read(Buffer.allocUnsafe(size - head.length), size - head.length, head.length)]);
      const decoded = decodeUtf16Bom(bytes, size);
      if (!decoded) return {ok: false, code: 'BINARY_FILE'};
      if (input.column !== undefined) {
        const raw = decoded.text.split(/\r?\n/);
        if (raw.at(-1) === '') raw.pop();
        if (offset > raw.length) {
          page = {ok: false, code: 'INVALID_INPUT', message: `Line ${offset} is past the end of the file.`};
        } else {
          page = renderColumnPage(offset, raw[offset - 1]!, {start: input.column, redact});
        }
      } else {
        page = bufferedPageFromText(
          decoded.text,
          Buffer.from(decoded.text, 'utf8'),
          input,
          snapshot,
          file.relative,
          redact,
        );
      }
    } else if (input.column !== undefined) {
      page = streamPage(head, read, size, offset, 1, snapshot, {start: input.column, redact});
    } else if (size <= CHUNK || editSnapshot || offset < 0) {
      const bytes =
        size <= CHUNK
          ? head
          : Buffer.concat([head, read(Buffer.allocUnsafe(size - head.length), size - head.length, head.length)]);
      page = bufferedPage(bytes, input, snapshot, file.relative, redact);
    } else {
      page = streamPage(head, read, size, offset, input.limit ?? LIMITS.readLines, snapshot);
    }
    signal?.throwIfAborted();
    if (stamp(fstatSync(fd, {bigint: true})) !== snapshot || shortRead)
      return {ok: false, code: 'INVALID_INPUT', message: 'The file changed while reading. Retry the read.'};
    if ('outcome' in page && size <= LIMITS.readFileBytes) page.diskBytesSaved = Math.max(0, size - bytesRead);
    return page;
  });
}

function bufferedPage(
  bytes: Buffer,
  input: TextReadInput,
  snapshot: string,
  path: string,
  redact: (text: string) => string,
): TextReadPage {
  const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
  return bufferedPageFromText(text, bytes, input, snapshot, path, redact);
}

function bufferedPageFromText(
  text: string,
  bytes: Buffer,
  input: TextReadInput,
  snapshot: string,
  path: string,
  redact: (text: string) => string,
): TextReadPage {
  const raw = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (raw.at(-1) === '') raw.pop();
  const offset = input.offset ?? 1;
  const limit = input.limit ?? LIMITS.readLines;
  const start = offset < 0 ? Math.max(1, raw.length + offset + 1) : offset;
  const count = offset < 0 ? Math.min(limit, -offset) : limit;
  const selected = raw.slice(start - 1, start - 1 + count);
  const rows = selected.map(clipLine);
  const clipped = rows.some((line, index) => line !== selected[index]);
  const lines = renderRows(rows, start);
  const next = start + lines.length;
  const more = next <= raw.length;
  const outline = start === 1 && more ? summarizeRemainingSymbols(path, raw, next, redact) : '';
  const footer = more ? `\n\n[${raw.length} lines total; continue with offset ${next}${outline}]` : '';
  return {
    outcome: {
      ok: true,
      content:
        start > raw.length ? pastEnd(raw.length, start).content : lines.map(line => line.rendered).join('\n') + footer,
      truncated: more || clipped,
      ...(start <= raw.length || raw.length === 0 ? {bytes} : {}),
    },
    lines,
    footer,
    stamp: snapshot,
    fileHash: contentHash(text),
    totalLines: raw.length,
    diskBytesSaved: 0,
    eligible: !clipped,
  };
}

function renderRows(rows: string[], start: number): ReadLine[] {
  const width = String(start + rows.length - 1).length;
  const lines: ReadLine[] = [];
  let bytes = 0;
  for (const text of rows) {
    const number = start + lines.length;
    const rendered = `${String(number).padStart(width)}\t${text}`;
    bytes += Buffer.byteLength(rendered) + (lines.length ? 1 : 0);
    if (bytes > LIMITS.readOutputBytes) break;
    lines.push({number, text, rendered});
  }
  return lines;
}

function renderColumnPage(
  offset: number,
  text: string,
  column: {start: number; redact: (text: string) => string},
): ReadOutcome {
  const visible = column.redact(text);
  const start = column.start - 1;
  if (start >= Math.max(1, visible.length) || /^[\uDC00-\uDFFF]/.test(visible.slice(start, start + 1)))
    return {ok: false, code: 'INVALID_INPUT', message: 'Column is outside the line or splits a Unicode character.'};
  const section = visible.slice(start, start + LIMITS.lineChars).replace(/[\uD800-\uDBFF]$/, '');
  const next = start + section.length + 1;
  const more = next <= visible.length;
  const footer = more ? `\n\n[continue this line with offset ${offset}, column ${next}]` : '';
  return {ok: true, content: `${offset}\t${section}${footer}`, truncated: more};
}

function streamPage(
  head: Buffer,
  read: (buffer: Buffer, length: number, position: number) => Buffer,
  size: number,
  offset: number,
  limit: number,
  snapshot: string,
  column?: {start: number; redact: (text: string) => string},
): TextReadPage | ReadOutcome {
  const scanEnd = Math.min(size, MAX_SCAN);
  const buffer = Buffer.allocUnsafe(CHUNK);
  const prefix = column ? undefined : Buffer.allocUnsafe(LINE_PREFIX);
  const decoder = new TextDecoder('utf-8', {ignoreBOM: true});
  let chunk = head;
  let cursor = 0;
  let position = head.length;
  const hasByte = () => {
    if (cursor < chunk.length) return true;
    if (position >= scanEnd || chunk.length === 0) return false;
    chunk = read(buffer, Math.min(CHUNK, scanEnd - position), position);
    position += chunk.length;
    cursor = 0;
    return chunk.length > 0;
  };
  const scanLimited = () => position === scanEnd && scanEnd < size && cursor === chunk.length;
  const takeLine = (target: Buffer | undefined, first = false) => {
    let length = 0;
    let newline = false;
    let clipped = false;
    while (hasByte()) {
      const lf = chunk.indexOf(0x0a, cursor);
      const end = lf < 0 ? chunk.length : lf;
      if (target) {
        const copied = Math.min(target.length - length, end - cursor);
        chunk.copy(target, length, cursor, cursor + copied);
        length += copied;
        clipped ||= copied < end - cursor;
      }
      newline = lf >= 0;
      cursor = end + Number(newline);
      if (newline) break;
    }
    if (!target) return;
    if (newline && !clipped && target[length - 1] === 0x0d) length--;
    const limited = !newline && scanLimited();
    const text = decoder.decode(target.subarray(0, length), {stream: !clipped && limited});
    return first ? text.replace(/^\uFEFF/, '') : text;
  };
  const takeColumnLine = (first: boolean): string | undefined => {
    const parts: Buffer[] = [];
    let total = 0;
    let newline = false;
    while (hasByte()) {
      const lf = chunk.indexOf(0x0a, cursor);
      const end = lf < 0 ? chunk.length : lf;
      const span = end - cursor;
      if (total + span > LIMITS.readFileBytes + 1) {
        cursor = end + Number(lf >= 0);
        return;
      }
      if (span > 0) {
        parts.push(Buffer.from(chunk.subarray(cursor, end)));
        total += span;
      }
      newline = lf >= 0;
      cursor = end + Number(newline);
      if (newline) break;
    }
    if (!newline && scanLimited()) return;
    const lineBytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts, total);
    let length = lineBytes.length;
    if (newline && length > 0 && lineBytes[length - 1] === 0x0d) length--;
    if (length > LIMITS.readFileBytes) return;
    const text = decoder.decode(lineBytes.subarray(0, length));
    return first ? text.replace(/^\uFEFF/, '') : text;
  };
  let number = 1;
  while (number < offset && hasByte()) {
    takeLine(undefined);
    number++;
  }
  if (!hasByte()) {
    return scanLimited()
      ? {
          ok: false,
          code: 'FILE_TOO_LARGE',
          message: `Offset ${offset} exceeds the 128 MiB streaming scan limit. Use a negative offset or grep to locate lines.`,
        }
      : column
        ? {ok: false, code: 'INVALID_INPUT', message: `Line ${offset} is past the end of the file.`}
        : pastEnd(number - 1, offset);
  }

  if (column) {
    // Redact the whole bounded line before slicing so a credential spanning pages stays masked.
    const text = takeColumnLine(number === 1);
    if (text === undefined)
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: 'The line exceeds the 8 MiB column-read limit or crosses the 128 MiB scan boundary.',
      };
    return renderColumnPage(offset, text, column);
  }

  const rows: string[] = [];
  let clipped = false;
  let payloadBytes = 0;
  while (rows.length < limit && hasByte()) {
    const line = takeLine(prefix!, number === 1) ?? '';
    number++;
    const text = clipLine(line);
    clipped ||= text !== line;
    rows.push(text);
    payloadBytes += Buffer.byteLength(text) + 2;
    if (payloadBytes > LIMITS.readOutputBytes) break;
  }
  const lines = renderRows(rows, offset);
  const more = lines.length < rows.length || hasByte();
  const limited = scanLimited();
  const next = offset + lines.length;
  const footer = limited ? '\n\n[forward scan limited to 128 MiB]' : more ? `\n\n[continue with offset ${next}]` : '';
  return {
    outcome: {
      ok: true,
      content: lines.map(line => line.rendered).join('\n') + footer,
      truncated: more || clipped || limited,
    },
    lines,
    footer,
    stamp: snapshot,
    diskBytesSaved: 0,
    eligible: !clipped && !limited,
  };
}
