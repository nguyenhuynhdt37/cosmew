import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {FutrynError, type ToolDescriptor} from '@cosmew/contracts';
import {
  buildRepoMap,
  extractFileOutline,
  formatDocumentOutline,
  lspFailureMessage,
  offsetAt,
  REPO_MAP_LIMITS,
  searchStaticWorkspaceSymbols,
  toCodePointColumn,
  toUtf16Character,
  type LspManager,
} from '@cosmew/code-intel';
import {WorkspaceDenied, type ResolvedPath} from '@cosmew/workspace';
import {type ToolDispatcherOptions, type ToolOutput} from '../context';
import {
  locateWorkspaceWriteTarget,
  outsideWorkingDirectories,
  readTargetDecision,
  resolveWorkspacePath,
} from '../working-roots';
import {PatchError} from '../patch/parser';
import {ApplyPatchRuntime} from '../runtimes/apply-patch';
import type {ReadLedger} from '../runtimes/read-ledger';
import type {PreparedTool, ToolHandler} from './types';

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
const MAX_RESULTS = 100;

const lspInput = z.strictObject({
  operation: z.enum(LSP_OPERATIONS),
  path: z.string().min(1).max(1024),
  line: z.number().int().min(1).optional(),
  character: z.number().int().min(1).optional(),
  query: z.string().max(200).optional(),
});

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

const renameInput = z.strictObject({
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

type Range = {start: {line: number; character: number}; end: {line: number; character: number}};
type Location = {uri?: string; targetUri?: string; range?: Range; targetSelectionRange?: Range; targetRange?: Range};

const refuse = (code: string, content: string): ToolOutput => ({status: 'error', code, content});

function position(text: string, line: number, character: number) {
  const lines = text.split('\n');
  const zeroLine = Math.min(line - 1, Math.max(0, lines.length - 1));
  const rawLine = (lines[zeroLine] ?? '').replace(/\r$/, '');
  return {line: zeroLine, character: toUtf16Character(rawLine, character)};
}

/** A location rendered under the read policy (see the module comment). */
function locationLine(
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
      const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(
        options.workspace.readBytes(file, 8 * 1024 * 1024).bytes,
      );
      const source = (text.split('\n')[range.start.line] ?? '').replace(/\r$/, '');
      column = toCodePointColumn(source, range.start.character);
      code = source.trim().slice(0, 200);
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
const kindName = (kind: unknown) => SYMBOL_KINDS[Number(kind)] ?? 'Symbol';

function hoverText(value: unknown): string {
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

function locations(options: ToolDispatcherOptions, value: unknown): string[] {
  const list = (Array.isArray(value) ? value : value ? [value] : []) as Location[];
  return list
    .slice(0, MAX_RESULTS)
    .map(l => locationLine(options, l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange ?? l.targetRange))
    .filter((l): l is string => l !== null);
}

function documentSymbols(value: unknown, depth = 0, out: string[] = []): string[] {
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

function readStaticOutlineFile(options: ToolDispatcherOptions, file: ResolvedPath): ToolOutput {
  const {bytes, size} = options.workspace.readBytes(file, REPO_MAP_LIMITS.maxFileBytes);
  if (size > REPO_MAP_LIMITS.maxFileBytes)
    return {
      status: 'ok',
      target: file.relative,
      content: `${file.relative} exceeds ${Math.floor(REPO_MAP_LIMITS.maxFileBytes / 1024)} KiB static outline cap.`,
    };
  const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
  const lines = formatDocumentOutline(extractFileOutline(text, file.relative));
  return {
    status: 'ok',
    target: file.relative,
    content: lines.length ? lines.join('\n') : 'No symbols.',
  };
}

function staticCanRead(options: ToolDispatcherOptions, root: ResolvedPath): (file: ResolvedPath) => boolean {
  const rootOutside = outsideWorkingDirectories(options, root.absolute);
  return file => {
    const decision = readTargetDecision(options, file);
    if (decision.effect === 'allow') return true;
    // When the caller explicitly authorized scanning an outside directory, allow ordinary source
    // files inside that approved directory while still refusing secrets, .git, and deny rules.
    return rootOutside && decision.effect === 'ask' && decision.reason === 'outside-working-directories';
  };
}

function runStaticRepoMap(
  options: ToolDispatcherOptions,
  target: ResolvedPath,
  query: string | undefined,
  signal?: AbortSignal,
): ToolOutput {
  const result = buildRepoMap({
    workspace: options.workspace,
    root: target,
    resolvePath: path => resolveWorkspacePath(options, path),
    canRead: staticCanRead(options, target),
    query,
    signal,
  });
  return {
    status: 'ok',
    target: target.relative,
    content: result.content,
    truncated: result.truncated || undefined,
  };
}

function runStaticWorkspaceSymbols(
  options: ToolDispatcherOptions,
  target: ResolvedPath,
  query: string,
  signal?: AbortSignal,
): ToolOutput {
  const result = searchStaticWorkspaceSymbols({
    workspace: options.workspace,
    root: target,
    resolvePath: path => resolveWorkspacePath(options, path),
    canRead: staticCanRead(options, target),
    query,
    signal,
  });
  return {
    status: 'ok',
    target: target.relative,
    content: result.lines.length ? result.lines.join('\n') : 'No symbols.',
    truncated: result.truncated || undefined,
  };
}

export function lspHandler(options: ToolDispatcherOptions): ToolHandler {
  const lsp = () => options.codeIntel!;
  return {
    descriptor: lspDescriptor,
    available: () => Boolean(options.codeIntel),
    discoverable: () => Boolean(options.codeIntel),
    unavailable: {
      status: 'error',
      code: 'LSP_UNAVAILABLE',
      content: 'Language servers need the native command sandbox, which is not available on this host.',
    },
    prepare(args) {
      const parsed = lspInput.safeParse(args);
      if (!parsed.success)
        return refuse(
          'INVALID_INPUT',
          `Expected {operation: ${LSP_OPERATIONS.join('|')}, path, line?, character?, query?}.`,
        );
      const input = parsed.data;
      const nonPositional =
        input.operation === 'documentSymbol' || input.operation === 'workspaceSymbol' || input.operation === 'repoMap';
      if (!nonPositional && (input.line === undefined || input.character === undefined))
        return refuse('INVALID_INPUT', `${input.operation} needs line and character (1-based).`);
      if (input.operation === 'workspaceSymbol' && !input.query)
        return refuse('INVALID_INPUT', 'workspaceSymbol needs a query.');
      const file = resolveWorkspacePath(options, input.path);

      // Static Repo Map works on directories and single files with zero subprocesses.
      if (input.operation === 'repoMap') {
        if (file.kind !== 'directory' && file.kind !== 'file')
          return refuse('INVALID_INPUT', `${file.relative} is not a file or directory.`);
        const execute = async (signal?: AbortSignal) => runStaticRepoMap(options, file, input.query, signal);
        return file.kind === 'directory'
          ? {kind: 'search', file, reason: 'search-skips-secrets', execute}
          : {kind: 'read', file, execute};
      }

      // Directory-scoped workspaceSymbol uses fast static symbol search under full search policy.
      if (input.operation === 'workspaceSymbol' && file.kind === 'directory') {
        return {
          kind: 'search',
          file,
          reason: 'search-skips-secrets',
          execute: async signal => runStaticWorkspaceSymbols(options, file, input.query!, signal),
        };
      }

      if (file.kind !== 'file') return refuse('INVALID_INPUT', `${file.relative} is not a file.`);

      const manager = lsp();
      const serverReady = manager.available() && manager.status(file).ok;

      // Static fallback for documentSymbol / workspaceSymbol when no language server is available.
      if (!serverReady) {
        if (input.operation === 'documentSymbol') {
          return {
            kind: 'read',
            file,
            execute: async () => readStaticOutlineFile(options, file),
          };
        }
        if (input.operation === 'workspaceSymbol') {
          const scanRoot = options.workspace.resolve('.');
          return {
            kind: 'read',
            file,
            execute: async signal => runStaticWorkspaceSymbols(options, scanRoot, input.query!, signal),
          };
        }
        const status = manager.available()
          ? manager.status(file)
          : ({
              ok: false,
              reason: 'unavailable',
              message: 'Language servers need the native command sandbox, which is not available on this host.',
            } as const);
        return refuse('LSP_UNAVAILABLE', !status.ok ? status.message : 'Language server unavailable.');
      }

      return {
        kind: 'read',
        file,
        execute: async signal => {
          try {
            return await runOperation(options, manager, file, input, signal);
          } catch (error) {
            if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) throw error;
            if (input.operation === 'documentSymbol') return readStaticOutlineFile(options, file);
            if (input.operation === 'workspaceSymbol') {
              const scanRoot = options.workspace.resolve('.');
              return runStaticWorkspaceSymbols(options, scanRoot, input.query!, signal);
            }
            if (error instanceof FutrynError && error.code === 'TIMEOUT')
              return refuse('LSP_TIMEOUT', 'The language server did not answer within 10 seconds.');
            return refuse('LSP_FAILED', lspFailureMessage(error) ?? 'The language server request failed.');
          }
        },
      };
    },
  };
}

async function runOperation(
  options: ToolDispatcherOptions,
  lsp: LspManager,
  file: ResolvedPath,
  input: z.infer<typeof lspInput>,
  signal?: AbortSignal,
): Promise<ToolOutput> {
  const at = (uri: string, text: string) => ({
    textDocument: {uri},
    position: position(text, input.line ?? 1, input.character ?? 1),
  });
  const done = (lines: string[], empty: string): ToolOutput => ({
    status: 'ok',
    target: file.relative,
    content: lines.length ? lines.join('\n') : empty,
  });
  switch (input.operation) {
    case 'goToDefinition':
    case 'goToImplementation':
    case 'findReferences': {
      const method =
        input.operation === 'goToDefinition'
          ? 'textDocument/definition'
          : input.operation === 'goToImplementation'
            ? 'textDocument/implementation'
            : 'textDocument/references';
      const {result} = await lsp.request<unknown>(
        file,
        method,
        (uri, text) => ({
          ...at(uri, text),
          ...(method === 'textDocument/references' ? {context: {includeDeclaration: true}} : {}),
        }),
        signal,
      );
      return done(locations(options, result), 'No results.');
    }
    case 'hover': {
      const {result} = await lsp.request<unknown>(file, 'textDocument/hover', at, signal);
      return done(hoverText(result) ? [hoverText(result)] : [], 'No hover information.');
    }
    case 'documentSymbol': {
      const {result} = await lsp.request<unknown>(
        file,
        'textDocument/documentSymbol',
        uri => ({textDocument: {uri}}),
        signal,
      );
      return done(documentSymbols(result), 'No symbols.');
    }
    case 'workspaceSymbol': {
      const result = await lsp.workspaceRequest<unknown>(file, 'workspace/symbol', {query: input.query}, signal);
      const lines = ((Array.isArray(result) ? result : []) as {name?: string; kind?: number; location?: Location}[])
        .slice(0, MAX_RESULTS)
        .map(symbol =>
          locationLine(
            options,
            symbol.location?.uri,
            symbol.location?.range,
            `${kindName(symbol.kind)} ${symbol.name ?? '?'}`,
          ),
        )
        .filter((l): l is string => l !== null);
      return done(lines, 'No symbols.');
    }
    case 'prepareCallHierarchy':
    case 'incomingCalls':
    case 'outgoingCalls': {
      const {result} = await lsp.request<unknown>(file, 'textDocument/prepareCallHierarchy', at, signal);
      const items = (Array.isArray(result) ? result : []) as {
        name?: string;
        kind?: number;
        uri?: string;
        selectionRange?: Range;
        range?: Range;
      }[];
      if (input.operation === 'prepareCallHierarchy')
        return done(
          items
            .map(item =>
              locationLine(
                options,
                item.uri,
                item.selectionRange ?? item.range,
                `${kindName(item.kind)} ${item.name ?? '?'}`,
              ),
            )
            .filter((l): l is string => l !== null),
          'No call hierarchy item at this position.',
        );
      if (!items[0]) return done([], 'No call hierarchy item at this position.');
      const incoming = input.operation === 'incomingCalls';
      const calls = await lsp.workspaceRequest<unknown>(
        file,
        incoming ? 'callHierarchy/incomingCalls' : 'callHierarchy/outgoingCalls',
        {item: items[0]},
        signal,
      );
      const lines = ((Array.isArray(calls) ? calls : []) as {from?: (typeof items)[0]; to?: (typeof items)[0]}[])
        .slice(0, MAX_RESULTS)
        .map(call => {
          const item = incoming ? call.from : call.to;
          return item
            ? locationLine(
                options,
                item.uri,
                item.selectionRange ?? item.range,
                `${kindName(item.kind)} ${item.name ?? '?'}`,
              )
            : null;
        })
        .filter((l): l is string => l !== null);
      return done(lines, incoming ? 'No callers.' : 'No callees.');
    }
    case 'repoMap':
      return runStaticRepoMap(options, file, input.query, signal);
  }
}

type TextEdit = {range: Range; newText: string};

/** WorkspaceEdit → per-file text edits; file creation/rename/deletion is refused. */
function workspaceEdits(
  edit: unknown,
): Map<string, TextEdit[]> | {code: 'INVALID_PATCH' | 'UNSUPPORTED'; message: string} {
  const out = new Map<string, TextEdit[]>();
  if (edit === null || edit === undefined) return out;
  if (!edit || typeof edit !== 'object' || Array.isArray(edit))
    return {code: 'INVALID_PATCH', message: 'The language server returned an invalid WorkspaceEdit.'};
  const value = edit as {changes?: unknown; documentChanges?: unknown};
  const range = z.object({
    start: z.object({line: z.number().int().nonnegative(), character: z.number().int().nonnegative()}),
    end: z.object({line: z.number().int().nonnegative(), character: z.number().int().nonnegative()}),
  });
  const editsSchema = z.array(z.object({range, newText: z.string()})).max(10000);
  if (value.changes !== undefined) {
    if (!value.changes || typeof value.changes !== 'object' || Array.isArray(value.changes))
      return {code: 'INVALID_PATCH', message: 'The language server returned invalid changes.'};
    for (const [uri, edits] of Object.entries(value.changes)) {
      const checked = editsSchema.safeParse(edits);
      if (!checked.success) return {code: 'INVALID_PATCH', message: 'The language server returned invalid text edits.'};
      out.set(uri, [...(out.get(uri) ?? []), ...checked.data]);
    }
  }
  if (value.documentChanges !== undefined) {
    if (!Array.isArray(value.documentChanges))
      return {code: 'INVALID_PATCH', message: 'The language server returned invalid document changes.'};
    for (const change of value.documentChanges) {
      if (!change || typeof change !== 'object')
        return {code: 'INVALID_PATCH', message: 'The language server returned an invalid document change.'};
      if ('kind' in change)
        return {
          code: 'UNSUPPORTED',
          message: 'The rename would create, move or delete files; Cosmew only applies text edits.',
        };
      const checked = z
        .object({
          textDocument: z.object({uri: z.string(), version: z.number().int().nullable().optional()}),
          edits: editsSchema,
        })
        .safeParse(change);
      if (!checked.success)
        return {code: 'INVALID_PATCH', message: 'The language server returned an invalid document edit.'};
      const uri = checked.data.textDocument.uri;
      out.set(uri, [...(out.get(uri) ?? []), ...checked.data.edits]);
    }
  }
  return out;
}

function applyEdits(text: string, edits: TextEdit[]): string {
  const lines = text.split('\n');
  const lineBody = (lineIndex: number) => (lines[lineIndex] ?? '').replace(/\r$/, '');
  const valid = (p: {line: number; character: number}) => {
    if (!p || !Number.isInteger(p.line) || !Number.isInteger(p.character)) return false;
    if (p.line < 0 || p.line >= lines.length) return false;
    const body = lineBody(p.line);
    if (p.character < 0 || p.character > body.length) return false;
    return !(
      p.character > 0 &&
      p.character < body.length &&
      /[\uD800-\uDBFF]/.test(body[p.character - 1]!) &&
      /[\uDC00-\uDFFF]/.test(body[p.character]!)
    );
  };
  for (const edit of edits) {
    if (
      !edit ||
      typeof edit.newText !== 'string' ||
      !edit.range ||
      !valid(edit.range.start) ||
      !valid(edit.range.end) ||
      offsetAt(text, edit.range.end) < offsetAt(text, edit.range.start)
    )
      throw new PatchError('INVALID_PATCH', 'The language server returned an invalid edit range.');
  }
  const sorted = edits
    .map(edit => ({start: offsetAt(text, edit.range.start), end: offsetAt(text, edit.range.end), text: edit.newText}))
    .sort((a, b) => b.start - a.start);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i]!.end > sorted[i - 1]!.start)
      throw new PatchError('INVALID_PATCH', 'The language server returned overlapping edits.');
  let out = text;
  for (const edit of sorted) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

export function lspRenameHandler(options: ToolDispatcherOptions, ledger?: ReadLedger): ToolHandler {
  const runtime = new ApplyPatchRuntime(options);
  return {
    descriptor: lspRenameDescriptor,
    available: () => options.codeIntel?.available() === true && runtime.available(),
    discoverable: options.codeIntelDiscoverable
      ? () => options.codeIntelDiscoverable!() && runtime.available()
      : undefined,
    unavailable: {
      status: 'error',
      code: 'LSP_UNAVAILABLE',
      content: 'Language servers need the native command sandbox, which is not available on this host.',
    },
    prepare(args) {
      const parsed = renameInput.safeParse(args);
      if (!parsed.success) return refuse('INVALID_INPUT', 'Expected {path, line, character, newName}.');
      const input = parsed.data;
      const file = resolveWorkspacePath(options, input.path);
      if (file.kind !== 'file') return refuse('INVALID_INPUT', `${file.relative} is not a file.`);
      const status = options.codeIntel!.status(file);
      if (!status.ok) return refuse('LSP_UNAVAILABLE', status.message);
      return {
        kind: 'deferred',
        file,
        // Never called: the orchestrator executes what `resolve` returns.
        execute: () => refuse('INVALID_STATE', 'Rename was not resolved.'),
        resolve: async (signal): Promise<PreparedTool | ToolOutput> => {
          let result: unknown;
          let sourceText: string;
          try {
            ({result, text: sourceText} = await options.codeIntel!.request<unknown>(
              file,
              'textDocument/rename',
              (uri, text) => ({
                textDocument: {uri},
                position: position(text, input.line, input.character),
                newName: input.newName,
              }),
              signal,
            ));
          } catch (error) {
            if (signal?.aborted) throw error;
            return refuse(
              'LSP_FAILED',
              lspFailureMessage(error) ?? 'The language server could not rename this symbol.',
            );
          }
          const edits = workspaceEdits(result);
          if (!(edits instanceof Map)) return refuse(edits.code, edits.message);
          if (!edits.size) return refuse('NO_CHANGE', 'The language server found nothing to rename here.');
          const byPath = new Map<string, TextEdit[]>();
          for (const [uri, list] of edits) {
            let absolute: string;
            try {
              absolute = fileURLToPath(uri);
            } catch {
              return refuse('INVALID_PATCH', 'The language server returned an invalid file URI.');
            }
            let target;
            try {
              target = locateWorkspaceWriteTarget(options, absolute);
            } catch (error) {
              if (error instanceof WorkspaceDenied)
                return {
                  status: 'denied',
                  code: 'DENIED',
                  content:
                    error.reason === 'outside-workspace'
                      ? 'The rename would change files outside the workspace. Nothing was changed.'
                      : 'The rename touches protected files. Nothing was changed.',
                };
              throw error;
            }
            const path = target.key;
            byPath.set(path, [...(byPath.get(path) ?? []), ...list]);
          }
          try {
            if (
              new TextDecoder('utf-8', {ignoreBOM: true}).decode(
                options.workspace.readBytes(file, 8 * 1024 * 1024).bytes,
              ) !== sourceText
            )
              throw new PatchError('STALE_PATCH', 'The source file changed while preparing rename. Retry.');
            const plan = runtime.verifyFiles([...byPath.keys()], (path, before) => {
              if (path === file.relative && before !== sourceText)
                throw new PatchError(
                  'STALE_PATCH',
                  'The source file changed while the language server was preparing the rename. Retry.',
                );
              return applyEdits(before, byPath.get(path)!);
            });
            return {
              kind: 'patch',
              plan,
              runtime,
              execute: async s => {
                const outcome = await runtime.apply(plan, s);
                if (ledger) {
                  for (const change of plan.changes) {
                    const key = change.snapshot.identity ?? change.snapshot.path;
                    if (outcome.status === 'ok' && change.after !== null) ledger.record(key, change.after);
                    else ledger.forget(key);
                  }
                }
                return outcome;
              },
            };
          } catch (error) {
            if (error instanceof PatchError) return refuse(error.code, error.message);
            if (error instanceof WorkspaceDenied) throw error;
            return {
              status: 'denied',
              code: 'DENIED',
              content: 'The rename touches protected files. Nothing was changed.',
            };
          }
        },
      };
    },
  };
}
