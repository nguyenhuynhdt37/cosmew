import {FutrynError, knownCostUSD, type TurnStopReason} from '@cosmew/contracts';
import {extractStructuredJson, type CompiledOutputSchema} from '@cosmew/models';
import {runWithMcpClient} from '../../mcp/interactions-roots';
import type {ExecTimings} from '../../shared/exec-timings';
import {switchToFallbackModel} from './fallback';
import {writeLastMessage} from './format';
import {
  BUDGET_STOP_REASONS,
  COST_BUDGET_EPSILON,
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

export async function runPromptTurnLoop(ctx: ExecPromptLoopContext): Promise<number> {
  const {client, options, compiledSchema, runSignal, epipe, timings, fallbackState, redact, writeStdout, emit, failed} =
    ctx;
  let usedSteps = 0;
  let usedCostUSD = 0;
  let budgetExhaustedReason: TurnStopReason | undefined;
  const hasExplicitBudget = options.maxTurns !== undefined || options.maxBudgetUsd !== undefined;

  const sessionKnownCostUSD = (): number => {
    const sessionId = client.activeSession()?.id;
    if (!sessionId) return 0;
    const record = client.getSession(sessionId);
    if (!record) return 0;
    return (
      knownCostUSD(record.additionalUsage) +
      (record.turns ?? []).reduce((sum, turn) => sum + knownCostUSD(turn.usage), 0)
    );
  };

  const latestTurnStopReason = (): TurnStopReason | undefined => {
    const sessionId = client.activeSession()?.id;
    if (!sessionId) return undefined;
    return client.getSession(sessionId)?.turns?.at(-1)?.stopReason;
  };

  const remainingBudget = (): {exhausted?: TurnStopReason; maxSteps?: number; maxCostUSD?: number} => {
    if (options.maxTurns !== undefined) {
      const leftSteps = options.maxTurns - usedSteps;
      if (leftSteps <= 0) return {exhausted: 'budget_steps'};
    }
    if (options.maxBudgetUsd !== undefined) {
      const leftCost = options.maxBudgetUsd - usedCostUSD;
      if (leftCost <= COST_BUDGET_EPSILON) return {exhausted: 'budget_cost'};
    }
    return {
      ...(options.maxTurns !== undefined ? {maxSteps: Math.max(1, options.maxTurns - usedSteps)} : {}),
      ...(options.maxBudgetUsd !== undefined
        ? {maxCostUSD: Math.max(Number.EPSILON, options.maxBudgetUsd - usedCostUSD)}
        : {}),
    };
  };

  const budgetExhaustedError = (reason: TurnStopReason): FutrynError => {
    const err = new FutrynError('BUDGET');
    err.message = `Stopped because the ${reason} budget was exhausted.`;
    return err;
  };

  const runTurn = async (message: string) => {
    let sawToolActivity = false;
    const execute = async () => {
      const rem = remainingBudget();
      if (rem.exhausted) {
        budgetExhaustedReason ??= rem.exhausted;
        return undefined;
      }
      if (hasExplicitBudget) {
        client.setTurnBudget({
          ...(rem.maxSteps !== undefined ? {maxSteps: rem.maxSteps} : {}),
          ...(rem.maxCostUSD !== undefined ? {maxCostUSD: rem.maxCostUSD} : {}),
        });
      }
      const costBefore = sessionKnownCostUSD();
      let text = '';
      let roundStart = 0;
      let roundHadTools = false;
      let completedRounds = 0;
      let roundInProgress = false;
      timings?.mark('turnSubmittedMs');
      try {
        await runWithMcpClient(client, async () => {
          for await (const event of client.sendMessage(message, {
            signal: runSignal,
            ...(rem.maxCostUSD !== undefined ? {maxEstimatedCostUSD: rem.maxCostUSD} : {}),
          })) {
            if (event.type === 'started') {
              if (roundInProgress) completedRounds++;
              roundInProgress = true;
              // Text-only continuations extend the answer, including splits inside a JSON value.
              // A tool round is commentary leading into a fresh answer.
              if (roundHadTools) text = '';
              roundStart = text.length;
              roundHadTools = false;
            }
            if (event.type === 'responseDiscarded') {
              text = text.slice(0, roundStart);
              if (event.reason === 'retry') {
                roundInProgress = false;
              } else if (event.reason === 'preempted' && roundInProgress) {
                completedRounds++;
                roundInProgress = false;
              }
            }
            if (event.type === 'toolCallComplete' || event.type === 'toolResult') {
              roundHadTools = true;
              sawToolActivity = true;
            }
            if (event.type === 'textDelta') {
              if (compiledSchema && event.source !== undefined) {
                process.stderr.write(redact(event.text.trim()) + '\n');
              } else text += event.text;
            }
            if (event.type === 'completed' && roundInProgress) {
              completedRounds++;
              roundInProgress = false;
            }
            if (event.type === 'lesson.learned' && !options.json) process.stderr.write(event.message + '\n');
            if (event.type === 'context.compacted' && !options.json)
              process.stderr.write(
                `[context compacted (${event.strategy}): ~${event.tokensBefore} -> ~${event.tokensAfter} tokens]\n`,
              );
            emit(event);
          }
        });
      } finally {
        usedSteps += completedRounds;
        const deltaCost = sessionKnownCostUSD() - costBefore;
        if (Number.isFinite(deltaCost) && deltaCost > 0) usedCostUSD += deltaCost;
        const stopReason = latestTurnStopReason();
        if (stopReason && BUDGET_STOP_REASONS.has(stopReason)) {
          budgetExhaustedReason ??= stopReason;
        }
      }
      return text;
    };
    try {
      return await execute();
    } catch (error) {
      const retryableForFallback =
        error instanceof FutrynError && (error.code === 'RATE_LIMIT' || error.code === 'TRANSPORT');
      if (
        options.fallbackModel &&
        !fallbackState.used &&
        !sawToolActivity &&
        !runSignal.aborted &&
        retryableForFallback &&
        switchToFallbackModel(client, options.fallbackModel, error.code, redact)
      ) {
        fallbackState.used = true;
        return await execute();
      }
      throw error;
    }
  };

  const drainBackgroundTasks = async (finalText: string) => {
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
        const exhausted = budgetExhaustedReason ?? remainingBudget().exhausted;
        if (exhausted) {
          budgetExhaustedReason ??= exhausted;
          if (running.length) {
            await Promise.all(running.map(task => client.stopBackgroundTask(task.id, {notifyParent: false})));
          }
          break;
        }
        if (queued === undefined) {
          if (running.every(task => task.kind === 'shell' && task.tty)) {
            // With only interactive terminals left, no one in exec can supply their input.
            await Promise.all(running.map(task => client.stopBackgroundTask(task.id, {notifyParent: false})));
            if (runSignal.aborted) break;
            // A terminal could have exited naturally before its stop took effect.
            queued = client.takeQueuedMessage();
            if (queued === undefined) break;
          }
        }
        if (queued !== undefined) {
          const nextText = await runTurn(queued);
          if (nextText !== undefined) finalText = nextText;
          continue;
        }
        // Pipe shells and background subagents still deliver through the durable inbox.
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
  };

  let finalText = await drainBackgroundTasks((await runTurn(options.prompt!)) ?? '');
  if (compiledSchema) {
    const checkOutput = () => {
      const extracted = extractStructuredJson(finalText);
      if (!extracted.ok) return {ok: false as const, reason: extracted.reason};
      const valid = compiledSchema.validate(extracted.value);
      if (!valid.ok) return {ok: false as const, reason: valid.summary};
      return {ok: true as const, canonicalText: extracted.canonicalText};
    };
    let checked = checkOutput();
    if (!checked.ok && !runSignal.aborted) {
      const exhausted = budgetExhaustedReason ?? remainingBudget().exhausted;
      if (exhausted) {
        budgetExhaustedReason ??= exhausted;
        throw budgetExhaustedError(exhausted);
      }
      const repaired = await runTurn(
        `Your previous answer did not satisfy the required JSON Schema (${checked.reason}). Return ONLY a valid raw JSON value matching the schema, with no prose or markdown fences.`,
      );
      if (repaired !== undefined) {
        finalText = await drainBackgroundTasks(repaired);
      }
      checked = checkOutput();
    }
    if (!checked.ok) {
      if (budgetExhaustedReason) throw budgetExhaustedError(budgetExhaustedReason);
      const err = new FutrynError('PROTOCOL');
      err.message = `Structured output failed JSON Schema validation: ${checked.reason}`;
      throw err;
    }
    finalText = checked.canonicalText;
  }
  if (epipe.broken) return 0;
  const text = redact(finalText);
  if (options.outputLastMessage) writeLastMessage(options.outputLastMessage, text);
  if (!options.json) writeStdout(text + '\n');
  const finalStopReason = latestTurnStopReason();
  const budgetStop =
    budgetExhaustedReason ??
    (finalStopReason && BUDGET_STOP_REASONS.has(finalStopReason) ? finalStopReason : undefined);
  if (budgetStop) {
    failed(budgetExhaustedError(budgetStop));
    return 4;
  }
  emit({type: 'turn.completed'});
  return 0;
}
