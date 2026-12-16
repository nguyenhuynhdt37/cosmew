import {isFileChangeTool, type Message, type ToolCall} from '@cosmew/contracts';
import {LESSON_HEADER} from '../lesson-turn';

const PRUNED_PREFIX = '[pruned earlier ';
const COSMEW_NOTICE_PREFIX = '[Cosmew ';
const MAX_SIGNAL_CHARS = 48_000;
const MAX_IDENTIFIERS = 6_000;

export const KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'function',
  'return',
  'else',
  'with',
  'constructor',
  'super',
  'import',
  'export',
  'await',
  'async',
  'typeof',
]);

/** Tên ngắn hoặc chung chung dễ khớp văn bản thường; chỉ tính khi trông giống định danh mã nguồn. */
const GENERIC = new Set([
  'name',
  'data',
  'type',
  'test',
  'main',
  'init',
  'index',
  'value',
  'values',
  'error',
  'result',
  'results',
  'options',
  'config',
  'input',
  'output',
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'class',
  'const',
  'true',
  'false',
  'null',
  'undefined',
  'this',
  'self',
  'path',
  'file',
  'files',
  'line',
  'lines',
  'text',
  'item',
  'items',
  'list',
  'node',
  'args',
  'call',
  'calls',
  'read',
  'write',
  'edit',
  'run',
  'start',
  'stop',
  'handle',
  'create',
  'update',
  'delete',
  'get',
  'set',
]);

export const PATH_RE =
  /(?<![\w./@-])((?:\.{0,2}\/)?(?:[\w@~.-]+\/)*[\w@~-][\w@~.-]*\.[A-Za-z][A-Za-z0-9]{0,7})(?:(?::|#L|\()(\d{1,6})(?:[:,]\d{1,5})?\)?)?/g;
export const IDENT_RE = /[A-Za-z_$][\w$]{3,}/g;
const PATH_FIELDS = ['path', 'file_path', 'filePath'] as const;

export interface RecallTail {
  strongPaths: Map<string, Set<number>>;
  weakPaths: Set<string>;
  identifiers: Set<string>;
  satisfiedOutputs: Set<string>;
  satisfiedPaths: Set<string>;
}

export const normalizePath = (value: string) => value.replace(/\\/g, '/').replace(/^\.\//, '');

export const pathsMatch = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

export function callInputPath(call: ToolCall): string | undefined {
  const input = call.input as Record<string, unknown> | undefined;
  for (const field of PATH_FIELDS) {
    const value = input?.[field];
    if (typeof value === 'string' && value) return normalizePath(value);
  }
}

export function isSpecific(symbol: string): boolean {
  if (symbol.length < 4 || KEYWORDS.has(symbol)) return false;
  if (symbol.length >= 8) return true;
  if (GENERIC.has(symbol.toLowerCase())) return false;
  return /_|\d|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(symbol);
}

function isNotice(message: Message): boolean {
  // Thông báo của host (sổ cái, recall, bài học) không phải bằng chứng về tác vụ.
  return message.content.startsWith(COSMEW_NOTICE_PREFIX) || message.content.startsWith(LESSON_HEADER);
}

/** Tín hiệu lấy từ yêu cầu user mới nhất và hai vòng tool gần nhất (phần đuôi được bảo vệ). */
export function readTail(history: readonly Message[]): RecallTail {
  let rounds = 0;
  let start = 0;
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index]!;
    if (message.role === 'assistant' && message.toolCalls?.length && ++rounds === 2) {
      start = index;
      break;
    }
  }
  const lastUser = history.findLastIndex(message => message.role === 'user' && !isNotice(message));
  const tail: RecallTail = {
    strongPaths: new Map(),
    weakPaths: new Set(),
    identifiers: new Set(),
    satisfiedOutputs: new Set(),
    satisfiedPaths: new Set(),
  };
  let budget = MAX_SIGNAL_CHARS;
  const addPaths = (text: string, strongBase: boolean) => {
    for (const match of text.matchAll(PATH_RE)) {
      const path = normalizePath(match[1]!);
      const line = match[2] ? Number(match[2]) : undefined;
      if (strongBase || line !== undefined) {
        const lines = tail.strongPaths.get(path) ?? new Set<number>();
        if (line !== undefined) lines.add(line);
        tail.strongPaths.set(path, lines);
      } else tail.weakPaths.add(path);
    }
  };
  const addText = (text: string, strongPaths: boolean) => {
    const slice = text.length > budget ? text.slice(-budget) : text;
    budget -= slice.length;
    addPaths(slice, strongPaths);
    if (tail.identifiers.size < MAX_IDENTIFIERS) {
      for (const match of slice.matchAll(IDENT_RE)) tail.identifiers.add(match[0]);
    }
  };
  const from = Math.min(start, lastUser < 0 ? start : lastUser);
  for (let index = history.length - 1; index >= from && budget > 0; index--) {
    const message = history[index]!;
    if (isNotice(message) || message.content.startsWith(PRUNED_PREFIX)) continue;
    if (index < start && index !== lastUser) continue;
    if (message.role === 'user') addText(message.content, true);
    else if (message.role === 'assistant') {
      if (message.content) addText(message.content, true);
      for (const call of message.toolCalls ?? []) {
        const path = callInputPath(call);
        if (path) {
          if (call.name === 'read') tail.satisfiedPaths.add(path);
          const lines = tail.strongPaths.get(path) ?? new Set<number>();
          tail.strongPaths.set(path, lines);
        }
        const outputId = (call.input as {output_id?: unknown} | undefined)?.output_id;
        if (call.name === 'tool_output' && typeof outputId === 'string') tail.satisfiedOutputs.add(outputId);
        addText(JSON.stringify(call.input ?? {}), false);
      }
    } else addText(message.content, false);
  }
  return tail;
}

export function findCall(history: readonly Message[], before: number, id: string | undefined): ToolCall | undefined {
  if (!id) return;
  for (let index = Math.min(before, history.length) - 1; index >= 0; index--) {
    const call = history[index]!.toolCalls?.find(candidate => candidate.id === id);
    if (call) return call;
  }
}

export function modifiedAfter(history: readonly Message[], from: number, path: string): ToolCall | undefined {
  for (let index = from + 1; index < history.length; index++) {
    for (const call of history[index]!.toolCalls ?? []) {
      if (isFileChangeTool(call.name) && JSON.stringify(call.input ?? {}).includes(path)) return call;
    }
  }
}
