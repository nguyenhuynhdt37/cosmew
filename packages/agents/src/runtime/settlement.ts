import {
  combineUsage,
  type SubagentChildLimits,
  type SubagentEvent,
  type SubagentType,
  type Usage,
} from '@cosmew/contracts';
import {cloneTranscriptSteps, truncateBalanced} from '../transcript/format';
import {notifyParent} from './notifications';
import {foldChildUsage} from './reservations';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask} from './task-types';

export async function settleChildRun(
  state: SubagentRuntimeState,
  options: {
    agentId: string;
    task: ActiveSubagentTask | undefined;
    callId: string;
    agentType: SubagentType;
    description: string;
    status: 'completed' | 'failed' | 'cancelled';
    errorCode?: string;
    durationMs: number;
    latestUsage: Usage | null;
    priorUsage: Usage | null;
    priorTurnCount?: number;
    continues?: boolean;
    nextLimits?: SubagentChildLimits;
    nextReservation?: SubagentChildLimits;
    closeWorktree: () => Promise<string>;
    rawSummary: string;
    includeSummaryInEvent: boolean;
    background: boolean;
    emit: (event: SubagentEvent) => void;
  },
): Promise<{worktreeNote: string; summary: string; finalUsage: Usage | null}> {
  const {
    agentId,
    task,
    callId,
    agentType,
    description,
    status,
    errorCode,
    durationMs,
    latestUsage,
    priorUsage,
    priorTurnCount,
    continues = false,
    nextLimits,
    nextReservation,
    closeWorktree,
    rawSummary,
    includeSummaryInEvent,
    background,
    emit,
  } = options;

  const currentTurns = state.deps.store.get?.(agentId)?.turns;
  const storedUsage =
    priorTurnCount !== undefined
      ? currentTurns && currentTurns.length > priorTurnCount
        ? currentTurns.at(-1)?.usage
        : undefined
      : currentTurns?.at(-1)?.usage;
  const finalUsage = storedUsage ?? latestUsage;

  const worktreeNote = !continues ? await closeWorktree() : '';
  const summary = [worktreeNote, rawSummary].filter(Boolean).join('\n\n');

  const resolvedNextReservation = nextReservation ?? nextLimits;
  if (finalUsage) {
    if (task) {
      task.usage = priorUsage ? combineUsage(priorUsage, finalUsage) : finalUsage;
      if (continues) task.reservation = resolvedNextReservation;
    }
    foldChildUsage(state, task, finalUsage, !continues);
  } else if (task) {
    task.reservation = continues ? resolvedNextReservation : undefined;
  }

  if (task) {
    task.currentTool = undefined;
    if (background) task.finalSummary = summary;
  }

  const finishedAt = new Date().toISOString();
  const closed = background && (task?.cancelReason === 'close' || task?.cancelReason === 'shutdown');

  if (continues && task) {
    // Giữ `task.status === 'running'` xuyên suốt các inbox turn để `agent_wait` không bao giờ thấy
    // trạng thái kết thúc tạm thời trước khi turn 2 đặt lại về `'running'`.
    task.status = 'running';
    task.abortController = new AbortController();
    state.terminalSummaryCache.delete(agentId);
  } else {
    if (task) {
      task.status = status;
      task.finishedAt = Date.now();
      if (background) task.errorCode = errorCode;
    }
    try {
      state.deps.store.updateSubagentSession?.(agentId, {
        status: closed && task?.cancelReason === 'close' ? 'closed' : status,
        finishedAt,
        ...(errorCode ? {errorCode} : {}),
      });
    } catch {
      /* giữ kết quả trong bộ nhớ / bảo toàn lỗi gốc */
    }
  }

  const eventUsage = background ? (task?.usage ?? finalUsage ?? null) : (finalUsage ?? null);
  emit({
    type: 'subagent.finished',
    callId,
    agentId,
    agentType,
    description,
    status,
    toolCount: task?.toolCount ?? 0,
    usage: eventUsage,
    durationMs,
    ...(errorCode ? {errorCode} : {}),
    ...(includeSummaryInEvent ? {summary: truncateBalanced(summary, 4000)} : {}),
    steps: task ? cloneTranscriptSteps(task.steps) : [],
    ...(background ? {background: true} : {}),
  });

  if (background && task) {
    state.notifyListeners(task);
    if (!continues && !closed && task.cancelReason !== 'parent') {
      notifyParent(state, task, status, summary, errorCode);
    }
  }

  return {worktreeNote, summary, finalUsage};
}
