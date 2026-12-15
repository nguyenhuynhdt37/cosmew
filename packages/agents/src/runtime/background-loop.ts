import {FutrynError, combineUsage, type SubagentChildLimits, type SubagentEvent, type Usage} from '@cosmew/contracts';
import {computeChildReservation, deductChildLimits, parentCapsExceeded} from '../budgets/limits';
import {cloneTranscriptSteps, truncateBalanced} from '../transcript/format';
import {notifyParent} from './notifications';
import {reservedForChildren} from './reservations';
import {settleChildRun} from './settlement';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask, ChildRunContext, SlotReservation} from './task-types';
import {consumeTurn} from './turn-consumer';
import {finishWorktree} from './worktree-lifecycle';

/**
 * Run a background child: turns repeat while follow-ups wait in the inbox; the task stays registered (idle,
 * `completed`) until closed so it can receive `agent_message`. The slot is held only while a turn runs.
 */
export function startBackgroundLoop(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask,
  firstContext: ChildRunContext,
  firstSlot: SlotReservation,
): void {
  let slot: SlotReservation | undefined = firstSlot;
  task.done = (async () => {
    let context = firstContext;
    const emit = (event: SubagentEvent) => {
      try {
        state.deps.onBackgroundEvent?.(event);
      } catch {
        /* observers cannot break the background child */
      }
    };
    let worktreeDone = false;
    let cachedWorktreeNote = '';
    const closeWorktreeOnce = async () => {
      if (worktreeDone || task.isolation !== 'worktree') return cachedWorktreeNote;
      worktreeDone = true;
      cachedWorktreeNote = await finishWorktree(state, task.agentId);
      return cachedWorktreeNote;
    };
    let turnSettled = false;
    try {
      for (;;) {
        turnSettled = false;
        const turnStarted = Date.now();
        const priorUsage = task.usage;
        task.turnUsage = null;
        const priorTurnCount = state.deps.store.get?.(task.agentId)?.turns?.length ?? 0;
        let status: 'completed' | 'failed' | 'cancelled' = 'completed';
        let errorCode: string | undefined;
        let latestUsage: Usage | null = null;
        let summary = '';
        try {
          const text = await consumeTurn(state, task, context, task.abortController.signal, emit, usage => {
            latestUsage = usage;
          });
          if (task.abortController.signal.aborted) throw new FutrynError('CANCELLED');
          summary = state.deps.redact(text.trim());
        } catch (error) {
          const cancelled =
            task.abortController.signal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED');
          status = cancelled ? 'cancelled' : 'failed';
          errorCode = cancelled ? 'CANCELLED' : error instanceof FutrynError ? error.code : 'EXECUTION_FAILED';
          summary = cancelled
            ? ''
            : state.deps.redact(
                error instanceof FutrynError ? error.message : 'The subagent encountered an unexpected error.',
              );
        }
        const currentTurns = state.deps.store.get?.(task.agentId)?.turns;
        const storedUsage =
          currentTurns && currentTurns.length > priorTurnCount ? currentTurns.at(-1)?.usage : undefined;
        const finalUsage = storedUsage ?? latestUsage;
        const turnElapsedMs = Math.max(0, Date.now() - turnStarted);

        const wantsContinue = status === 'completed' && task.inbox.length > 0 && !state.scheduler.closed;
        let nextLimits = context.limits;
        let nextReservation: SubagentChildLimits | undefined;
        let continues = false;
        if (wantsContinue) {
          const deducted = deductChildLimits(context.limits, finalUsage, turnElapsedMs);
          const parentLimits = state.deps.getParentState().limits;
          const effectiveParentLimits =
            parentLimits && finalUsage
              ? {...parentLimits, usage: combineUsage(parentLimits.usage, finalUsage)}
              : parentLimits;
          if (!deducted.ok) {
            status = 'failed';
            errorCode = 'BUDGET';
            summary = [summary, state.deps.redact(deducted.message)].filter(Boolean).join('\n\n');
            task.inbox.splice(0);
          } else if (parentCapsExceeded(effectiveParentLimits)) {
            status = 'failed';
            errorCode = 'BUDGET';
            summary = [summary, 'Subagent follow-up stopped: the parent turn budget is exhausted.']
              .filter(Boolean)
              .join('\n\n');
            task.inbox.splice(0);
          } else {
            continues = true;
            nextLimits = deducted.limits;
            const remainingSlots = Math.max(1, state.scheduler.maxThreads() - state.scheduler.activeCount() + 1);
            nextReservation = computeChildReservation(
              effectiveParentLimits,
              reservedForChildren(state, task.parentConversationId, undefined, task.agentId),
              nextLimits,
              state.config(),
              remainingSlots,
            );
          }
        }

        const nextPrompt = continues ? task.inbox.splice(0).join('\n\n') : '';
        if (!continues) {
          // Commit to exiting before awaiting worktree close / settlement so concurrent agent_message calls
          // wait for task.done and resume cleanly instead of pushing into an inbox that will never be drained.
          task.settling = true;
          task.inbox.splice(0);
        }
        await settleChildRun(state, {
          agentId: task.agentId,
          task,
          callId: task.callId,
          agentType: task.agentType,
          description: task.description,
          status,
          errorCode,
          durationMs: turnElapsedMs,
          latestUsage,
          priorUsage,
          priorTurnCount,
          continues,
          nextLimits,
          nextReservation,
          closeWorktree: closeWorktreeOnce,
          rawSummary: summary,
          includeSummaryInEvent: true,
          background: true,
          emit,
        });
        turnSettled = true;
        if (!continues) break;

        context = {
          ...context,
          prompt: nextPrompt,
          initialMessages: [],
          resume: true,
          forkContext: false,
          forkedPromptPrefix: undefined,
          limits: nextLimits,
        };
      }
    } catch (unexpectedError) {
      // Guard against unhandled rejections from store/parent/settlement helpers during background execution.
      try {
        task.reservation = undefined;
        task.turnUsage = null;
        task.currentTool = undefined;
        const cancelled =
          task.abortController.signal.aborted ||
          (unexpectedError instanceof FutrynError && unexpectedError.code === 'CANCELLED');
        const fallbackStatus: 'failed' | 'cancelled' = cancelled ? 'cancelled' : 'failed';
        if (task.status === 'running') {
          task.status = fallbackStatus;
          task.finishedAt ??= Date.now();
          task.errorCode ??= cancelled
            ? 'CANCELLED'
            : unexpectedError instanceof FutrynError
              ? unexpectedError.code
              : 'EXECUTION_FAILED';
          if (!cancelled && !task.finalSummary) {
            task.finalSummary = state.deps.redact(
              unexpectedError instanceof FutrynError
                ? unexpectedError.message
                : 'The subagent encountered an unexpected error.',
            );
          }
        }
        const wtNote = !worktreeDone && task.isolation === 'worktree' ? await closeWorktreeOnce() : cachedWorktreeNote;
        if (wtNote && !(task.finalSummary ?? '').includes(wtNote)) {
          task.finalSummary = [wtNote, task.finalSummary].filter(Boolean).join('\n\n');
        }
        const closed = task.cancelReason === 'close' || task.cancelReason === 'shutdown';
        try {
          state.deps.store.updateSubagentSession?.(task.agentId, {
            status: closed && task.cancelReason === 'close' ? 'closed' : task.status,
            finishedAt: new Date(task.finishedAt ?? Date.now()).toISOString(),
            ...(task.errorCode ? {errorCode: task.errorCode} : {}),
          });
        } catch {
          /* best-effort persistence during failure cleanup */
        }
        if (!turnSettled) {
          const finalStatus = task.status === 'cancelled' ? 'cancelled' : 'failed';
          emit({
            type: 'subagent.finished',
            callId: task.callId,
            agentId: task.agentId,
            agentType: task.agentType,
            description: task.description,
            status: finalStatus,
            toolCount: task.toolCount,
            usage: task.usage ?? null,
            durationMs: Math.max(0, Date.now() - task.startedAt),
            ...(task.errorCode ? {errorCode: task.errorCode} : {}),
            ...(task.finalSummary ? {summary: truncateBalanced(task.finalSummary, 4000)} : {}),
            steps: cloneTranscriptSteps(task.steps),
            background: true,
          });
          if (!closed && task.cancelReason !== 'parent') {
            notifyParent(state, task, finalStatus, task.finalSummary ?? '', task.errorCode);
          }
        }
      } catch {
        /* secondary cleanup failures must never reject task.done */
      }
    } finally {
      task.reservation = undefined;
      task.turnUsage = null;
      task.currentTool = undefined;
      task.settling = false;
      if (task.status === 'running') {
        task.status = 'failed';
        task.finishedAt ??= Date.now();
        task.errorCode ??= 'EXECUTION_FAILED';
      }
      if (!worktreeDone && task.isolation === 'worktree') {
        try {
          await closeWorktreeOnce();
        } catch {
          /* best-effort worktree cleanup */
        }
      }
      slot?.release();
      slot = undefined;
      if (state.scheduler.closed) state.scheduler.removeTask(task.agentId);
      state.notifyListeners(task);
    }
  })();
}
