import {isDigit, isHex} from './text-utils';

/**
 * Khớp ký tự hằng của Rust bắt đầu tại `start` (khi `line[start] === "'"`).
 * Trả về chỉ số dấu `'` đóng nếu hợp lệ, hoặc `-1` với lifetime của Rust (`'a`, `'static`, `'_`).
 */
export function matchRustCharLiteral(line: string, start: number): number {
  const next = line[start + 1];
  if (next === undefined || next === "'") return -1;
  if (next === '\\') {
    const esc = line[start + 2];
    if (esc === undefined) return -1;
    if (esc === 'x') {
      return isHex(line[start + 3]) && isHex(line[start + 4]) && line[start + 5] === "'" ? start + 5 : -1;
    }
    if (esc === 'u' && line[start + 3] === '{') {
      let j = start + 4;
      let digits = 0;
      while (j < line.length && (isHex(line[j]) || line[j] === '_') && digits <= 8) {
        if (isHex(line[j])) digits++;
        j++;
      }
      return digits >= 1 && digits <= 6 && line[j] === '}' && line[j + 1] === "'" ? j + 1 : -1;
    }
    return line[start + 3] === "'" ? start + 3 : -1;
  }
  const cp = line.codePointAt(start + 1);
  if (cp === undefined) return -1;
  const step = cp > 0xffff ? 2 : 1;
  return line[start + 1 + step] === "'" ? start + 1 + step : -1;
}

/** Bằng true khi dấu `'` tại `i` là ký tự phân tách chữ số C++14 (`1'000'000`, `0xDE'AD`, `0b1010'0101`). */
export function isCppDigitSeparator(line: string, i: number): boolean {
  if (i === 0 || i + 1 >= line.length) return false;
  const prev = line[i - 1]!;
  const next = line[i + 1]!;
  if (!isHex(prev) || !isHex(next)) return false;
  if (isDigit(prev)) return true;
  let j = i - 1;
  while (j > 0 && (isHex(line[j - 1]) || line[j - 1] === "'")) j--;
  return j >= 2 && line[j - 2] === '0' && (line[j - 1] === 'x' || line[j - 1] === 'X');
}

/**
 * Thử khớp biểu thức regex một dòng của JS/TS bắt đầu tại `line[start] === '/'`.
 * Trả về chỉ số kết thúc (gồm cả các cờ theo sau) hoặc `-1` nếu không có dấu `/` đóng trên dòng.
 */
export function matchJsRegexLiteral(line: string, start: number): number {
  let inClass = false;
  for (let j = start + 1; j < line.length; j++) {
    const ch = line[j]!;
    if (ch === '\\') {
      j++;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      continue;
    }
    if (ch === '/') {
      let end = j;
      while (end + 1 < line.length && /[a-zA-Z]/.test(line[end + 1]!)) end++;
      return end;
    }
  }
  return -1;
}

/** Kiểm tra xem `line` tại `i` có mở đầu chuỗi thô Rust không (`r"..."`, `r#"..."#`, `br#"..."#`, `cr#"..."#`). */
export function matchRustRawStringOpen(line: string, i: number): {openEnd: number; hashes: number} | null {
  if (i > 0 && /[A-Za-z0-9_]/.test(line[i - 1]!)) return null;
  let j = i;
  if ((line[j] === 'b' || line[j] === 'c') && line[j + 1] === 'r') j += 2;
  else if (line[j] === 'r') j += 1;
  else return null;
  let hashes = 0;
  while (j < line.length && line[j] === '#') {
    hashes++;
    j++;
  }
  if (line[j] !== '"') return null;
  return {openEnd: j, hashes};
}

/** Kiểm tra xem `line` tại `i` có mở đầu chuỗi thô C++ không (`R"delim(...)delim"`). */
export function matchCppRawStringOpen(line: string, i: number): {openEnd: number; delim: string} | null {
  if (line[i] !== 'R' || line[i + 1] !== '"') return null;
  if (i > 0 && /[A-Za-z0-9_]/.test(line[i - 1]!)) return null;
  let j = i + 2;
  const maxEnd = Math.min(line.length, j + 17);
  while (j < maxEnd && line[j] !== '(' && line[j] !== ' ' && line[j] !== '\t' && line[j] !== '\\' && line[j] !== ')') {
    j++;
  }
  if (j < maxEnd && line[j] === '(') return {openEnd: j, delim: line.slice(i + 2, j)};
  return null;
}
