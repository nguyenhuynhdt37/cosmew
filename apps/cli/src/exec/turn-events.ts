import {FutrynError, knownCostUSD, type TurnStopReason} from '@cosmew/contracts';
import type {CompiledOutputSchema} from '@cosmew/models';
import {COST_BUDGET_EPSILON, type ExecClient, type ExecEmit, type ExecOptions} from './types';

export type ExecStreamEvent = ExecClient['sendMessage'] extends (...args: never[]) => AsyncIterable<infer E>
  ? E
  : never;

export interface TurnStreamState {
  text: string;
  roundStart: number;
  roundHadTools: boolean;
  completedRounds: number;
  roundInProgress: boolean;
  sawToolActivity: boolean;
}

export function createTurnStreamState(): TurnStreamState {
  return {
    text: '',
    roundStart: 0,
    roundHadTools: false,
    completedRounds: 0,
    roundInProgress: false,
    sawToolActivity: false,
  };
}

export interface TurnEventDeps {
  compiledSchema?: CompiledOutputSchema;
  json: boolean;
  redact: (text: string) => string;
  emit: ExecEmit;
}

/** Cập nhật trạng thái tích lũy theo turn cho một sự kiện SDK đang stream và chuyển tiếp tới emitter headless. */
export function applyTurnStreamEvent(state: TurnStreamState, event: ExecStreamEvent, deps: TurnEventDeps): void {
  switch (event.type) {
    case 'started':
      if (state.roundInProgress) state.completedRounds++;
      state.roundInProgress = true;
      // Phần tiếp nối chỉ chứa văn bản sẽ nối dài câu trả lời, kể cả khi bị tách giữa một giá trị JSON.
      // Vòng gọi tool là phần giải thích dẫn tới một câu trả lời mới.
      if (state.roundHadTools) state.text = '';
      state.roundStart = state.text.length;
      state.roundHadTools = false;
      break;
    case 'responseDiscarded':
      state.text = state.text.slice(0, state.roundStart);
      if (event.reason === 'retry') state.roundInProgress = false;
      else if (event.reason === 'preempted' && state.roundInProgress) {
        state.completedRounds++;
        state.roundInProgress = false;
      }
      break;
    case 'toolCallComplete':
    case 'toolResult':
      state.roundHadTools = true;
      state.sawToolActivity = true;
      break;
    case 'textDelta':
      if (deps.compiledSchema && event.source !== undefined) {
        process.stderr.write(deps.redact(event.text.trim()) + '\n');
      } else state.text += event.text;
      break;
    case 'completed':
      if (state.roundInProgress) {
        state.completedRounds++;
        state.roundInProgress = false;
      }
      break;
    case 'lesson.learned':
      if (!deps.json) process.stderr.write(event.message + '\n');
      break;
    case 'context.compacted':
      if (!deps.json) {
        process.stderr.write(
          `[context compacted (${event.strategy}): ~${event.tokensBefore} -> ~${event.tokensAfter} tokens]\n`,
        );
      }
      break;
  }
  deps.emit(event);
}

export function sessionKnownCostUSD(client: ExecClient): number {
  const sessionId = client.activeSession()?.id;
  if (!sessionId) return 0;
  const record = client.getSession(sessionId);
  if (!record) return 0;
  return (
    knownCostUSD(record.additionalUsage) + (record.turns ?? []).reduce((sum, turn) => sum + knownCostUSD(turn.usage), 0)
  );
}

export function latestTurnStopReason(client: ExecClient): TurnStopReason | undefined {
  const sessionId = client.activeSession()?.id;
  if (!sessionId) return undefined;
  return client.getSession(sessionId)?.turns?.at(-1)?.stopReason;
}

export function budgetExhaustedError(reason: TurnStopReason): FutrynError {
  const err = new FutrynError('BUDGET');
  err.message = `Stopped because the ${reason} budget was exhausted.`;
  return err;
}

export function computeRemainingBudget(
  options: Pick<ExecOptions, 'maxTurns' | 'maxBudgetUsd'>,
  usedSteps: number,
  usedCostUSD: number,
): {exhausted?: TurnStopReason; maxSteps?: number; maxCostUSD?: number} {
  if (options.maxTurns !== undefined && options.maxTurns - usedSteps <= 0) return {exhausted: 'budget_steps'};
  if (options.maxBudgetUsd !== undefined && options.maxBudgetUsd - usedCostUSD <= COST_BUDGET_EPSILON) {
    return {exhausted: 'budget_cost'};
  }
  return {
    ...(options.maxTurns !== undefined ? {maxSteps: Math.max(1, options.maxTurns - usedSteps)} : {}),
    ...(options.maxBudgetUsd !== undefined
      ? {maxCostUSD: Math.max(Number.EPSILON, options.maxBudgetUsd - usedCostUSD)}
      : {}),
  };
}
