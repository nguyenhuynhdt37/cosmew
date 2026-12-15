import {DEFAULT_AGENT_MAX_THREADS} from '@cosmew/contracts';
import type {ActiveSubagentTask, PendingReservationEntry, SlotReservation} from './task-types';

/**
 * Concurrency limiter and live registry for subagent threads (ported from Codex
 * `AgentRegistry::reserve_spawn_slot` in `codex-rs/core/src/agent/registry.rs`).
 *
 * Up to `maxThreads` subagents may hold active slots simultaneously. Attempting to spawn a
 * `maxThreads + 1`-th concurrent subagent fails with `AGENT_LIMIT_REACHED` (Codex
 * `AgentLimitReached { max_threads }`). Releasing a slot is idempotent and guaranteed on exit.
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

  /** Cancel all live subagents owned by a specific parent turn or parent conversation. */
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

  /** Session/application close: no new children, abort all running (including background) and await their loops. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const pending = [...this.liveTasks.values()].map(task => task.done).filter((p): p is Promise<void> => !!p);
    this.cancelAll();
    await Promise.allSettled(pending);
    this.liveTasks.clear();
  }
}

// Track pre-registration reservations per shared SubagentScheduler so concurrent spawns
// awaiting hooks/worktrees cannot oversubscribe the parent's remaining budget.
const schedulerPendingReservations = new WeakMap<SubagentScheduler, Map<string, PendingReservationEntry>>();

export function getPendingReservationMap(scheduler: SubagentScheduler): Map<string, PendingReservationEntry> {
  let map = schedulerPendingReservations.get(scheduler);
  if (!map) {
    map = new Map();
    schedulerPendingReservations.set(scheduler, map);
  }
  return map;
}
