import {
  readOptimizationFlags,
  readVisibilityFor,
  type CommandOutputChunk,
  type HookRanEvent,
  type OutputArchiveScope,
  type OutputArchiveSource,
  type PermissionDecision,
  type SubagentEvent,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import type {ResolvedPath} from '@cosmew/workspace';
import {
  authorizeRead,
  isLspTool,
  PermissionService,
  policyHandlerFor,
  revalidateRead,
  type ActivePreparedTool,
  type Authorization,
  type AuthRuntime,
  type InvokePolicyState,
} from '../authorizers/main';
import type {Audit, ToolDispatcherOptions, ToolOutput} from '../context/types';
import {outputPermissionContext} from '../output/output-archive';
import {CommandCaptureSanitizer, createOutputStreamForwarder, finalizeToolResult} from '../output/stream-redactor';
import {PatchFormatter} from '../runtimes/format-patch';
import {lessonToolTarget} from './lesson-evidence';
import {ToolLifecycleHooks} from './lifecycle-hooks';
import {handleOrchestratorError, resolvePreparedTool} from './prepare-and-errors';
import type {ToolRouter} from './router';
import {repairToolInput} from './tool-input-repair';

export {isLspTool};

const ARCHIVE_KINDS = new Set(['read', 'search', 'command', 'web-fetch', 'web-search', 'mcp']);

function archiveTarget(prepared: ActivePreparedTool): string {
  if ('file' in prepared) return prepared.file.relative;
  if ('url' in prepared) return prepared.url;
  if ('target' in prepared) return prepared.target;
  return '';
}

/** Shared invocation lifecycle. Discovery never replaces policy, approval or launch-time checks. */
export class ToolOrchestrator {
  private readonly outputFolding = readOptimizationFlags().outputFolding;
  // Only in-flight duplicates are fenced. Completed calls are not cached/replayed across grants.
  private readonly active = new Set<string>();
  private readonly approvedProgramSessions = new Map<string, string>();
  private readonly permissions: PermissionService;
  private readonly patchFormatter: PatchFormatter;
  private readonly captureSanitizer: CommandCaptureSanitizer;
  private readonly authRuntime: AuthRuntime;

  constructor(
    private readonly options: ToolDispatcherOptions,
    private readonly router: ToolRouter,
  ) {
    this.permissions = new PermissionService(options);
    this.captureSanitizer = new CommandCaptureSanitizer(options.redact);
    this.patchFormatter = new PatchFormatter(options, (decision, request, audit, signal) =>
      this.permissions.permission(
        decision,
        request,
        request.scopeKey,
        request.target,
        audit,
        'Formatter denied by policy.',
        'Formatter permission declined.',
        signal,
      ),
    );
    this.authRuntime = {
      options,
      gateway: this.permissions,
      patchFormatter: this.patchFormatter,
      approvedProgramSessions: this.approvedProgramSessions,
      resolveRoute: name => this.router.resolve(name),
    };
  }

  authorizeRead(
    tool: string,
    file: ResolvedPath,
    audit: Audit,
    signal?: AbortSignal,
    allowPrompt = true,
    skillRead = false,
  ): Promise<Authorization> {
    return authorizeRead(this.options, this.permissions, tool, file, audit, signal, allowPrompt, skillRead);
  }

  revalidateRead(
    file: ResolvedPath,
    viaSession: boolean,
    audit: Audit,
    allowPrompt = true,
    resolve?: () => ResolvedPath,
    authorizedDecision?: PermissionDecision,
  ): ToolOutput | null {
    return revalidateRead(this.options, file, viaSession, audit, allowPrompt, resolve, authorizedDecision);
  }

  async invoke(
    call: ToolCall,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    onEvent?: (event: SubagentEvent | HookRanEvent) => void,
    userSkill = false,
    checkpointRestore?: 'rewind' | 'one-step',
  ): Promise<ToolResult> {
    signal?.throwIfAborted();
    const audit: Audit = record =>
      this.options.audit?.({
        at: new Date().toISOString(),
        callId: call.id,
        tool: call.name,
        ...record,
        target: record.target === null ? null : this.options.redact(record.target),
      });

    let authorizationScopeHash: string | undefined;
    let archive: {source: OutputArchiveSource; context: string; scope: OutputArchiveScope} | undefined;
    let learnedTarget: ToolResult['lessonEvidence'];
    const learn = this.options.lessonsEnabled?.() === true;

    let policyState!: InvokePolicyState;
    let effectiveInput: unknown = call.input;

    const finish = (rawOutput: ToolOutput, hookContext?: string): ToolResult =>
      finalizeToolResult({
        options: this.options,
        outputFolding: this.outputFolding,
        call,
        rawOutput,
        hookContext,
        signal,
        audit,
        capturedEvidence: policyState?.capturedEvidence,
        archive,
        learn,
        learnedTarget,
        changedPaths: policyState?.changedPaths,
        unscopedChange: policyState?.unscopedChange,
        authorizationScopeHash,
      });

    audit({target: null, phase: 'requested'});
    if (this.active.has(call.id)) {
      return finish({
        status: 'error',
        code: 'DUPLICATE_CALL',
        content: 'A tool call with this ID is already in progress.',
      });
    }
    if (call.name === 'restore_checkpoint' && !checkpointRestore) {
      return finish({status: 'denied', code: 'DENIED', content: 'Checkpoint restore is a host operation.'});
    }

    const lifecycleHooks = new ToolLifecycleHooks(
      this.options,
      call,
      effectiveInput,
      onEvent,
      signal,
      userSkill,
      checkpointRestore,
    );
    const finishFailure = async (errorOutput: ToolOutput): Promise<ToolResult> => {
      const extra = await lifecycleHooks.collectFailureContext(errorOutput);
      return finish(errorOutput, extra);
    };

    this.active.add(call.id);
    return await this.permissions.activeHookContext.run(lifecycleHooks.turnContext, async () => {
      try {
        // 1. Validate & prepare target (lightweight sync prepare first so PreToolUse runs
        // before LSP rules and deferred helper resolution such as lsp_rename).
        const resolved = this.router.resolve(call.name);
        if (!('handler' in resolved)) return finish(resolved);

        effectiveInput = repairToolInput(call.name, effectiveInput, resolved.handler.descriptor.inputSchema);
        lifecycleHooks.setInput(effectiveInput);

        const finishEarlyPrepared = (output: ToolOutput): ToolResult | Promise<ToolResult> => {
          if (output.status === 'denied') {
            audit({
              target: output.target ?? null,
              phase: 'decided',
              decision: 'deny',
              reason: output.code === 'MODE_RESTRICTED' ? 'mode-restricted' : 'write-boundary',
            });
            return finish(output);
          }
          if (output.status === 'error') return finishFailure(output);
          return finish(output, lifecycleHooks.preHookContext);
        };

        const initialPrepared = resolved.handler.prepare(effectiveInput, userSkill);
        if (!('kind' in initialPrepared)) return await finishEarlyPrepared(initialPrepared);

        // 2. PreToolUse hook (runs before LSP rules & deferred helper resolution; updatedInput re-repairs & re-prepares).
        const preStepOrPromise = lifecycleHooks.runPreToolUse(
          resolved.handler,
          initialPrepared,
          effectiveInput,
          userSkill,
          learn,
          audit,
        );
        const preStep = preStepOrPromise instanceof Promise ? await preStepOrPromise : preStepOrPromise;
        if (preStep.kind === 'blocked') return finish(preStep.output);
        if (preStep.kind === 'early') return await finishEarlyPrepared(preStep.output);
        effectiveInput = preStep.effectiveInput;
        learnedTarget = preStep.learnedTarget;

        // 2b. Resolve LSP rules and deferred helpers (e.g. lsp_rename) using the final prepared target.
        const resolvedPrepareOrPromise = resolvePreparedTool({
          options: this.options,
          permissions: this.permissions,
          router: this.router,
          call,
          resolvedHandler: resolved.handler,
          initialPrepared: preStep.prepared,
          audit,
          authorizeRead: (tool, file, a, sig) => this.authorizeRead(tool, file, a, sig),
          revalidateRead: (file, via, a, allow, res, dec) => this.revalidateRead(file, via, a, allow, res, dec),
          finish,
          finishEarlyPrepared,
          finishFailure,
          signal,
        });
        const resolvedPrepare =
          resolvedPrepareOrPromise instanceof Promise ? await resolvedPrepareOrPromise : resolvedPrepareOrPromise;
        if ('early' in resolvedPrepare) return resolvedPrepare.early;
        const {prepared, lspRule} = resolvedPrepare;
        if (learn) learnedTarget = lessonToolTarget(call.name, prepared, this.options.redact);

        // 3. Policy evaluation & user approval via exhaustive dispatch table.
        policyState = {
          call,
          resolvedHandler: resolved.handler,
          effectiveInput,
          signal,
          audit,
          checkpointRestore,
          learn,
          lspRule,
          inputGeneration: this.options.grants.generationFor('process.execute'),
          finish,
          sanitizeCommandCapture: (output, polledSession) => this.captureSanitizer.sanitize(output, polledSession),
        };
        const handler = policyHandlerFor(prepared);
        const beforeAuth = handler.beforeAuthorize?.(this.authRuntime, policyState, prepared);
        if (beforeAuth instanceof Promise) await beforeAuth;
        const authOrPromise = handler.authorize(this.authRuntime, policyState, prepared);
        const authorization = authOrPromise instanceof Promise ? await authOrPromise : authOrPromise;
        authorizationScopeHash = authorization.scopeHash;
        if (authorization.gate) return finish(authorization.gate);
        signal?.throwIfAborted();

        // 4. Revalidate route identity, policy, session grants & execution boundaries.
        // Availability/exposure may change while an approval is pending. Never execute an old route.
        const current = this.router.resolve(call.name);
        if (!('handler' in current)) return finish(current);
        if (current.handler !== resolved.handler) {
          return finish({
            status: 'denied',
            code: 'DENIED',
            content: 'The tool registration changed before execution.',
          });
        }
        const earlyRevalidation = handler.revalidate?.(this.authRuntime, policyState, prepared, authorization);
        if (earlyRevalidation) return earlyRevalidation;
        const earlyPrepOrPromise = handler.prepareExecution?.(this.authRuntime, policyState, prepared, authorization);
        const earlyPrep = earlyPrepOrPromise instanceof Promise ? await earlyPrepOrPromise : earlyPrepOrPromise;
        if (earlyPrep) return earlyPrep;

        // 5. Execute tool with live stream redaction & archive capture.
        if (this.options.outputArchive && ARCHIVE_KINDS.has(prepared.kind)) {
          const kind = prepared.kind;
          archive = {
            source: {
              tool: call.name,
              kind:
                kind === 'web-fetch' || kind === 'web-search' ? 'web' : (kind as 'read' | 'search' | 'command' | 'mcp'),
              target: this.options.redact(archiveTarget(prepared)).slice(0, 1000),
              ...(prepared.kind === 'mcp' && prepared.identity ? {identity: prepared.identity} : {}),
              truncated: false,
            },
            context: outputPermissionContext(this.options),
            scope: this.options.outputArchive.scope(),
          };
        }
        if (handler.tracksUntrackedCheckpoint?.(prepared)) {
          this.options.checkpoints?.untrackedEffect?.();
        }
        const deniedBeforeExecution = handler.beforeExecute?.(this.authRuntime, policyState, prepared);
        if (deniedBeforeExecution) return finish(deniedBeforeExecution);

        const output = await prepared.execute(
          signal,
          onOutput ? createOutputStreamForwarder(this.options.redact, onOutput) : undefined,
          onEvent,
          call.id,
          call.name === 'read' && prepared.kind === 'read' ? readVisibilityFor(call) : undefined,
        );

        const postExecuteOrPromise = handler.afterExecute
          ? handler.afterExecute(this.authRuntime, policyState, prepared, output, authorization)
          : output;
        const postExecute = postExecuteOrPromise instanceof Promise ? await postExecuteOrPromise : postExecuteOrPromise;
        if ('early' in postExecute) return postExecute.early;
        const executedOutput = postExecute;

        // 6. PostToolUse / PostToolUseFailure hooks & final revalidation/redact/archive.
        const extraHookContextOrPromise = lifecycleHooks.runPostToolUse(executedOutput);
        const extraHookContext =
          extraHookContextOrPromise instanceof Promise ? await extraHookContextOrPromise : extraHookContextOrPromise;
        const beforeReturnResult = handler.beforeReturn?.(
          this.authRuntime,
          policyState,
          prepared,
          executedOutput,
          authorization,
          extraHookContext,
        );
        if (beforeReturnResult) return beforeReturnResult;
        const finalOutput = extraHookContext
          ? {
              ...executedOutput,
              content: `${executedOutput.content}\n\n[Hook context]\n${extraHookContext}`,
            }
          : executedOutput;
        return finish(finalOutput);
      } catch (error) {
        return await handleOrchestratorError(error, call, audit, finish, finishFailure, signal);
      } finally {
        this.active.delete(call.id);
      }
    });
  }
}
