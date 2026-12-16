import {FutrynError} from '@cosmew/contracts';
import {runWithMcpClient} from '../mcp/interactions/roots';
import type {ExecTimings} from '../shared/exec-timings';
import {switchToFallbackModel} from './fallback';
import {writeLastMessage} from './format';
import type {ExecGoalSpec, FirstModelFailure} from './setup';
import type {ExecClient, ExecEmit, ExecFailed, ExecFallbackState, ExecOptions} from './types';

export interface GoalRunnerContext {
  client: ExecClient;
  goal: ExecGoalSpec;
  options: ExecOptions;
  runSignal: AbortSignal;
  epipe: {readonly broken: boolean};
  timings?: ExecTimings;
  fallbackState: ExecFallbackState;
  getFirstModelFailure: () => FirstModelFailure | undefined;
  redact: (text: string) => string;
  writeStdout: (text: string) => void;
  emit: ExecEmit;
  failed: ExecFailed;
}

type GoalTurnExecutor = NonNullable<Parameters<ExecClient['setGoalTurnExecutor']>[0]>;
type GoalTurnResult = Awaited<ReturnType<ExecClient['executeGoalTurn']>>;

function hadGoalToolActivity(
  client: ExecClient,
  sessionId: string | undefined,
  beforeRecoveryTurns: number,
  beforeMessages: number,
  result: GoalTurnResult,
): boolean {
  const afterRecord = sessionId ? client.getSession(sessionId) : undefined;
  const newRecoveryToolActivity = (afterRecord?.recovery?.turns ?? [])
    .slice(beforeRecoveryTurns)
    .some(turn => turn.events.some(e => e.data.type === 'tool.call' || e.data.type === 'tool.result'));
  const newToolMessages = (afterRecord?.messages ?? []).slice(beforeMessages).some(message => message.role === 'tool');
  const hadEvidenceTools =
    (result.evidence?.modifiedFiles.length ?? 0) > 0 || (result.evidence?.openFailedChecks.length ?? 0) > 0;
  return newRecoveryToolActivity || newToolMessages || hadEvidenceTools;
}

function createGoalFallbackExecutor(ctx: GoalRunnerContext): GoalTurnExecutor {
  const {client, options, fallbackState, runSignal, redact} = ctx;
  const goalExecutor: GoalTurnExecutor = async (prompt, context, turnSignal) => {
    const runDefault = async () => {
      client.setGoalTurnExecutor(undefined);
      try {
        return await client.executeGoalTurn(prompt, context, turnSignal);
      } finally {
        client.setGoalTurnExecutor(goalExecutor);
      }
    };
    const sessionId = client.activeSession()?.id;
    const beforeRecord = sessionId ? client.getSession(sessionId) : undefined;
    const beforeRecoveryTurns = beforeRecord?.recovery?.turns.length ?? 0;
    const beforeMessages = beforeRecord?.messages.length ?? 0;
    const result = await runDefault();
    const retryable = result.errorCode === 'RATE_LIMIT' || result.errorCode === 'TRANSPORT';
    if (!retryable || fallbackState.used || turnSignal.aborted || runSignal.aborted) return result;
    if (hadGoalToolActivity(client, sessionId, beforeRecoveryTurns, beforeMessages, result)) return result;
    if (!switchToFallbackModel(client, options.fallbackModel, result.errorCode!, redact)) return result;
    fallbackState.used = true;
    return await runDefault();
  };
  return goalExecutor;
}

/** Chạy thực thi `--goal` không giao diện kèm tùy chọn chuyển đổi model fallback một lần. */
export async function runGoalExecution(ctx: GoalRunnerContext): Promise<number> {
  const {client, goal, options, runSignal, epipe, timings, getFirstModelFailure, redact, writeStdout, emit, failed} =
    ctx;
  const stopGoalEvents = client.observeGoal(event => emit({type: 'goal', event}));
  if (options.fallbackModel) client.setGoalTurnExecutor(createGoalFallbackExecutor(ctx));
  try {
    if (runSignal.aborted) throw new FutrynError('CANCELLED');
    timings?.mark('turnSubmittedMs');
    client.startGoal(goal);
    const final = await runWithMcpClient(client, () => client.waitForGoal(runSignal));
    if (epipe.broken) return 0;
    const firstModelFailure = getFirstModelFailure();
    if (!runSignal.aborted && firstModelFailure) {
      failed(firstModelFailure.error);
      return 1;
    }
    const summary = redact(final?.stopReason ?? final?.lastVerdict?.summary ?? 'Goal result unavailable.');
    if (options.outputLastMessage) writeLastMessage(options.outputLastMessage, summary);
    else if (!options.json) writeStdout(summary + '\n');
    if (runSignal.aborted) return 1;
    if (final?.status === 'completed') return 0;
    if (final?.status === 'blocked' || final?.status === 'budget_limited') return 4;
    return 1;
  } finally {
    if (options.fallbackModel) client.setGoalTurnExecutor(undefined);
    stopGoalEvents();
  }
}
