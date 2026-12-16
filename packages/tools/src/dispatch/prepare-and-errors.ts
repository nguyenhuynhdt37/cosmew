import {
  CosmewError,
  type OutputArchiveScope,
  type OutputArchiveSource,
  type PermissionDecision,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import {WriteBoundaryError, WorkspaceDenied, type ResolvedPath} from '@cosmew/workspace';
import {
  authorizeLspRule,
  isLspTool,
  type ActivePreparedTool,
  type Authorization,
  type LspRuleAuthorization,
  type PermissionService,
} from '../authorizers/main';
import type {Audit, ToolDispatcherOptions, ToolOutput} from '../context/types';
import type {PreparedTool, ToolHandler} from '../handlers/types';
import {outputPermissionContext} from '../output/output-archive';
import {OUTSIDE_WORKING_DIRECTORIES_MESSAGE} from '../working-roots';
import type {ToolRouter} from './router';

const ARCHIVE_KINDS = new Set(['read', 'search', 'command', 'web-fetch', 'web-search', 'mcp']);

export type ArchiveCapture = {source: OutputArchiveSource; context: string; scope: OutputArchiveScope};

function archiveTarget(prepared: ActivePreparedTool): string {
  if ('file' in prepared) return prepared.file.relative;
  if ('url' in prepared) return prepared.url;
  if ('target' in prepared) return prepared.target;
  return '';
}

export function buildArchiveCapture(
  options: ToolDispatcherOptions,
  toolName: string,
  prepared: ActivePreparedTool,
): ArchiveCapture | undefined {
  if (!options.outputArchive || !ARCHIVE_KINDS.has(prepared.kind)) return undefined;
  const kind = prepared.kind;
  return {
    source: {
      tool: toolName,
      kind: kind === 'web-fetch' || kind === 'web-search' ? 'web' : (kind as 'read' | 'search' | 'command' | 'mcp'),
      target: options.redact(archiveTarget(prepared)).slice(0, 1000),
      ...(prepared.kind === 'mcp' && prepared.identity ? {identity: prepared.identity} : {}),
      truncated: false,
    },
    context: outputPermissionContext(options),
    scope: options.outputArchive.scope(),
  };
}

export type PrepareResult =
  {early: ToolResult} | {prepared: ActivePreparedTool; lspRule: LspRuleAuthorization | undefined};

export interface ResolvePreparedParams {
  options: ToolDispatcherOptions;
  permissions: PermissionService;
  router: ToolRouter;
  call: ToolCall;
  resolvedHandler: ToolHandler;
  initialPrepared: PreparedTool;
  audit: Audit;
  authorizeRead: (params: {
    tool: string;
    file: ResolvedPath;
    audit: Audit;
    signal?: AbortSignal;
  }) => Promise<Authorization>;
  revalidateRead: (params: {
    file: ResolvedPath;
    viaSession: boolean;
    audit: Audit;
    allowPrompt?: boolean;
    resolve?: () => ResolvedPath;
    authorizedDecision?: PermissionDecision;
  }) => ToolOutput | null;
  finish: (rawOutput: ToolOutput, hookContext?: string) => ToolResult;
  finishEarlyPrepared: (output: ToolOutput) => ToolResult | Promise<ToolResult>;
  finishFailure: (output: ToolOutput) => Promise<ToolResult>;
  signal?: AbortSignal;
}

/** Phân giải quy tắc LSP và helper hoãn lại (vd: `lsp_rename`) trước khi đánh giá policy. */
export function resolvePreparedTool(params: ResolvePreparedParams): PrepareResult | Promise<PrepareResult> {
  const {
    options,
    permissions,
    router,
    call,
    resolvedHandler,
    initialPrepared,
    audit,
    authorizeRead,
    revalidateRead,
    finish,
    finishEarlyPrepared,
    finishFailure,
    signal,
  } = params;

  const finalizePrepared = (
    nextPrepared: PreparedTool | ToolOutput,
    nextLspRule: LspRuleAuthorization | undefined,
  ): PrepareResult | Promise<PrepareResult> => {
    signal?.throwIfAborted();
    const changedLspRule = nextLspRule?.revalidate();
    if (changedLspRule) return {early: finish(changedLspRule)};
    if (!('kind' in nextPrepared)) {
      const earlyOrPromise = finishEarlyPrepared(nextPrepared);
      return earlyOrPromise instanceof Promise ? earlyOrPromise.then(early => ({early})) : {early: earlyOrPromise};
    }
    if (nextPrepared.kind === 'deferred') {
      return finishFailure({status: 'error', code: 'INVALID_STATE', content: 'The tool did not resolve.'}).then(
        early => ({early}),
      );
    }
    return {prepared: nextPrepared, lspRule: nextLspRule};
  };

  const finishAfterLsp = (
    rawPrepared: PreparedTool,
    nextLspRule: LspRuleAuthorization | undefined,
  ): PrepareResult | Promise<PrepareResult> => {
    if (nextLspRule?.gate) return {early: finish(nextLspRule.gate)};
    // Tool cần hỏi helper (language server) để biết tác động sẽ phân giải trước;
    // kết quả phân giải sau đó đi qua cùng quy trình xác thực, policy và phê duyệt (ADR 0043).
    if (rawPrepared.kind === 'deferred') {
      return (async (): Promise<PrepareResult> => {
        const read = await authorizeRead({tool: call.name, file: rawPrepared.file, audit, signal});
        if (read.gate) return {early: finish(read.gate)};
        signal?.throwIfAborted();
        const denied = revalidateRead({
          file: rawPrepared.file,
          viaSession: read.viaSession,
          audit,
          allowPrompt: true,
          authorizedDecision: read.readDecision,
        });
        if (denied) return {early: finish(denied)};
        const lspDenied = nextLspRule?.revalidate();
        if (lspDenied) return {early: finish(lspDenied)};
        const current = router.resolve(call.name);
        if (!('handler' in current) || current.handler !== resolvedHandler) {
          return {
            early: finish({
              status: 'denied',
              code: 'DENIED',
              content: 'The tool registration changed before execution.',
            }),
          };
        }
        return await finalizePrepared(await rawPrepared.resolve(signal), nextLspRule);
      })();
    }
    return finalizePrepared(rawPrepared, nextLspRule);
  };

  if (
    isLspTool(call.name) &&
    (initialPrepared.kind === 'read' || initialPrepared.kind === 'search' || initialPrepared.kind === 'deferred')
  ) {
    return authorizeLspRule(options, permissions, call.name, initialPrepared.file, audit, signal).then(nextLspRule =>
      finishAfterLsp(initialPrepared, nextLspRule),
    );
  }
  return finishAfterLsp(initialPrepared, undefined);
}

function mapWorkspaceDenied(reason: WorkspaceDenied['reason']): {code: string; content: string} {
  if (reason === 'inaccessible') return {code: 'UNREADABLE', content: 'File metadata is inaccessible.'};
  if (reason === 'not-found') {
    return {
      code: 'NOT_FOUND',
      content:
        'Path not found in the working directories; this is not a permission denial. Check the path with glob before retrying.',
    };
  }
  return {code: 'INVALID_INPUT', content: 'Invalid path.'};
}

export async function handleOrchestratorError(
  error: unknown,
  call: ToolCall,
  audit: Audit,
  finish: (rawOutput: ToolOutput, hookContext?: string) => ToolResult,
  finishFailure: (output: ToolOutput) => Promise<ToolResult>,
  signal?: AbortSignal,
): Promise<ToolResult> {
  if (signal?.aborted || (error instanceof CosmewError && error.code === 'CANCELLED')) {
    audit({target: null, phase: 'completed', outcome: 'error', code: 'CANCELLED'});
    throw new CosmewError('CANCELLED');
  }
  if (error instanceof WriteBoundaryError) {
    return await finishFailure({
      status: 'error',
      code: error.code,
      content: 'Patch targets changed or became unsafe. No changes were made.',
    });
  }
  if (error instanceof WorkspaceDenied) {
    if (error.reason === 'outside-workspace') {
      audit({target: null, phase: 'decided', decision: 'deny', reason: error.reason});
      return finish({status: 'denied', code: 'DENIED', content: OUTSIDE_WORKING_DIRECTORIES_MESSAGE});
    }
    return await finishFailure({status: 'error', ...mapWorkspaceDenied(error.reason)});
  }
  if (error instanceof CosmewError && error.code === 'TIMEOUT') {
    return await finishFailure({
      status: 'error',
      code: 'TIMEOUT',
      content:
        call.name === 'grep' || call.name === 'glob'
          ? 'The search took longer than 30 seconds and was stopped. Narrow the path, glob or pattern.'
          : `Tool ${call.name} timed out.`,
    });
  }
  return await finishFailure({status: 'error', code: 'EXECUTION_FAILED', content: 'The tool failed.'});
}
