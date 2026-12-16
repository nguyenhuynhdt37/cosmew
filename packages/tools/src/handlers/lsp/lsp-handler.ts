import {FutrynError} from '@cosmew/contracts';
import {lspFailureMessage, type LspManager} from '@cosmew/code-intel';
import type {ResolvedPath} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {outsideWorkingDirectories, resolveWorkspacePath} from '../../working-roots';
import type {ToolHandler} from '../types';
import {
  readStaticOutlineFile,
  runStaticRepoMap,
  runStaticWorkspaceSymbols,
  staticWorkspaceSymbolRoot,
} from './lsp-static';
import {
  documentSymbols,
  hoverText,
  kindName,
  locationLine,
  locations,
  LSP_OPERATIONS,
  lspDescriptor,
  lspInput,
  MAX_RESULTS,
  position,
  refuse,
  type Location,
  type LspInput,
  type Range,
} from './lsp-types-format';

export {LSP_OPERATIONS, lspDescriptor} from './lsp-types-format';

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

      // Repo Map tĩnh chạy trên cả thư mục lẫn tệp đơn mà không cần tiến trình con.
      if (input.operation === 'repoMap') {
        if (file.kind !== 'directory' && file.kind !== 'file')
          return refuse('INVALID_INPUT', `${file.relative} is not a file or directory.`);
        const execute = async (signal?: AbortSignal) => runStaticRepoMap(options, file, input.query, signal);
        return file.kind === 'directory'
          ? {kind: 'search', file, reason: 'search-skips-secrets', execute}
          : {kind: 'read', file, execute};
      }

      // workspaceSymbol phạm vi thư mục dùng tìm kiếm symbol tĩnh tốc độ cao dưới đầy đủ policy tìm kiếm.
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

      // Fallback tĩnh cho documentSymbol / workspaceSymbol khi không có language server khả dụng.
      if (!serverReady) {
        if (input.operation === 'documentSymbol') {
          return {
            kind: 'read',
            file,
            execute: async () => readStaticOutlineFile(options, file),
          };
        }
        if (input.operation === 'workspaceSymbol') {
          const scanRoot = staticWorkspaceSymbolRoot(options, file);
          if (scanRoot.kind === 'directory' && outsideWorkingDirectories(options, scanRoot.absolute)) {
            return {
              kind: 'search',
              file: scanRoot,
              reason: 'search-skips-secrets',
              execute: async signal => runStaticWorkspaceSymbols(options, scanRoot, input.query!, signal),
            };
          }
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
              const candidate = staticWorkspaceSymbolRoot(options, file);
              const scanRoot =
                candidate.kind === 'directory' && outsideWorkingDirectories(options, candidate.absolute)
                  ? file
                  : candidate;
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
  input: LspInput,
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
