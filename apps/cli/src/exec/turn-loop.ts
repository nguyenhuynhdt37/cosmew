import {FutrynError, type TurnStopReason} from '@cosmew/contracts';
import {extractStructuredJson, type CompiledOutputSchema} from '@cosmew/models';
import {runWithMcpClient} from '../mcp/interactions/roots';
import type {ExecTimings} from '../shared/exec-timings';
import {switchToFallbackModel} from './fallback';
import {writeLastMessage} from './format';
import {
  applyTurnStreamEvent,
  budgetExhaustedError,
  computeRemainingBudget,
  createTurnStreamState,
  latestTurnStopReason,
  sessionKnownCostUSD,
} from './turn-events';
import {
  BUDGET_STOP_REASONS,
  type ExecClient,
  type ExecEmit,
  type ExecFailed,
  type ExecFallbackState,
  type ExecOptions,
} from './types';

export interface ExecPromptLoopContext {
  client: ExecClient;
  options: ExecOptions;
  compiledSchema?: CompiledOutputSchema;
  runSignal: AbortSignal;
  epipe: {readonly broken: boolean};
  timings?: ExecTimings;
  fallbackState: ExecFallbackState;
  redact: (text: string) => string;
  writeStdout: (text: string) => void;
  emit: ExecEmit;
  failed: ExecFailed;
}

interface LoopBudgetState {
  usedSteps: number;
  usedCostUSD: number;
  exhaustedReason?: TurnStopReason;
}

async function runSingleAttempt(
  ctx: ExecPromptLoopContext,
  budget: LoopBudgetState,
  message: string,
  onToolActivity: () => void,
): Promise<string | undefined> {
  const {client, options, compiledSchema, runSignal, timings, redact, emit} = ctx;
  const rem = computeRemainingBudget(options, budget.usedSteps, budget.usedCostUSD);
  if (rem.exhausted) {
    budget.exhaustedReason ??= rem.exhausted;
    return undefined;
  }
  if (options.maxTurns !== undefined || options.maxBudgetUsd !== undefined) {
    client.setTurnBudget({
      ...(rem.maxSteps !== undefined ? {maxSteps: rem.maxSteps} : {}),
      ...(rem.maxCostUSD !== undefined ? {maxCostUSD: rem.maxCostUSD} : {}),
    });
  }
  const costBefore = sessionKnownCostUSD(client);
  const state = createTurnStreamState();
  timings?.mark('turnSubmittedMs');
  try {
    await runWithMcpClient(client, async () => {
      for await (const event of client.sendMessage(message, {
        signal: runSignal,
        ...(rem.maxCostUSD !== undefined ? {maxEstimatedCostUSD: rem.maxCostUSD} : {}),
      })) {
        applyTurnStreamEvent(state, event, {compiledSchema, json: options.json, redact, emit});
        if (state.sawToolActivity) onToolActivity();
      }
    });
  } finally {
    budget.usedSteps += state.completedRounds;
    const deltaCost = sessionKnownCostUSD(client) - costBefore;
    if (Number.isFinite(deltaCost) && deltaCost > 0) budget.usedCostUSD += deltaCost;
    const stopReason = latestTurnStopReason(client);
    if (stopReason && BUDGET_STOP_REASONS.has(stopReason)) budget.exhaustedReason ??= stopReason;
  }
  return state.text;
}

async function runTurnWithFallback(
  ctx: ExecPromptLoopContext,
  budget: LoopBudgetState,
  message: string,
): Promise<string | undefined> {
  let sawToolActivity = false;
  const markTool = () => {
    sawToolActivity = true;
  };
  try {
    return await runSingleAttempt(ctx, budget, message, markTool);
  } catch (error) {
    const retryable = error instanceof FutrynError && (error.code === 'RATE_LIMIT' || error.code === 'TRANSPORT');
    if (
      ctx.options.fallbackModel &&
      !ctx.fallbackState.used &&
      !sawToolActivity &&
      !ctx.runSignal.aborted &&
      retryable &&
      switchToFallbackModel(ctx.client, ctx.options.fallbackModel, error.code, ctx.redact)
    ) {
      ctx.fallbackState.used = true;
      return await runSingleAttempt(ctx, budget, message, markTool);
    }
    throw error;
  }
}

async function stopTasksSilently(client: ExecClient, tasks: Array<{id: string}>): Promise<void> {
  if (tasks.length) await Promise.all(tasks.map(task => client.stopBackgroundTask(task.id, {notifyParent: false})));
}

async function drainBackgroundTasks(
  ctx: ExecPromptLoopContext,
  budget: LoopBudgetState,
  initialText: string,
): Promise<string> {
  const {client, options, runSignal} = ctx;
  let finalText = initialText;
  let noticed = false;
  let wake: (() => void) | undefined;
  const notice = () => {
    noticed = true;
    wake?.();
  };
  const stopNotices = client.onSubagentNotice(notice);
  const stopTaskNotices = client.onBackgroundTaskEvent(event => {
    if (event.type === 'task.finished') notice();
  });
  const abortWake = () => wake?.();
  runSignal.addEventListener('abort', abortWake);
  try {
    while (!runSignal.aborted) {
      let queued = client.takeQueuedMessage();
      const running = client.backgroundTasks().filter(task => task.status === 'running');
      if (queued === undefined && !running.length) break;
      const exhausted =
        budget.exhaustedReason ?? computeRemainingBudget(options, budget.usedSteps, budget.usedCostUSD).exhausted;
      if (exhausted) {
        budget.exhaustedReason ??= exhausted;
        await stopTasksSilently(client, running);
        break;
      }
      if (queued === undefined && running.every(task => task.kind === 'shell' && task.tty)) {
        // Khi chỉ còn các terminal tương tác, không ai trong chế độ exec có thể cấp đầu vào cho chúng.
        await stopTasksSilently(client, running);
        if (runSignal.aborted) break;
        queued = client.takeQueuedMessage();
        if (queued === undefined) break;
      }
      if (queued !== undefined) {
        const nextText = await runTurnWithFallback(ctx, budget, queued);
        if (nextText !== undefined) finalText = nextText;
        continue;
      }
      // Các pipe shell và subagent chạy nền vẫn gửi kết quả qua hộp thư bền vững.
      await new Promise<void>(resolve => {
        wake = resolve;
        const timer = setTimeout(resolve, 500);
        if (noticed) resolve();
        void Promise.resolve().then(() => timer.unref?.());
      });
      wake = undefined;
      noticed = false;
    }
  } finally {
    stopNotices();
    stopTaskNotices();
    runSignal.removeEventListener('abort', abortWake);
  }
  if (runSignal.aborted) throw new FutrynError('CANCELLED');
  return finalText;
}

async function validateAndRepairStructuredOutput(
  ctx: ExecPromptLoopContext,
  budget: LoopBudgetState,
  compiledSchema: CompiledOutputSchema,
  candidateText: string,
): Promise<string> {
  const checkOutput = (raw: string) => {
    const extracted = extractStructuredJson(raw);
    if (!extracted.ok) return {ok: false as const, reason: extracted.reason};
    const valid = compiledSchema.validate(extracted.value);
    if (!valid.ok) return {ok: false as const, reason: valid.summary};
    return {ok: true as const, canonicalText: extracted.canonicalText};
  };
  let finalText = candidateText;
  let checked = checkOutput(finalText);
  if (!checked.ok && !ctx.runSignal.aborted) {
    const exhausted =
      budget.exhaustedReason ?? computeRemainingBudget(ctx.options, budget.usedSteps, budget.usedCostUSD).exhausted;
    if (exhausted) {
      budget.exhaustedReason ??= exhausted;
      throw budgetExhaustedError(exhausted);
    }
    const repaired = await runTurnWithFallback(
      ctx,
      budget,
      `Your previous answer did not satisfy the required JSON Schema (${checked.reason}). Return ONLY a valid raw JSON value matching the schema, with no prose or markdown fences.`,
    );
    if (repaired !== undefined) finalText = await drainBackgroundTasks(ctx, budget, repaired);
    checked = checkOutput(finalText);
  }
  if (!checked.ok) {
    if (budget.exhaustedReason) throw budgetExhaustedError(budget.exhaustedReason);
    const err = new FutrynError('PROTOCOL');
    err.message = `Structured output failed JSON Schema validation: ${checked.reason}`;
    throw err;
  }
  return checked.canonicalText;
}

export async function runPromptTurnLoop(ctx: ExecPromptLoopContext): Promise<number> {
  const {client, options, compiledSchema, epipe, redact, writeStdout, emit, failed} = ctx;
  const budget: LoopBudgetState = {usedSteps: 0, usedCostUSD: 0};

  let finalText = await drainBackgroundTasks(
    ctx,
    budget,
    (await runTurnWithFallback(ctx, budget, options.prompt!)) ?? '',
  );
  if (compiledSchema) finalText = await validateAndRepairStructuredOutput(ctx, budget, compiledSchema, finalText);
  if (epipe.broken) return 0;

  const text = redact(finalText);
  if (options.outputLastMessage) writeLastMessage(options.outputLastMessage, text);
  if (!options.json) writeStdout(text + '\n');

  const finalStopReason = latestTurnStopReason(client);
  const budgetStop =
    budget.exhaustedReason ??
    (finalStopReason && BUDGET_STOP_REASONS.has(finalStopReason) ? finalStopReason : undefined);
  if (budgetStop) {
    failed(budgetExhaustedError(budgetStop));
    return 4;
  }
  emit({type: 'turn.completed'});
  return 0;
}
