import {FutrynError, type ConfiguredHook} from '@cosmew/contracts';
import {clipBytes} from '../limits';
import {ensurePluginDataDirectory, expandPluginDataDeep, expandPluginDataPlaceholders} from './env-and-payload';
import {hookRunError, MAX_HOOK_OUTPUT_BYTES, type HookRuntimeContext, type RawHookRun} from './types';

export async function runMcpHook(
  ctx: HookRuntimeContext,
  hook: ConfiguredHook,
  getPayloadJson: () => string,
  timeoutMs: number,
  pluginDataDir: string | undefined,
  signal?: AbortSignal,
): Promise<RawHookRun> {
  const depthState = ctx.causalDepth.getStore() ?? {mcpDepth: 0, evalDepth: 0};
  if (depthState.mcpDepth > 0 || depthState.evalDepth > 0) {
    return hookRunError('Skipped recursive MCP hook.');
  }
  if (!ctx.options.mcp || !hook.mcpServer || !hook.mcpTool) {
    return hookRunError('Skipped: MCP hook runtime is unavailable.');
  }
  const qualified = `mcp__${hook.mcpServer}__${hook.mcpTool}`;
  if (ctx.options.isMcpToolDenied?.(qualified)) {
    return hookRunError(`Skipped: ${qualified} is denied by permission rules.`);
  }
  const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
  const expandedInput = (expandPluginDataDeep(hook.mcpInput ?? {}, preparedDataDir) as Record<string, unknown>) ?? {};
  let eventPayload: unknown = {};
  try {
    eventPayload = JSON.parse(getPayloadJson());
  } catch {
    /* fallback về payload sự kiện rỗng */
  }
  const args: Record<string, unknown> = {
    ...expandedInput,
    hook_event: eventPayload,
  };

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, {once: true});

  try {
    const result = await ctx.causalDepth.run({...depthState, mcpDepth: depthState.mcpDepth + 1}, () =>
      ctx.options.mcp!.callTool(hook.mcpServer!, hook.mcpTool!, args, controller.signal),
    );
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (timedOut) {
      return {exitCode: null, stdout: '', stderr: '', timedOut: true};
    }
    if (result.isError) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: clipBytes(result.text || 'MCP hook tool returned an error.', MAX_HOOK_OUTPUT_BYTES).text,
        timedOut: false,
      };
    }
    const stdoutRaw = result.structuredContent !== undefined ? JSON.stringify(result.structuredContent) : result.text;
    return {
      exitCode: 0,
      stdout: clipBytes(stdoutRaw, MAX_HOOK_OUTPUT_BYTES).text,
      stderr: '',
      timedOut: false,
    };
  } catch (error) {
    if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
      throw new FutrynError('CANCELLED');
    }
    if (timedOut) {
      return {exitCode: null, stdout: '', stderr: '', timedOut: true};
    }
    const message = error instanceof Error && error.message ? error.message : 'MCP hook call failed.';
    return hookRunError(message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function runModelEvalHook(
  ctx: HookRuntimeContext,
  kind: 'prompt' | 'agent',
  hook: ConfiguredHook,
  getPayloadJson: () => string,
  timeoutMs: number,
  pluginDataDir: string | undefined,
  signal?: AbortSignal,
): Promise<RawHookRun> {
  const depthState = ctx.causalDepth.getStore() ?? {mcpDepth: 0, evalDepth: 0};
  if (depthState.evalDepth > 0 || depthState.mcpDepth > 0) {
    return hookRunError(`Skipped recursive ${kind} hook.`);
  }
  const evaluator = kind === 'prompt' ? ctx.options.promptEvaluator : ctx.options.agentEvaluator;
  if (!evaluator) {
    return hookRunError(`Skipped: ${kind} hook evaluator is unavailable.`);
  }
  const payloadJson = getPayloadJson();
  const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
  const basePrompt = expandPluginDataPlaceholders(hook.promptTemplate ?? hook.command, preparedDataDir);
  const interpolatedPrompt = basePrompt.includes('$ARGUMENTS')
    ? basePrompt.replaceAll('$ARGUMENTS', payloadJson)
    : `${basePrompt}\n\nEvent JSON:\n${payloadJson}`;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, {once: true});

  try {
    const evaluation = await ctx.causalDepth.run({...depthState, evalDepth: depthState.evalDepth + 1}, () =>
      evaluator.evaluate(
        {
          prompt: interpolatedPrompt,
          eventPayloadJson: payloadJson,
          ...(hook.hookModel ? {model: hook.hookModel} : {}),
        },
        controller.signal,
      ),
    );
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
    if (evaluation.ok) {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ok: true}),
        stderr: '',
        timedOut: false,
      };
    }
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        decision: 'block',
        reason: evaluation.reason?.trim() || `Blocked by ${kind} hook.`,
      }),
      stderr: '',
      timedOut: false,
    };
  } catch (error) {
    if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
      throw new FutrynError('CANCELLED');
    }
    if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
    const message = error instanceof Error && error.message ? error.message : `${kind} hook evaluation failed.`;
    return hookRunError(message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
