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
  // Cha đang bị chặn trong agent_wait sẽ nhận kết quả đó làm đầu ra của tool thay thế.
  // Ghi lại thông báo hoãn để bên đợi bị huỷ có thể xả nó nếu số bên đợi giảm về 0 mà chưa trả kết quả cuối.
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
    return; // lỗi gửi thông báo không được làm hỏng con; kết quả vẫn đọc được qua agent_wait / /agents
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
    /* observer không thể làm hỏng agent con */
  }
}
