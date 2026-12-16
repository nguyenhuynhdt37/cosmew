/**
 * Vị trí LSP dùng dòng tính từ 0 và cột theo đơn vị mã UTF-16; tool của Cosmew dùng dòng tính từ 1
 * và cột theo code point tính từ 1 (khớp cách model đếm trên văn bản đã đọc). ADR 0043.
 */

/** Chuyển cột code point tính từ 1 trên `line` → offset ký tự UTF-16 tính từ 0. */
export function toUtf16Character(line: string, column: number): number {
  const clean = line.endsWith('\r') ? line.slice(0, -1) : line;
  let units = 0;
  let points = 0;
  for (const ch of clean) {
    if (points >= column - 1) break;
    units += ch.length;
    points++;
  }
  return units;
}

/** Chuyển offset ký tự UTF-16 tính từ 0 trên `line` → cột code point tính từ 1. */
export function toCodePointColumn(line: string, character: number): number {
  const clean = line.endsWith('\r') ? line.slice(0, -1) : line;
  let units = 0;
  let points = 0;
  for (const ch of clean) {
    if (units >= character) break;
    units += ch.length;
    points++;
  }
  return points + 1;
}

/** Offset trong `text` tương ứng với một vị trí LSP (đã kẹp trong biên). */
export function offsetAt(text: string, position: {line: number; character: number}): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let i = 0; i < Math.min(position.line, lines.length); i++) offset += lines[i]!.length + 1;
  const line = (lines[Math.min(position.line, lines.length - 1)] ?? '').replace(/\r$/, '');
  return Math.min(text.length, offset + Math.min(position.character, line.length));
}
