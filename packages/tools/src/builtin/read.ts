import {readdirSync, readSync} from 'node:fs';
import {basename, dirname, extname, join} from 'node:path';
import {z} from 'zod';
import type {Attachment} from '@cosmew/contracts';
import {readDecision, type ToolDispatcherOptions} from '../context';
import {WorkspaceDenied, looksBinary, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import {LIMITS, clipBytes} from '../limits';
import {
  MAX_ATTACHMENT_BYTES,
  MEDIA_SNIFF_BYTES,
  containsRegisteredSecret,
  mediaSummary,
  sniffMedia,
  validMedia,
} from './read-media';
import {renderNotebook} from './read-notebook';
import type {ReadCursorReceipt} from '../read-cursor';

export const readInput = z.strictObject({
  path: z.string().min(1).max(1024),
  /** 1-based first line/entry; negative reads the last N lines (OpenCode). */
  offset: z
    .number()
    .int()
    .refine(n => n !== 0)
    .optional(),
  limit: z.number().int().min(1).max(LIMITS.readLines).optional(),
  column: z.number().int().min(1).optional(),
  cursor: z.string().uuid().optional(),
});

export const readDescriptor = {
  name: 'read',
  description:
    'Read file/dir (external paths ask). Max 50 KiB, 1-based offset (-N: last N); clipped line: positive offset + column:1. Resume cursor with path+cursor only (even empty page) or restart. PNG/JPEG/GIF/WebP/PDF <=20 MiB; .ipynb cells.',
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string'},
      offset: {type: 'integer'},
      limit: {type: 'integer', minimum: 1, maximum: LIMITS.readLines},
      column: {type: 'integer', minimum: 1},
      cursor: {type: 'string'},
    },
    required: ['path'],
    additionalProperties: false,
  },
  capability: 'fs.read' as const,
  parallel: true,
};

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

type ReadInput = z.infer<typeof readInput>;

export type Utf16Encoding = 'utf-16le' | 'utf-16be';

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

const READ_CHUNK_BYTES = 64 * 1024;
const MAX_LARGE_FILE_SCAN_BYTES = 128 * 1024 * 1024;
const MAX_TAIL_SCAN_BYTES = 8 * 1024 * 1024;
// Up to three UTF-8 bytes per UTF-16 code unit, with room for a BOM and a split code point.
const LINE_PREFIX_BYTES = (LIMITS.lineChars + 2) * 3 + 3;

export function runRead(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  input: ReadInput,
  stateDirectory?: string,
  redact: (text: string) => string = text => text,
  readPolicy?: ToolDispatcherOptions['readPolicy'],
): ReadOutcome {
  if (file.kind === 'directory') return listDirectory(workspace, file, input, stateDirectory, readPolicy);
  const head = workspace.readBytes(file, MEDIA_SNIFF_BYTES);
  const media = sniffMedia(head.bytes);
  if (media) {
    if (head.size > MAX_ATTACHMENT_BYTES)
      return {ok: false, code: 'FILE_TOO_LARGE', message: `${file.relative} is larger than 20 MiB and was not read.`};
    const {bytes} = workspace.readBytes(file, MAX_ATTACHMENT_BYTES);
    // The file may have changed between the two reads; the attachment is what was actually read.
    // A file that only starts like media is binary; media holding a registered secret is refused.
    if (sniffMedia(bytes) !== media || !validMedia(bytes, media)) return {ok: false, code: 'BINARY_FILE'};
    if (containsRegisteredSecret(bytes, redact))
      return {
        ok: false,
        code: 'SECRET_IN_MEDIA',
        message: `${file.relative} contains a registered secret and was not attached.`,
      };
    return {
      ok: true,
      content: mediaSummary(file.relative, media, bytes.byteLength),
      truncated: false,
      attachments: [
        {mime: media, data: Buffer.from(bytes).toString('base64'), name: redact(basename(file.relative)).slice(0, 256)},
      ],
    };
  }
  const notebookFile = extname(file.relative).toLowerCase() === '.ipynb';
  if (!notebookFile && head.size > LIMITS.readFileBytes) return readLargeText(workspace, file, input);
  const {bytes, size} = workspace.readBytes(file, LIMITS.readFileBytes);
  // The size can change between the media sniff and the full read.
  if (size > LIMITS.readFileBytes)
    return notebookFile ? {ok: false, code: 'FILE_TOO_LARGE'} : readLargeText(workspace, file, input);
  const utf16Bom = hasUtf16Bom(bytes);
  const utf16 = utf16Bom ? decodeUtf16Bom(bytes, size) : undefined;
  if (utf16Bom ? !utf16 : looksBinary(bytes)) return {ok: false, code: 'BINARY_FILE'};
  const decoded = utf16 ? utf16.text : new TextDecoder().decode(bytes);
  const ledgerBytes = utf16 ? Buffer.from(decoded, 'utf8') : bytes;
  if (notebookFile) {
    const notebook = renderNotebook(decoded, file.relative, (data, mime) => {
      const raw = Buffer.from(data, 'base64');
      return validMedia(raw, mime) && !containsRegisteredSecret(raw, redact);
    });
    if (notebook.ok) {
      const page = pageLines(notebook.text, input);
      return {...page, bytes: ledgerBytes, ...(notebook.attachments.length ? {attachments: notebook.attachments} : {})};
    }
  }
  return {...pageLines(decoded, input, !notebookFile), bytes: ledgerBytes};
}

function clipLine(line: string): string {
  return line.length > LIMITS.lineChars
    ? line.slice(0, LIMITS.lineChars).replace(/[\uD800-\uDBFF]$/, '') + '… [line truncated]'
    : line;
}

function pastEnd(total: number, offset: number): {ok: true; content: string; truncated: false} {
  return {ok: true, content: `[file has ${total} lines; offset ${offset} is past the end]`, truncated: false};
}

function pageLines(
  text: string,
  input: ReadInput,
  reportLineClipping = false,
): {ok: true; content: string; truncated: boolean} {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const limit = input.limit ?? LIMITS.readLines;
  // Negative offset: the last N lines (OpenCode); N also caps the page.
  const start =
    input.offset !== undefined && input.offset < 0 ? Math.max(0, lines.length + input.offset) : (input.offset ?? 1) - 1;
  const count = input.offset !== undefined && input.offset < 0 ? Math.min(limit, -input.offset) : limit;
  if (start >= lines.length) return pastEnd(lines.length, start + 1);
  const width = String(Math.min(lines.length, start + count)).length;
  let lineClipped = false;
  const shown = lines.slice(start, start + count).map((line, i) => {
    const text = clipLine(line);
    lineClipped ||= text !== line;
    return `${String(start + i + 1).padStart(width)}\t${text}`;
  });
  // Page on whole numbered lines: a partial last line cannot be resumed by a line offset.
  // Individual lines are already bounded above, including their explicit truncation marker.
  const page: string[] = [];
  let bytes = 0;
  for (const line of shown) {
    const cost = Buffer.byteLength(line, 'utf8') + (page.length ? 1 : 0);
    if (bytes + cost > LIMITS.readOutputBytes) break;
    page.push(line);
    bytes += cost;
  }
  const nextLine = start + page.length + 1;
  const more = start + page.length < lines.length;
  const footer = more ? `\n\n[${lines.length} lines total; continue with offset ${nextLine}]` : '';
  return {ok: true, content: page.join('\n') + footer, truncated: more || (reportLineClipping && lineClipped)};
}

/** Fill a bounded positional read, including when readSync returns fewer bytes than requested. */
function readAt(fd: number, buffer: Buffer, length: number, position: number): number {
  let filled = 0;
  while (filled < length) {
    const read = readSync(fd, buffer, filled, length - filled, position + filled);
    if (!read) break;
    filled += read;
  }
  return filled;
}

function readLargeText(workspace: WorkspaceRoot, file: ResolvedPath, input: ReadInput): ReadOutcome {
  return workspace.openReadVerified(file, (fd, {size}) => {
    const head = Buffer.allocUnsafe(8192);
    const headBytes = head.subarray(0, readAt(fd, head, head.length, 0));
    const utf16Bom = hasUtf16Bom(headBytes);
    const utf16 = utf16Bom ? detectUtf16Head(headBytes, size) : undefined;
    if (utf16Bom ? !utf16 : looksBinary(headBytes)) return {ok: false, code: 'BINARY_FILE'};
    const offset = input.offset ?? 1;
    const limit = input.limit ?? LIMITS.readLines;
    if (utf16) {
      if (offset > 0) return streamUtf16Page(fd, size, 2, offset, limit, utf16);
      const tail = findUtf16Tail(fd, size, -offset, utf16);
      if (!tail)
        return {ok: false, code: 'INVALID_INPUT', message: 'The file changed while reading its tail. Retry the read.'};
      if (tail.lines === 0) {
        if (size <= 2) return pastEnd(0, 1);
        return {
          ok: false,
          code: 'FILE_TOO_LARGE',
          message: 'The final line exceeds the 8 MiB tail scan limit. Use a positive offset to read from the start.',
        };
      }
      return streamUtf16Page(fd, size, tail.position, -tail.lines, Math.min(limit, tail.lines), utf16, tail.limited);
    }
    if (offset > 0) return streamTextPage(fd, size, 0, offset, limit);

    const tail = findTail(fd, size, -offset);
    if (!tail)
      return {ok: false, code: 'INVALID_INPUT', message: 'The file changed while reading its tail. Retry the read.'};
    if (tail.lines === 0) {
      if (size === 0) return pastEnd(0, 1);
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: 'The final line exceeds the 8 MiB tail scan limit. Use a positive offset to read from the start.',
      };
    }
    return streamTextPage(fd, size, tail.position, -tail.lines, Math.min(limit, tail.lines), tail.limited);
  });
}

/** Find the first complete line of a suffix without retaining the scanned chunks. */
function findTail(
  fd: number,
  size: number,
  count: number,
): {position: number; lines: number; limited: boolean} | undefined {
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const floor = Math.max(0, size - MAX_TAIL_SCAN_BYTES);
  let lines = 0;
  let start = size;
  for (let end = size; end > floor;) {
    const position = Math.max(floor, end - chunk.length);
    const length = end - position;
    if (readAt(fd, chunk, length, position) !== length) return undefined;
    const bytes = chunk.subarray(0, length);
    // A terminal LF ends the last line. Only earlier LFs mark the start of a following line.
    let cursor = length - 1;
    if (end === size && bytes[cursor] === 0x0a) cursor--;
    while (cursor >= 0) {
      const newline = bytes.lastIndexOf(0x0a, cursor);
      if (newline < 0) break;
      start = position + newline + 1;
      if (++lines === count) return {position: start, lines, limited: false};
      cursor = newline - 1;
    }
    end = position;
  }
  if (floor === 0) return {position: 0, lines: size ? lines + 1 : 0, limited: false};
  // A window starting mid-line may also start mid-code-point. Only emit complete lines.
  return {position: start, lines, limited: true};
}

function streamTextPage(
  fd: number,
  size: number,
  position: number,
  offset: number,
  limit: number,
  tailLimited = false,
): ReadOutcome {
  const scanEnd = Math.min(size, position + MAX_LARGE_FILE_SCAN_BYTES);
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const prefix = Buffer.allocUnsafe(LINE_PREFIX_BYTES);
  const decoder = new TextDecoder('utf-8', {ignoreBOM: true});
  let bytes = chunk.subarray(0, 0);
  let cursor = 0;
  let nextChunk = position;
  let eof = false;
  const scanLimited = () => !eof && nextChunk === scanEnd && scanEnd < size && cursor === bytes.length;
  const hasByte = (): boolean => {
    if (cursor < bytes.length) return true;
    if (eof || nextChunk >= scanEnd) return false;
    const read = readSync(fd, chunk, 0, Math.min(chunk.length, scanEnd - nextChunk), nextChunk);
    bytes = chunk.subarray(0, read);
    cursor = 0;
    nextChunk += read;
    eof = read === 0;
    return !eof;
  };
  const takeLine = (keep: boolean): string => {
    const first = nextChunk - bytes.length + cursor === 0;
    let used = 0;
    let completePrefix = true;
    let newline = -1;
    while (hasByte()) {
      newline = bytes.indexOf(0x0a, cursor);
      const end = newline < 0 ? bytes.length : newline;
      if (keep) {
        const copy = Math.min(prefix.length - used, end - cursor);
        bytes.copy(prefix, used, cursor, cursor + copy);
        used += copy;
        completePrefix &&= copy === end - cursor;
      }
      cursor = newline < 0 ? end : newline + 1;
      if (newline >= 0) break;
    }
    if (!keep) return '';
    if (newline >= 0 && completePrefix && prefix[used - 1] === 0x0d) used--;
    // A scan cut can land inside a code point. At real EOF, preserve the normal decoder's behavior.
    const text = decoder.decode(prefix.subarray(0, used), {stream: newline < 0 && scanLimited() && completePrefix});
    return first ? text.replace(/^\uFEFF/, '') : text;
  };

  let line = 1;
  while (line < offset && hasByte()) {
    takeLine(false);
    line++;
  }
  if (!hasByte()) {
    if (scanLimited())
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: `Offset ${offset} exceeds the 128 MiB streaming scan limit. Use a negative offset or grep to locate lines.`,
      };
    return pastEnd(line - 1, offset);
  }

  const rows: string[] = [];
  let width = 0;
  let textBytes = 0;
  let lineClipped = false;
  let budgetReached = false;
  while (rows.length < limit && hasByte()) {
    const nextWidth = Math.max(width, String(offset + rows.length).length);
    const overhead = nextWidth * (rows.length + 1) + 1 + (rows.length ? 1 : 0);
    if (textBytes + overhead > LIMITS.readOutputBytes) {
      budgetReached = true;
      break;
    }
    const line = takeLine(true);
    const text = clipLine(line);
    const cost = Buffer.byteLength(text, 'utf8') + 1 + (rows.length ? 1 : 0);
    if (textBytes + nextWidth * (rows.length + 1) + cost > LIMITS.readOutputBytes) {
      budgetReached = true;
      break;
    }
    rows.push(text);
    width = nextWidth;
    textBytes += cost;
    lineClipped ||= text !== line;
  }
  const more = budgetReached || hasByte();
  const limited = scanLimited();
  const notes = [];
  if (offset < 0) notes.push('line numbers relative to EOF');
  if (tailLimited) notes.push('tail scan limited to 8 MiB');
  if (limited) notes.push('forward scan limited to 128 MiB');
  else if (more) notes.push(`continue with offset ${offset + rows.length}`);
  const footer = notes.length ? `\n\n[${notes.join('; ')}]` : '';
  const content = rows.map((text, index) => `${String(offset + index).padStart(width)}\t${text}`).join('\n');
  // A partial read provides no whole-file bytes for the edit freshness ledger.
  return {ok: true, content: content + footer, truncated: more || lineClipped || limited || tailLimited};
}

function isUtf16Ascii(bytes: Uint8Array, offset: number, code: number, le: boolean): boolean {
  return le ? bytes[offset] === code && bytes[offset + 1] === 0 : bytes[offset] === 0 && bytes[offset + 1] === code;
}

function findUtf16Tail(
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

function streamUtf16Page(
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
    return pastEnd(line - 1, offset);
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
    const text = clipLine(lineText);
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

/**
 * Directory listing (OpenCode `read` list page): directories first, then files, each sorted; `/`
 * marks directories. Entries policy denies (`.git`, Cosmew state) or symlinks pointing there or
 * outside the workspace are omitted.
 */
function listDirectory(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  input: z.infer<typeof readInput>,
  stateDirectory?: string,
  readPolicy?: ToolDispatcherOptions['readPolicy'],
): ReadOutcome {
  if (input.offset !== undefined && input.offset < 0)
    return {ok: false, code: 'INVALID_INPUT', message: 'A negative offset only works for files.'};
  let entries: {name: string; directory: boolean}[];
  try {
    entries = readdirSync(file.absolute, {withFileTypes: true}).flatMap(entry => {
      const relative = file.relative === '.' ? entry.name : `${file.relative}/${entry.name}`;
      let directory = entry.isDirectory();
      let targetRelative = relative;
      let targetAbsolute = join(file.absolute, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const resolved = workspace.resolve(relative, file.root === workspace.root ? [] : [file.root]);
          directory = resolved.kind === 'directory';
          targetRelative = resolved.relative;
          targetAbsolute = resolved.absolute;
        } catch {
          return [];
        }
      } else if (!directory && !entry.isFile()) return [];
      const suffix = directory ? '/' : '';
      const entryDecision = readDecision({stateDirectory, readPolicy}, relative + suffix, targetAbsolute);
      if (entryDecision.effect === 'deny') return [];
      if (targetRelative !== relative) {
        const targetDecision = readDecision({stateDirectory, readPolicy}, targetRelative + suffix, targetAbsolute);
        if (targetDecision.effect === 'deny') return [];
      }
      return [{name: entry.name, directory}];
    });
  } catch {
    throw new WorkspaceDenied('inaccessible');
  }
  entries.sort((a, b) => (a.directory === b.directory ? a.name.localeCompare(b.name) : a.directory ? -1 : 1));
  const offset = input.offset ?? 1;
  const limit = input.limit ?? LIMITS.readLines;
  const selected = entries.slice(offset - 1, offset - 1 + limit).map(e => e.name + (e.directory ? '/' : ''));
  // Page on whole entry lines so a byte cut never truncates an entry name or skips it on continuation.
  const page: string[] = [];
  const worstHeaderBytes = Buffer.byteLength(
    `Directory ${file.relative}: entries ${offset}-${offset + Math.max(0, selected.length - 1)} of ${entries.length}`,
    'utf8',
  );
  let bytes = worstHeaderBytes;
  for (const entry of selected) {
    const cost = Buffer.byteLength(entry, 'utf8') + 1;
    if (page.length > 0 && bytes + cost > LIMITS.readOutputBytes) break;
    page.push(entry);
    bytes += cost;
  }
  const header = page.length
    ? `Directory ${file.relative}: entries ${offset}-${offset + page.length - 1} of ${entries.length}`
    : `Directory ${file.relative}: ${entries.length} entries`;
  const clipped = clipBytes([header, ...page].join('\n'), LIMITS.readOutputBytes);
  const shown = page.length;
  const more = clipped.clipped || offset - 1 + shown < entries.length;
  return {
    ok: true,
    content: clipped.text + (more ? `\n\n[continue with offset ${offset + shown}]` : ''),
    truncated: more,
  };
}

const stem = (name: string) => name.slice(0, name.length - extname(name).length) || name;
function editDistance(a: string, b: string): number {
  let previous = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++)
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * One readable path the model probably meant (OpenCode `read` did-you-mean): the same name in
 * another case or extension, a small typo, or an absolute path written from the wrong root whose
 * tail exists in the workspace. Only a path whose read policy is plain allow is suggested, so a
 * suggestion never names Git internals, Cosmew state or a secret file.
 */
export function suggestReadPath(
  workspace: WorkspaceRoot,
  input: string,
  stateDirectory?: string,
  readPolicy?: ToolDispatcherOptions['readPolicy'],
): string | null {
  const allowed = (relative: string): string | null => {
    try {
      const resolved = workspace.resolve(relative);
      if (resolved.kind !== 'file') return null;
      return readDecision({stateDirectory, readPolicy}, resolved.relative, resolved.absolute).effect === 'allow'
        ? resolved.relative
        : null;
    } catch {
      return null;
    }
  };
  const normalized = input.replace(/\\/g, '/');
  if (normalized.startsWith('/') && !(normalized + '/').startsWith(workspace.root + '/')) {
    const parts = normalized.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const found = allowed(parts.slice(i).join('/'));
      if (found) return found;
    }
    return null;
  }
  let parent: ResolvedPath;
  try {
    parent = workspace.resolve(dirname(normalized) || '.');
  } catch {
    return null;
  }
  if (parent.kind !== 'directory') return null;
  const wanted = basename(normalized).normalize('NFC').toLowerCase();
  let names: string[];
  try {
    names = readdirSync(parent.absolute);
  } catch {
    return null;
  }
  const tier = (candidate: string): number | undefined => {
    const name = candidate.normalize('NFC').toLowerCase();
    if (name === wanted) return 1;
    if (stem(name) === stem(wanted)) return 2;
    const typos = stem(wanted).length < 5 ? 1 : 2;
    if (stem(wanted).length >= 3 && editDistance(stem(name), stem(wanted)) <= typos) return 3;
    return undefined;
  };
  const ranked = names
    .filter(name => name !== basename(normalized))
    .flatMap(name => {
      const rank = tier(name);
      return rank === undefined ? [] : [{name, rank}];
    })
    .sort((a, b) => a.rank - b.rank);
  const best = ranked[0];
  // Exactly one candidate at the best rank, or no suggestion at all.
  if (!best || ranked.filter(r => r.rank === best.rank).length !== 1) return null;
  return allowed(parent.relative === '.' ? best.name : `${parent.relative}/${best.name}`);
}
