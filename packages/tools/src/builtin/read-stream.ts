import {readSync} from 'node:fs';
import {looksBinary, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import {LIMITS} from '../limits';
import {
  clipReadLine,
  detectUtf16Head,
  findUtf16Tail,
  hasUtf16Bom,
  MAX_LARGE_FILE_SCAN_BYTES,
  MAX_TAIL_SCAN_BYTES,
  pastEndOutcome,
  READ_CHUNK_BYTES,
  readAt,
  streamUtf16Page,
  type ReadOutcome,
} from './read-utf16';

// Tối đa ba byte UTF-8 cho mỗi đơn vị mã UTF-16, chừa chỗ cho BOM và điểm mã bị tách.
const LINE_PREFIX_BYTES = (LIMITS.lineChars + 2) * 3 + 3;

export function readLargeText(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  input: {offset?: number; limit?: number},
): ReadOutcome {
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
        if (size <= 2) return pastEndOutcome(0, 1);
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
      if (size === 0) return pastEndOutcome(0, 1);
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        message: 'The final line exceeds the 8 MiB tail scan limit. Use a positive offset to read from the start.',
      };
    }
    return streamTextPage(fd, size, tail.position, -tail.lines, Math.min(limit, tail.lines), tail.limited);
  });
}

/** Tìm dòng hoàn chỉnh đầu tiên của phần hậu tố mà không giữ lại các mảnh đã quét. */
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
    // Ký tự LF cuối cùng kết thúc dòng cuối; chỉ các LF trước đó mới đánh dấu đầu dòng kế tiếp.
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
  // Cửa sổ bắt đầu giữa dòng cũng có thể rơi vào giữa một điểm mã. Chỉ xuất các dòng hoàn chỉnh.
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
    // Điểm cắt quét có thể rơi vào giữa điểm mã. Tại EOF thực, giữ nguyên hành vi bộ giải mã thường.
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
    return pastEndOutcome(line - 1, offset);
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
    const text = clipReadLine(line);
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
  // Đọc một phần không cung cấp trọn byte tệp cho sổ theo dõi độ mới khi chỉnh sửa.
  return {ok: true, content: content + footer, truncated: more || lineClipped || limited || tailLimited};
}
