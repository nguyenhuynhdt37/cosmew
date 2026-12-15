import {formatSubagentNotification} from '../transcript/format';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask} from './task-types';

export function notifyParent(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask,
  status: 'completed' | 'failed' | 'cancelled',
  summary: string,
  errorCode?: string,
): void {
  if (!state.deps.deliverToParent) return;
  // A parent blocked in agent_wait receives the result as that tool's output instead.
  // Record the deferred notification so an aborted waiter can flush it if waiters drop to 0 without returning finals.
  if (task.waiters > 0) {
    task.deferredNotification = {status, summary, ...(errorCode ? {errorCode} : {})};
    return;
  }
  task.deferredNotification = undefined;
  const runningSiblings = state.scheduler
    .listTasks(task.parentConversationId)
    .filter(sibling => sibling.agentId !== task.agentId && sibling.background && sibling.status === 'running')
    .map(sibling => ({
      agentId: sibling.agentId,
      agentType: sibling.agentType,
      description: state.deps.redact(sibling.description),
    }));
  let delivery: 'steered' | 'queued' = 'queued';
  try {
    delivery = state.deps.deliverToParent(
      task.parentConversationId,
      formatSubagentNotification({
        agentId: task.agentId,
        agentType: task.agentType,
        description: task.description,
        status,
        summary,
        errorCode,
        ...(runningSiblings.length ? {runningSiblings} : {}),
      }),
    );
  } catch {
    return; // never let a delivery failure break the child; the result stays readable via agent_wait / /agents
  }
  try {
    state.deps.onNotice?.({
      agentId: task.agentId,
      parentSessionId: task.parentConversationId,
      agentType: task.agentType,
      description: task.description,
      status,
      delivery,
    });
  } catch {
    /* observers cannot break the child */
  }
}
