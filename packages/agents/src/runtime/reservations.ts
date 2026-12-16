import {
  attributeUsage,
  combineUsage,
  type HostAgentsConfig,
  type SubagentChildLimits,
  type Usage,
} from '@cosmew/contracts';
import {
  computeChildReservation,
  inheritChildLimits,
  parentCapsExceeded,
  reserveForChildren,
  type ChildReservation,
} from '../budgets/limits';
import type {AgentProfile} from '../profiles/types';
import {getPendingReservationMap} from './scheduler';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask} from './task-types';

/** Giới hạn đã cam kết cho các tác vụ con đang chạy và đang chờ của tác vụ cha này (giữ chỗ khi khởi tạo, giải phóng khi kết thúc hoặc hủy). */
export function reservedForChildren(
  state: SubagentRuntimeState,
  parentId: string,
  excludePendingId?: string,
  excludeAgentId?: string,
): ChildReservation {
  const entries: Array<{limits?: SubagentChildLimits; usage: Usage | null}> = state.scheduler
    .listTasks(parentId)
    .filter(task => task.agentId !== excludeAgentId && task.status === 'running' && !!task.reservation)
    .map(task => ({limits: task.reservation, usage: task.turnUsage ?? null}));
  const pendingMap = getPendingReservationMap(state.scheduler);
  for (const [id, entry] of pendingMap) {
    if (id === excludePendingId || entry.parentId !== parentId) continue;
    entries.push({limits: entry.limits, usage: null});
  }
  return reserveForChildren(entries);
}

/**
 * Xác minh lại hạn mức của cha sau khi thiết lập hook/worktree bất đồng bộ phòng trường hợp
 * cha hoặc các tác vụ con cùng cấp đã tiêu thụ thêm ngân sách trong lúc chờ khởi tạo/tiếp tục (S5c).
 */
export function recheckParentCaps(
  state: SubagentRuntimeState,
  params: {
    parentId?: string;
    pendingReservationId: string;
    cfg: HostAgentsConfig;
    defaultBudget?: AgentProfile['defaultBudget'];
    inheritedLimits: SubagentChildLimits;
    initialReservation: SubagentChildLimits;
  },
): {ok: true; limits: SubagentChildLimits; reservation: SubagentChildLimits} | {ok: false; message: string} {
  const {parentId, pendingReservationId, cfg, defaultBudget, inheritedLimits, initialReservation} = params;
  const latestParent = state.deps.getParentState();
  if (!latestParent.limits) {
    return {ok: true, limits: inheritedLimits, reservation: initialReservation};
  }
  const recheckReserved = reservedForChildren(state, parentId ?? latestParent.sessionId, pendingReservationId);
  const rechecked = inheritChildLimits(latestParent.limits, recheckReserved, cfg, defaultBudget);
  if (!rechecked.ok) {
    return {ok: false, message: rechecked.message};
  }
  const remainingSlots = Math.max(1, state.scheduler.maxThreads() - state.scheduler.activeCount() + 1);
  const effectiveReservation = computeChildReservation(
    latestParent.limits,
    recheckReserved,
    rechecked.limits,
    cfg,
    remainingSlots,
  );
  return {ok: true, limits: rechecked.limits, reservation: effectiveReservation};
}

/** Hủy các tác vụ con cùng cấp đang chạy khi mức dùng của cha cộng với mức báo cáo của các con vượt hạn mức của cha. */
export function abortSiblingsIfAggregateExceeded(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask | undefined,
): void {
  const parent = state.deps.getParentState();
  if (!parent.limits) return;
  let aggregate = parent.limits.usage;
  const siblings = state.scheduler.listTasks(task?.parentConversationId);
  for (const live of siblings) {
    if (live.status !== 'running' || !live.turnUsage) continue;
    aggregate = combineUsage(aggregate, live.turnUsage);
  }
  if (!parentCapsExceeded({...parent.limits, usage: aggregate})) return;
  for (const sibling of siblings) {
    if (sibling === task || sibling.status !== 'running') continue;
    sibling.cancelReason ??= 'parent';
    sibling.abortController.abort();
  }
}

/** Gộp mức dùng của turn đã hoàn tất vào cha, giải phóng phần giữ chỗ và dừng các tác vụ con cùng cấp nếu tổng vượt hạn mức. */
export function foldChildUsage(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask | undefined,
  usage: Usage,
  release: boolean,
): void {
  state.deps.addParentUsage(task ? attributeUsage(usage, {agentId: task.agentId, sessionId: task.agentId}) : usage);
  if (task) {
    task.turnUsage = null;
    if (release) task.reservation = undefined;
  }
  abortSiblingsIfAggregateExceeded(state, task);
}
