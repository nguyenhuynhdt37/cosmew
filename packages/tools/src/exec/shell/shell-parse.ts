import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import type {ShellParsers} from '@cosmew/security';
import runtimeWasmAsset from 'web-tree-sitter/web-tree-sitter.wasm' with {type: 'file'};
import bashWasmAsset from 'tree-sitter-bash/tree-sitter-bash.wasm' with {type: 'file'};

/**
 * Phân tích cú pháp Bash bằng tree-sitter, chuyển từ Codex `shell-command/src/bash.rs` (openai/codex
 * 090be4df0724cdef5758e6a0934ba557af8b6bbe, đọc ngày 2026-11-17). ADR 0040.
 *
 * - `parsePlainCommands` = `try_parse_word_only_commands_sequence`: cơ chế allowlist. Chỉ các từ
 *   thuần nối bằng `&&`, `||`, `;` và `|` mới được phân tích; mọi cấu trúc khác (subshell, redirect,
 *   heredoc, expansion, substitution, phép gán, luồng điều khiển, hàm…) làm toàn bộ script không phân
 *   tích được, và script không phân tích được bị coi là một lệnh mờ duy nhất.
 * - `parseLiteralCommands` = `parse_shell_lc_literal_commands`: các từ biết tĩnh của mọi nút lệnh
 *   trong cây hợp lệ. Chỉ dùng làm đầu vào cho heuristic lệnh nguy hiểm và không bao giờ dùng để
 *   chứng minh lệnh an toàn.
 *
 * Runtime WASM và ngữ pháp chỉ nạp một lần từ dependency nội tại của gói này, không bao giờ từ
 * workspace. Bộ phân tích nạp lỗi sẽ không phân tích gì (bên gọi fail-closed).
 */

type Node = {
  type: string;
  isNamed: boolean;
  text: string;
  startIndex: number;
  namedChildren: (Node | null)[];
  children: (Node | null)[];
  namedChild(index: number): Node | null;
  hasError: boolean;
};
type Parser = {parse(source: string): {rootNode: Node; delete(): void} | null};

let parser: Parser | null = null;
let loading: Promise<boolean> | null = null;

async function readWasmBytes(assetPath: string, fallbackSpec: string): Promise<Uint8Array> {
  try {
    if (typeof Bun !== 'undefined') {
      const file = Bun.file(assetPath);
      if (await file.exists()) return new Uint8Array(await file.arrayBuffer());
    }
    return new Uint8Array(readFileSync(assetPath));
  } catch {
    const require = createRequire(import.meta.url);
    return new Uint8Array(readFileSync(require.resolve(fallbackSpec)));
  }
}

/** Nạp bộ phân tích một lần; trả về false (và giữ trạng thái không khả dụng) khi không nạp được WASM. */
export function ensureShellParser(): Promise<boolean> {
  if (parser) return Promise.resolve(true);
  return (loading ??= (async () => {
    try {
      const {Parser, Language} = (await import('web-tree-sitter')) as unknown as {
        Parser: {
          init(moduleOptions?: {wasmBinary?: Uint8Array}): Promise<void>;
          new (): Parser & {setLanguage(language: unknown): void};
        };
        Language: {load(input: string | Uint8Array): Promise<unknown>};
      };
      const [runtimeWasm, bashWasm] = await Promise.all([
        readWasmBytes(runtimeWasmAsset, 'web-tree-sitter/web-tree-sitter.wasm'),
        readWasmBytes(bashWasmAsset, 'tree-sitter-bash/tree-sitter-bash.wasm'),
      ]);
      await Parser.init({wasmBinary: runtimeWasm});
      const language = await Language.load(bashWasm);
      const instance = new Parser();
      instance.setLanguage(language);
      parser = instance;
      return true;
    } catch {
      loading = null;
      return false;
    }
  })());
}

/** Độ dài script tối đa đưa vào bộ phân tích; dài hơn sẽ không phân tích. */
const MAX_SCRIPT_CHARS = 64 * 1024;

function withTree<T>(script: string, use: (root: Node) => T | null): T | null {
  if (!parser || script.length > MAX_SCRIPT_CHARS) return null;
  const tree = parser.parse(script);
  if (!tree) return null;
  try {
    return use(tree.rootNode);
  } finally {
    tree.delete();
  }
}

/** Danh sách ALLOWED_KINDS của Codex cho chuỗi lệnh chỉ gồm từ thuần. */
const ALLOWED_KINDS = new Set([
  'program',
  'list',
  'pipeline',
  'command',
  'command_name',
  'word',
  'string',
  'string_content',
  'raw_string',
  'number',
  'concatenation',
]);
/** Danh sách token dấu câu ALLOWED_PUNCT_TOKENS của Codex. */
const ALLOWED_PUNCT_TOKENS = new Set(['&&', '||', ';', '|', '"', "'"]);

/** Codex `is_literal_word_or_number`. */
function isLiteralWordOrNumber(node: Node): boolean {
  if (node.type !== 'word' && node.type !== 'number') return false;
  if (node.namedChildren.length) return false;
  const word = node.text;
  return !word.startsWith('=') && !/[{}*?[\]\\~^#$`]/.test(word);
}

/** Codex `parse_double_quoted_string`. */
function parseDoubleQuoted(node: Node): string | null {
  if (node.type !== 'string') return null;
  if (node.namedChildren.some(part => part?.type !== 'string_content')) return null;
  const raw = node.text;
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return null;
  const stripped = raw.slice(1, -1);
  if (/\\[$`"\\\n]/.test(stripped)) return null;
  return stripped;
}

/** Codex `parse_raw_string`. */
function parseRawString(node: Node): string | null {
  if (node.type !== 'raw_string') return null;
  const raw = node.text;
  return raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1) : null;
}

/** Codex `parse_plain_command_from_node`. */
function plainCommand(command: Node): string[] | null {
  const words: string[] = [];
  for (const child of command.namedChildren) {
    if (!child) return null;
    switch (child.type) {
      case 'command_name': {
        const word = child.namedChild(0);
        if (!word || word.type !== 'word') return null;
        words.push(word.text);
        break;
      }
      case 'word':
      case 'number':
        words.push(child.text);
        break;
      case 'string': {
        const parsed = parseDoubleQuoted(child);
        if (parsed === null) return null;
        words.push(parsed);
        break;
      }
      case 'raw_string': {
        const parsed = parseRawString(child);
        if (parsed === null) return null;
        words.push(parsed);
        break;
      }
      case 'concatenation': {
        let joined = '';
        for (const part of child.namedChildren) {
          if (!part) return null;
          if (part.type === 'word' || part.type === 'number') joined += part.text;
          else if (part.type === 'string') {
            const parsed = parseDoubleQuoted(part);
            if (parsed === null) return null;
            joined += parsed;
          } else if (part.type === 'raw_string') {
            const parsed = parseRawString(part);
            if (parsed === null) return null;
            joined += parsed;
          } else return null;
        }
        if (!joined) return null;
        words.push(joined);
        break;
      }
      default:
        return null;
    }
  }
  return words;
}

/** Cache phân tích LRU theo khóa script lệnh để tránh chạy lại tree-sitter dư thừa. */
const PARSE_CACHE_LIMIT = 64;
const parseCache = new Map<string, {plain: string[][] | null; literal: string[][] | null}>();

function cloneCommands(commands: string[][] | null): string[][] | null {
  return commands ? commands.map(words => [...words]) : null;
}

function extractPlainCommands(root: Node): string[][] | null {
  if (root.hasError) return null;
  const commands: Node[] = [];
  const stack: Node[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.isNamed) {
      if (!ALLOWED_KINDS.has(node.type)) return null;
      if ((node.type === 'word' || node.type === 'number') && !isLiteralWordOrNumber(node)) return null;
      if (node.type === 'command') commands.push(node);
    } else {
      if (/[&;|]/.test(node.type) && !ALLOWED_PUNCT_TOKENS.has(node.type)) return null;
      if (!(ALLOWED_PUNCT_TOKENS.has(node.type) || node.type.trim() === '')) return null;
    }
    for (const child of node.children) if (child) stack.push(child);
  }
  commands.sort((a, b) => a.startIndex - b.startIndex);
  const out: string[][] = [];
  for (const command of commands) {
    const words = plainCommand(command);
    if (!words) return null;
    out.push(words);
  }
  return out;
}

function extractLiteralCommands(root: Node): string[][] | null {
  if (root.hasError) return null;
  const commands: string[][] = [];
  const stack: Node[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'command') {
      // Hàm `parse_literal_command_from_node` của Codex: các từ động bị bỏ qua.
      const words: string[] = [];
      let named = false;
      let valid = true;
      for (const child of node.namedChildren) {
        if (!child) continue;
        if (child.type === 'command_name') {
          const inner = child.namedChild(0);
          const name = inner ? literalWord(inner) : null;
          if (name === null) {
            valid = false;
            break;
          }
          words.push(name);
          named = true;
        } else if (named) {
          const word = literalWord(child);
          if (word !== null) words.push(word);
        }
      }
      if (valid && named) commands.push(words);
    }
    for (const child of node.namedChildren) if (child) stack.push(child);
  }
  return commands;
}

function parseScriptCached(script: string): {plain: string[][] | null; literal: string[][] | null} | null {
  if (!parser || script.length > MAX_SCRIPT_CHARS) return null;
  const cached = parseCache.get(script);
  if (cached) {
    parseCache.delete(script);
    parseCache.set(script, cached);
    return cached;
  }
  const analyzed = withTree(script, root => ({
    plain: extractPlainCommands(root),
    literal: extractLiteralCommands(root),
  }));
  if (!analyzed) return null;
  if (parseCache.size >= PARSE_CACHE_LIMIT) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) parseCache.delete(oldest);
  }
  parseCache.set(script, analyzed);
  return analyzed;
}

/** Hàm `try_parse_word_only_commands_sequence` của Codex trên script đã phân tích; null = không phân tích được. */
export function parsePlainCommands(script: string): string[][] | null {
  const analyzed = parseScriptCached(script);
  return analyzed ? cloneCommands(analyzed.plain) : null;
}

/** Codex `parse_literal_shell_word`. */
function literalWord(node: Node): string | null {
  switch (node.type) {
    case 'word':
    case 'number':
      return isLiteralWordOrNumber(node) ? node.text : null;
    case 'string':
      return parseDoubleQuoted(node);
    case 'raw_string':
      return parseRawString(node);
    case 'concatenation': {
      let joined = '';
      for (const part of node.namedChildren) {
        const text = part ? literalWord(part) : null;
        if (text === null) return null;
        joined += text;
      }
      return joined || null;
    }
    default:
      return null;
  }
}

/** Hàm `parse_shell_lc_literal_commands` của Codex trên script: các từ nguyên văn của mọi nút lệnh. */
export function parseLiteralCommands(script: string): string[][] | null {
  const analyzed = parseScriptCached(script);
  return analyzed ? cloneCommands(analyzed.literal) : null;
}

/** Các bộ phân tích mà `@cosmew/security` dùng để phân loại lệnh. */
export const shellParsers: ShellParsers = {plain: parsePlainCommands, literal: parseLiteralCommands};
