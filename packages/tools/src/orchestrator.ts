import {
  FutrynError,
  readOptimizationFlags,
  readVisibilityFor,
  type CommandOutputChunk,
  type HookOutcome,
  type HookRanEvent,
  type OutputArchiveScope,
  type OutputArchiveSource,
  type PermissionDecision,
  type SubagentEvent,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import {WriteBoundaryError, WorkspaceDenied, type ResolvedPath} from '@cosmew/workspace';
import {
  authorizeLspRule,
  authorizeRead,
  isLspTool,
  PermissionService,
  policyHandlerFor,
  revalidateRead,
  type ActiveHookTurnContext,
  type ActivePreparedTool,
  type Authorization,
  type AuthRuntime,
  type InvokePolicyState,
  type LspRuleAuthorization,
} from './authorizers';
import {sandboxConfig, type Audit, type ToolDispatcherOptions, type ToolOutput} from './context';
import type {ToolRouter} from './dispatcher';
import type {PreparedTool} from './handlers/types';
import {lessonToolTarget} from './lesson-evidence';
import {outputPermissionContext} from './output-archive';
import {PatchFormatter} from './runtimes/format-patch';
import {CommandCaptureSanitizer, createOutputStreamForwarder, finalizeToolResult} from './stream-redactor';
import {repairToolInput} from './tool-input-repair';
import {OUTSIDE_WORKING_DIRECTORIES_MESSAGE} from './working-roots';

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

  private async runLifecycleHook(
    event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure',
    call: ToolCall,
    toolInput: unknown,
    onEvent?: (event: SubagentEvent | HookRanEvent) => void,
    signal?: AbortSignal,
    output?: ToolOutput,
  ): Promise<HookOutcome | undefined> {
    if (!this.options.hooks) return undefined;
    const outcome = await this.options.hooks.run(
      {
        event,
        sessionId: this.options.sessionId?.(),
        turnId: this.options.turnId?.(),
        cwd: this.options.workspace.root,
        permissionMode: sandboxConfig(this.options).permissionMode,
        toolName: call.name,
        toolUseId: call.id,
        toolInput,
        ...(output
          ? {
              toolResult: {
                status: output.status,
                ...(output.code ? {code: output.code} : {}),
                content: output.content,
              },
              ...(event === 'PostToolUseFailure'
                ? {...(output.code ? {errorCode: output.code} : {}), errorMessage: output.content}
                : {}),
            }
          : {}),
      },
      signal,
    );
    for (const ev of outcome.events) onEvent?.(ev);
    return outcome;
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
    if (this.active.has(call.id))
      return finish({
        status: 'error',
        code: 'DUPLICATE_CALL',
        content: 'A tool call with this ID is already in progress.',
      });
    if (call.name === 'restore_checkpoint' && !checkpointRestore)
      return finish({status: 'denied', code: 'DENIED', content: 'Checkpoint restore is a host operation.'});

    let hookInputForHooks: unknown = effectiveInput;
    let preHookContext: string | undefined;
    const permHookContexts: string[] = [];
    const hooksActive = Boolean(this.options.hooks && !userSkill && checkpointRestore !== 'one-step');
    const hookTurnContext: ActiveHookTurnContext = {
      toolName: call.name,
      toolUseId: call.id,
      getHookInput: () => hookInputForHooks,
      enabled: hooksActive,
      onEvent,
      addPermissionContext: text => {
        if (text) permHookContexts.push(text);
      },
    };

    const finishFailure = async (errorOutput: ToolOutput): Promise<ToolResult> => {
      let failureHookContext: string | undefined;
      if (hooksActive && errorOutput.status === 'error') {
        try {
          failureHookContext = (
            await this.runLifecycleHook('PostToolUseFailure', call, hookInputForHooks, onEvent, signal, errorOutput)
          )?.additionalContext;
        } catch (hookError) {
          if (signal?.aborted || (hookError instanceof FutrynError && hookError.code === 'CANCELLED')) {
            throw new FutrynError('CANCELLED');
          }
        }
      }
      const extra = [preHookContext, ...permHookContexts, failureHookContext].filter(Boolean).join('\n\n');
      return finish(errorOutput, extra || undefined);
    };

    this.active.add(call.id);
    return await this.permissions.activeHookContext.run(hookTurnContext, async () => {
      try {
        // 1. Validate & prepare target (lightweight sync prepare first so PreToolUse runs
        // before LSP rules and deferred helper resolution such as lsp_rename).
        const resolved = this.router.resolve(call.name);
        if (!('handler' in resolved)) return finish(resolved);

        effectiveInput = repairToolInput(call.name, effectiveInput, resolved.handler.descriptor.inputSchema);
        hookInputForHooks = effectiveInput;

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
          return finish(output, preHookContext);
        };

        let initialPrepared: PreparedTool | ToolOutput = resolved.handler.prepare(effectiveInput, userSkill);
        if (!('kind' in initialPrepared)) return await finishEarlyPrepared(initialPrepared);

        // 2. PreToolUse hook (runs before LSP rules & deferred helper resolution; updatedInput re-repairs & re-prepares).
        let hookInput = effectiveInput;
        hookInputForHooks = hookInput;
        if (learn) learnedTarget = lessonToolTarget(call.name, initialPrepared, this.options.redact);
        if (hooksActive) {
          const preOutcome = (await this.runLifecycleHook('PreToolUse', call, hookInput, onEvent, signal))!;
          if (preOutcome.action === 'block') {
            audit({target: null, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
            return finish({
              status: 'denied',
              code: 'HOOK_BLOCKED',
              content: preOutcome.reason || `Tool ${call.name} was blocked by a PreToolUse hook.`,
            });
          }
          preHookContext = preOutcome.additionalContext;
          if (preOutcome.updatedInput) {
            signal?.throwIfAborted();
            // Hooks must never bypass handler validation, policy, or approval.
            effectiveInput = repairToolInput(
              call.name,
              preOutcome.updatedInput,
              resolved.handler.descriptor.inputSchema,
            );
            hookInput = effectiveInput;
            hookInputForHooks = effectiveInput;
            initialPrepared = resolved.handler.prepare(effectiveInput, userSkill);
            if (!('kind' in initialPrepared)) return await finishEarlyPrepared(initialPrepared);
            if (learn) learnedTarget = lessonToolTarget(call.name, initialPrepared, this.options.redact);
          }
        }

        // 2b. Resolve LSP rules and deferred helpers (e.g. lsp_rename) using the final prepared target.
        type PrepareResult =
          {early: ToolResult} | {prepared: ActivePreparedTool; lspRule: LspRuleAuthorization | undefined};
        const finalizePrepared = (
          nextPrepared: PreparedTool | ToolOutput,
          nextLspRule: LspRuleAuthorization | undefined,
        ): PrepareResult | Promise<PrepareResult> => {
          signal?.throwIfAborted();
          const changedLspRule = nextLspRule?.revalidate();
          if (changedLspRule) return {early: finish(changedLspRule)};
          if (!('kind' in nextPrepared)) {
            const earlyOrPromise = finishEarlyPrepared(nextPrepared);
            return earlyOrPromise instanceof Promise
              ? earlyOrPromise.then(early => ({early}))
              : {early: earlyOrPromise};
          }
          if (nextPrepared.kind === 'deferred') {
            return finishFailure({status: 'error', code: 'INVALID_STATE', content: 'The tool did not resolve.'}).then(
              early => ({early}),
            );
          }
          return {prepared: nextPrepared, lspRule: nextLspRule};
        };
        const finishPrepareAfterLsp = (
          rawPrepared: PreparedTool,
          nextLspRule: LspRuleAuthorization | undefined,
        ): PrepareResult | Promise<PrepareResult> => {
          if (nextLspRule?.gate) return {early: finish(nextLspRule.gate)};
          // A tool that must ask a helper (language server) before it knows its effect resolves first;
          // what it resolves to then goes through the same validation, policy and approval (ADR 0043).
          if (rawPrepared.kind === 'deferred') {
            return (async (): Promise<PrepareResult> => {
              const read = await this.authorizeRead(call.name, rawPrepared.file, audit, signal);
              if (read.gate) return {early: finish(read.gate)};
              signal?.throwIfAborted();
              const denied = this.revalidateRead(
                rawPrepared.file,
                read.viaSession,
                audit,
                true,
                undefined,
                read.readDecision,
              );
              if (denied) return {early: finish(denied)};
              const lspDenied = nextLspRule?.revalidate();
              if (lspDenied) return {early: finish(lspDenied)};
              const current = this.router.resolve(call.name);
              if (!('handler' in current) || current.handler !== resolved.handler)
                return {
                  early: finish({
                    status: 'denied',
                    code: 'DENIED',
                    content: 'The tool registration changed before execution.',
                  }),
                };
              return await finalizePrepared(await rawPrepared.resolve(signal), nextLspRule);
            })();
          }
          return finalizePrepared(rawPrepared, nextLspRule);
        };
        const resolvePrepared = (rawPrepared: PreparedTool): PrepareResult | Promise<PrepareResult> => {
          if (
            isLspTool(call.name) &&
            (rawPrepared.kind === 'read' || rawPrepared.kind === 'search' || rawPrepared.kind === 'deferred')
          ) {
            return authorizeLspRule(this.options, this.permissions, call.name, rawPrepared.file, audit, signal).then(
              nextLspRule => finishPrepareAfterLsp(rawPrepared, nextLspRule),
            );
          }
          return finishPrepareAfterLsp(rawPrepared, undefined);
        };

        const resolvedPrepareOrPromise = resolvePrepared(initialPrepared);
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
        if (current.handler !== resolved.handler)
          return finish({
            status: 'denied',
            code: 'DENIED',
            content: 'The tool registration changed before execution.',
          });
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

        // 6. PostToolUse / PostToolUseFailure hooks.
        let postHookContext: string | undefined;
        let postBlockFeedback: string | undefined;
        if (hooksActive) {
          if (executedOutput.status === 'error') {
            postHookContext = (
              await this.runLifecycleHook('PostToolUseFailure', call, hookInput, onEvent, signal, executedOutput)
            )?.additionalContext;
          } else {
            const postOutcome = (await this.runLifecycleHook(
              'PostToolUse',
              call,
              hookInput,
              onEvent,
              signal,
              executedOutput,
            ))!;
            postHookContext = postOutcome.additionalContext;
            if (postOutcome.action === 'block') {
              postBlockFeedback = postOutcome.reason || `Tool ${call.name} flagged by a PostToolUse hook.`;
            }
          }
        }

        // 7. Final revalidation, redact/archive & completed audit.
        const extraHookContext = [
          ...(postBlockFeedback ? [`[PostToolUse hook feedback]\n${postBlockFeedback}`] : []),
          ...[preHookContext, ...permHookContexts, postHookContext].filter(Boolean),
        ].join('\n\n');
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
        if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
          audit({target: null, phase: 'completed', outcome: 'error', code: 'CANCELLED'});
          throw new FutrynError('CANCELLED');
        }
        if (error instanceof WriteBoundaryError)
          return await finishFailure({
            status: 'error',
            code: error.code,
            content: 'Patch targets changed or became unsafe. No changes were made.',
          });
        if (error instanceof WorkspaceDenied) {
          if (error.reason === 'outside-workspace') {
            audit({target: null, phase: 'decided', decision: 'deny', reason: error.reason});
            return finish({status: 'denied', code: 'DENIED', content: OUTSIDE_WORKING_DIRECTORIES_MESSAGE});
          }
          const deniedMap = {
            inaccessible: {code: 'UNREADABLE', content: 'File metadata is inaccessible.'},
            'not-found': {
              code: 'NOT_FOUND',
              content:
                'Path not found in the working directories; this is not a permission denial. Check the path with glob before retrying.',
            },
          } as const;
          const mapped = deniedMap[error.reason as keyof typeof deniedMap] ?? {
            code: 'INVALID_INPUT',
            content: 'Invalid path.',
          };
          return await finishFailure({status: 'error', ...mapped});
        }
        if (error instanceof FutrynError && error.code === 'TIMEOUT')
          return await finishFailure({
            status: 'error',
            code: 'TIMEOUT',
            content:
              call.name === 'grep' || call.name === 'glob'
                ? 'The search took longer than 30 seconds and was stopped. Narrow the path, glob or pattern.'
                : `Tool ${call.name} timed out.`,
          });
        return await finishFailure({status: 'error', code: 'EXECUTION_FAILED', content: 'The tool failed.'});
      } finally {
        this.active.delete(call.id);
      }
    });
  }
}
