import {
  FutrynError,
  formatDurationMs,
  goalVerdictSchema,
  type GoalEvaluationInput,
  type GoalEvaluationResult,
  type GoalEvaluatorPort,
  type GoalHostEvidence,
  type GoalState,
  type GoalVerdict,
  type GoalView,
} from '@cosmew/contracts';
import {bounded, createBudgetVerdict, fingerprint, hostGate, openFailureKey} from './helpers';
import {EMPTY_EVIDENCE, TERMINAL_TURN_ERRORS, type ActiveRun, type GoalTurnResult, type StopStatus} from './types';

export function buildGoalEvaluationInput(state: GoalState, turn: number, outcome: GoalTurnResult): GoalEvaluationInput {
  const evidence = outcome.evidence ?? EMPTY_EVIDENCE;
  return {
    objective: state.objective,
    turn,
    maxTurns: state.maxTurns,
    lastAssistantText: outcome.text,
    evidence: !evidence.lastErrorCode && outcome.errorCode ? {...evidence, lastErrorCode: outcome.errorCode} : evidence,
  };
}

export interface GoalEvaluationDriver {
  now(): number;
  elapsed(run: ActiveRun, now: number): number;
  isActive(run: ActiveRun): boolean;
  save(run: ActiveRun, changes: Partial<GoalState>): void;
  stop(run: ActiveRun, status: StopStatus, stopReason?: string, changes?: Partial<GoalState>): GoalView;
}

export function isRetryableEvaluationError(error: unknown): boolean {
  if (error instanceof FutrynError) {
    return error.code !== 'CANCELLED' && !TERMINAL_TURN_ERRORS.has(error.code) && error.retryable;
  }
  return !(error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'));
}

export async function evaluateGoalTurn(
  driver: GoalEvaluationDriver,
  evaluator: GoalEvaluatorPort | undefined,
  run: ActiveRun,
  input: GoalEvaluationInput,
  timeoutSignal?: AbortSignal,
): Promise<GoalVerdict | undefined> {
  const mechanical = hostGate(input.evidence);
  if (mechanical) {
    return {...mechanical, source: 'host-oracle', evaluatedAt: new Date(driver.now()).toISOString()};
  }

  if (!evaluator) {
    driver.stop(run, 'blocked', 'No independent goal evaluator is configured.');
    return undefined;
  }

  const signal = timeoutSignal ? AbortSignal.any([run.controller.signal, timeoutSignal]) : run.controller.signal;
  const stopForDurationTimeout = () => {
    const now = driver.now();
    const elapsedMs = Math.max(driver.elapsed(run, now), run.state.maxDurationMs);
    const budget = `Reached maximum duration (${formatDurationMs(run.state.maxDurationMs)}).`;
    driver.stop(run, 'budget_limited', budget, {
      elapsedMs,
      lastVerdict: createBudgetVerdict(budget, now),
    });
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    let result: GoalEvaluationResult;
    try {
      result = await evaluator.evaluate(input, signal);
    } catch (error) {
      if (!driver.isActive(run)) return undefined;
      if (timeoutSignal?.aborted) {
        stopForDurationTimeout();
        return undefined;
      }
      if (signal.aborted || !isRetryableEvaluationError(error)) break;
      continue;
    }
    if (!driver.isActive(run)) return undefined;
    if (timeoutSignal?.aborted) {
      stopForDurationTimeout();
      return undefined;
    }
    const verdict = goalVerdictSchema.safeParse({
      decision: result?.decision,
      summary: typeof result?.summary === 'string' ? bounded(result.summary) : result?.summary,
      nextFocus: typeof result?.nextFocus === 'string' ? bounded(result.nextFocus) : result?.nextFocus,
      source: 'evaluator',
      evaluatedAt: new Date(driver.now()).toISOString(),
    });
    if (verdict.success) return verdict.data;
    break;
  }
  driver.stop(run, 'blocked', 'Goal evaluator could not verify completion.');
  return undefined;
}

export function updateGoalStagnation(
  driver: GoalEvaluationDriver,
  stagnationThreshold: number,
  run: ActiveRun,
  evidence: GoalHostEvidence,
): boolean {
  const lastFingerprint = fingerprint(evidence);
  const failureKey = openFailureKey(evidence);
  const sameState = lastFingerprint === run.state.lastFingerprint;
  const hasFailure = failureKey !== undefined;
  const revisitedFingerprint =
    run.seenFingerprints.has(lastFingerprint) && (evidence.modifiedFiles.length === 0 || !sameState || hasFailure);
  const sameFailures = hasFailure && failureKey === run.lastOpenFailureKey;
  const repeated = (evidence.modifiedFiles.length === 0 && sameState) || revisitedFingerprint || sameFailures;
  run.seenFingerprints.add(lastFingerprint);
  run.lastOpenFailureKey = failureKey;
  const stagnationCount = repeated ? run.state.stagnationCount + 1 : 0;
  if (stagnationCount >= stagnationThreshold) {
    driver.stop(run, 'blocked', 'Stopped after consecutive turns without progress (stagnation guard).', {
      lastFingerprint,
      stagnationCount,
      lastVerdict: {
        decision: 'blocked',
        source: 'stagnation',
        summary: 'No workspace progress across consecutive turns.',
        evaluatedAt: new Date(driver.now()).toISOString(),
      },
    });
    return true;
  }
  driver.save(run, {lastFingerprint, stagnationCount});
  return false;
}
