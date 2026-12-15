import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import type {ToolDescriptor} from '@cosmew/contracts';
import {LSP_LIMITS, toCodePointColumn, toUtf16Character} from '@cosmew/code-intel';
import {looksBinary, WorkspaceDenied, type ResolvedPath} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {outsideWorkingDirectories, readTargetDecision, resolveWorkspacePath} from '../../working-roots';

/**
 * Code intelligence tools (ADR 0043). `lsp` answers the nine read operations of OpenCode v1.19.5
 * `tool/lsp.ts` (read 2026-11-17); `lsp_rename` turns the server's WorkspaceEdit into one patch
 * plan that goes through the normal write approval. Positions are 1-based lines and 1-based
 * code-point columns. Locations are filtered by the read policy: code is quoted only for files the
 * read policy allows; other workspace files show path and line; Git and Cosmew state are omitted;
 * files outside the workspace show their path and line only.
 */
export const LSP_OPERATIONS = [
  'goToDefinition',
  'findReferences',
  'hover',
  'documentSymbol',
  'workspaceSymbol',
  'repoMap',
  'goToImplementation',
  'prepareCallHierarchy',
  'incomingCalls',
  'outgoingCalls',
] as const;

export const MAX_RESULTS = 100;

export const lspInput = z.strictObject({
  operation: z.enum(LSP_OPERATIONS),
  path: z.string().min(1).max(1024),
  line: z.number().int().min(1).optional(),
  character: z.number().int().min(1).optional(),
  query: z.string().max(200).optional(),
});

export type LspInput = z.infer<typeof lspInput>;

export const lspDescriptor: ToolDescriptor = {
  name: 'lsp',
  capability: 'code.intel',
  description:
    'LSP + fast static code map (prefer to grep/repeated reads). 1-based positions except repoMap (dir/file, opt query), documentSymbol (file), workspaceSymbol (dir/file + query). External paths ask.',
  inputSchema: {
    type: 'object',
    properties: {
      operation: {type: 'string', enum: [...LSP_OPERATIONS]},
      path: {type: 'string'},
      line: {type: 'integer', minimum: 1},
      character: {type: 'integer', minimum: 1},
      query: {type: 'string'},
    },
    required: ['operation', 'path'],
    additionalProperties: false,
  },
  parallel: true,
};

export const renameInput = z.strictObject({
  path: z.string().min(1).max(1024),
  line: z.number().int().min(1),
  character: z.number().int().min(1),
  newName: z.string().min(1).max(200),
});

export const lspRenameDescriptor: ToolDescriptor = {
  name: 'lsp_rename',
  capability: 'fs.write',
  description: 'Rename symbol via LSP (1-based line/column); shows diff for approval.',
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string'},
      line: {type: 'integer', minimum: 1},
      character: {type: 'integer', minimum: 1},
      newName: {type: 'string'},
    },
    required: ['path', 'line', 'character', 'newName'],
    additionalProperties: false,
  },
};

export type Range = {start: {line: number; character: number}; end: {line: number; character: number}};
export type Location = {
  uri?: string;
  targetUri?: string;
  range?: Range;
  targetSelectionRange?: Range;
  targetRange?: Range;
};
export type TextEdit = {range: Range; newText: string};

export const refuse = (code: string, content: string): ToolOutput => ({status: 'error', code, content});

export function position(text: string, line: number, character: number) {
  const lines = text.split('\n');
  const zeroLine = Math.min(line - 1, Math.max(0, lines.length - 1));
  const rawLine = (lines[zeroLine] ?? '').replace(/\r$/, '');
  return {line: zeroLine, character: toUtf16Character(rawLine, character)};
}

/** A location rendered under the read policy (see the module comment). */
export function locationLine(
  options: ToolDispatcherOptions,
  uri: string | undefined,
  range: Range | undefined,
  label = '',
): string | null {
  if (!uri || !range) return null;
  let absolute: string;
  try {
    absolute = fileURLToPath(uri);
  } catch {
    return null;
  }
  const line = range.start.line + 1;
  let file: ResolvedPath;
  try {
    file = resolveWorkspacePath(options, absolute);
  } catch (error) {
    if (error instanceof WorkspaceDenied && error.reason === 'outside-workspace')
      return `${absolute}:${line}${label ? `  ${label}` : ''} (outside the workspace)`;
    return null;
  }
  const decision = readTargetDecision(options, file);
  if (decision.effect === 'deny') return null;
  let code = '';
  let column = range.start.character + 1;
  if (decision.effect === 'allow' && file.kind === 'file') {
    try {
      const {bytes, size} = options.workspace.readBytes(file, LSP_LIMITS.maxSyncFileBytes);
      if (size <= LSP_LIMITS.maxSyncFileBytes && !looksBinary(bytes)) {
        const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
        const source = (text.split('\n')[range.start.line] ?? '').replace(/\r$/, '');
        column = toCodePointColumn(source, range.start.character);
        code = source.trim().slice(0, 200);
      }
    } catch {
      /* path and line only */
    }
  }
  return `${file.relative}:${line}:${column}${label ? `  ${label}` : ''}${code ? `  ${code}` : ''}${outsideWorkingDirectories(options, file.absolute) && decision.effect !== 'allow' ? ' (outside the workspace; read approval required)' : ''}`;
}

const SYMBOL_KINDS = [
  '',
  'File',
  'Module',
  'Namespace',
  'Package',
  'Class',
  'Method',
  'Property',
  'Field',
  'Constructor',
  'Enum',
  'Interface',
  'Function',
  'Variable',
  'Constant',
  'String',
  'Number',
  'Boolean',
  'Array',
  'Object',
  'Key',
  'Null',
  'EnumMember',
  'Struct',
  'Event',
  'Operator',
  'TypeParameter',
];

export const kindName = (kind: unknown) => SYMBOL_KINDS[Number(kind)] ?? 'Symbol';

export function hoverText(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const contents = (value as {contents?: unknown}).contents;
  const one = (item: unknown): string =>
    typeof item === 'string'
      ? item
      : item && typeof item === 'object'
        ? String((item as {value?: unknown}).value ?? '')
        : '';
  return (Array.isArray(contents) ? contents.map(one).join('\n') : one(contents)).slice(0, 8192);
}

export function locations(options: ToolDispatcherOptions, value: unknown): string[] {
  const list = (Array.isArray(value) ? value : value ? [value] : []) as Location[];
  return list
    .slice(0, MAX_RESULTS)
    .map(l => locationLine(options, l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange ?? l.targetRange))
    .filter((l): l is string => l !== null);
}

export function documentSymbols(value: unknown, depth = 0, out: string[] = []): string[] {
  for (const symbol of (Array.isArray(value) ? value : []) as {
    name?: string;
    kind?: number;
    range?: Range;
    location?: {range?: Range};
    children?: unknown[];
  }[]) {
    if (out.length >= 500) break;
    const range = symbol.range ?? symbol.location?.range;
    out.push(
      `${'  '.repeat(depth)}${kindName(symbol.kind)} ${symbol.name ?? '?'}${range ? ` :${range.start.line + 1}` : ''}`,
    );
    if (symbol.children) documentSymbols(symbol.children, depth + 1, out);
  }
  return out;
}
