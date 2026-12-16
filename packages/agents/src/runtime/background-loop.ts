import {FutrynError, combineUsage, type SubagentChildLimits, type SubagentEvent, type Usage} from '@cosmew/contracts';
import {computeChildReservation, deductChildLimits, parentCapsExceeded} from '../budgets/limits';
import {cloneTranscriptSteps, truncateBalanced} from '../transcript/format';
import {classifyChildError} from './child-errors';
import {notifyParent} from './notifications';
import {reservedForChildren} from './reservations';
import {settleChildRun} from './settlement';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask, ChildRunContext, SlotReservation} from './task-types';
import {consumeTurn} from './turn-consumer';
import {finishWorktree} from './worktree-lifecycle';

interface SingleTurnOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  errorCode?: string;
  latestUsage: Usage | null;
  finalUsage: Usage | null;
  turnElapsedMs: number;
  summary: string;
}

interface ContinuationEvaluation {
  continues: boolean;
  status: 'completed' | 'failed' | 'cancelled';
  errorCode?: string;
  summary: string;
  nextLimits: SubagentChildLimits;
  nextReservation?: SubagentChildLimits;
}

async function runSingleBackgroundTurn(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask,
  context: ChildRunContext,
  priorTurnCount: number,
  emit: (event: SubagentEvent) => void,
): Promise<SingleTurnOutcome> {
  const turnStarted = Date.now();
  let status: 'completed' | 'failed' | 'cancelled' = 'completed';
  let errorCode: string | undefined;
  let latestUsage: Usage | null = null;
  let summary = '';

  try {
    const text = await consumeTurn({
      state,
      task,
      runContext: context,
      childSignal: task.abortController.signal,
      emit,
      onUsage: usage => {
        latestUsage = usage;
      },
    });
    if (task.abortController.signal.aborted) throw new FutrynError('CANCELLED');
    summary = state.deps.redact(text.trim());
  } catch (error) {
    const classified = classifyChildError(error, task.abortController.signal.aborted);
    status = classified.status;
    errorCode = classified.errorCode;
    summary = classified.cancelled ? '' : state.deps.redact(classified.safeMessage);
  }

  const currentTurns = state.deps.store.get?.(task.agentId)?.turns;
  const storedUsage = currentTurns && currentTurns.length > priorTurnCount ? currentTurns.at(-1)?.usage : undefined;
  return {
    status,
    errorCode,
    latestUsage,
    finalUsage: storedUsage ?? latestUsage,
    turnElapsedMs: Math.max(0, Date.now() - turnStarted),
    summary,
  };
}

function evaluateContinuationBudget(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask,
  context: ChildRunContext,
  turn: SingleTurnOutcome,
): ContinuationEvaluation {
  const wantsContinue = turn.status === 'completed' && task.inbox.length > 0 && !state.scheduler.closed;
  if (!wantsContinue) {
    return {
      continues: false,
      status: turn.status,
      errorCode: turn.errorCode,
      summary: turn.summary,
      nextLimits: context.limits,
    };
  }

  const deducted = deductChildLimits(context.limits, turn.finalUsage, turn.turnElapsedMs);
  const parentLimits = state.deps.getParentState().limits;
  const effectiveParentLimits =
    parentLimits && turn.finalUsage
      ? {...parentLimits, usage: combineUsage(parentLimits.usage, turn.finalUsage)}
      : parentLimits;

  if (!deducted.ok) {
    task.inbox.splice(0);
    return {
      continues: false,
      status: 'failed',
      errorCode: 'BUDGET',
      summary: [turn.summary, state.deps.redact(deducted.message)].filter(Boolean).join('\n\n'),
      nextLimits: context.limits,
    };
  }
  if (parentCapsExceeded(effectiveParentLimits)) {
    task.inbox.splice(0);
    return {
      continues: false,
      status: 'failed',
      errorCode: 'BUDGET',
      summary: [turn.summary, 'Subagent follow-up stopped: the parent turn budget is exhausted.']
        .filter(Boolean)
        .join('\n\n'),
      nextLimits: context.limits,
    };
  }

  const remainingSlots = Math.max(1, state.scheduler.maxThreads() - state.scheduler.activeCount() + 1);
  const nextReservation = computeChildReservation(
    effectiveParentLimits,
    reservedForChildren(state, task.parentConversationId, undefined, task.agentId),
    deducted.limits,
    state.config(),
    remainingSlots,
  );
  return {
    continues: true,
    status: turn.status,
    errorCode: turn.errorCode,
    summary: turn.summary,
    nextLimits: deducted.limits,
    nextReservation,
  };
}

async function recoverUnexpectedBackgroundFailure(params: {
  state: SubagentRuntimeState;
  task: ActiveSubagentTask;
  unexpectedError: unknown;
  turnSettled: boolean;
  isWorktreeDone: () => boolean;
  getCachedWorktreeNote: () => string;
  closeWorktreeOnce: () => Promise<string>;
  emit: (event: SubagentEvent) => void;
}): Promise<void> {
  const {state, task, unexpectedError, turnSettled, isWorktreeDone, getCachedWorktreeNote, closeWorktreeOnce, emit} =
    params;
  // Bảo vệ trước lỗi promise bị từ chối chưa bắt từ helper store/cha/tất toán khi chạy nền.
  try {
    task.reservation = undefined;
    task.turnUsage = null;
    task.currentTool = undefined;
    const classified = classifyChildError(unexpectedError, task.abortController.signal.aborted);
    if (task.status === 'running') {
      task.status = classified.status;
      task.finishedAt ??= Date.now();
      task.errorCode ??= classified.errorCode;
      if (!classified.cancelled && !task.finalSummary) {
        task.finalSummary = state.deps.redact(classified.safeMessage);
      }
    }
    const wtNote =
      !isWorktreeDone() && task.isolation === 'worktree' ? await closeWorktreeOnce() : getCachedWorktreeNote();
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
      /* lưu bền vững theo nỗ lực tối đa trong lúc dọn dẹp lỗi */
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
    /* lỗi dọn dẹp thứ cấp không bao giờ được làm reject task.done */
  }
}

/**
 * Chạy con ở nền: lặp lại các turn khi hộp thư còn tin nhắn tiếp nối; tác vụ vẫn đăng ký (rỗi,
 * `completed`) cho tới khi đóng để nhận `agent_message`. Chỉ giữ slot trong lúc một turn đang chạy.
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
        /* observer không thể làm hỏng agent con chạy nền */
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
        const priorUsage = task.usage;
        task.turnUsage = null;
        const priorTurnCount = state.deps.store.get?.(task.agentId)?.turns?.length ?? 0;

        const turn = await runSingleBackgroundTurn(state, task, context, priorTurnCount, emit);
        const evaluated = evaluateContinuationBudget(state, task, context, turn);

        const nextPrompt = evaluated.continues ? task.inbox.splice(0).join('\n\n') : '';
        if (!evaluated.continues) {
          // Chốt trạng thái thoát trước khi đợi đóng worktree / tất toán để các lệnh agent_message đồng thời
          // chờ task.done rồi tiếp tục sạch sẽ thay vì đẩy vào hộp thư không bao giờ được rút.
          task.settling = true;
          task.inbox.splice(0);
        }
        await settleChildRun(state, {
          agentId: task.agentId,
          task,
          callId: task.callId,
          agentType: task.agentType,
          description: task.description,
          status: evaluated.status,
          errorCode: evaluated.errorCode,
          durationMs: turn.turnElapsedMs,
          latestUsage: turn.latestUsage,
          priorUsage,
          priorTurnCount,
          continues: evaluated.continues,
          nextLimits: evaluated.nextLimits,
          nextReservation: evaluated.nextReservation,
          closeWorktree: closeWorktreeOnce,
          rawSummary: evaluated.summary,
          includeSummaryInEvent: true,
          background: true,
          emit,
        });
        turnSettled = true;
        if (!evaluated.continues) break;

        context = {
          ...context,
          prompt: nextPrompt,
          initialMessages: [],
          resume: true,
          forkContext: false,
          forkedPromptPrefix: undefined,
          limits: evaluated.nextLimits,
        };
      }
    } catch (unexpectedError) {
      await recoverUnexpectedBackgroundFailure({
        state,
        task,
        unexpectedError,
        turnSettled,
        isWorktreeDone: () => worktreeDone,
        getCachedWorktreeNote: () => cachedWorktreeNote,
        closeWorktreeOnce,
        emit,
      });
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
          /* dọn dẹp worktree theo nỗ lực tối đa */
        }
      }
      slot?.release();
      slot = undefined;
      if (state.scheduler.closed) state.scheduler.removeTask(task.agentId);
      state.notifyListeners(task);
    }
  })();
}
