import {DEFAULT_AGENT_MAX_THREADS} from '@cosmew/contracts';
import type {ActiveSubagentTask, PendingReservationEntry, SlotReservation} from './task-types';

/**
 * Bộ giới hạn đồng thời và sổ đăng ký trực tiếp cho các luồng subagent (chuyển từ Codex
 * `AgentRegistry::reserve_spawn_slot` trong `codex-rs/core/src/agent/registry.rs`).
 *
 * Tối đa `maxThreads` subagent có thể giữ slot hoạt động cùng lúc. Khởi tạo subagent đồng thời
 * thứ `maxThreads + 1` sẽ thất bại với `AGENT_LIMIT_REACHED` (Codex
 * `AgentLimitReached { max_threads }`). Việc giải phóng slot là lũy đẳng và luôn đảm bảo khi thoát.
 */
export class SubagentScheduler {
  private active = 0;
  private readonly liveTasks = new Map<string, ActiveSubagentTask>();
  private readonly getMaxThreads: () => number;

  constructor(maxThreads: number | (() => number) = DEFAULT_AGENT_MAX_THREADS) {
    this.getMaxThreads = typeof maxThreads === 'function' ? maxThreads : () => maxThreads;
  }

  activeThreads(): number {
    return this.active;
  }

  activeCount(): number {
    return this.active;
  }

  maxThreads(): number {
    return Math.max(1, this.getMaxThreads());
  }

  tryReserveSlot(): {ok: true; reservation: SlotReservation} | {ok: false; maxThreads: number; active: number} {
    const limit = this.maxThreads();
    if (this.active >= limit) {
      return {ok: false, maxThreads: limit, active: this.active};
    }
    this.active++;
    let released = false;
    return {
      ok: true,
      reservation: {
        release: () => {
          if (released) return;
          released = true;
          this.active = Math.max(0, this.active - 1);
        },
      },
    };
  }

  private shuttingDown = false;
  get closed(): boolean {
    return this.shuttingDown;
  }

  registerTask(task: ActiveSubagentTask): void {
    this.liveTasks.set(task.agentId, task);
  }

  getTask(agentId: string): ActiveSubagentTask | undefined {
    return this.liveTasks.get(agentId);
  }

  listTasks(parentConversationId?: string): ActiveSubagentTask[] {
    const all = [...this.liveTasks.values()];
    return parentConversationId ? all.filter(t => t.parentConversationId === parentConversationId) : all;
  }

  removeTask(agentId: string): void {
    this.liveTasks.delete(agentId);
  }

  /** Hủy toàn bộ subagent đang chạy thuộc một parent turn hoặc cuộc hội thoại cha cụ thể. */
  cancelForParent(parentConversationId: string, parentTurnId?: string): void {
    for (const task of this.liveTasks.values()) {
      if (task.parentConversationId !== parentConversationId) continue;
      if (parentTurnId !== undefined && task.parentTurnId !== parentTurnId) continue;
      task.cancelReason ??= 'parent';
      task.abortController.abort();
    }
  }

  cancelAll(): void {
    for (const task of this.liveTasks.values()) {
      task.cancelReason ??= 'shutdown';
      task.abortController.abort();
    }
  }

  /** Đóng session/ứng dụng: không nhận tác vụ con mới, hủy tất cả tiến trình đang chạy (kể cả chạy nền) và chờ vòng lặp kết thúc. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const pending = [...this.liveTasks.values()].map(task => task.done).filter((p): p is Promise<void> => !!p);
    this.cancelAll();
    await Promise.allSettled(pending);
    this.liveTasks.clear();
  }
}

// Theo dõi phần giữ chỗ trước khi đăng ký theo từng SubagentScheduler dùng chung để các lệnh khởi tạo
// đồng thời đang chờ hook/worktree không cấp vượt phần ngân sách còn lại của cha.
const schedulerPendingReservations = new WeakMap<SubagentScheduler, Map<string, PendingReservationEntry>>();

export function getPendingReservationMap(scheduler: SubagentScheduler): Map<string, PendingReservationEntry> {
  let map = schedulerPendingReservations.get(scheduler);
  if (!map) {
    map = new Map();
    schedulerPendingReservations.set(scheduler, map);
  }
  return map;
}
