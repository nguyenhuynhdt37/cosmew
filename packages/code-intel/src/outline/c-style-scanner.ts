import {
  isCppDigitSeparator,
  matchCppRawStringOpen,
  matchJsRegexLiteral,
  matchRustCharLiteral,
  matchRustRawStringOpen,
} from './c-style-literals';
import {MAX_LINE_SCAN_CHARS, REGEX_PRECEDING_KEYWORDS, isDigit} from './text-utils';

export type CStyleMode = 'ts' | 'go' | 'rust' | 'c-like' | 'php' | 'dart' | 'scala' | 'zig';

export interface CStyleScanState {
  blockCommentDepth: number;
  multilineQuote: null | 'ts-template' | 'go-raw' | 'triple-double' | 'triple-single' | 'rust-raw' | 'cpp-raw';
  rustRawHashes: number;
  cppRawDelim: string;
  templateExprDepths: number[];
  regexAllowed: boolean;
}

export function createCStyleState(): CStyleScanState {
  return {
    blockCommentDepth: 0,
    multilineQuote: null,
    rustRawHashes: 0,
    cppRawDelim: '',
    templateExprDepths: [],
    regexAllowed: true,
  };
}

export interface CStyleLineScan {
  braceDelta: number;
  parenDelta: number;
  sawOpenBrace: boolean;
  code: string;
  /** Ánh xạ từng chỉ số ký tự trong `code` sang chỉ số UTF-16 tương ứng trong `raw`. */
  rawOffsets: number[];
}

/**
 * Bộ tách từ theo dòng có trạng thái, duyệt một lượt O(n) cho họ C / TS / Go / Rust / PHP / Dart / Scala / Zig.
 * Bảo toàn comment nhiều dòng, chuỗi/template nhiều dòng, lifetime và chuỗi thô Rust,
 * dấu tách chữ số C++14, regex literal JS và ánh xạ offset chính xác từ code sang raw.
 */
export function scanCStyleLine(rawLine: string, state: CStyleScanState, mode: CStyleMode): CStyleLineScan {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  const supportsNestedComments = mode === 'rust' || mode === 'scala';
  const supportsBlockComments = mode !== 'zig';
  const supportsHashComment = mode === 'php';
  const supportsTripleDouble = mode === 'c-like' || mode === 'dart' || mode === 'scala';
  const supportsTripleSingle = mode === 'dart';

  let quote: '"' | "'" | null = null;
  let braceDelta = 0;
  let parenDelta = 0;
  let sawOpenBrace = false;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  const pushChar = (ch: string, rawIdx: number) => {
    chars.push(ch);
    rawOffsets.push(rawIdx);
  };

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const next = line[i + 1];

    // 1. Comment khối đang mở (vắt nhiều dòng, có thể lồng nhau).
    if (state.blockCommentDepth > 0) {
      if (supportsNestedComments && ch === '/' && next === '*') {
        state.blockCommentDepth++;
        i++;
      } else if (ch === '*' && next === '/') {
        state.blockCommentDepth--;
        i++;
      }
      continue;
    }

    // 2. Chuỗi / template literal nhiều dòng đang mở.
    if (state.multilineQuote !== null) {
      if (state.multilineQuote === 'ts-template') {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '`') {
          state.multilineQuote = null;
          state.regexAllowed = false;
          continue;
        }
        if (ch === '$' && next === '{') {
          state.multilineQuote = null;
          state.templateExprDepths.push(0);
          state.regexAllowed = true;
          i++;
          continue;
        }
        continue;
      }
      if (state.multilineQuote === 'go-raw') {
        // Chuỗi thô trong Go KHÔNG hỗ trợ ký tự thoát bằng dấu gạch chéo ngược.
        if (ch === '`') state.multilineQuote = null;
        continue;
      }
      if (state.multilineQuote === 'triple-double') {
        if (ch === '\\' && mode !== 'scala') {
          i++;
          continue;
        }
        if (ch === '"' && next === '"' && line[i + 2] === '"') {
          state.multilineQuote = null;
          i += 2;
        }
        continue;
      }
      if (state.multilineQuote === 'triple-single') {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === "'" && next === "'" && line[i + 2] === "'") {
          state.multilineQuote = null;
          i += 2;
        }
        continue;
      }
      if (state.multilineQuote === 'rust-raw') {
        if (ch === '"') {
          let hashes = 0;
          while (hashes < state.rustRawHashes && line[i + 1 + hashes] === '#') hashes++;
          if (hashes === state.rustRawHashes) {
            state.multilineQuote = null;
            i += hashes;
          }
        }
        continue;
      }
      if (state.multilineQuote === 'cpp-raw') {
        if (ch === ')' && line.startsWith(`${state.cppRawDelim}"`, i + 1)) {
          state.multilineQuote = null;
          i += state.cppRawDelim.length + 1;
        }
        continue;
      }
    }

    // 3. Chuỗi trích dẫn một dòng / ký tự hằng đang mở.
    if (quote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
        state.regexAllowed = false;
      }
      continue;
    }

    // 4. Chuỗi hằng nhiều dòng của Zig (`\\...` tới cuối dòng).
    if (mode === 'zig' && ch === '\\' && next === '\\') break;

    // 5. Comment một dòng và comment khối.
    if (ch === '/' && next === '/') break;
    if (supportsHashComment && ch === '#') break;
    if (supportsBlockComments && ch === '/' && next === '*') {
      state.blockCommentDepth = 1;
      i++;
      continue;
    }

    // 6. Thẻ đóng JSX `</` trong JS/TS không bao giờ được hiểu nhầm là `<` cộng regex `/.../`.
    if (mode === 'ts' && ch === '<' && next === '/') {
      pushChar('<', i);
      pushChar('/', i + 1);
      state.regexAllowed = false;
      i++;
      continue;
    }

    // 7. Biểu thức regex literal của JS/TS (`/"/`, `/'/`, `/[{}]/`).
    if (mode === 'ts' && ch === '/' && state.regexAllowed) {
      const regexEnd = matchJsRegexLiteral(line, i);
      if (regexEnd > i) {
        pushChar(' ', i);
        state.regexAllowed = false;
        i = regexEnd;
        continue;
      }
    }

    // 8. Chuỗi thô của Rust `r#"..."#`.
    if (mode === 'rust' && (ch === 'r' || ch === 'b' || ch === 'c')) {
      const rawOpen = matchRustRawStringOpen(line, i);
      if (rawOpen) {
        state.multilineQuote = 'rust-raw';
        state.rustRawHashes = rawOpen.hashes;
        pushChar('"', i);
        i = rawOpen.openEnd;
        continue;
      }
    }

    // 9. Chuỗi thô của C++ `R"delim(...)delim"`.
    if (mode === 'c-like' && ch === 'R' && next === '"') {
      const cppRaw = matchCppRawStringOpen(line, i);
      if (cppRaw) {
        state.multilineQuote = 'cpp-raw';
        state.cppRawDelim = cppRaw.delim;
        pushChar('"', i);
        i = cppRaw.openEnd;
        continue;
      }
    }

    // 10. Chuỗi ba dấu nháy kép trong Java/Kotlin/C#/Swift/Dart/Scala.
    if (supportsTripleDouble && ch === '"' && next === '"' && line[i + 2] === '"') {
      state.multilineQuote = 'triple-double';
      pushChar('"', i);
      i += 2;
      continue;
    }
    if (supportsTripleSingle && ch === "'" && next === "'" && line[i + 2] === "'") {
      state.multilineQuote = 'triple-single';
      pushChar("'", i);
      i += 2;
      continue;
    }

    // 11. Chuỗi dấu backtick: template literal của TS so với chuỗi thô của Go.
    if (ch === '`' && (mode === 'ts' || mode === 'go')) {
      state.multilineQuote = mode === 'ts' ? 'ts-template' : 'go-raw';
      pushChar('`', i);
      continue;
    }

    // 12. Phân biệt dấu nháy đơn trong Rust: ký tự hằng so với lifetime (`'a`, `'static`, `'_`).
    if (mode === 'rust' && ch === "'") {
      const charEnd = matchRustCharLiteral(line, i);
      if (charEnd > i) {
        pushChar("'", i);
        i = charEnd;
        continue;
      }
      // Lifetime hoặc nhãn: giữ `'` như một token cú pháp bình thường.
      pushChar("'", i);
      continue;
    }

    // 13. Dấu tách chữ số C++14 (`1'000'000`, `0xFF'FF`) không được mở ký tự hằng.
    if (mode === 'c-like' && ch === "'" && isCppDigitSeparator(line, i)) {
      pushChar("'", i);
      continue;
    }

    // 14. Chuỗi trích dẫn một dòng tiêu chuẩn.
    if (ch === '"' || ch === "'") {
      quote = ch;
      pushChar(ch, i);
      continue;
    }

    // 15. Dấu ngoặc nhọn và dấu `}` đóng biểu thức template.
    if (ch === '{') {
      if (state.templateExprDepths.length > 0) {
        state.templateExprDepths[state.templateExprDepths.length - 1]!++;
      }
      braceDelta++;
      sawOpenBrace = true;
      state.regexAllowed = true;
      pushChar(ch, i);
      continue;
    }
    if (ch === '}') {
      if (state.templateExprDepths.length > 0) {
        const top = state.templateExprDepths[state.templateExprDepths.length - 1]!;
        if (top === 0) {
          state.templateExprDepths.pop();
          state.multilineQuote = 'ts-template';
          continue;
        }
        state.templateExprDepths[state.templateExprDepths.length - 1] = top - 1;
      }
      braceDelta--;
      state.regexAllowed = true;
      pushChar(ch, i);
      continue;
    }

    if (ch === '(') parenDelta++;
    else if (ch === ')') parenDelta--;

    // 16. Theo dõi `regexAllowed` cho JS/TS mà không cấp phát bộ nhớ theo từng ký tự.
    if (mode === 'ts') {
      if (ch === ' ' || ch === '\t') {
        // khoảng trắng giữ nguyên `regexAllowed`
      } else if (/[A-Za-z_$]/.test(ch)) {
        let end = i;
        while (end + 1 < line.length && /[A-Za-z0-9_$]/.test(line[end + 1]!)) end++;
        const word = line.slice(i, end + 1);
        for (let k = i; k <= end; k++) pushChar(line[k]!, k);
        state.regexAllowed = REGEX_PRECEDING_KEYWORDS.has(word);
        i = end;
        continue;
      } else if (isDigit(ch)) {
        state.regexAllowed = false;
      } else if (ch === ')' || ch === ']') {
        state.regexAllowed = false;
      } else {
        state.regexAllowed = true;
      }
    }

    pushChar(ch, i);
  }

  // Cắt khoảng trắng đầu/cuối trong khi vẫn bảo toàn chính xác ánh xạ rawOffsets.
  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {
    braceDelta,
    parenDelta,
    sawOpenBrace,
    code: chars.slice(start, end).join(''),
    rawOffsets: rawOffsets.slice(start, end),
  };
}
