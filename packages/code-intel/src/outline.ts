import {extname} from 'node:path';

export type StaticSymbolKind =
  | 'Module'
  | 'Namespace'
  | 'Class'
  | 'Interface'
  | 'Struct'
  | 'Enum'
  | 'Type'
  | 'Trait'
  | 'Function'
  | 'Method'
  | 'Constant'
  | 'Variable';

export interface StaticSymbol {
  name: string;
  kind: StaticSymbolKind;
  /** 1-based line number. */
  line: number;
  /** 1-based Unicode code-point column of the symbol name or declaration. */
  column: number;
  exported: boolean;
  /** Concise single-line declaration preview, bounded to <= 120 chars. */
  signature?: string;
  children?: StaticSymbol[];
}

export type OutlineLanguage =
  | 'ts'
  | 'python'
  | 'go'
  | 'rust'
  | 'c-like'
  | 'ruby'
  | 'php'
  | 'dart'
  | 'elixir'
  | 'scala'
  | 'zig'
  | 'lua'
  | 'shell'
  | 'sql'
  | 'sfc';

const EXTENSION_LANGUAGE: Readonly<Record<string, OutlineLanguage>> = {
  '.ts': 'ts',
  '.tsx': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.js': 'ts',
  '.jsx': 'ts',
  '.mjs': 'ts',
  '.cjs': 'ts',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'c-like',
  '.kt': 'c-like',
  '.kts': 'c-like',
  '.cs': 'c-like',
  '.cpp': 'c-like',
  '.cc': 'c-like',
  '.cxx': 'c-like',
  '.c': 'c-like',
  '.h': 'c-like',
  '.hpp': 'c-like',
  '.hh': 'c-like',
  '.hxx': 'c-like',
  '.swift': 'c-like',
  '.rb': 'ruby',
  '.rake': 'ruby',
  '.gemspec': 'ruby',
  '.php': 'php',
  '.dart': 'dart',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.scala': 'scala',
  '.zig': 'zig',
  '.lua': 'lua',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.sql': 'sql',
  '.vue': 'sfc',
  '.svelte': 'sfc',
};

const MAX_SIGNATURE_CHARS = 120;
const MAX_LINE_SCAN_CHARS = 4096;

const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'catch',
  'try',
  'finally',
  'return',
  'throw',
  'new',
  'super',
  'typeof',
  'instanceof',
  'delete',
  'void',
  'await',
  'yield',
  'import',
  'export',
  'from',
  'default',
  'in',
  'of',
  'break',
  'continue',
  'with',
  'debugger',
  'static',
  'constructor',
  'using',
  'typedef',
  'sizeof',
  'decltype',
  'co_return',
  'co_await',
  'co_yield',
  'namespace',
  'when',
  'guard',
  'repeat',
  'assert',
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'yield',
  'await',
  'new',
  'else',
  'do',
  'instanceof',
]);

export function detectOutlineLanguage(filePath: string): OutlineLanguage | null {
  const ext = extname(filePath).toLowerCase();
  return Object.hasOwn(EXTENSION_LANGUAGE, ext) ? EXTENSION_LANGUAGE[ext]! : null;
}

export function supportsStaticOutline(filePath: string): boolean {
  return detectOutlineLanguage(filePath) !== null;
}

function compactSignature(line: string): string {
  const trimmed = line.trim().replace(/\s+/g, ' ');
  return trimmed.length <= MAX_SIGNATURE_CHARS ? trimmed : `${trimmed.slice(0, MAX_SIGNATURE_CHARS - 1)}…`;
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isHex(ch: string | undefined): boolean {
  return ch !== undefined && ((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F'));
}

function codePointColumnAt(raw: string, rawIndex: number): number {
  if (rawIndex <= 0) return 1;
  return [...raw.slice(0, rawIndex)].length + 1;
}

function findWordColumn(raw: string, name: string, fromIndex = 0): number {
  if (!name) return 1;
  const checkStart = isIdentChar(name[0]);
  const checkEnd = isIdentChar(name[name.length - 1]);
  let pos = Math.max(0, fromIndex);
  while (pos <= raw.length - name.length) {
    const idx = raw.indexOf(name, pos);
    if (idx < 0) break;
    const prevOk = !checkStart || !isIdentChar(raw[idx - 1]);
    const nextOk = !checkEnd || !isIdentChar(raw[idx + name.length]);
    if (prevOk && nextOk) return codePointColumnAt(raw, idx);
    pos = idx + 1;
  }
  const fallback = raw.indexOf(name, Math.max(0, fromIndex));
  if (fallback >= 0) return codePointColumnAt(raw, fallback);
  const anywhere = raw.indexOf(name);
  return anywhere >= 0 ? codePointColumnAt(raw, anywhere) : 1;
}

function columnFromCodeOffset(
  raw: string,
  rawOffsets: readonly number[],
  codeIndex: number,
  fallbackName: string,
): number {
  const rawIndex = rawOffsets[codeIndex];
  if (rawIndex !== undefined) return codePointColumnAt(raw, rawIndex);
  return findWordColumn(raw, fallbackName, rawOffsets[0] ?? 0);
}

function columnOfGroup(
  raw: string,
  rawOffsets: readonly number[],
  baseCodeOffset: number,
  match: RegExpExecArray,
  groupIndex: number,
): number {
  const span = match.indices?.[groupIndex];
  if (span) {
    const rawPos = rawOffsets[baseCodeOffset + span[0]];
    if (rawPos !== undefined) return codePointColumnAt(raw, rawPos);
  }
  const name = match[groupIndex] ?? '';
  const searchFrom = rawOffsets[baseCodeOffset + match.index] ?? rawOffsets[baseCodeOffset] ?? 0;
  return findWordColumn(raw, name, searchFrom);
}

type CStyleMode = 'ts' | 'go' | 'rust' | 'c-like' | 'php' | 'dart' | 'scala' | 'zig';

interface CStyleScanState {
  blockCommentDepth: number;
  multilineQuote: null | 'ts-template' | 'go-raw' | 'triple-double' | 'triple-single' | 'rust-raw' | 'cpp-raw';
  rustRawHashes: number;
  cppRawDelim: string;
  templateExprDepths: number[];
  regexAllowed: boolean;
}

function createCStyleState(): CStyleScanState {
  return {
    blockCommentDepth: 0,
    multilineQuote: null,
    rustRawHashes: 0,
    cppRawDelim: '',
    templateExprDepths: [],
    regexAllowed: true,
  };
}

interface CStyleLineScan {
  braceDelta: number;
  parenDelta: number;
  sawOpenBrace: boolean;
  code: string;
  /** Maps each character index in `code` to its UTF-16 index in `raw`. */
  rawOffsets: number[];
}

/**
 * Matches a Rust character literal starting at `start` (where `line[start] === "'"`).
 * Returns the index of the closing `'` if valid, or `-1` for Rust lifetimes (`'a`, `'static`, `'_`).
 */
function matchRustCharLiteral(line: string, start: number): number {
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

/** True when `'` at `i` is a C++14 digit separator (`1'000'000`, `0xDE'AD`, `0b1010'0101`). */
function isCppDigitSeparator(line: string, i: number): boolean {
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
 * Try to match a single-line JS/TS regex literal starting at `line[start] === '/'`.
 * Returns the end index (inclusive of trailing flags) or `-1` if no closing `/` exists on the line.
 */
function matchJsRegexLiteral(line: string, start: number): number {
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

/** Check if `line` at `i` starts a Rust raw string (`r"..."`, `r#"..."#`, `br#"..."#`, `cr#"..."#`). */
function matchRustRawStringOpen(line: string, i: number): {openEnd: number; hashes: number} | null {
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

/** Check if `line` at `i` starts a C++ raw string (`R"delim(...)delim"`). */
function matchCppRawStringOpen(line: string, i: number): {openEnd: number; delim: string} | null {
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

/**
 * Stateful O(n) single-pass line lexer for C-family / TS / Go / Rust / PHP / Dart / Scala / Zig.
 * Preserves cross-line comments, multi-line strings/templates, Rust lifetimes/raw strings,
 * C++14 digit separators, JS regex literals, and accurate code-to-raw offset mapping.
 */
function scanCStyleLine(rawLine: string, state: CStyleScanState, mode: CStyleMode): CStyleLineScan {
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

    // 1. Active block comment (cross-line, optionally nested).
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

    // 2. Active cross-line string / template literal.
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
        // Go raw strings have NO backslash escapes.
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

    // 3. Active single-line quoted string / char literal.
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

    // 4. Zig multi-line string literal (`\\...` to end of line).
    if (mode === 'zig' && ch === '\\' && next === '\\') break;

    // 5. Line & block comments.
    if (ch === '/' && next === '/') break;
    if (supportsHashComment && ch === '#') break;
    if (supportsBlockComments && ch === '/' && next === '*') {
      state.blockCommentDepth = 1;
      i++;
      continue;
    }

    // 6. JS/TS JSX closing tag `</` must never be misread as `<` + regex `/.../`.
    if (mode === 'ts' && ch === '<' && next === '/') {
      pushChar('<', i);
      pushChar('/', i + 1);
      state.regexAllowed = false;
      i++;
      continue;
    }

    // 7. JS/TS regex literal (`/"/`, `/'/`, `/[{}]/`).
    if (mode === 'ts' && ch === '/' && state.regexAllowed) {
      const regexEnd = matchJsRegexLiteral(line, i);
      if (regexEnd > i) {
        pushChar(' ', i);
        state.regexAllowed = false;
        i = regexEnd;
        continue;
      }
    }

    // 8. Rust raw string literals `r#"..."#`.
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

    // 9. C++ raw string literals `R"delim(...)delim"`.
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

    // 10. Triple-quoted strings in Java/Kotlin/C#/Swift/Dart/Scala.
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

    // 11. Backtick strings: TS template literal vs Go raw string.
    if (ch === '`' && (mode === 'ts' || mode === 'go')) {
      state.multilineQuote = mode === 'ts' ? 'ts-template' : 'go-raw';
      pushChar('`', i);
      continue;
    }

    // 12. Rust single-quote disambiguation: char literal vs lifetime (`'a`, `'static`, `'_`).
    if (mode === 'rust' && ch === "'") {
      const charEnd = matchRustCharLiteral(line, i);
      if (charEnd > i) {
        pushChar("'", i);
        i = charEnd;
        continue;
      }
      // Lifetime or label: keep `'` as normal syntax token.
      pushChar("'", i);
      continue;
    }

    // 13. C++14 digit separator (`1'000'000`, `0xFF'FF`) must not open a char literal.
    if (mode === 'c-like' && ch === "'" && isCppDigitSeparator(line, i)) {
      pushChar("'", i);
      continue;
    }

    // 14. Standard single-line quotes.
    if (ch === '"' || ch === "'") {
      quote = ch;
      pushChar(ch, i);
      continue;
    }

    // 15. Braces & template expression closing `}`.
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

    // 16. Track `regexAllowed` for JS/TS without allocating per character.
    if (mode === 'ts') {
      if (ch === ' ' || ch === '\t') {
        // whitespace preserves `regexAllowed`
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

  // Trim leading/trailing whitespace while preserving exact rawOffsets mapping.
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

interface PendingContainer {
  symbol: StaticSymbol;
  ownerDepth: number;
}

function registerContainer(
  containers: {symbol: StaticSymbol; bodyDepth: number}[],
  sym: StaticSymbol,
  startDepth: number,
  scanned: CStyleLineScan,
): PendingContainer | null {
  if (scanned.braceDelta > 0) {
    containers.push({symbol: sym, bodyDepth: startDepth + 1});
    return null;
  }
  if (scanned.braceDelta === 0) {
    if (scanned.sawOpenBrace && /}\s*;?$/.test(scanned.code)) return null;
    if (/;\s*$/.test(scanned.code)) return null;
    return {symbol: sym, ownerDepth: startDepth};
  }
  return null;
}

const DECLARATION_START_RE =
  /^(?:(?:export|declare|public|private|fileprivate|protected|internal|open|sealed|abstract|final|case|data|pub|unsafe|async|static|override|virtual|inline|constexpr|suspend|implicit|lazy|given|readonly|extern)\s+)*(?:class|interface|struct|enum|record|protocol|trait|object|namespace|module|impl|type|function|func|fun|fn|def|const|let|var|val|mixin|extension|typedef|package|import|template)\b/;

function advancePendingContainer(
  pending: PendingContainer | null,
  containers: {symbol: StaticSymbol; bodyDepth: number}[],
  startDepth: number,
  scanned: CStyleLineScan,
): {pending: PendingContainer | null; opened: boolean} {
  if (!pending) return {pending: null, opened: false};
  if (!scanned.code) return {pending, opened: false};
  if (startDepth < pending.ownerDepth) return {pending: null, opened: false};
  if (startDepth !== pending.ownerDepth) return {pending, opened: false};
  if (DECLARATION_START_RE.test(scanned.code)) return {pending: null, opened: false};
  if (scanned.braceDelta > 0) {
    containers.push({symbol: pending.symbol, bodyDepth: startDepth + 1});
    return {pending: null, opened: true};
  }
  if (scanned.braceDelta === 0 && scanned.sawOpenBrace && /}\s*;?$/.test(scanned.code)) {
    return {pending: null, opened: false};
  }
  if (/;\s*$/.test(scanned.code) && scanned.parenDelta <= 0) {
    return {pending: null, opened: false};
  }
  return {pending, opened: false};
}

/**
 * Linear-time O(n) check whether the remainder after `const|let|var <name>` initializes a
 * function or arrow function (handles type annotations, nested default calls, generics, return types).
 */
function isTsFunctionInitializer(rest: string): boolean {
  let i = 0;
  const len = rest.length;
  const skipWs = () => {
    while (i < len && (rest[i] === ' ' || rest[i] === '\t')) i++;
  };

  skipWs();
  // Optional `: TypeAnnotation` before `=`
  if (rest[i] === ':') {
    i++;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let angle = 0;
    while (i < len) {
      const ch = rest[i]!;
      const next = rest[i + 1];
      if (ch === '(') paren++;
      else if (ch === ')' && paren > 0) paren--;
      else if (ch === '[') bracket++;
      else if (ch === ']' && bracket > 0) bracket--;
      else if (ch === '{') brace++;
      else if (ch === '}' && brace > 0) brace--;
      else if (ch === '<') angle++;
      else if (ch === '>' && rest[i - 1] !== '=' && angle > 0) angle--;
      else if (paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
        if (ch === '=' && next !== '>' && next !== '=') break;
        if (ch === ';') return false;
      }
      i++;
    }
  }

  skipWs();
  if (rest[i] !== '=' || rest[i + 1] === '=' || rest[i + 1] === '>') return false;
  i++;
  skipWs();

  if (rest.startsWith('async', i) && !isIdentChar(rest[i + 5])) {
    i += 5;
    skipWs();
  }

  if (rest.startsWith('function', i) && !isIdentChar(rest[i + 8])) return true;

  // Optional generic parameters `<T, U = ...>` before `(`
  if (rest[i] === '<') {
    let angle = 1;
    let j = i + 1;
    while (j < len && angle > 0) {
      const ch = rest[j]!;
      if (ch === '<') angle++;
      else if (ch === '>' && rest[j - 1] !== '=') angle--;
      else if (ch === ';') return false;
      j++;
    }
    if (angle === 0) {
      i = j;
      skipWs();
    }
  }

  // Parameter list `(...)` followed by optional `: ReturnType` and `=>`
  if (rest[i] === '(') {
    let paren = 1;
    i++;
    while (i < len && paren > 0) {
      const ch = rest[i]!;
      if (ch === '(') paren++;
      else if (ch === ')') paren--;
      i++;
    }
    if (paren !== 0) return false;
    skipWs();
    if (rest[i] === ':') {
      i++;
      let p = 0;
      let b = 0;
      let br = 0;
      let a = 0;
      while (i < len) {
        const ch = rest[i]!;
        const next = rest[i + 1];
        if (p === 0 && b === 0 && br === 0 && a === 0) {
          if (ch === '=' && next === '>') return true;
          if (ch === ';') return false;
        }
        if (ch === '(') p++;
        else if (ch === ')' && p > 0) p--;
        else if (ch === '[') b++;
        else if (ch === ']' && b > 0) b--;
        else if (ch === '{') br++;
        else if (ch === '}' && br > 0) br--;
        else if (ch === '<') a++;
        else if (ch === '>' && rest[i - 1] !== '=' && a > 0) a--;
        i++;
      }
      return false;
    }
    return rest[i] === '=' && rest[i + 1] === '>';
  }

  // Single unparenthesized parameter `x => ...`
  if (i < len && /[A-Za-z_$]/.test(rest[i]!)) {
    while (i < len && /[A-Za-z0-9_$]/.test(rest[i]!)) i++;
    skipWs();
    return rest[i] === '=' && rest[i + 1] === '>';
  }

  return false;
}

function extractTsOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'ts');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const activeContainer = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atTopLevel =
        startDepth === 0 || (activeContainer?.symbol.kind === 'Namespace' && startDepth === activeContainer.bodyDepth);

      if (atTopLevel) {
        const decl = matchTsTopLevel(code, raw, scanned.rawOffsets, i + 1);
        if (decl) {
          if (activeContainer && activeContainer.symbol.kind === 'Namespace') {
            (activeContainer.symbol.children ??= []).push(decl);
          } else {
            root.push(decl);
          }
          if (decl.kind === 'Class' || decl.kind === 'Namespace') {
            pending = registerContainer(containers, decl, startDepth, scanned);
          }
        }
      } else if (
        activeContainer &&
        activeContainer.symbol.kind === 'Class' &&
        startDepth === activeContainer.bodyDepth
      ) {
        const member = matchTsClassMember(code, raw, scanned.rawOffsets, i + 1);
        if (member) {
          (activeContainer.symbol.children ??= []).push(member);
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

function matchTsTopLevel(code: string, raw: string, rawOffsets: readonly number[], line: number): StaticSymbol | null {
  const exported = /^export\s+/.test(code);
  const prefixMatch = /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?/.exec(code);
  const bodyOffset = prefixMatch ? prefixMatch[0]!.length : 0;
  const body = code.slice(bodyOffset);

  const fnMatch = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (fnMatch) {
    return {
      name: fnMatch[1]!,
      kind: 'Function',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, fnMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const classMatch = /^(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (classMatch) {
    return {
      name: classMatch[1]!,
      kind: 'Class',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, classMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const ifaceMatch = /^interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (ifaceMatch) {
    return {
      name: ifaceMatch[1]!,
      kind: 'Interface',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, ifaceMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const typeMatch = /^type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]{0,120}>)?\s*=/d.exec(body);
  if (typeMatch) {
    return {
      name: typeMatch[1]!,
      kind: 'Type',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, typeMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const enumMatch = /^(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (enumMatch) {
    return {
      name: enumMatch[1]!,
      kind: 'Enum',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, enumMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const nsMatch = /^(?:namespace|module)\s+([A-Za-z_$][A-Za-z0-9_$.]*)/d.exec(body);
  if (nsMatch) {
    return {
      name: nsMatch[1]!,
      kind: 'Namespace',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, nsMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  // Variable / arrow-function declarations: capture exported symbols and top-level arrow functions.
  const varMatch = /^(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b(.*)$/d.exec(body);
  if (varMatch) {
    const keyword = varMatch[1]!;
    const name = varMatch[2]!;
    const rest = varMatch[3] ?? '';
    const column = columnOfGroup(raw, rawOffsets, bodyOffset, varMatch, 2);
    if (isTsFunctionInitializer(rest)) {
      return {
        name,
        kind: 'Function',
        line,
        column,
        exported,
        signature: compactSignature(raw),
      };
    }
    if (exported) {
      return {
        name,
        kind: keyword === 'const' ? 'Constant' : 'Variable',
        line,
        column,
        exported: true,
        signature: compactSignature(raw),
      };
    }
  }

  return null;
}

function matchTsClassMember(
  code: string,
  raw: string,
  rawOffsets: readonly number[],
  line: number,
): StaticSymbol | null {
  if (code.startsWith('}') || code.startsWith('{') || code.startsWith('@')) return null;
  const modMatch =
    /^(?:(?:public|private|protected|static|readonly|abstract|override|declare|async)\s+)*(?:(?:get|set)\s+)?/.exec(
      code,
    );
  const bodyOffset = modMatch ? modMatch[0]!.length : 0;
  const cleaned = code.slice(bodyOffset);
  const methodMatch = /^([A-Za-z_$#][A-Za-z0-9_$]*)\s*(?:<[^>]{0,80}>)?\s*\(/d.exec(cleaned);
  if (!methodMatch) return null;
  const name = methodMatch[1]!;
  if (CONTROL_KEYWORDS.has(name)) return null;
  return {
    name,
    kind: 'Method',
    line,
    column: columnOfGroup(raw, rawOffsets, bodyOffset, methodMatch, 1),
    exported: !code.startsWith('private ') && !name.startsWith('#'),
    signature: compactSignature(raw),
  };
}

interface PythonScanState {
  tripleQuote: '"""' | "'''" | null;
}

function scanPythonLine(
  rawLine: string,
  state: PythonScanState,
): {code: string; rawOffsets: number[]; startedInTriple: boolean} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  const startedInTriple = state.tripleQuote !== null;
  let singleQuote: '"' | "'" | null = null;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (state.tripleQuote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (line.startsWith(state.tripleQuote, i)) {
        state.tripleQuote = null;
        i += 2;
      }
      continue;
    }
    if (singleQuote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === singleQuote) singleQuote = null;
      continue;
    }
    if (ch === '#') break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state.tripleQuote = line.startsWith('"""', i) ? '"""' : "'''";
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      singleQuote = ch;
      chars.push(ch);
      rawOffsets.push(i);
      continue;
    }
    chars.push(ch);
    rawOffsets.push(i);
  }

  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {
    code: chars.slice(start, end).join(''),
    rawOffsets: rawOffsets.slice(start, end),
    startedInTriple,
  };
}

function extractPythonOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const classes: {symbol: StaticSymbol; indent: number}[] = [];
  const state: PythonScanState = {tripleQuote: null};

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const scanned = scanPythonLine(raw, state);
    if (scanned.startedInTriple || !scanned.code) continue;

    const code = scanned.code;
    const indent = raw.length - raw.trimStart().length;
    while (classes.length > 0 && indent <= classes[classes.length - 1]!.indent) {
      classes.pop();
    }

    const classMatch = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(code);
    if (classMatch) {
      const name = classMatch[1]!;
      const sym: StaticSymbol = {
        name,
        kind: 'Class',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, classMatch, 1),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (classes.length > 0) (classes[classes.length - 1]!.symbol.children ??= []).push(sym);
      else root.push(sym);
      classes.push({symbol: sym, indent});
      continue;
    }

    const defMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/d.exec(code);
    if (defMatch) {
      const name = defMatch[1]!;
      const inClass = classes.length > 0;
      const sym: StaticSymbol = {
        name,
        kind: inClass ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, defMatch, 1),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (inClass) (classes[classes.length - 1]!.symbol.children ??= []).push(sym);
      else if (indent === 0) root.push(sym);
      continue;
    }

    if (indent === 0) {
      const constMatch = /^([A-Z][A-Z0-9_]{1,63})\s*(?::[^=]{1,60})?=/d.exec(code);
      if (constMatch) {
        const name = constMatch[1]!;
        root.push({
          name,
          kind: 'Constant',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, 0, constMatch, 1),
          exported: true,
          signature: compactSignature(raw),
        });
      }
    }
  }

  return root;
}

function extractGoOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const state = createCStyleState();
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'go');
    const code = scanned.code;

    if (startDepth === 0 && startParenDepth === 0 && code) {
      const methodMatch = /^func\s*\([^)]{1,120}\)\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]{0,80}\])?\s*\(/d.exec(code);
      if (methodMatch) {
        const name = methodMatch[1]!;
        root.push({
          name,
          kind: 'Method',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, 0, methodMatch, 1),
          exported: /^[A-Z]/.test(name),
          signature: compactSignature(raw),
        });
      } else {
        const fnMatch = /^func\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]{0,80}\])?\s*\(/d.exec(code);
        if (fnMatch) {
          const name = fnMatch[1]!;
          root.push({
            name,
            kind: 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, 0, fnMatch, 1),
            exported: /^[A-Z]/.test(name),
            signature: compactSignature(raw),
          });
        } else {
          const typeMatch = /^type\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]{0,80}\])?\s+(\S+)/d.exec(code);
          if (typeMatch) {
            const name = typeMatch[1]!;
            const next = typeMatch[2]!;
            const kind: StaticSymbolKind =
              next === 'struct' || next.startsWith('struct{')
                ? 'Struct'
                : next === 'interface' || next.startsWith('interface{')
                  ? 'Interface'
                  : 'Type';
            root.push({
              name,
              kind,
              line: i + 1,
              column: columnOfGroup(raw, scanned.rawOffsets, 0, typeMatch, 1),
              exported: /^[A-Z]/.test(name),
              signature: compactSignature(raw),
            });
          } else {
            const valMatch = /^(const|var)\s+([A-Z][A-Za-z0-9_]*)\b/d.exec(code);
            if (valMatch) {
              const name = valMatch[2]!;
              root.push({
                name,
                kind: valMatch[1] === 'const' ? 'Constant' : 'Variable',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, 0, valMatch, 2),
                exported: true,
                signature: compactSignature(raw),
              });
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
  }

  return root;
}

/**
 * Linear-time parser for Rust `impl` headers, handling lifetimes (`impl<'a> Trait<'a> for Foo<'a>`),
 * nested generic bounds (`impl<T: Into<Vec<u8>>> Foo<T>`), `unsafe impl`, and `where` clauses.
 */
function parseRustImplHeader(body: string): {name: string; nameOffset: number} | null {
  const startMatch = /^(?:unsafe\s+)?impl\b/.exec(body);
  if (!startMatch) return null;
  let i = startMatch[0]!.length;
  const len = body.length;
  const skipWs = () => {
    while (i < len && (body[i] === ' ' || body[i] === '\t')) i++;
  };

  skipWs();
  // Skip generic parameter list `<...>` with balanced angle brackets.
  if (body[i] === '<') {
    let angle = 1;
    i++;
    while (i < len && angle > 0) {
      const ch = body[i]!;
      if (ch === '<') angle++;
      else if (ch === '>') angle--;
      i++;
    }
    if (angle !== 0) return null;
  }
  skipWs();

  // Slice until `{` or top-level `where` keyword.
  let headerEnd = len;
  let angle = 0;
  let paren = 0;
  let forAfter = -1;
  for (let j = i; j < len; j++) {
    const ch = body[j]!;
    if (ch === '<') angle++;
    else if (ch === '>' && angle > 0) angle--;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (angle === 0 && paren === 0) {
      if (ch === '{' || ch === ';') {
        headerEnd = j;
        break;
      }
      if (body.startsWith('where', j) && (j === i || !isIdentChar(body[j - 1])) && !isIdentChar(body[j + 5])) {
        headerEnd = j;
        break;
      }
      if (
        forAfter < 0 &&
        body.startsWith('for', j) &&
        (j === i || !isIdentChar(body[j - 1])) &&
        !isIdentChar(body[j + 3])
      ) {
        forAfter = j + 3;
      }
    }
  }

  let targetStart = forAfter >= 0 ? forAfter : i;
  while (targetStart < headerEnd && (body[targetStart] === ' ' || body[targetStart] === '\t')) targetStart++;
  const targetSlice = body.slice(targetStart, headerEnd).trimEnd();
  if (!targetSlice) return null;

  // Strip leading reference/lifetime/mut/dyn qualifiers (`&'a mut `, `dyn `).
  const qualMatch = /^(?:(?:&|mut\b|dyn\b|'[A-Za-z_][A-Za-z0-9_]*)\s*)*/.exec(targetSlice);
  const qualLen = qualMatch ? qualMatch[0]!.length : 0;
  const pathPart = targetSlice.slice(qualLen);

  // Extract last identifier segment before any `<` generic arguments (e.g. `crate::Foo<'a>` -> `Foo`).
  const pathMatch = /^((?:[A-Za-z_][A-Za-z0-9_]*::)*)([A-Za-z_][A-Za-z0-9_]*)/.exec(pathPart);
  if (!pathMatch) return null;
  const name = pathMatch[2]!;
  const nameOffset = targetStart + qualLen + pathMatch[1]!.length;
  return {name, nameOffset};
}

function extractRustOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'rust');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const pubMatch = /^pub(?:\([^)]{0,40}\))?\s+/.exec(code);
      const exported = pubMatch !== null;
      const bodyOffset = pubMatch ? pubMatch[0]!.length : 0;
      const body = code.slice(bodyOffset);
      const activeContainer = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const inModContainer =
        activeContainer !== undefined &&
        activeContainer.symbol.kind === 'Module' &&
        !activeContainer.symbol.name.startsWith('impl ') &&
        startDepth === activeContainer.bodyDepth;
      const atItemLevel = startDepth === 0 || inModContainer;

      if (atItemLevel) {
        const targetList = inModContainer ? (activeContainer!.symbol.children ??= []) : root;
        const implInfo = parseRustImplHeader(body);
        if (implInfo && !/;\s*$/.test(code)) {
          const implSym: StaticSymbol = {
            name: `impl ${implInfo.name}`,
            kind: 'Module',
            line: i + 1,
            column: columnFromCodeOffset(raw, scanned.rawOffsets, bodyOffset + implInfo.nameOffset, implInfo.name),
            exported: false,
            signature: compactSignature(raw),
          };
          targetList.push(implSym);
          pending = registerContainer(containers, implSym, startDepth, scanned);
        } else {
          const fnMatch = /^(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(
            body,
          );
          if (fnMatch) {
            targetList.push({
              name: fnMatch[1]!,
              kind: 'Function',
              line: i + 1,
              column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
              exported,
              signature: compactSignature(raw),
            });
          } else {
            const itemMatch = /^(struct|enum|trait|type|mod|const|static)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
            if (itemMatch) {
              const kw = itemMatch[1]!;
              const name = itemMatch[2]!;
              const kind: StaticSymbolKind =
                kw === 'struct'
                  ? 'Struct'
                  : kw === 'enum'
                    ? 'Enum'
                    : kw === 'trait'
                      ? 'Trait'
                      : kw === 'type'
                        ? 'Type'
                        : kw === 'mod'
                          ? 'Module'
                          : kw === 'static'
                            ? 'Variable'
                            : 'Constant';
              const sym: StaticSymbol = {
                name,
                kind,
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, itemMatch, 2),
                exported,
                signature: compactSignature(raw),
              };
              targetList.push(sym);
              if (kw === 'trait' || kw === 'mod') {
                pending = registerContainer(containers, sym, startDepth, scanned);
              }
            }
          }
        }
      } else if (activeContainer && startDepth === activeContainer.bodyDepth) {
        const fnMatch = /^(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(
          body,
        );
        if (fnMatch) {
          (activeContainer.symbol.children ??= []).push({
            name: fnMatch[1]!,
            kind: 'Method',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
            exported,
            signature: compactSignature(raw),
          });
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

/** Skip a balanced `<...>` generic parameter list starting at `text[start] === '<'`. Returns index after `>`, or `-1`. */
function skipBalancedAngles(text: string, start: number): number {
  if (text[start] !== '<') return -1;
  let angle = 1;
  let j = start + 1;
  while (j < text.length && angle > 0) {
    if (text[j] === '<') angle++;
    else if (text[j] === '>') angle--;
    j++;
  }
  return angle === 0 ? j : -1;
}

/** Linear-time parser for Kotlin `fun` and Swift `func`, supporting nested generics (`fun <T : Comparable<T>> foo()`). */
function matchKotlinOrSwiftFunction(
  body: string,
  activeContainer: StaticSymbol | undefined,
): {name: string; kind: 'Function' | 'Method'; nameOffset: number} | null {
  const kwMatch = /^(?:fun|func)\s+/.exec(body);
  if (!kwMatch) return null;
  let i = kwMatch[0]!.length;
  const len = body.length;
  const skipWs = () => {
    while (i < len && (body[i] === ' ' || body[i] === '\t')) i++;
  };

  skipWs();
  if (body[i] === '<') {
    const after = skipBalancedAngles(body, i);
    if (after < 0) return null;
    i = after;
    skipWs();
  }

  // Handle optional Kotlin extension receiver (`List<T>.sumAll(` or `Foo.Bar.baz(`).
  let nameStart = i;
  let nameEnd = i;
  while (i < len) {
    const segStart = i;
    while (i < len && /[A-Za-z0-9_]/.test(body[i]!)) i++;
    if (i === segStart) return null;
    nameStart = segStart;
    nameEnd = i;
    if (body[i] === '<') {
      const after = skipBalancedAngles(body, i);
      if (after < 0) return null;
      i = after;
    }
    if (body[i] === '?') i++;
    if (body[i] === '.') {
      i++;
      continue;
    }
    break;
  }

  skipWs();
  if (body[i] !== '(') return null;
  const name = body.slice(nameStart, nameEnd);
  if (!name || CONTROL_KEYWORDS.has(name)) return null;
  return {
    name,
    kind: activeContainer && activeContainer.kind !== 'Namespace' ? 'Method' : 'Function',
    nameOffset: nameStart,
  };
}

/**
 * Linear-time C / C++ / Java / C# / Kotlin / Swift function & method matcher.
 * Handles C/C++ pointer-attached names (`int *foo()`), out-of-line C++ methods (`void A::foo()`),
 * C++ constructors/destructors, Kotlin generic `fun <T> foo()`, and Swift `init(...)`.
 */
function matchCLikeFunction(
  body: string,
  activeContainer: StaticSymbol | undefined,
): {name: string; kind: 'Function' | 'Method'; nameOffset: number} | null {
  const inTypeContainer =
    activeContainer !== undefined && activeContainer.kind !== 'Namespace' && activeContainer.kind !== 'Module';

  // Swift initializers (`init(...)`, `init?(...)`, `init!(...)`)
  if (inTypeContainer || activeContainer?.name.startsWith('extension ')) {
    const initMatch = /^(?:(?:convenience|required|override|failable)\s+)*(init)[?!]?\s*(?:<[^>]{0,80}>)?\s*\(/d.exec(
      body,
    );
    if (initMatch) {
      return {name: 'init', kind: 'Method', nameOffset: initMatch.indices![1]![0]};
    }
  }

  // Kotlin `fun` / Swift `func` (including nested generic `fun <T : Comparable<T>> foo(...)` & extension receivers)
  const kSwift = matchKotlinOrSwiftFunction(body, activeContainer);
  if (kSwift) return kSwift;

  // Strip optional leading `template<...>` on single-line C++ template functions.
  let offset = 0;
  if (body.startsWith('template') && !isIdentChar(body[8])) {
    let j = 8;
    while (j < body.length && (body[j] === ' ' || body[j] === '\t')) j++;
    const after = skipBalancedAngles(body, j);
    if (after > 0) {
      j = after;
      while (j < body.length && (body[j] === ' ' || body[j] === '\t')) j++;
      offset = j;
    }
  }
  const rest = body.slice(offset);

  // Find the first `(` at angle-bracket depth 0 (skips `std::function<void(int)>`).
  let parenIdx = -1;
  let angle = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (ch === '<') angle++;
    else if (ch === '>' && angle > 0) angle--;
    else if (angle === 0) {
      if (ch === '(') {
        parenIdx = i;
        break;
      }
      if (ch === '=' || ch === ';' || ch === '{' || ch === '}' || ch === ',') return null;
    }
  }
  if (parenIdx <= 0 || angle !== 0) return null;

  let prefixEnd = parenIdx;
  while (prefixEnd > 0 && (rest[prefixEnd - 1] === ' ' || rest[prefixEnd - 1] === '\t')) prefixEnd--;

  // Optional method-level generic `<T>` immediately before `(` (Java/C#/C++).
  if (prefixEnd > 0 && rest[prefixEnd - 1] === '>') {
    let j = prefixEnd - 2;
    let a = 1;
    while (j >= 0 && a > 0) {
      if (rest[j] === '>') a++;
      else if (rest[j] === '<') a--;
      j--;
    }
    if (a === 0) {
      prefixEnd = j + 1;
      while (prefixEnd > 0 && (rest[prefixEnd - 1] === ' ' || rest[prefixEnd - 1] === '\t')) prefixEnd--;
    }
  }

  // Read function name (including optional `A::foo`, `Box<T>::push`, `~Foo`, `A::~A`) backwards from prefixEnd.
  let nameStart = prefixEnd;
  while (nameStart > 0 && /[A-Za-z0-9_~]/.test(rest[nameStart - 1]!)) nameStart--;
  if (nameStart === prefixEnd) return null;

  const baseName = rest.slice(nameStart, prefixEnd);
  const simpleBase = baseName.startsWith('~') ? baseName.slice(1) : baseName;
  if (!simpleBase || !/^[A-Za-z_]/.test(simpleBase) || CONTROL_KEYWORDS.has(simpleBase)) return null;

  // Walk backwards across C++ scope qualifiers `Class<T>::` / `ns::Class::`.
  let qualifiedStart = nameStart;
  while (qualifiedStart >= 2 && rest[qualifiedStart - 1] === ':' && rest[qualifiedStart - 2] === ':') {
    let q = qualifiedStart - 2;
    if (q > 0 && rest[q - 1] === '>') {
      let a = 1;
      q -= 2;
      while (q >= 0 && a > 0) {
        if (rest[q] === '>') a++;
        else if (rest[q] === '<') a--;
        q--;
      }
      if (a !== 0) break;
      q++;
    }
    const segEnd = q;
    while (q > 0 && /[A-Za-z0-9_]/.test(rest[q - 1]!)) q--;
    if (q === segEnd) break;
    qualifiedStart = q;
  }

  const fullName = rest.slice(qualifiedStart, prefixEnd);
  const retType = rest.slice(0, qualifiedStart).trim();

  if (!retType) {
    // Constructor or destructor inside a class/struct: `Foo(...)` / `~Foo(...)`.
    if (inTypeContainer && activeContainer && simpleBase === activeContainer.name) {
      return {name: fullName, kind: 'Method', nameOffset: offset + qualifiedStart};
    }
    // Out-of-line C++ constructor/destructor: `Foo::Foo(...)`, `ns::Foo::~Foo(...)`.
    if (fullName.includes('::')) {
      const segments = fullName.split('::');
      const ownerSeg = (segments[segments.length - 2] ?? '').replace(/<[^>]*>$/, '');
      if (ownerSeg && ownerSeg === simpleBase) {
        return {name: fullName, kind: 'Method', nameOffset: offset + qualifiedStart};
      }
    }
    return null;
  }

  // Validate return type: must start with identifier, contain only valid C-like type tokens,
  // have balanced `<>`, not start with a statement/control keyword (`void` IS a valid return type),
  // and separate from name by space or `*`/`&`/`>`.
  if (!/^[A-Za-z_][A-Za-z0-9_:<>,[\]*&.?~\s]*$/.test(retType)) return null;
  const firstWord = /^[A-Za-z_][A-Za-z0-9_]*/.exec(retType)?.[0] ?? '';
  if (firstWord !== 'void' && CONTROL_KEYWORDS.has(firstWord)) return null;

  let retAngle = 0;
  for (let i = 0; i < retType.length; i++) {
    if (retType[i] === '<') retAngle++;
    else if (retType[i] === '>') {
      retAngle--;
      if (retAngle < 0) return null;
    }
  }
  if (retAngle !== 0) return null;

  const charBeforeName = rest[qualifiedStart - 1];
  if (
    charBeforeName !== ' ' &&
    charBeforeName !== '\t' &&
    charBeforeName !== '*' &&
    charBeforeName !== '&' &&
    charBeforeName !== '>'
  ) {
    return null;
  }

  const isMethod = fullName.includes('::') || (activeContainer !== undefined && activeContainer.kind !== 'Namespace');
  return {
    name: fullName,
    kind: isMethod ? 'Method' : 'Function',
    nameOffset: offset + qualifiedStart,
  };
}

function extractCLikeOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'c-like');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending && !code.startsWith('#') && !code.startsWith('@')) {
      const exported = /^(?:public|export|open)\s+/.test(code);
      const modMatch =
        /^(?:(?:public|private|fileprivate|protected|internal|static|final|abstract|sealed|virtual|override|async|extern(?:\s+"[^"]*")?|inline|constexpr|consteval|constinit|open|data|readonly|explicit|suspend|operator|infix|tailrec|mutating|nonmutating|nonisolated|partial|unsafe|volatile)\s+)+/.exec(
          code,
        );
      let bodyOffset = modMatch ? modMatch[0]!.length : 0;
      if (code.startsWith('template', bodyOffset) && !isIdentChar(code[bodyOffset + 8])) {
        let j = bodyOffset + 8;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
        const after = skipBalancedAngles(code, j);
        if (after > 0) {
          j = after;
          while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
          bodyOffset = j;
        }
      }
      const body = code.slice(bodyOffset);
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atActiveDepth = active !== undefined && startDepth === active.bodyDepth;

      const typeMatch =
        /^(class|interface|struct|enum|record|protocol|namespace|extension)\s+(?:(?:class|struct)\s+)?([A-Za-z_][A-Za-z0-9_.:]*)/d.exec(
          body,
        );
      if (typeMatch && (startDepth === 0 || atActiveDepth)) {
        const kw = typeMatch[1]!;
        const name = typeMatch[2]!;
        const kind: StaticSymbolKind =
          kw === 'interface' || kw === 'protocol'
            ? 'Interface'
            : kw === 'struct'
              ? 'Struct'
              : kw === 'enum'
                ? 'Enum'
                : kw === 'namespace'
                  ? 'Namespace'
                  : kw === 'extension'
                    ? 'Module'
                    : 'Class';
        const sym: StaticSymbol = {
          name: kw === 'extension' ? `extension ${name}` : name,
          kind,
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
          exported,
          signature: compactSignature(raw),
        };
        if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
        else root.push(sym);
        pending = registerContainer(containers, sym, startDepth, scanned);
      } else if (startDepth === 0 || atActiveDepth) {
        const fn = matchCLikeFunction(body, atActiveDepth ? active?.symbol : undefined);
        if (fn) {
          const sym: StaticSymbol = {
            name: fn.name,
            kind: fn.kind,
            line: i + 1,
            column: columnFromCodeOffset(raw, scanned.rawOffsets, bodyOffset + fn.nameOffset, fn.name),
            exported,
            signature: compactSignature(raw),
          };
          if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

function stripHashCommentsAndStrings(rawLine: string): {code: string; rawOffsets: number[]} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  let quote: '"' | "'" | null = null;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '#') break;
    if (ch === '"' || ch === "'") {
      quote = ch;
      chars.push(ch);
      rawOffsets.push(i);
      continue;
    }
    chars.push(ch);
    rawOffsets.push(i);
  }
  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {code: chars.slice(start, end).join(''), rawOffsets: rawOffsets.slice(start, end)};
}

function extractRubyOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const blockStack: {symbol?: StaticSymbol}[] = [];
  let inBlockDoc = false;

  const currentContainer = (): StaticSymbol | undefined => {
    for (let j = blockStack.length - 1; j >= 0; j--) {
      if (blockStack[j]!.symbol) return blockStack[j]!.symbol;
    }
    return undefined;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    if (inBlockDoc) {
      if (/^=end(?:\s|$)/.test(raw)) inBlockDoc = false;
      continue;
    }
    if (/^=begin(?:\s|$)/.test(raw)) {
      inBlockDoc = true;
      continue;
    }

    const {code, rawOffsets} = stripHashCommentsAndStrings(raw);
    if (!code) continue;

    if (/^end\b/.test(code)) {
      blockStack.pop();
      continue;
    }

    const endsOnSameLine = /;\s*end\b/.test(code) || /\bend\s*$/.test(code);
    const parent = currentContainer();

    const modMatch = /^module\s+([A-Z][A-Za-z0-9_:]*)/d.exec(code);
    if (modMatch) {
      const sym: StaticSymbol = {
        name: modMatch[1]!,
        kind: 'Module',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, modMatch, 1),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (!endsOnSameLine) blockStack.push({symbol: sym});
      continue;
    }

    const classMatch = /^class\s+([A-Z][A-Za-z0-9_:]*)/d.exec(code);
    if (classMatch) {
      const sym: StaticSymbol = {
        name: classMatch[1]!,
        kind: 'Class',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, classMatch, 1),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (!endsOnSameLine) blockStack.push({symbol: sym});
      continue;
    }

    const defMatch = /^def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_?!]*=?)/d.exec(code);
    if (defMatch) {
      const name = defMatch[1]!;
      const sym: StaticSymbol = {
        name,
        kind: parent ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, defMatch, 1),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      // Endless Ruby 3 method `def foo = expr` or single-line `def foo; end` does not push a block;
      // setters `def foo=(val)` still open a standard block closed by `end`.
      const endless =
        /^def\s+(?:self\.)?[A-Za-z_][A-Za-z0-9_?!]*(?:\([^)]*\)\s*|\s+)=(?!=)/.test(code) &&
        !/^def\s+(?:self\.)?[A-Za-z_][A-Za-z0-9_?!]*=\s*\(/.test(code);
      if (!endsOnSameLine && !endless) blockStack.push({});
      continue;
    }

    if (!parent || blockStack.length === 1) {
      const constMatch = /^([A-Z][A-Z0-9_]{1,63})\s*=(?!=)/d.exec(code);
      if (constMatch) {
        const sym: StaticSymbol = {
          name: constMatch[1]!,
          kind: 'Constant',
          line: i + 1,
          column: columnOfGroup(raw, rawOffsets, 0, constMatch, 1),
          exported: true,
          signature: compactSignature(raw),
        };
        if (parent) (parent.children ??= []).push(sym);
        else root.push(sym);
        continue;
      }
    }

    // Track non-symbol `end`-terminated blocks (`if`, `unless`, `case`, `while`, `until`, `for`, `begin`, `do`).
    if (!endsOnSameLine) {
      if (
        /^(?:if|unless|case|while|until|for|begin)\b/.test(code) ||
        /\bdo(?:\s*\|[^|]*\|)?\s*$/.test(code) ||
        /=\s*(?:if|unless|case|begin)\b/.test(code)
      ) {
        blockStack.push({});
      }
    }
  }

  return root;
}

function extractPhpOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;
  const hasPhpTag = /<\?(?:php|=|\s|$)/i.test(text);
  let inPhp = !hasPhpTag;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    let effective = raw;
    if (hasPhpTag) {
      if (!inPhp) {
        const openIdx = raw.search(/<\?(?:php|=)?/i);
        if (openIdx < 0) continue;
        const openTag = /^<\?(?:php|=)?/i.exec(raw.slice(openIdx))![0]!;
        inPhp = true;
        effective = ' '.repeat(openIdx + openTag.length) + raw.slice(openIdx + openTag.length);
      }
      const closeIdx = effective.indexOf('?>');
      if (closeIdx >= 0) {
        effective = effective.slice(0, closeIdx);
        inPhp = false;
      }
    }

    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(effective, state, 'php');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const inNamespace = active?.symbol.kind === 'Namespace' && startDepth === active.bodyDepth;
      const atTopLevel = startDepth === 0 || inNamespace;

      const nsMatch = /^namespace\s+([A-Za-z_][A-Za-z0-9_\\]*)/d.exec(code);
      if (nsMatch && startDepth === 0) {
        const sym: StaticSymbol = {
          name: nsMatch[1]!,
          kind: 'Namespace',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, 0, nsMatch, 1),
          exported: true,
          signature: compactSignature(raw),
        };
        root.push(sym);
        pending = registerContainer(containers, sym, startDepth, scanned);
      } else {
        const modMatch = /^(?:(?:public|protected|private|static|abstract|final|readonly)\s+)*/.exec(code);
        const bodyOffset = modMatch ? modMatch[0]!.length : 0;
        const body = code.slice(bodyOffset);
        const isPrivate = /\bprivate\b/.test(code.slice(0, bodyOffset));

        const typeMatch = /^(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
        if (typeMatch && atTopLevel) {
          const kw = typeMatch[1]!;
          const kind: StaticSymbolKind =
            kw === 'interface' ? 'Interface' : kw === 'trait' ? 'Trait' : kw === 'enum' ? 'Enum' : 'Class';
          const sym: StaticSymbol = {
            name: typeMatch[2]!,
            kind,
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
            exported: true,
            signature: compactSignature(raw),
          };
          if (inNamespace && active) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
          pending = registerContainer(containers, sym, startDepth, scanned);
        } else {
          const fnMatch = /^function\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/d.exec(body);
          if (fnMatch) {
            if (active && active.symbol.kind !== 'Namespace' && startDepth === active.bodyDepth) {
              (active.symbol.children ??= []).push({
                name: fnMatch[1]!,
                kind: 'Method',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
                exported: !isPrivate,
                signature: compactSignature(raw),
              });
            } else if (atTopLevel) {
              const sym: StaticSymbol = {
                name: fnMatch[1]!,
                kind: 'Function',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
                exported: true,
                signature: compactSignature(raw),
              };
              if (inNamespace && active) (active.symbol.children ??= []).push(sym);
              else root.push(sym);
            }
          } else if (atTopLevel) {
            const constMatch = /^const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/d.exec(body);
            if (constMatch) {
              const sym: StaticSymbol = {
                name: constMatch[1]!,
                kind: 'Constant',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, constMatch, 1),
                exported: true,
                signature: compactSignature(raw),
              };
              if (inNamespace && active) (active.symbol.children ??= []).push(sym);
              else root.push(sym);
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

function extractDartOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'dart');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending && !code.startsWith('@')) {
      const modMatch = /^(?:(?:abstract|base|interface|final|sealed|static|external|factory|const|covariant)\s+)*/.exec(
        code,
      );
      let bodyOffset = modMatch ? modMatch[0]!.length : 0;
      if (code.startsWith('template', bodyOffset) && !isIdentChar(code[bodyOffset + 8])) {
        let j = bodyOffset + 8;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
        const after = skipBalancedAngles(code, j);
        if (after > 0) {
          j = after;
          while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
          bodyOffset = j;
        }
      }
      const body = code.slice(bodyOffset);
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const inContainer = active !== undefined && startDepth === active.bodyDepth;

      const typeMatch = /^(class|mixin|enum|extension)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
      if (typeMatch && startDepth === 0) {
        const kw = typeMatch[1]!;
        const name = typeMatch[2]!;
        if (kw === 'extension' && name === 'on') {
          // unnamed extension `extension on Foo {}`
        } else {
          const sym: StaticSymbol = {
            name,
            kind: kw === 'enum' ? 'Enum' : kw === 'mixin' ? 'Trait' : 'Class',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
            exported: !name.startsWith('_'),
            signature: compactSignature(raw),
          };
          root.push(sym);
          pending = registerContainer(containers, sym, startDepth, scanned);
        }
      } else if (startDepth === 0 && /^typedef\s+([A-Za-z_][A-Za-z0-9_]*)/d.test(body)) {
        const tdMatch = /^typedef\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body)!;
        const name = tdMatch[1]!;
        root.push({
          name,
          kind: 'Type',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, tdMatch, 1),
          exported: !name.startsWith('_'),
          signature: compactSignature(raw),
        });
      } else if (startDepth === 0 || inContainer) {
        const getterMatch = /^(?:[A-Za-z_][A-Za-z0-9_<>?,.\s]{0,60}\s+)?(?:get|set)\s+([A-Za-z_][A-Za-z0-9_]*)\b/d.exec(
          body,
        );
        if (getterMatch && !CONTROL_KEYWORDS.has(getterMatch[1]!)) {
          const name = getterMatch[1]!;
          const sym: StaticSymbol = {
            name,
            kind: inContainer ? 'Method' : 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, getterMatch, 1),
            exported: !name.startsWith('_'),
            signature: compactSignature(raw),
          };
          if (inContainer && active) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
        } else {
          const fn = matchCLikeFunction(body, inContainer ? active?.symbol : undefined);
          if (fn) {
            const sym: StaticSymbol = {
              name: fn.name,
              kind: inContainer ? 'Method' : 'Function',
              line: i + 1,
              column: columnFromCodeOffset(raw, scanned.rawOffsets, bodyOffset + fn.nameOffset, fn.name),
              exported: !fn.name.startsWith('_'),
              signature: compactSignature(raw),
            };
            if (inContainer && active) (active.symbol.children ??= []).push(sym);
            else root.push(sym);
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

function extractElixirOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const blockStack: {symbol?: StaticSymbol}[] = [];
  const pyLikeState: PythonScanState = {tripleQuote: null};

  const currentContainer = (): StaticSymbol | undefined => {
    for (let j = blockStack.length - 1; j >= 0; j--) {
      if (blockStack[j]!.symbol) return blockStack[j]!.symbol;
    }
    return undefined;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const scanned = scanPythonLine(raw, pyLikeState);
    if (scanned.startedInTriple || !scanned.code) continue;
    const code = scanned.code;

    if (/^end\b/.test(code)) {
      blockStack.pop();
      continue;
    }

    const hasInlineDo = /,\s*do:/.test(code);
    const opensDoBlock = !hasInlineDo && /\bdo\s*$/.test(code);
    const parent = currentContainer();

    const modMatch = /^(defmodule|defprotocol)\s+([A-Za-z_][A-Za-z0-9_.]*)/d.exec(code);
    if (modMatch) {
      const sym: StaticSymbol = {
        name: modMatch[2]!,
        kind: modMatch[1] === 'defprotocol' ? 'Interface' : 'Module',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, modMatch, 2),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (opensDoBlock) blockStack.push({symbol: sym});
      continue;
    }

    const implMatch = /^defimpl\s+([A-Za-z_][A-Za-z0-9_.]*)(?:\s*,\s*for:\s*([A-Za-z_][A-Za-z0-9_.]*))?/d.exec(code);
    if (implMatch) {
      const target = implMatch[2] ?? implMatch[1]!;
      const groupIdx = implMatch[2] ? 2 : 1;
      const sym: StaticSymbol = {
        name: `impl ${target}`,
        kind: 'Module',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, implMatch, groupIdx),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (opensDoBlock) blockStack.push({symbol: sym});
      continue;
    }

    const defMatch = /^(def|defp|defmacro|defmacrop|defguard|defguardp)\s+([a-z_][A-Za-z0-9_?!]*)/d.exec(code);
    if (defMatch) {
      const kw = defMatch[1]!;
      const name = defMatch[2]!;
      const sym: StaticSymbol = {
        name,
        kind: parent ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, defMatch, 2),
        exported: kw === 'def' || kw === 'defmacro' || kw === 'defguard',
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (opensDoBlock) blockStack.push({});
      continue;
    }

    if (opensDoBlock) blockStack.push({});
  }

  return root;
}

function extractScalaOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'scala');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending && !code.startsWith('@')) {
      const modMatch =
        /^(?:(?:sealed|abstract|final|case|implicit|open|opaque|private(?:\[[^\]]{0,40}\])?|protected(?:\[[^\]]{0,40}\])?|override|lazy|inline|transparent|infix|given)\s+)*/.exec(
          code,
        );
      let bodyOffset = modMatch ? modMatch[0]!.length : 0;
      if (code.startsWith('template', bodyOffset) && !isIdentChar(code[bodyOffset + 8])) {
        let j = bodyOffset + 8;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
        const after = skipBalancedAngles(code, j);
        if (after > 0) {
          j = after;
          while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
          bodyOffset = j;
        }
      }
      const body = code.slice(bodyOffset);
      const exported = !/\b(?:private|protected)\b/.test(code.slice(0, bodyOffset));
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atActiveDepth = active !== undefined && startDepth === active.bodyDepth;

      const typeMatch = /^(class|trait|object|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
      if (typeMatch && (startDepth === 0 || atActiveDepth)) {
        const kw = typeMatch[1]!;
        const kind: StaticSymbolKind =
          kw === 'trait' ? 'Trait' : kw === 'object' ? 'Module' : kw === 'enum' ? 'Enum' : 'Class';
        const sym: StaticSymbol = {
          name: typeMatch[2]!,
          kind,
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
          exported,
          signature: compactSignature(raw),
        };
        if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
        else root.push(sym);
        pending = registerContainer(containers, sym, startDepth, scanned);
      } else if (startDepth === 0 || atActiveDepth) {
        const defMatch = /^def\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
        if (defMatch) {
          const sym: StaticSymbol = {
            name: defMatch[1]!,
            kind: active && atActiveDepth ? 'Method' : 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, defMatch, 1),
            exported,
            signature: compactSignature(raw),
          };
          if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
        } else {
          const typeAlias = /^type\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
          if (typeAlias) {
            const sym: StaticSymbol = {
              name: typeAlias[1]!,
              kind: 'Type',
              line: i + 1,
              column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeAlias, 1),
              exported,
              signature: compactSignature(raw),
            };
            if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
            else root.push(sym);
          } else if (startDepth === 0) {
            const valMatch = /^(val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/d.exec(body);
            if (valMatch) {
              root.push({
                name: valMatch[2]!,
                kind: valMatch[1] === 'val' ? 'Constant' : 'Variable',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, valMatch, 2),
                exported,
                signature: compactSignature(raw),
              });
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

function extractZigOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'zig');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const pubMatch = /^pub\s+/.exec(code);
      const exported = pubMatch !== null;
      const bodyOffset = pubMatch ? pubMatch[0]!.length : 0;
      const body = code.slice(bodyOffset);
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atActiveDepth = active !== undefined && startDepth === active.bodyDepth;

      if (startDepth === 0 || atActiveDepth) {
        const fnMatch =
          /^(?:(?:export|extern(?:\s+"[^"]*")?|inline|noinline|comptime)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/d.exec(
            body,
          );
        if (fnMatch) {
          const sym: StaticSymbol = {
            name: fnMatch[1]!,
            kind: atActiveDepth ? 'Method' : 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
            exported,
            signature: compactSignature(raw),
          };
          if (atActiveDepth && active) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
        } else {
          const containerDecl =
            /^const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:(?:packed|extern)\s+)?(struct|enum|union)\b/d.exec(body);
          if (containerDecl) {
            const sym: StaticSymbol = {
              name: containerDecl[1]!,
              kind: containerDecl[2] === 'enum' ? 'Enum' : 'Struct',
              line: i + 1,
              column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, containerDecl, 1),
              exported,
              signature: compactSignature(raw),
            };
            if (atActiveDepth && active) (active.symbol.children ??= []).push(sym);
            else root.push(sym);
            pending = registerContainer(containers, sym, startDepth, scanned);
          } else if (startDepth === 0 && exported) {
            const valMatch = /^(const|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/d.exec(body);
            if (valMatch) {
              root.push({
                name: valMatch[2]!,
                kind: valMatch[1] === 'const' ? 'Constant' : 'Variable',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, valMatch, 2),
                exported: true,
                signature: compactSignature(raw),
              });
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

interface LuaScanState {
  longBracketLevel: number | null;
}

function matchLuaLongBracketOpen(line: string, i: number): {level: number; end: number} | null {
  if (line[i] !== '[') return null;
  let j = i + 1;
  while (j < line.length && line[j] === '=') j++;
  if (line[j] !== '[') return null;
  return {level: j - i - 1, end: j};
}

function scanLuaLine(rawLine: string, state: LuaScanState): {code: string; rawOffsets: number[]} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  let quote: '"' | "'" | null = null;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (state.longBracketLevel !== null) {
      if (ch === ']') {
        const closeToken = `]${'='.repeat(state.longBracketLevel)}]`;
        if (line.startsWith(closeToken, i)) {
          state.longBracketLevel = null;
          i += closeToken.length - 1;
        }
      }
      continue;
    }
    if (quote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '-' && line[i + 1] === '-') {
      const longComment = matchLuaLongBracketOpen(line, i + 2);
      if (longComment) {
        state.longBracketLevel = longComment.level;
        i = longComment.end;
        continue;
      }
      break;
    }
    if (ch === '[') {
      const longStr = matchLuaLongBracketOpen(line, i);
      if (longStr) {
        state.longBracketLevel = longStr.level;
        chars.push('"');
        rawOffsets.push(i);
        i = longStr.end;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      chars.push(ch);
      rawOffsets.push(i);
      continue;
    }
    chars.push(ch);
    rawOffsets.push(i);
  }

  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {code: chars.slice(start, end).join(''), rawOffsets: rawOffsets.slice(start, end)};
}

function extractLuaOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const state: LuaScanState = {longBracketLevel: null};

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const {code, rawOffsets} = scanLuaLine(raw, state);
    if (!code) continue;

    const fnMatch = /^(local\s+)?function\s+([A-Za-z_][A-Za-z0-9_.:]*)\s*\(/d.exec(code);
    if (fnMatch) {
      const name = fnMatch[2]!;
      root.push({
        name,
        kind: name.includes(':') ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, fnMatch, 2),
        exported: !fnMatch[1],
        signature: compactSignature(raw),
      });
      continue;
    }

    const assignFn = /^(local\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*function\s*\(/d.exec(code);
    if (assignFn) {
      const name = assignFn[2]!;
      root.push({
        name,
        kind: 'Function',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, assignFn, 2),
        exported: !assignFn[1],
        signature: compactSignature(raw),
      });
    }
  }

  return root;
}

function extractShellOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  let heredocEnd: string | null = null;
  let heredocStripTabs = false;
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    if (heredocEnd !== null) {
      const candidate = heredocStripTabs ? raw.replace(/^\t+/, '') : raw;
      if (candidate === heredocEnd) {
        heredocEnd = null;
        heredocStripTabs = false;
      }
      continue;
    }

    const {code, rawOffsets} = stripHashCommentsAndStrings(raw);
    if (!code) continue;

    // Detect heredoc opener (`<<EOF`, `<<- 'EOF'`, `<<"EOF"`). Ignore `<<<` here-strings.
    const hdMatch = /<<(-)?(?!<)\s*['"]?([A-Za-z_][A-Za-z0-9_-]*)['"]?/.exec(raw.replace(/#.*$/, ''));
    if (hdMatch) {
      heredocStripTabs = hdMatch[1] === '-';
      heredocEnd = hdMatch[2]!;
    }

    if (braceDepth === 0) {
      const kwFn = /^function\s+([A-Za-z_][A-Za-z0-9_:-]*)\s*(?:\(\s*\))?\s*(?:\{|$)/d.exec(code);
      if (kwFn) {
        const name = kwFn[1]!;
        root.push({
          name,
          kind: 'Function',
          line: i + 1,
          column: columnOfGroup(raw, rawOffsets, 0, kwFn, 1),
          exported: !name.startsWith('_'),
          signature: compactSignature(raw),
        });
      } else {
        const posixFn = /^([A-Za-z_][A-Za-z0-9_:-]*)\s*\(\s*\)\s*(?:\{|$)/d.exec(code);
        if (posixFn && !CONTROL_KEYWORDS.has(posixFn[1]!)) {
          const name = posixFn[1]!;
          root.push({
            name,
            kind: 'Function',
            line: i + 1,
            column: columnOfGroup(raw, rawOffsets, 0, posixFn, 1),
            exported: !name.startsWith('_'),
            signature: compactSignature(raw),
          });
        } else {
          const exportMatch = /^(export|readonly)\s+([A-Za-z_][A-Za-z0-9_]*)=/d.exec(code);
          if (exportMatch) {
            const name = exportMatch[2]!;
            root.push({
              name,
              kind: exportMatch[1] === 'readonly' || /^[A-Z][A-Z0-9_]+$/.test(name) ? 'Constant' : 'Variable',
              line: i + 1,
              column: columnOfGroup(raw, rawOffsets, 0, exportMatch, 2),
              exported: true,
              signature: compactSignature(raw),
            });
          }
        }
      }
    }

    for (let k = 0; k < code.length; k++) {
      if (code[k] === '{' && (k === 0 || code[k - 1] !== '$')) braceDepth++;
      else if (code[k] === '}' && braceDepth > 0) braceDepth--;
    }
  }

  return root;
}

interface SqlScanState {
  inBlockComment: boolean;
  inSingleQuote: boolean;
  dollarTag: string | null;
}

function scanSqlLine(rawLine: string, state: SqlScanState): {code: string; rawOffsets: number[]} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const next = line[i + 1];

    if (state.inBlockComment) {
      if (ch === '*' && next === '/') {
        state.inBlockComment = false;
        i++;
      }
      continue;
    }
    if (state.dollarTag !== null) {
      if (ch === '$' && line.startsWith(state.dollarTag, i)) {
        i += state.dollarTag.length - 1;
        state.dollarTag = null;
      }
      continue;
    }
    if (state.inSingleQuote) {
      if (ch === "'") {
        if (next === "'") i++;
        else state.inSingleQuote = false;
      }
      continue;
    }
    if (ch === '-' && next === '-') break;
    if (ch === '/' && next === '*') {
      state.inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") {
      state.inSingleQuote = true;
      continue;
    }
    if (ch === '$') {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(line.slice(i));
      if (tagMatch) {
        state.dollarTag = tagMatch[0]!;
        i += state.dollarTag.length - 1;
        continue;
      }
    }
    chars.push(ch);
    rawOffsets.push(i);
  }

  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {code: chars.slice(start, end).join(''), rawOffsets: rawOffsets.slice(start, end)};
}

function extractSqlOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const state: SqlScanState = {inBlockComment: false, inSingleQuote: false, dollarTag: null};

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const {code, rawOffsets} = scanSqlLine(raw, state);
    if (!code) continue;

    const match =
      /^create\s+(?:or\s+replace\s+)?(?:(?:temp|temporary|unlogged|materialized|unique)\s+)*(table|view|function|procedure|trigger|type|index|schema)\s+(?:if\s+not\s+exists\s+)?([A-Za-z_"`[\]][A-Za-z0-9_.$"`[\]]*)/di.exec(
        code,
      );
    if (!match) continue;
    const kw = match[1]!.toLowerCase();
    const rawName = match[2]!;
    const cleanName = rawName.replace(/["`[\]]/g, '');
    if (!cleanName) continue;
    const kind: StaticSymbolKind =
      kw === 'table'
        ? 'Struct'
        : kw === 'view'
          ? 'Interface'
          : kw === 'function' || kw === 'procedure' || kw === 'trigger'
            ? 'Function'
            : kw === 'schema'
              ? 'Namespace'
              : kw === 'type'
                ? 'Type'
                : 'Constant';
    root.push({
      name: cleanName,
      kind,
      line: i + 1,
      column: columnOfGroup(raw, rawOffsets, 0, match, 2),
      exported: true,
      signature: compactSignature(raw),
    });
  }

  return root;
}

function shiftSymbolLocations(symbols: StaticSymbol[], lineOffset: number, firstLineColOffset: number): void {
  for (const sym of symbols) {
    if (sym.line === 1) sym.column += firstLineColOffset;
    sym.line += lineOffset;
    if (sym.children?.length) shiftSymbolLocations(sym.children, lineOffset, firstLineColOffset);
  }
}

/**
 * Extract `<script ...>...</script>` blocks from Vue / Svelte Single-File Components
 * (skipping HTML comments) and delegate to the TypeScript/JS outline with exact line/column offsets.
 */
function extractSfcOutline(text: string): StaticSymbol[] {
  const results: StaticSymbol[] = [];
  const lower = text.toLowerCase();
  let i = 0;

  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;

    if (text.startsWith('<!--', lt)) {
      const commentEnd = text.indexOf('-->', lt + 4);
      if (commentEnd < 0) break;
      i = commentEnd + 3;
      continue;
    }

    if (lower.startsWith('<script', lt) && (lt + 7 >= text.length || /[\s/>]/.test(text[lt + 7]!))) {
      // Scan attributes until closing `>` (respecting quoted attribute values).
      let j = lt + 7;
      let attrQuote: '"' | "'" | null = null;
      while (j < text.length) {
        const ch = text[j]!;
        if (attrQuote !== null) {
          if (ch === attrQuote) attrQuote = null;
        } else if (ch === '"' || ch === "'") {
          attrQuote = ch;
        } else if (ch === '>') {
          break;
        }
        j++;
      }
      if (j >= text.length) break;

      // Self-closing `<script src="..." />` has no inline body.
      if (text[j - 1] === '/') {
        i = j + 1;
        continue;
      }

      const contentStart = j + 1;
      const closeMatch = /<\/script\s*>/i.exec(text.slice(contentStart));
      const contentEnd = closeMatch ? contentStart + closeMatch.index : text.length;
      const scriptBody = text.slice(contentStart, contentEnd);

      let lineOffset = 0;
      let lastNewline = -1;
      for (let k = 0; k < contentStart; k++) {
        if (text[k] === '\n') {
          lineOffset++;
          lastNewline = k;
        }
      }
      const firstLineColOffset = [...text.slice(lastNewline + 1, contentStart)].length;
      const blockSymbols = extractTsOutline(scriptBody);
      shiftSymbolLocations(blockSymbols, lineOffset, firstLineColOffset);
      results.push(...blockSymbols);

      i = closeMatch ? contentEnd + closeMatch[0]!.length : text.length;
      continue;
    }

    i = lt + 1;
  }

  return results;
}

/**
 * Extract top-level and class-scoped symbol declarations from source text without launching any
 * external subprocess. Output order strictly follows source line order and is 100% deterministic.
 */
export function extractFileOutline(text: string, filePath: string): StaticSymbol[] {
  const lang = detectOutlineLanguage(filePath);
  if (!lang || !text) return [];
  switch (lang) {
    case 'ts':
      return extractTsOutline(text);
    case 'python':
      return extractPythonOutline(text);
    case 'go':
      return extractGoOutline(text);
    case 'rust':
      return extractRustOutline(text);
    case 'c-like':
      return extractCLikeOutline(text);
    case 'ruby':
      return extractRubyOutline(text);
    case 'php':
      return extractPhpOutline(text);
    case 'dart':
      return extractDartOutline(text);
    case 'elixir':
      return extractElixirOutline(text);
    case 'scala':
      return extractScalaOutline(text);
    case 'zig':
      return extractZigOutline(text);
    case 'lua':
      return extractLuaOutline(text);
    case 'shell':
      return extractShellOutline(text);
    case 'sql':
      return extractSqlOutline(text);
    case 'sfc':
      return extractSfcOutline(text);
  }
}

/** Format symbols using the exact same `Kind Name :line` outline format as LSP `documentSymbol`. */
export function formatDocumentOutline(symbols: readonly StaticSymbol[], maxLines = 500): string[] {
  const out: string[] = [];
  const visit = (items: readonly StaticSymbol[], depth: number) => {
    for (const symbol of items) {
      if (out.length >= maxLines) return;
      out.push(`${'  '.repeat(depth)}${symbol.kind} ${symbol.name} :${symbol.line}`);
      if (symbol.children?.length) visit(symbol.children, depth + 1);
    }
  };
  visit(symbols, 0);
  return out;
}

/** Flatten nested symbols (e.g. `Class.method`) for workspace symbol search. */
export function flattenSymbols(
  symbols: readonly StaticSymbol[],
  prefix = '',
): {symbol: StaticSymbol; qualifiedName: string}[] {
  const out: {symbol: StaticSymbol; qualifiedName: string}[] = [];
  for (const symbol of symbols) {
    const qualifiedName = prefix ? `${prefix}.${symbol.name}` : symbol.name;
    out.push({symbol, qualifiedName});
    if (symbol.children?.length) {
      const childPrefix =
        symbol.kind === 'Module' && symbol.name.startsWith('impl ') ? symbol.name.slice(5) : symbol.name;
      out.push(...flattenSymbols(symbol.children, childPrefix));
    }
  }
  return out;
}
