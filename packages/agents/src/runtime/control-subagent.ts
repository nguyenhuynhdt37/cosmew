import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  AGENT_WAIT_MIN_MS,
  FutrynError,
  agentCloseInputSchema,
  agentWaitInputSchema,
  type SubagentToolOutcome,
} from '@cosmew/contracts';
import {truncateBalanced} from '../transcript/format';
import {inspectSubagent} from './inspection';
import {notifyParent} from './notifications';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask} from './task-types';
import {finishWorktree} from './worktree-lifecycle';

/** `agent_wait` (Codex wait): return as soon as any listed child is final; timeout is clamped 10 s .. 1 h. */
export async function executeWaitSubagents(
  state: SubagentRuntimeState,
  rawInput: unknown,
  signal?: AbortSignal,
): Promise<SubagentToolOutcome> {
  signal?.throwIfAborted();
  const parsed = agentWaitInputSchema.safeParse(rawInput);
  if (!parsed.success)
    return {
      status: 'error',
      code: 'INVALID_INPUT',
      content: 'Expected {ids?: string[], timeout_ms?: number} for agent_wait.',
    };
  const requested = parsed.data.timeout_ms ?? AGENT_WAIT_DEFAULT_MS;
  if (requested <= 0) return {status: 'error', code: 'INVALID_INPUT', content: 'timeout_ms must be greater than zero'};
  const min = state.deps.waitMinMs ?? AGENT_WAIT_MIN_MS;
  const timeoutMs = Math.min(AGENT_WAIT_MAX_MS, Math.max(min, requested));
  const parentId = state.deps.getParentState().sessionId;
  const ids =
    parsed.data.ids && parsed.data.ids.length
      ? [...new Set(parsed.data.ids)]
      : state.scheduler
          .listTasks(parentId)
          .filter(task => task.background)
          .map(task => task.agentId);
  if (!ids.length)
    return {
      status: 'ok',
      content: JSON.stringify({status: {}, timed_out: false, note: 'No background subagents to wait for.'}),
    };

  const view = (id: string): {status: string; summary?: string; error?: string} => {
    const task = state.scheduler.getTask(id);
    const owned = state.ownedRecord(id);
    if (!owned) return {status: 'not_found'};
    if (task && task.parentConversationId === parentId) {
      if (task.cancelReason === 'close') return {status: 'closed'};
      return task.status === 'running'
        ? {status: 'running'}
        : {
            status: task.status,
            ...(task.finalSummary ? {summary: truncateBalanced(task.finalSummary, 4000)} : {}),
            ...(task.errorCode ? {error: task.errorCode} : {}),
          };
    }
    const record = owned.record;
    if (record.status === 'running') return {status: 'interrupted', error: 'PROCESS_EXIT'};
    const inspected = inspectSubagent(state, id);
    return {
      status: record.status,
      ...(inspected?.summary ? {summary: truncateBalanced(inspected.summary, 4000)} : {}),
      ...(record.errorCode ? {error: record.errorCode} : {}),
    };
  };
  const collect = () => {
    const finals: Record<string, ReturnType<typeof view>> = {};
    for (const id of ids) {
      const stateView = view(id);
      if (stateView.status !== 'running') finals[id] = stateView;
    }
    return finals;
  };

  let finals = collect();
  if (!Object.keys(finals).length) {
    const tasks = ids.map(id => state.scheduler.getTask(id)).filter((t): t is ActiveSubagentTask => !!t);
    for (const task of tasks) task.waiters++;
    let release: (() => void) | undefined;
    let returnedToCaller = false;
    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new FutrynError('CANCELLED'));
          return;
        }
        const wake = () => {
          if (Object.keys(collect()).length) resolve();
        };
        const timer = setTimeout(resolve, timeoutMs);
        const onAbort = () => reject(new FutrynError('CANCELLED'));
        signal?.addEventListener('abort', onAbort, {once: true});
        for (const task of tasks) task.listeners.add(wake);
        release = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          for (const task of tasks) task.listeners.delete(wake);
        };
        wake();
      });
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      finals = collect();
      returnedToCaller = true;
    } finally {
      release?.();
      for (const task of tasks) {
        task.waiters = Math.max(0, task.waiters - 1);
        if (returnedToCaller && finals[task.agentId]) {
          task.deferredNotification = undefined;
        } else if (
          !returnedToCaller &&
          task.waiters === 0 &&
          task.deferredNotification &&
          !state.scheduler.closed &&
          task.cancelReason !== 'close' &&
          task.cancelReason !== 'shutdown' &&
          task.cancelReason !== 'parent'
        ) {
          const pending = task.deferredNotification;
          task.deferredNotification = undefined;
          notifyParent(state, task, pending.status, pending.summary, pending.errorCode);
        }
      }
    }
  } else {
    for (const id of Object.keys(finals)) {
      const task = state.scheduler.getTask(id);
      if (task) task.deferredNotification = undefined;
    }
  }
  const timedOut = !Object.keys(finals).length;
  return {status: 'ok', content: JSON.stringify({status: finals, timed_out: timedOut})};
}

/** `agent_close` (Codex close_agent): stop the child, release its slot and forget it; returns the previous status. */
export async function executeCloseSubagent(
  state: SubagentRuntimeState,
  rawInput: unknown,
  signal?: AbortSignal,
): Promise<SubagentToolOutcome> {
  signal?.throwIfAborted();
  const parsed = agentCloseInputSchema.safeParse(rawInput);
  if (!parsed.success) return {status: 'error', code: 'INVALID_INPUT', content: 'Expected {id} for agent_close.'};
  const {id} = parsed.data;
  const owned = state.ownedRecord(id);
  if (!owned) return {status: 'error', code: 'NOT_FOUND', content: `No subagent with id "${state.deps.redact(id)}".`};
  const initialTask = state.scheduler.getTask(id);
  const previous =
    initialTask?.cancelReason === 'close'
      ? 'closed'
      : (initialTask?.status ?? (owned.record.status === 'running' ? 'interrupted' : owned.record.status));
  state.closing.add(id);
  try {
    const inflightResume = state.resuming.get(id);
    if (inflightResume) {
      try {
        await inflightResume;
      } catch {
        /* ignore resume failure during close */
      }
    }
    const task = state.scheduler.getTask(id);
    if (task) {
      task.deferredNotification = undefined;
      task.cancelReason = 'close';
      task.abortController.abort();
      try {
        await task.done;
      } catch {
        /* the loop already recorded the outcome */
      }
      state.scheduler.removeTask(id);
    } else if (previous === 'interrupted' && owned.record.isolation === 'worktree') {
      await finishWorktree(state, id);
    }
    if (previous !== 'closed') {
      try {
        state.deps.store.updateSubagentSession?.(id, {status: 'closed', finishedAt: new Date().toISOString()});
      } catch {
        /* best effort; the in-memory task is gone */
      }
    }
    state.terminalSummaryCache.delete(id);
    return {status: 'ok', content: JSON.stringify({previous_status: previous})};
  } finally {
    state.closing.delete(id);
  }
}

/** User-initiated stop (`/agents`): abort a running child; it stays resumable and the parent is told. */
export function stopSubagent(state: SubagentRuntimeState, agentId: string): boolean {
  const task = state.scheduler.getTask(agentId);
  if (!task || task.status !== 'running') return false;
  task.cancelReason = 'user';
  task.abortController.abort();
  return true;
}

/** Session close: abort every running child (including background ones) and wait for their loops. */
export function shutdownSubagents(state: SubagentRuntimeState): Promise<void> {
  return state.scheduler.shutdown();
}
