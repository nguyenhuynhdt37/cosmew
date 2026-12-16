import {AsyncLocalStorage} from 'node:async_hooks';
import {
  CosmewError,
  HOOK_NO_MCP_EVENTS,
  HOOK_NO_MODEL_EVAL_EVENTS,
  HOOK_SHORT_TIMEOUT_EVENTS,
  HOOK_UNBLOCKABLE_EVENTS,
  type ConfiguredHook,
  type HookEventName,
  type HookInput,
  type HookOutcome,
  type HookPort,
  type HookRanEvent,
  type HooksSnapshot,
  type HookTestResult,
} from '@cosmew/contracts';
import {clipBytes} from '../limits';
import {runDirect, runSandboxed} from './command-runner';
import {
  buildHookPayloadJson,
  ensurePluginDataDirectory,
  expandPluginDataPlaceholders,
  hookDisplayName,
  pluginDataDirectory,
  summarize,
} from './env-and-payload';
import {runHttpHook} from './http-runner';
import {runMcpHook, runModelEvalHook} from './mcp-and-model-runner';
import {processHookResult} from './output-parser';
import {buildHooksSnapshot, collectMatchedHooks} from './snapshot';
import {testHook as runHookTest} from './test-harness';
import {
  MAX_CONCURRENT_ASYNC_HOOKS,
  MAX_HOOK_CONTEXT_BYTES,
  MAX_HOOK_REASON_BYTES,
  MAX_SHORT_EVENT_TIMEOUT_MS,
  type CausalDepthState,
  type HookExecutorOptions,
  type HookRuntimeContext,
  type RawHookRun,
} from './types';

export type {HookExecutorOptions} from './types';

/**
 * Thực thi các lifecycle hook đáng tin trên cả 5 loại handler (`command`, `mcp_tool`, `http`,
 * `prompt`, `agent`) (ADR 0120, ADR 0164, ADR 0165).
 * - Không bao giờ chạy hook từ settings repository hoặc plugin chưa được tin cậy.
 * - Vô hiệu hoá trong chế độ `plan` (bất biến chỉ đọc).
 * - Tuân thủ `sandbox.enabled` & `sandbox.network.allowedDomains`, không âm thầm vượt qua.
 * - Không bao giờ cấp quyền hay bỏ qua kiểm tra policy/duyệt của dispatcher.
 */
export class HookExecutor implements HookPort {
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly backgroundAborts = new Set<AbortController>();
  private shuttingDown = false;
  private readonly causalDepth = new AsyncLocalStorage<CausalDepthState>();
  private readonly ctx: HookRuntimeContext;

  constructor(private readonly options: HookExecutorOptions) {
    this.ctx = {options, causalDepth: this.causalDepth};
  }

  private abortBackground(): void {
    if (this.backgroundAborts.size === 0) return;
    for (const controller of [...this.backgroundAborts]) {
      try {
        controller.abort();
      } catch {
        /* bỏ qua lỗi huỷ */
      }
    }
  }

  private scheduleBackground(
    hook: ConfiguredHook,
    event: HookEventName,
    name: string,
    limitSummary: string,
    events: HookRanEvent[],
    beforeLaunch: (() => void) | undefined,
    runner: (signal: AbortSignal) => Promise<void>,
  ): void {
    if (this.shuttingDown) return;
    if (this.backgroundTasks.size >= MAX_CONCURRENT_ASYNC_HOOKS) {
      events.push({type: 'hook.ran', event, name, summary: limitSummary});
      return;
    }
    beforeLaunch?.();
    const bgController = new AbortController();
    this.backgroundAborts.add(bgController);
    let bgTask!: Promise<void>;
    bgTask = (async () => {
      try {
        await runner(bgController.signal);
      } catch {
        /* lỗi hook nền không được làm sập host */
      } finally {
        this.backgroundAborts.delete(bgController);
        this.backgroundTasks.delete(bgTask);
      }
    })();
    this.backgroundTasks.add(bgTask);
    events.push({
      type: 'hook.ran',
      event,
      name,
      summary: summarize(hook.statusMessage ? this.options.redact(hook.statusMessage) : 'Running in background'),
    });
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.abortBackground();
    if (this.backgroundTasks.size > 0) {
      await Promise.allSettled([...this.backgroundTasks]);
    }
  }

  snapshot(): HooksSnapshot {
    return buildHooksSnapshot(this.options);
  }

  async run(input: HookInput, signal?: AbortSignal): Promise<HookOutcome> {
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    if (this.options.getPermissionMode() === 'plan') {
      this.abortBackground();
      return {action: 'continue', events: []};
    }
    if (this.shuttingDown && input.event !== 'SessionEnd' && input.event !== 'Interrupt') {
      return {action: 'continue', events: []};
    }
    const settings = this.options.getSettings();
    const settingsHooks = settings.hooks;
    const extraHooks = this.options.extraHooks?.();
    if (!settingsHooks?.length && !extraHooks?.length) return {action: 'continue', events: []};

    const matched = collectMatchedHooks(input, settingsHooks, extraHooks);
    if (!matched) return {action: 'continue', events: []};

    let currentInput = input;
    let payloadJson: string | undefined;
    const getPayloadJson = () =>
      (payloadJson ??= buildHookPayloadJson(this.options.workspace, currentInput, this.options.redact));
    const events: HookRanEvent[] = [];
    const contexts: string[] = [];
    let latestUpdatedInput: Record<string, unknown> | undefined;
    const canBlock = !HOOK_UNBLOCKABLE_EVENTS.has(input.event);
    const combinedContext = () =>
      contexts.length ? clipBytes(contexts.join('\n\n'), MAX_HOOK_CONTEXT_BYTES).text : undefined;

    const handleFailure = (hook: ConfiguredHook, name: string, reasonText: string): HookOutcome | undefined => {
      const clipped = clipBytes(this.options.redact(reasonText), MAX_HOOK_REASON_BYTES).text;
      const shouldBlock = canBlock && hook.onFailure === 'block';
      events.push({
        type: 'hook.ran',
        event: input.event,
        name,
        summary: summarize(shouldBlock ? `Blocked: ${clipped}` : clipped),
        ...(shouldBlock ? {blocked: true} : {}),
      });
      if (!shouldBlock) return undefined;
      const additionalContext = combinedContext();
      return {action: 'block', reason: clipped, ...(additionalContext ? {additionalContext} : {}), events};
    };

    const applyRaw = (
      effectiveHook: ConfiguredHook,
      name: string,
      raw: RawHookRun,
      allowUpdatedInput: boolean,
    ): HookOutcome | undefined => {
      const outcome = processHookResult({
        redact: this.options.redact,
        hook: effectiveHook,
        input,
        name,
        raw,
        canBlock,
        events,
        contexts,
        handleFailure,
        combinedContext,
      });
      if (outcome.blockedOutcome) return outcome.blockedOutcome;
      if (allowUpdatedInput && outcome.updatedInput && input.event === 'PreToolUse') {
        latestUpdatedInput = outcome.updatedInput;
        currentInput = {...currentInput, toolInput: latestUpdatedInput};
        payloadJson = undefined;
      }
      return undefined;
    };

    for (const hook of matched) {
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      const name = this.options.redact(hookDisplayName(hook));
      const effectiveTimeoutMs = HOOK_SHORT_TIMEOUT_EVENTS.has(input.event)
        ? Math.min(hook.timeoutMs, MAX_SHORT_EVENT_TIMEOUT_MS)
        : hook.timeoutMs;
      const pluginDataDir =
        hook.scope === 'plugin' ? pluginDataDirectory(this.options.stateDirectory, hook.pluginId) : undefined;
      const handlerType = hook.handlerType ?? 'command';
      const depthState = this.causalDepth.getStore();
      const inCausalRecursion = Boolean(depthState && (depthState.evalDepth > 0 || depthState.mcpDepth > 0));

      if (handlerType === 'mcp_tool') {
        if (HOOK_NO_MCP_EVENTS.has(input.event)) {
          events.push({
            type: 'hook.ran',
            event: input.event,
            name,
            summary: `Skipped mcp_tool hook on ${input.event}.`,
          });
          continue;
        }
        const raw = await runMcpHook(this.ctx, hook, getPayloadJson, effectiveTimeoutMs, pluginDataDir, signal);
        if (signal?.aborted) throw new CosmewError('CANCELLED');
        const blocked = applyRaw(hook, name, raw, true);
        if (blocked) return blocked;
        continue;
      }

      if (handlerType === 'http') {
        if (inCausalRecursion) {
          const blocked = handleFailure(hook, name, 'Skipped recursive HTTP hook.');
          if (blocked) return blocked;
          continue;
        }
        const effectiveHook = effectiveTimeoutMs === hook.timeoutMs ? hook : {...hook, timeoutMs: effectiveTimeoutMs};
        const invokeHttp = (payload: () => string, sig?: AbortSignal) =>
          runHttpHook({
            ctx: this.ctx,
            hook: effectiveHook,
            getPayloadJson: payload,
            timeoutMs: effectiveTimeoutMs,
            pluginDataDir,
            sandbox: settings.sandbox,
            signal: sig,
          });
        if (effectiveHook.async) {
          const taskPayload = getPayloadJson();
          this.scheduleBackground(
            effectiveHook,
            input.event,
            name,
            'Skipped async HTTP hook: concurrent background limit reached.',
            events,
            undefined,
            async bgSignal => {
              await invokeHttp(() => taskPayload, bgSignal);
            },
          );
          continue;
        }
        const raw = await invokeHttp(getPayloadJson, signal);
        if (signal?.aborted) throw new CosmewError('CANCELLED');
        const blocked = applyRaw(effectiveHook, name, raw, true);
        if (blocked) return blocked;
        continue;
      }

      if (handlerType === 'prompt' || handlerType === 'agent') {
        if (HOOK_NO_MODEL_EVAL_EVENTS.has(input.event)) {
          events.push({
            type: 'hook.ran',
            event: input.event,
            name,
            summary: `Skipped ${handlerType} hook on ${input.event}.`,
          });
          continue;
        }
        const effectiveHook = effectiveTimeoutMs === hook.timeoutMs ? hook : {...hook, timeoutMs: effectiveTimeoutMs};
        const raw = await runModelEvalHook(
          this.ctx,
          handlerType,
          effectiveHook,
          getPayloadJson,
          effectiveTimeoutMs,
          pluginDataDir,
          signal,
        );
        if (signal?.aborted) throw new CosmewError('CANCELLED');
        const blocked = applyRaw(effectiveHook, name, raw, false);
        if (blocked) return blocked;
        continue;
      }

      const rawCommand = process.platform === 'win32' && hook.commandWindows ? hook.commandWindows : hook.command;
      const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
      const effectiveCommand = expandPluginDataPlaceholders(rawCommand, preparedDataDir);
      const effectiveHook =
        effectiveCommand === hook.command && effectiveTimeoutMs === hook.timeoutMs
          ? hook
          : {...hook, command: effectiveCommand, timeoutMs: effectiveTimeoutMs};

      if (inCausalRecursion) {
        const blocked = handleFailure(effectiveHook, name, 'Skipped recursive command hook.');
        if (blocked) return blocked;
        continue;
      }

      if (effectiveHook.async) {
        const taskPayload = getPayloadJson();
        const taskInput = currentInput;
        this.scheduleBackground(
          effectiveHook,
          input.event,
          name,
          'Skipped async hook: concurrent background limit reached.',
          events,
          () => this.options.beforeCommand?.(),
          async bgSignal => {
            if (settings.sandbox.enabled) {
              await runSandboxed(this.ctx, effectiveHook, taskInput, () => taskPayload, preparedDataDir, bgSignal);
            } else {
              await runDirect(this.ctx, effectiveHook, taskInput, taskPayload, preparedDataDir, bgSignal);
            }
          },
        );
        continue;
      }

      this.options.beforeCommand?.();
      const raw = settings.sandbox.enabled
        ? await runSandboxed(this.ctx, effectiveHook, currentInput, getPayloadJson, preparedDataDir, signal)
        : await runDirect(this.ctx, effectiveHook, currentInput, getPayloadJson(), preparedDataDir, signal);
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      const blocked = applyRaw(effectiveHook, name, raw, true);
      if (blocked) return blocked;
    }

    const combined = combinedContext();
    return {
      action: 'continue',
      ...(combined ? {additionalContext: combined} : {}),
      ...(latestUpdatedInput ? {updatedInput: latestUpdatedInput} : {}),
      events,
    };
  }

  testHook(
    hook: ConfiguredHook,
    input: HookInput,
    options?: {live?: boolean; signal?: AbortSignal},
  ): Promise<HookTestResult> {
    return runHookTest(this.ctx, hook, input, options);
  }
}
