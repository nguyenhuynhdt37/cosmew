import {createHash, randomUUID} from 'node:crypto';
import {
  GOAL_LIMITS,
  formatDurationMs,
  type GoalEvaluationResult,
  type GoalEvent,
  type GoalHostEvidence,
  type GoalStartSpec,
  type GoalState,
  type GoalStorePort,
  type GoalVerdict,
  type GoalView,
} from '@cosmew/contracts';
import type {ActiveRun, GoalTurnResult} from './types';

export function toView({lastFingerprint: _fingerprint, ownerPid: _ownerPid, ...view}: GoalState): GoalView {
  if (view.lastVerdict) view.lastVerdict = {...view.lastVerdict};
  return view;
}

export function bounded(text: string): string {
  return text.slice(0, GOAL_LIMITS.maxSummaryChars);
}

export function budgetStopReason(state: GoalState): string | undefined {
  if (state.turnsCompleted >= state.maxTurns) return `Reached maximum turns (${state.maxTurns}).`;
  if (state.elapsedMs >= state.maxDurationMs) {
    return `Reached maximum duration (${formatDurationMs(state.maxDurationMs)}).`;
  }
  if (state.maxEstimatedCostUSD !== undefined && state.spentCostUSD >= state.maxEstimatedCostUSD) {
    return `Reached maximum estimated cost ($${state.maxEstimatedCostUSD}).`;
  }
  return undefined;
}

export function turnPrompt(state: GoalState, turn: number): string {
  const budget = `turn ${turn}/${state.maxTurns}`;
  if (turn === 1) {
    return `Work autonomously on this goal (${budget}). Verify your work with real checks.\n\nObjective:\n${state.objective}`;
  }
  const previous = state.lastVerdict;
  return [
    `Continue working on this goal (${budget}). Verify your work with real checks.`,
    `Objective:\n${state.objective}`,
    previous?.summary && `Previous evaluation: ${bounded(previous.summary)}`,
    previous?.nextFocus && `Next focus: ${bounded(previous.nextFocus)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function hostGate(evidence: GoalHostEvidence): GoalEvaluationResult | undefined {
  if (evidence.openFailedChecks.length > 0) {
    let summary = 'Open failing checks remain: ';
    for (const [index, check] of evidence.openFailedChecks.entries()) {
      summary += `${index ? ', ' : ''}${bounded(check.command)}:${check.exitCode}`;
      if (summary.length >= GOAL_LIMITS.maxSummaryChars) break;
    }
    return {
      decision: 'continue',
      summary: bounded(summary),
      nextFocus: 'Resolve failing checks before finishing.',
    };
  }
  return undefined;
}

export function sortedFailedChecks(evidence: GoalHostEvidence): string[] {
  return evidence.openFailedChecks
    .map(({command, exitCode, summary}) => `${command}:${exitCode}:${summary ?? ''}`)
    .sort();
}

export function fingerprint(evidence: GoalHostEvidence): string {
  const checks = sortedFailedChecks(evidence);
  const files = [...evidence.modifiedFiles].sort();
  return createHash('sha256')
    .update(JSON.stringify([files, checks, evidence.lastErrorCode]))
    .digest('hex');
}

export function openFailureKey(evidence: GoalHostEvidence): string | undefined {
  const hasFailure = evidence.openFailedChecks.length > 0 || evidence.lastErrorCode !== undefined;
  if (!hasFailure) return undefined;
  return createHash('sha256')
    .update(JSON.stringify([sortedFailedChecks(evidence), evidence.lastErrorCode]))
    .digest('hex');
}

export function computeElapsed(run: ActiveRun, now: number): number {
  return run.state.status === 'active'
    ? Math.max(run.state.elapsedMs, run.elapsedBeforeRun + Math.max(0, now - run.activeSince))
    : run.state.elapsedMs;
}

export function createMemoryGoalStore(): GoalStorePort {
  const goals = new Map<string, GoalState>();
  return {
    getGoal: sessionId => goals.get(sessionId) ?? null,
    saveGoal: state => void goals.set(state.sessionId, state),
    deleteGoal: sessionId => void goals.delete(sessionId),
  };
}

export function createInitialGoalState(
  sessionId: string,
  spec: GoalStartSpec,
  now: number,
  ownerPid: number,
): GoalState {
  const at = new Date(now).toISOString();
  return {
    id: randomUUID(),
    sessionId,
    objective: spec.objective,
    status: 'active',
    turnsCompleted: 0,
    maxTurns: spec.maxTurns ?? GOAL_LIMITS.defaultMaxTurns,
    maxEstimatedCostUSD: spec.maxEstimatedCostUSD,
    maxDurationMs: spec.maxDurationMs ?? GOAL_LIMITS.defaultMaxDurationMs,
    startedAt: at,
    updatedAt: at,
    elapsedMs: 0,
    spentCostUSD: 0,
    stagnationCount: 0,
    ownerPid,
  };
}

export function createBudgetVerdict(summary: string, now: number): GoalVerdict {
  return {
    decision: 'blocked',
    summary,
    source: 'budget',
    evaluatedAt: new Date(now).toISOString(),
  };
}

export function buildGoalEvent(type: GoalEvent['type'], state: GoalState, turn?: number): GoalEvent {
  return {
    type,
    goal: toView(state),
    ...(turn !== undefined ? {turn} : {}),
    ...(state.stopReason !== undefined ? {message: state.stopReason} : {}),
  };
}

export function computeTurnSpentCost(
  state: GoalState,
  turnCostBefore: number | undefined,
  costAfter: number | undefined,
  outcomeCostUSD: number | undefined,
): number {
  const cost =
    turnCostBefore !== undefined && costAfter !== undefined ? costAfter - turnCostBefore : (outcomeCostUSD ?? 0);
  return cost > 0 && Number.isFinite(cost) ? Math.min(Number.MAX_VALUE, state.spentCostUSD + cost) : state.spentCostUSD;
}

export function buildTurnSignal(
  controller: AbortController,
  state: GoalState,
): {
  timeoutSignal?: AbortSignal;
  turnSignal: AbortSignal;
} {
  const timeoutSignal = Number.isFinite(state.maxDurationMs)
    ? AbortSignal.timeout(Math.max(1, Math.min(0x7fff_ffff, state.maxDurationMs - state.elapsedMs)))
    : undefined;
  return {
    timeoutSignal,
    turnSignal: timeoutSignal ? AbortSignal.any([controller.signal, timeoutSignal]) : controller.signal,
  };
}

export function resolvePausedCost(
  state: GoalState,
  turnCostBefore: number | undefined,
  flushInFlightCost: () => number,
  hasSessionCost: boolean,
  outcomeCostUSD: number | undefined,
): number {
  if (turnCostBefore !== undefined && hasSessionCost) return flushInFlightCost();
  if (typeof outcomeCostUSD === 'number' && Number.isFinite(outcomeCostUSD) && outcomeCostUSD > 0) {
    return Math.min(Number.MAX_VALUE, state.spentCostUSD + outcomeCostUSD);
  }
  return state.spentCostUSD;
}

export function buildDurationTimeoutStop(
  run: ActiveRun,
  now: number,
  turn: number,
  threw: boolean,
  outcome: GoalTurnResult,
  spentCostUSD: number,
): {reason: string; changes: Partial<GoalState>} {
  const {state} = run;
  const turnFinished = !threw && outcome.errorCode !== 'CANCELLED';
  const elapsedMs = Math.max(computeElapsed(run, now), state.maxDurationMs);
  const turnsCompleted = turnFinished ? turn : state.turnsCompleted;
  const reason =
    budgetStopReason({...state, turnsCompleted, elapsedMs, spentCostUSD}) ??
    `Reached maximum duration (${formatDurationMs(state.maxDurationMs)}).`;
  return {
    reason,
    changes: {
      turnsCompleted,
      elapsedMs,
      spentCostUSD,
      lastVerdict: createBudgetVerdict(reason, now),
    },
  };
}
