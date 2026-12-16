import {
  FutrynError,
  type HookOutcome,
  type HookRanEvent,
  type SubagentEvent,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import type {ActiveHookTurnContext} from '../authorizers/types';
import {sandboxConfig, type Audit, type ToolDispatcherOptions, type ToolOutput} from '../context/main';
import type {PreparedTool, ToolHandler} from '../handlers/types';
import {lessonToolTarget} from './lesson-evidence';
import {repairToolInput} from './tool-input-repair';

export type LifecycleHookEvent = 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure';

export async function runLifecycleHook(
  options: ToolDispatcherOptions,
  event: LifecycleHookEvent,
  call: ToolCall,
  toolInput: unknown,
  onEvent?: (event: SubagentEvent | HookRanEvent) => void,
  signal?: AbortSignal,
  output?: ToolOutput,
): Promise<HookOutcome | undefined> {
  if (!options.hooks) return undefined;
  const outcome = await options.hooks.run(
    {
      event,
      sessionId: options.sessionId?.(),
      turnId: options.turnId?.(),
      cwd: options.workspace.root,
      permissionMode: sandboxConfig(options).permissionMode,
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

export type PreHookStepResult =
  | {kind: 'blocked'; output: ToolOutput}
  | {kind: 'early'; output: ToolOutput}
  | {
      kind: 'continue';
      effectiveInput: unknown;
      prepared: PreparedTool;
      learnedTarget?: ToolResult['lessonEvidence'];
    };

/**
 * Bộ điều khiển lifecycle hook theo từng lệnh gọi cho `PreToolUse`, `PostToolUse` và
 * `PostToolUseFailure` (ADR 0120). Hook có thể chặn hoặc viết lại đầu vào trước policy/duyệt,
 * và nối thêm ngữ cảnh sau đó, nhưng không bao giờ vượt qua bước kiểm tra, policy hay duyệt.
 */
export class ToolLifecycleHooks {
  readonly active: boolean;
  readonly turnContext: ActiveHookTurnContext;
  private hookInput: unknown;
  private preContext?: string;
  private readonly permContexts: string[] = [];

  constructor(
    private readonly options: ToolDispatcherOptions,
    private readonly call: ToolCall,
    initialInput: unknown,
    private readonly onEvent?: (event: SubagentEvent | HookRanEvent) => void,
    private readonly signal?: AbortSignal,
    userSkill = false,
    checkpointRestore?: 'rewind' | 'one-step',
  ) {
    this.active = Boolean(options.hooks && !userSkill && checkpointRestore !== 'one-step');
    this.hookInput = initialInput;
    this.turnContext = {
      toolName: call.name,
      toolUseId: call.id,
      getHookInput: () => this.hookInput,
      enabled: this.active,
      onEvent,
      addPermissionContext: text => {
        if (text) this.permContexts.push(text);
      },
    };
  }

  get preHookContext(): string | undefined {
    return this.preContext;
  }

  setInput(input: unknown): void {
    this.hookInput = input;
  }

  runPreToolUse(
    handler: ToolHandler,
    initialPrepared: PreparedTool,
    effectiveInput: unknown,
    userSkill: boolean,
    learn: boolean,
    audit: Audit,
  ): PreHookStepResult | Promise<PreHookStepResult> {
    this.hookInput = effectiveInput;
    const learnedTarget = learn ? lessonToolTarget(this.call.name, initialPrepared, this.options.redact) : undefined;
    if (!this.active) return {kind: 'continue', effectiveInput, prepared: initialPrepared, learnedTarget};
    return this.runPreToolUseAsync(handler, initialPrepared, effectiveInput, userSkill, learn, learnedTarget, audit);
  }

  private async runPreToolUseAsync(
    handler: ToolHandler,
    initialPrepared: PreparedTool,
    effectiveInput: unknown,
    userSkill: boolean,
    learn: boolean,
    learnedTarget: ToolResult['lessonEvidence'] | undefined,
    audit: Audit,
  ): Promise<PreHookStepResult> {
    const preOutcome = (await runLifecycleHook(
      this.options,
      'PreToolUse',
      this.call,
      this.hookInput,
      this.onEvent,
      this.signal,
    ))!;
    if (preOutcome.action === 'block') {
      audit({target: null, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
      return {
        kind: 'blocked',
        output: {
          status: 'denied',
          code: 'HOOK_BLOCKED',
          content: preOutcome.reason || `Tool ${this.call.name} was blocked by a PreToolUse hook.`,
        },
      };
    }

    this.preContext = preOutcome.additionalContext;
    if (!preOutcome.updatedInput) {
      return {kind: 'continue', effectiveInput, prepared: initialPrepared, learnedTarget};
    }

    this.signal?.throwIfAborted();
    // Hook tuyệt đối không được vượt qua bước kiểm tra handler, policy hoặc duyệt quyền.
    const nextInput = repairToolInput(this.call.name, preOutcome.updatedInput, handler.descriptor.inputSchema);
    this.hookInput = nextInput;
    const nextPrepared = handler.prepare(nextInput, userSkill);
    if (!('kind' in nextPrepared)) return {kind: 'early', output: nextPrepared};
    const nextLearned = learn ? lessonToolTarget(this.call.name, nextPrepared, this.options.redact) : learnedTarget;
    return {kind: 'continue', effectiveInput: nextInput, prepared: nextPrepared, learnedTarget: nextLearned};
  }

  async collectFailureContext(errorOutput: ToolOutput): Promise<string | undefined> {
    let failureHookContext: string | undefined;
    if (this.active && errorOutput.status === 'error') {
      try {
        failureHookContext = (
          await runLifecycleHook(
            this.options,
            'PostToolUseFailure',
            this.call,
            this.hookInput,
            this.onEvent,
            this.signal,
            errorOutput,
          )
        )?.additionalContext;
      } catch (hookError) {
        if (this.signal?.aborted || (hookError instanceof FutrynError && hookError.code === 'CANCELLED')) {
          throw new FutrynError('CANCELLED');
        }
      }
    }
    const extra = [this.preContext, ...this.permContexts, failureHookContext].filter(Boolean).join('\n\n');
    return extra || undefined;
  }

  runPostToolUse(executedOutput: ToolOutput): string | Promise<string> {
    if (!this.active) {
      return [this.preContext, ...this.permContexts].filter(Boolean).join('\n\n');
    }
    return this.runPostToolUseAsync(executedOutput);
  }

  private async runPostToolUseAsync(executedOutput: ToolOutput): Promise<string> {
    let postHookContext: string | undefined;
    let postBlockFeedback: string | undefined;
    if (executedOutput.status === 'error') {
      postHookContext = (
        await runLifecycleHook(
          this.options,
          'PostToolUseFailure',
          this.call,
          this.hookInput,
          this.onEvent,
          this.signal,
          executedOutput,
        )
      )?.additionalContext;
    } else {
      const postOutcome = (await runLifecycleHook(
        this.options,
        'PostToolUse',
        this.call,
        this.hookInput,
        this.onEvent,
        this.signal,
        executedOutput,
      ))!;
      postHookContext = postOutcome.additionalContext;
      if (postOutcome.action === 'block') {
        postBlockFeedback = postOutcome.reason || `Tool ${this.call.name} flagged by a PostToolUse hook.`;
      }
    }
    return [
      ...(postBlockFeedback ? [`[PostToolUse hook feedback]\n${postBlockFeedback}`] : []),
      ...[this.preContext, ...this.permContexts, postHookContext].filter(Boolean),
    ].join('\n\n');
  }
}
