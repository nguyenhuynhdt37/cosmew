import {createHash, randomUUID} from 'node:crypto';
import {
  FutrynError,
  GOAL_LIMITS,
  formatDurationMs,
  goalStartSpecSchema,
  goalVerdictSchema,
  type ErrorCode,
  type GoalEvaluationInput,
  type GoalEvaluationResult,
  type GoalEvaluatorPort,
  type GoalEvent,
  type GoalHostEvidence,
  type GoalStartSpec,
  type GoalState,
  type GoalStorePort,
  type GoalVerdict,
  type GoalView,
} from '@cosmew/contracts';

export interface GoalTurnResult {
  text: string;
  costUSD?: number;
  evidence?: GoalHostEvidence;
  errorCode?: ErrorCode;
}

export interface GoalRunnerOptions {
  store?: GoalStorePort;
  isBusy(sessionId: string): boolean;
  executeTurn(
    sessionId: string,
    prompt: string,
    context: {goal: GoalView; turn: number},
    signal: AbortSignal,
  ): Promise<GoalTurnResult>;
  evaluator?: GoalEvaluatorPort;
  getSessionCostUSD?(sessionId: string): number;
  onEvent?(event: GoalEvent): void;
  now?(): number;
  stagnationThreshold?: number;
  ownerPid?: number;
}

interface ActiveRun {
  state: GoalState;
  controller: AbortController;
  activeSince: number;
  elapsedBeforeRun: number;
  turnCostBefore?: number;
  seenFingerprints: Set<string>;
  lastOpenFailureKey?: string;
  interruptError?: {error: unknown};
}

type StopStatus = 'paused' | 'completed' | 'blocked' | 'budget_limited';

const TERMINAL_TURN_ERRORS = new Set<ErrorCode>([
  'POLICY',
  'AUTH',
  'FORBIDDEN',
  'PROVIDER_BILLING',
  'CONTEXT_LIMIT',
  'STALLED',
  'STORAGE',
  'UNSUPPORTED',
  'BUDGET',
]);
const EMPTY_EVIDENCE: GoalHostEvidence = {openFailedChecks: [], modifiedFiles: []};
const INTERRUPT_REASON = 'Paused on interrupt; run /goal resume to continue.';

function toView({lastFingerprint: _fingerprint, ownerPid: _ownerPid, ...view}: GoalState): GoalView {
  if (view.lastVerdict) view.lastVerdict = {...view.lastVerdict};
  return view;
}

function bounded(text: string): string {
  return text.slice(0, GOAL_LIMITS.maxSummaryChars);
}

function budgetStopReason(state: GoalState): string | undefined {
  if (state.turnsCompleted >= state.maxTurns) return `Reached maximum turns (${state.maxTurns}).`;
  if (state.elapsedMs >= state.maxDurationMs) {
    return `Reached maximum duration (${formatDurationMs(state.maxDurationMs)}).`;
  }
  if (state.maxEstimatedCostUSD !== undefined && state.spentCostUSD >= state.maxEstimatedCostUSD) {
    return `Reached maximum estimated cost ($${state.maxEstimatedCostUSD}).`;
  }
  return undefined;
}

function turnPrompt(state: GoalState, turn: number): string {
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

function hostGate(evidence: GoalHostEvidence): GoalEvaluationResult | undefined {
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
  const {verificationStatus} = evidence;
  if (verificationStatus === 'failed' || verificationStatus === 'unverified_modified_oracle') {
    return {
      decision: 'continue',
      summary: `Host verification has not passed (${verificationStatus}).`,
      nextFocus: 'Re-verify against unmodified checks.',
    };
  }
  return undefined;
}

function sortedFailedChecks(evidence: GoalHostEvidence): string[] {
  return evidence.openFailedChecks
    .map(({command, exitCode, summary}) => `${command}:${exitCode}:${summary ?? ''}`)
    .sort();
}

function fingerprint(evidence: GoalHostEvidence): string {
  const checks = sortedFailedChecks(evidence);
  const files = [...evidence.modifiedFiles].sort();
  return createHash('sha256')
    .update(JSON.stringify([files, checks, evidence.verificationStatus, evidence.lastErrorCode]))
    .digest('hex');
}

function openFailureKey(evidence: GoalHostEvidence): string | undefined {
  const hasFailure =
    evidence.openFailedChecks.length > 0 ||
    evidence.verificationStatus === 'failed' ||
    evidence.verificationStatus === 'unverified_modified_oracle' ||
    evidence.lastErrorCode !== undefined;
  if (!hasFailure) return undefined;
  return createHash('sha256')
    .update(JSON.stringify([sortedFailedChecks(evidence), evidence.verificationStatus, evidence.lastErrorCode]))
    .digest('hex');
}

function isRetryableEvaluationError(error: unknown): boolean {
  if (error instanceof FutrynError) {
    return error.code !== 'CANCELLED' && !TERMINAL_TURN_ERRORS.has(error.code) && error.retryable;
  }
  return !(error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'));
}

export class GoalRunner {
  private readonly store: GoalStorePort;
  private readonly runs = new Map<string, ActiveRun>();
  private readonly listeners = new Set<(event: GoalEvent) => void>();
  private readonly now: () => number;
  private readonly stagnationThreshold: number;
  private readonly ownerPid: number;
  private closed = false;

  constructor(private readonly options: GoalRunnerOptions) {
    if (options.store) {
      this.store = options.store;
    } else {
      const goals = new Map<string, GoalState>();
      this.store = {
        getGoal: sessionId => goals.get(sessionId) ?? null,
        saveGoal: state => void goals.set(state.sessionId, state),
        deleteGoal: sessionId => void goals.delete(sessionId),
      };
    }
    this.now = options.now ?? Date.now;
    this.stagnationThreshold = options.stagnationThreshold ?? GOAL_LIMITS.defaultStagnationThreshold;
    this.ownerPid = options.ownerPid ?? process.pid;
  }

  observe(listener: (event: GoalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(sessionId: string): GoalView | null {
    const state = this.findGoal(sessionId, this.runs.get(sessionId));
    return state ? toView(state) : null;
  }

  isRunning(sessionId: string): boolean {
    return this.runs.has(sessionId);
  }

  async start(sessionId: string, spec: GoalStartSpec, externalSignal?: AbortSignal): Promise<GoalView> {
    this.assertCanRun(sessionId);
    const parsed = goalStartSpecSchema.safeParse(spec);
    if (!parsed.success) throw new FutrynError('INVALID_INPUT');
    const {objective, maxTurns, maxDurationMs, maxEstimatedCostUSD} = parsed.data;
    const now = this.now();
    const at = new Date(now).toISOString();
    const state: GoalState = {
      id: randomUUID(),
      sessionId,
      objective,
      status: 'active',
      turnsCompleted: 0,
      maxTurns: maxTurns ?? GOAL_LIMITS.defaultMaxTurns,
      maxEstimatedCostUSD,
      maxDurationMs: maxDurationMs ?? GOAL_LIMITS.defaultMaxDurationMs,
      startedAt: at,
      updatedAt: at,
      elapsedMs: 0,
      spentCostUSD: 0,
      stagnationCount: 0,
      ownerPid: this.ownerPid,
    };
    return this.run(state, now, 'goal.started', externalSignal);
  }

  pause(sessionId: string, reason = 'Paused by user.'): GoalView | null {
    const run = this.runs.get(sessionId);
    const state = this.findGoal(sessionId, run);
    if (!state) return null;
    if (state.status !== 'active') return toView(state);
    if (run) return this.stop(run, 'paused', reason);

    const paused: GoalState = {
      ...state,
      status: 'paused',
      stopReason: bounded(reason),
      updatedAt: new Date(this.now()).toISOString(),
      ownerPid: undefined,
    };
    this.store.saveGoal(paused);
    this.emit('goal.paused', paused);
    return toView(paused);
  }

  async resume(sessionId: string, externalSignal?: AbortSignal): Promise<GoalView> {
    this.assertCanRun(sessionId);
    const state = this.store.getGoal(sessionId);
    if (state?.status !== 'paused') throw new FutrynError('INVALID_INPUT');
    const now = this.now();
    return this.run(
      {
        ...state,
        status: 'active',
        ownerPid: this.ownerPid,
        stagnationCount: 0,
        stopReason: undefined,
        updatedAt: new Date(now).toISOString(),
      },
      now,
      'goal.resumed',
      externalSignal,
    );
  }

  clear(sessionId: string): boolean {
    const run = this.runs.get(sessionId);
    const state = this.findGoal(sessionId, run);
    if (!state) return false;
    const now = this.now();
    const cancelled: GoalState = {
      ...state,
      status: 'cancelled',
      stopReason: 'Cleared by user.',
      elapsedMs: run ? this.elapsed(run, now) : state.elapsedMs,
      updatedAt: new Date(now).toISOString(),
      ownerPid: undefined,
    };
    this.store.deleteGoal(sessionId);
    if (run) {
      run.state = cancelled;
      run.controller.abort();
    }
    this.emit('goal.stopped', cancelled);
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const run of this.runs.values()) {
      if (run.state.status === 'active') {
        this.interrupt(run, 'Paused on shutdown; run /goal resume to continue.');
      }
    }
  }

  private assertCanRun(sessionId: string): void {
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new FutrynError('INVALID_INPUT');
    if (this.closed || this.isRunning(sessionId) || this.options.isBusy(sessionId)) throw new FutrynError('POLICY');
  }

  private findGoal(sessionId: string, run: ActiveRun | undefined): GoalState | null {
    if (!run) return this.store.getGoal(sessionId);
    return run.state.status === 'cancelled' ? null : run.state;
  }

  private elapsed(run: ActiveRun, now: number): number {
    return run.state.status === 'active'
      ? Math.max(run.state.elapsedMs, run.elapsedBeforeRun + Math.max(0, now - run.activeSince))
      : run.state.elapsedMs;
  }

  private save(run: ActiveRun, changes: Partial<GoalState>): void {
    const now = this.now();
    const state = {
      ...run.state,
      ...changes,
      elapsedMs: Math.max(changes.elapsedMs ?? 0, this.elapsed(run, now)),
      updatedAt: new Date(now).toISOString(),
    };
    this.store.saveGoal(state);
    run.state = state;
  }

  private flushInFlightTurnCost(run: ActiveRun): number {
    const before = run.turnCostBefore;
    if (before === undefined || !this.options.getSessionCostUSD) return run.state.spentCostUSD;
    const after = this.options.getSessionCostUSD(run.state.sessionId);
    if (!Number.isFinite(after)) return run.state.spentCostUSD;
    run.turnCostBefore = after;
    const delta = after - before;
    return delta > 0 && Number.isFinite(delta)
      ? Math.min(Number.MAX_VALUE, run.state.spentCostUSD + delta)
      : run.state.spentCostUSD;
  }

  private emit(type: GoalEvent['type'], state: GoalState, turn?: number): void {
    const event: GoalEvent = {
      type,
      goal: toView(state),
      ...(turn !== undefined ? {turn} : {}),
      ...(state.stopReason !== undefined ? {message: state.stopReason} : {}),
    };
    for (const listener of [this.options.onEvent, ...this.listeners]) {
      try {
        listener?.(event);
      } catch {
        // Observers cannot interrupt goal execution.
      }
    }
  }

  private stop(run: ActiveRun, status: StopStatus, stopReason?: string, changes?: Partial<GoalState>): GoalView {
    const spentCostUSD =
      status === 'paused' && run.turnCostBefore !== undefined ? this.flushInFlightTurnCost(run) : undefined;
    this.save(run, {
      ...(spentCostUSD !== undefined ? {spentCostUSD} : {}),
      ...changes,
      status,
      stopReason: stopReason === undefined ? undefined : bounded(stopReason),
      ownerPid: undefined,
    });
    const stopped = run.state;
    if (status === 'paused') run.controller.abort();
    if (run.state === stopped) {
      this.emit(
        status === 'paused' ? 'goal.paused' : status === 'completed' ? 'goal.completed' : 'goal.stopped',
        stopped,
      );
    }
    return toView(stopped);
  }

  private interrupt(run: ActiveRun, reason: string): void {
    try {
      this.stop(run, 'paused', reason);
    } catch (error) {
      // Surface storage failures to the running caller while still cancelling in-flight work.
      run.interruptError = {error};
      run.controller.abort();
    }
  }

  private isActive(run: ActiveRun): boolean {
    if (run.interruptError) throw run.interruptError.error;
    return run.state.status === 'active';
  }

  private async run(
    state: GoalState,
    activeSince: number,
    startEvent: 'goal.started' | 'goal.resumed',
    externalSignal?: AbortSignal,
  ): Promise<GoalView> {
    const run: ActiveRun = {
      state,
      controller: new AbortController(),
      activeSince,
      elapsedBeforeRun: state.elapsedMs,
      seenFingerprints: new Set(state.lastFingerprint ? [state.lastFingerprint] : []),
    };
    const onAbort = () => {
      if (run.state.status === 'active') this.interrupt(run, INTERRUPT_REASON);
    };
    this.store.saveGoal(state);
    this.runs.set(state.sessionId, run);
    externalSignal?.addEventListener('abort', onAbort, {once: true});
    try {
      this.emit(startEvent, state);
      if (externalSignal?.aborted && !run.controller.signal.aborted) onAbort();
      await this.runTurns(run);
      return toView(run.state);
    } finally {
      externalSignal?.removeEventListener('abort', onAbort);
      this.runs.delete(state.sessionId);
    }
  }

  private async runTurns(run: ActiveRun): Promise<void> {
    while (this.isActive(run)) {
      const state = {...run.state, elapsedMs: this.elapsed(run, this.now())};
      run.state = state;
      const budget = budgetStopReason(state);
      if (budget) {
        this.stop(run, 'budget_limited', budget, {
          lastVerdict: {
            decision: 'blocked',
            summary: budget,
            source: 'budget',
            evaluatedAt: new Date(this.now()).toISOString(),
          },
        });
        return;
      }

      const turn = state.turnsCompleted + 1;
      this.emit('goal.turn.started', state, turn);
      if (!this.isActive(run)) return;
      const costBefore = this.options.getSessionCostUSD?.(state.sessionId);
      run.turnCostBefore = costBefore;
      const timeoutSignal = Number.isFinite(state.maxDurationMs)
        ? AbortSignal.timeout(Math.max(1, Math.min(0x7fff_ffff, state.maxDurationMs - state.elapsedMs)))
        : undefined;
      const turnSignal = timeoutSignal
        ? AbortSignal.any([run.controller.signal, timeoutSignal])
        : run.controller.signal;
      let outcome: GoalTurnResult;
      let threw = false;
      try {
        outcome = await this.options.executeTurn(
          state.sessionId,
          turnPrompt(state, turn),
          {goal: toView(state), turn},
          turnSignal,
        );
      } catch (error) {
        threw = true;
        outcome = {text: '', errorCode: error instanceof FutrynError ? error.code : undefined};
      }
      if (!this.isActive(run)) {
        if (run.state.status === 'paused') {
          let pausedCost = run.state.spentCostUSD;
          if (run.turnCostBefore !== undefined && this.options.getSessionCostUSD) {
            pausedCost = this.flushInFlightTurnCost(run);
          } else if (typeof outcome.costUSD === 'number' && Number.isFinite(outcome.costUSD) && outcome.costUSD > 0) {
            pausedCost = Math.min(Number.MAX_VALUE, run.state.spentCostUSD + outcome.costUSD);
          }
          if (pausedCost !== run.state.spentCostUSD) {
            this.save(run, {spentCostUSD: pausedCost});
          }
        }
        run.turnCostBefore = undefined;
        return;
      }

      const costAfter = this.options.getSessionCostUSD?.(state.sessionId);
      const cost =
        run.turnCostBefore !== undefined && costAfter !== undefined
          ? costAfter - run.turnCostBefore
          : (outcome.costUSD ?? 0);
      run.turnCostBefore = undefined;
      const spentCostUSD =
        cost > 0 && Number.isFinite(cost) ? Math.min(Number.MAX_VALUE, state.spentCostUSD + cost) : state.spentCostUSD;
      if (timeoutSignal?.aborted) {
        const turnFinished = !threw && outcome.errorCode !== 'CANCELLED';
        const elapsedMs = Math.max(this.elapsed(run, this.now()), state.maxDurationMs);
        const turnsCompleted = turnFinished ? turn : state.turnsCompleted;
        const budget =
          budgetStopReason({...run.state, turnsCompleted, elapsedMs, spentCostUSD}) ??
          `Reached maximum duration (${formatDurationMs(state.maxDurationMs)}).`;
        this.stop(run, 'budget_limited', budget, {
          turnsCompleted,
          elapsedMs,
          spentCostUSD,
          lastVerdict: {
            decision: 'blocked',
            summary: budget,
            source: 'budget',
            evaluatedAt: new Date(this.now()).toISOString(),
          },
        });
        return;
      }
      this.save(run, {
        turnsCompleted: turn,
        spentCostUSD,
      });

      if (outcome.errorCode === 'CANCELLED') {
        this.stop(run, 'paused', 'Paused on cancellation.');
        return;
      }
      if (threw || (outcome.errorCode && TERMINAL_TURN_ERRORS.has(outcome.errorCode))) {
        this.stop(run, 'blocked', outcome.errorCode ? `Goal turn failed (${outcome.errorCode}).` : 'Goal turn failed.');
        return;
      }

      const evidence = outcome.evidence ?? EMPTY_EVIDENCE;
      const input: GoalEvaluationInput = {
        objective: state.objective,
        turn,
        maxTurns: state.maxTurns,
        lastAssistantText: outcome.text,
        evidence:
          !evidence.lastErrorCode && outcome.errorCode ? {...evidence, lastErrorCode: outcome.errorCode} : evidence,
      };
      const verdict = await this.evaluate(run, input, timeoutSignal);
      if (!this.isActive(run) || !verdict) return;
      this.save(run, {lastVerdict: verdict});
      this.emit('goal.evaluated', run.state, turn);
      if (!this.isActive(run)) return;

      if (verdict.decision === 'done') {
        this.stop(run, 'completed');
        return;
      }
      if (verdict.decision === 'blocked') {
        this.stop(run, 'blocked', verdict.summary);
        return;
      }
      if (this.updateStagnation(run, input.evidence)) return;
    }
  }

  private async evaluate(
    run: ActiveRun,
    input: GoalEvaluationInput,
    timeoutSignal?: AbortSignal,
  ): Promise<GoalVerdict | undefined> {
    const mechanical = hostGate(input.evidence);
    if (mechanical) {
      return {...mechanical, source: 'host-oracle', evaluatedAt: new Date(this.now()).toISOString()};
    }

    const evaluator = this.options.evaluator;
    if (!evaluator) {
      this.stop(run, 'blocked', 'No independent goal evaluator is configured.');
      return undefined;
    }

    const signal = timeoutSignal ? AbortSignal.any([run.controller.signal, timeoutSignal]) : run.controller.signal;
    const stopForDurationTimeout = () => {
      const elapsedMs = Math.max(this.elapsed(run, this.now()), run.state.maxDurationMs);
      const budget = `Reached maximum duration (${formatDurationMs(run.state.maxDurationMs)}).`;
      this.stop(run, 'budget_limited', budget, {
        elapsedMs,
        lastVerdict: {
          decision: 'blocked',
          summary: budget,
          source: 'budget',
          evaluatedAt: new Date(this.now()).toISOString(),
        },
      });
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      let result: GoalEvaluationResult;
      try {
        result = await evaluator.evaluate(input, signal);
      } catch (error) {
        if (!this.isActive(run)) return undefined;
        if (timeoutSignal?.aborted) {
          stopForDurationTimeout();
          return undefined;
        }
        if (signal.aborted || !isRetryableEvaluationError(error)) break;
        continue;
      }
      if (!this.isActive(run)) return undefined;
      if (timeoutSignal?.aborted) {
        stopForDurationTimeout();
        return undefined;
      }
      const verdict = goalVerdictSchema.safeParse({
        decision: result?.decision,
        summary: typeof result?.summary === 'string' ? bounded(result.summary) : result?.summary,
        nextFocus: typeof result?.nextFocus === 'string' ? bounded(result.nextFocus) : result?.nextFocus,
        source: 'evaluator',
        evaluatedAt: new Date(this.now()).toISOString(),
      });
      if (verdict.success) return verdict.data;
      break;
    }
    this.stop(run, 'blocked', 'Goal evaluator could not verify completion.');
    return undefined;
  }

  private updateStagnation(run: ActiveRun, evidence: GoalHostEvidence): boolean {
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
    if (stagnationCount >= this.stagnationThreshold) {
      this.stop(run, 'blocked', 'Stopped after consecutive turns without progress (stagnation guard).', {
        lastFingerprint,
        stagnationCount,
        lastVerdict: {
          decision: 'blocked',
          source: 'stagnation',
          summary: 'No workspace progress across consecutive turns.',
          evaluatedAt: new Date(this.now()).toISOString(),
        },
      });
      return true;
    }
    this.save(run, {lastFingerprint, stagnationCount});
    return false;
  }
}
