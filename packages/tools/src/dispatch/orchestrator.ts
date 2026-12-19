import {
  readOptimizationFlags,
  readVisibilityFor,
  type CommandOutputChunk,
  type HookRanEvent,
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
  type PolicyHandler,
} from '../authorizers/main';
import type {Audit, ToolDispatcherOptions, ToolOutput} from '../context/types';
import {CommandCaptureSanitizer, createOutputStreamForwarder, finalizeToolResult} from '../output/stream-redactor';
import {PatchFormatter} from '../runtimes/format-patch';
import {lessonToolTarget} from './lesson-evidence';
import {ToolLifecycleHooks} from './lifecycle-hooks';
import {
  buildArchiveCapture,
  handleOrchestratorError,
  resolvePreparedTool,
  type ArchiveCapture,
} from './prepare-and-errors';
import type {ToolRouter} from './router';
import {repairToolInput} from './tool-input-repair';

export {isLspTool};

/**
 * Pipeline gọi tool dùng chung bảo toàn nghiêm ngặt thứ tự các pha bảo mật:
 * Validate -> Normalize -> PreToolUse -> ResolveDeferred/LSP -> Policy & Approval ->
 * Revalidate -> Execute -> PostToolUse -> Redact & Record.
 */
export class ToolOrchestrator {
  private readonly outputFolding = readOptimizationFlags().outputFolding;
  // Chỉ chặn trùng lặp đang chạy. Các lần gọi đã xong không được cache/phát lại qua các grant.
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
      this.permissions.permission({
        decision,
        request,
        grant: request.scopeKey,
        target: request.target,
        audit,
        deniedByPolicy: 'Formatter denied by policy.',
        deniedByUser: 'Formatter permission declined.',
        signal,
      }),
    );
    this.authRuntime = {
      options,
      gateway: this.permissions,
      patchFormatter: this.patchFormatter,
      approvedProgramSessions: this.approvedProgramSessions,
      resolveRoute: name => this.router.resolve(name),
    };
  }

  authorizeRead(params: {
    tool: string;
    file: ResolvedPath;
    audit: Audit;
    signal?: AbortSignal;
    allowPrompt?: boolean;
    skillRead?: boolean;
  }): Promise<Authorization> {
    return authorizeRead({options: this.options, gateway: this.permissions, ...params});
  }

  revalidateRead(params: {
    file: ResolvedPath;
    viaSession: boolean;
    audit: Audit;
    allowPrompt?: boolean;
    resolve?: () => ResolvedPath;
    authorizedDecision?: PermissionDecision;
  }): ToolOutput | null {
    return revalidateRead({options: this.options, ...params});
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
        conversation: this.options.sessionId?.() ?? null,
        ...record,
        target: record.target === null ? null : this.options.redact(record.target),
      });

    let authorizationScopeHash: string | undefined;
    let archive: ArchiveCapture | undefined;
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
        // Pha 1: Xác thực & chuẩn hóa đích (chuẩn bị đồng bộ gọn nhẹ trước PreToolUse).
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

        // Pha 2: Hook PreToolUse, rồi áp quy tắc LSP & phân giải helper hoãn lại (vd: lsp_rename).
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

        const resolvedPrepareOrPromise = resolvePreparedTool({
          options: this.options,
          permissions: this.permissions,
          router: this.router,
          call,
          resolvedHandler: resolved.handler,
          initialPrepared: preStep.prepared,
          audit,
          authorizeRead: p => this.authorizeRead(p),
          revalidateRead: p => this.revalidateRead(p),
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

        // Pha 3: Đánh giá policy & xin duyệt người dùng qua bảng điều phối đầy đủ.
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

        // Pha 4-6: Kiểm tra lại -> Thực thi -> PostToolUse -> Redact & Ghi nhận.
        return await this.revalidateAndExecute(
          prepared,
          handler,
          policyState,
          authorization,
          lifecycleHooks,
          next => {
            archive = next;
          },
          onOutput,
          onEvent,
        );
      } catch (error) {
        return await handleOrchestratorError(error, call, audit, finish, finishFailure, signal);
      } finally {
        this.active.delete(call.id);
      }
    });
  }

  private async revalidateAndExecute(
    prepared: ActivePreparedTool,
    handler: PolicyHandler<ActivePreparedTool>,
    policyState: InvokePolicyState,
    authorization: Authorization,
    lifecycleHooks: ToolLifecycleHooks,
    setArchive: (capture: ArchiveCapture | undefined) => void,
    onOutput?: (chunk: CommandOutputChunk) => void,
    onEvent?: (event: SubagentEvent | HookRanEvent) => void,
  ): Promise<ToolResult> {
    const {call, resolvedHandler, signal, finish} = policyState;

    // Pha 4: Kiểm tra lại danh tính route, policy, session grant & ranh giới thực thi.
    // Trạng thái khả dụng/lộ diện có thể đổi khi đang chờ duyệt. Không bao giờ chạy route cũ.
    const current = this.router.resolve(call.name);
    if (!('handler' in current)) return finish(current);
    if (current.handler !== resolvedHandler) {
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

    // Pha 5: Thực thi tool kèm redact trực tiếp trên stream & lưu trữ bản sao.
    setArchive(buildArchiveCapture(this.options, call.name, prepared));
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

    // Pha 6: Hook PostToolUse / PostToolUseFailure & kiểm tra lại/redact/lưu trữ lần cuối.
    const extraHookContextOrPromise = lifecycleHooks.runPostToolUse(postExecute);
    const extraHookContext =
      extraHookContextOrPromise instanceof Promise ? await extraHookContextOrPromise : extraHookContextOrPromise;
    const beforeReturnResult = handler.beforeReturn?.(
      this.authRuntime,
      policyState,
      prepared,
      postExecute,
      authorization,
      extraHookContext,
    );
    if (beforeReturnResult) return beforeReturnResult;
    const finalOutput = extraHookContext
      ? {...postExecute, content: `${postExecute.content}\n\n[Hook context]\n${extraHookContext}`}
      : postExecute;
    return finish(finalOutput);
  }
}
