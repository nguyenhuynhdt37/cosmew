import {
  FutrynError,
  GOAL_LIMITS,
  goalStartSpecSchema,
  type GoalEvent,
  type GoalStartSpec,
  type GoalState,
  type GoalStorePort,
  type GoalView,
} from '@cosmew/contracts';
import {buildGoalEvaluationInput, evaluateGoalTurn, updateGoalStagnation, type GoalEvaluationDriver} from './evaluator';
import {
  bounded,
  budgetStopReason,
  buildDurationTimeoutStop,
  buildGoalEvent,
  buildTurnSignal,
  computeElapsed,
  computeTurnSpentCost,
  createBudgetVerdict,
  createInitialGoalState,
  createMemoryGoalStore,
  resolvePausedCost,
  toView,
  turnPrompt,
} from './helpers';
import {
  INTERRUPT_REASON,
  TERMINAL_TURN_ERRORS,
  type ActiveRun,
  type GoalRunnerOptions,
  type GoalTurnResult,
  type StopStatus,
} from './types';

export type {GoalRunnerOptions, GoalTurnResult};

export class GoalRunner {
  private readonly store: GoalStorePort;
  private readonly runs = new Map<string, ActiveRun>();
  private readonly listeners = new Set<(event: GoalEvent) => void>();
  private readonly now: () => number;
  private readonly stagnationThreshold: number;
  private readonly ownerPid: number;
  private readonly evalDriver: GoalEvaluationDriver;
  private closed = false;

  constructor(private readonly options: GoalRunnerOptions) {
    this.store = options.store ?? createMemoryGoalStore();
    this.now = options.now ?? Date.now;
    this.stagnationThreshold = options.stagnationThreshold ?? GOAL_LIMITS.defaultStagnationThreshold;
    this.ownerPid = options.ownerPid ?? process.pid;
    this.evalDriver = {
      now: () => this.now(),
      elapsed: (run, now) => computeElapsed(run, now),
      isActive: run => this.isActive(run),
      save: (run, changes) => this.save(run, changes),
      stop: (run, status, stopReason, changes) => this.stop(run, status, stopReason, changes),
    };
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
    const now = this.now();
    const state = createInitialGoalState(sessionId, parsed.data, now, this.ownerPid);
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
      elapsedMs: run ? computeElapsed(run, now) : state.elapsedMs,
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

  private save(run: ActiveRun, changes: Partial<GoalState>): void {
    const now = this.now();
    const state = {
      ...run.state,
      ...changes,
      elapsedMs: Math.max(changes.elapsedMs ?? 0, computeElapsed(run, now)),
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
    const event = buildGoalEvent(type, state, turn);
    for (const listener of [this.options.onEvent, ...this.listeners]) {
      try {
        listener?.(event);
      } catch {
        // Các observer không được làm gián đoạn quá trình chạy mục tiêu.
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
      // Đẩy lỗi lưu trữ lên caller đang chạy nhưng vẫn huỷ các tác vụ đang thực thi.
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
      const state = {...run.state, elapsedMs: computeElapsed(run, this.now())};
      run.state = state;
      const budget = budgetStopReason(state);
      if (budget) {
        this.stop(run, 'budget_limited', budget, {lastVerdict: createBudgetVerdict(budget, this.now())});
        return;
      }

      const turn = state.turnsCompleted + 1;
      this.emit('goal.turn.started', state, turn);
      if (!this.isActive(run)) return;
      const costBefore = this.options.getSessionCostUSD?.(state.sessionId);
      run.turnCostBefore = costBefore;
      const {timeoutSignal, turnSignal} = buildTurnSignal(run.controller, state);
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
          const pausedCost = resolvePausedCost(
            run.state,
            run.turnCostBefore,
            () => this.flushInFlightTurnCost(run),
            Boolean(this.options.getSessionCostUSD),
            outcome.costUSD,
          );
          if (pausedCost !== run.state.spentCostUSD) this.save(run, {spentCostUSD: pausedCost});
        }
        run.turnCostBefore = undefined;
        return;
      }

      const costAfter = this.options.getSessionCostUSD?.(state.sessionId);
      const spentCostUSD = computeTurnSpentCost(state, run.turnCostBefore, costAfter, outcome.costUSD);
      run.turnCostBefore = undefined;
      if (timeoutSignal?.aborted) {
        const timeoutStop = buildDurationTimeoutStop(run, this.now(), turn, threw, outcome, spentCostUSD);
        this.stop(run, 'budget_limited', timeoutStop.reason, timeoutStop.changes);
        return;
      }
      this.save(run, {turnsCompleted: turn, spentCostUSD});

      if (outcome.errorCode === 'CANCELLED') {
        this.stop(run, 'paused', 'Paused on cancellation.');
        return;
      }
      if (threw || (outcome.errorCode && TERMINAL_TURN_ERRORS.has(outcome.errorCode))) {
        this.stop(run, 'blocked', outcome.errorCode ? `Goal turn failed (${outcome.errorCode}).` : 'Goal turn failed.');
        return;
      }

      const input = buildGoalEvaluationInput(state, turn, outcome);
      const verdict = await evaluateGoalTurn(this.evalDriver, this.options.evaluator, run, input, timeoutSignal);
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
      if (updateGoalStagnation(this.evalDriver, this.stagnationThreshold, run, input.evidence)) return;
    }
  }
}
