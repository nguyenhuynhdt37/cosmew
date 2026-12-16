import {
  AUTOMATION_LIMITS,
  CosmewError,
  formatDurationMs,
  parseDurationMs,
  parseLoopCommand,
  parseScheduleCommand,
  type AutomationParseOptions,
  type ParsedAutomationCommand,
  type ScheduledJobEvent,
  type ScheduledJobSpec,
  type ScheduledJobView,
} from '@cosmew/contracts';
import {
  computeNextScheduleDelay,
  isScheduledJobBudgetExceeded,
  isTerminalJobStatus,
  toScheduledJobView,
  validateScheduledJobSpec,
  type InternalScheduledJob,
  type TerminalJobStatus,
} from './scheduler-validation';

export {
  formatDurationMs,
  parseDurationMs,
  parseLoopCommand,
  parseScheduleCommand,
  type AutomationParseOptions,
  type ParsedAutomationCommand,
};

const BUSY_RECHECK_MS = 1_000;
const MAX_TERMINAL_JOBS_PER_SESSION = 50;
const MAX_TERMINAL_JOBS_TOTAL = 200;

export interface SessionSchedulerOptions {
  /** Trả về true khi session đang có turn hoạt động hoặc prompt tương tác chờ xử lý. */
  isBusy(sessionId: string): boolean;
  /** Chạy một lượt theo lịch trên session; trả về văn bản phản hồi cuối và chi phí USD tăng thêm. */
  execute(job: ScheduledJobView, iteration: number, signal: AbortSignal): Promise<{text?: string; costUSD?: number}>;
  /** Hàm đọc chi phí cộng dồn tuỳ chọn để áp dụng trần ngân sách xuyên suốt các turn. */
  getSessionCostUSD?(sessionId: string): number;
  onEvent?(event: ScheduledJobEvent): void;
  now?(): number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  minIntervalMs?: number;
  busyRecheckMs?: number;
}

/**
 * Vòng lặp tự hành và bộ lập lịch định kỳ trong session (ADR 0125).
 * Áp trần cứng lượt chạy/chi phí/lỗi, chống chạy chồng khi bận và huỷ sạch khi stop/Esc/đóng.
 */
export class SessionScheduler {
  private readonly jobs = new Map<string, InternalScheduledJob>();
  private readonly listeners = new Set<(event: ScheduledJobEvent) => void>();
  private nextId = 1;
  private nextTerminalSeq = 1;
  private closed = false;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly minIntervalMs: number;
  private readonly busyRecheckMs: number;

  constructor(private readonly options: SessionSchedulerOptions) {
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.minIntervalMs = options.minIntervalMs ?? AUTOMATION_LIMITS.minIntervalMs;
    this.busyRecheckMs = options.busyRecheckMs ?? BUSY_RECHECK_MS;
  }

  observe(listener: (event: ScheduledJobEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(sessionId: string, spec: ScheduledJobSpec): ScheduledJobView {
    if (this.closed) throw new CosmewError('UNSUPPORTED');
    validateScheduledJobSpec(sessionId, spec, this.minIntervalMs, this.activeCount(sessionId));

    const prefix = spec.kind === 'loop' ? 'loop' : 'sched';
    const id = `${prefix}-${this.nextId++}`;
    const baselineCostUSD = this.options.getSessionCostUSD?.(sessionId) ?? 0;
    const now = this.now();
    const firstDelay = spec.runImmediately ? 0 : spec.intervalMs;
    const job: InternalScheduledJob = {
      id,
      sessionId,
      spec: {...spec, prompt: spec.prompt.trim()},
      status: 'active',
      completedIterations: 0,
      consecutiveErrors: 0,
      createdAt: new Date(now).toISOString(),
      baselineCostUSD,
      cumulativeCostUSD: 0,
      abortController: new AbortController(),
      waitingForIdle: false,
      anchorAt: now + firstDelay,
    };
    this.jobs.set(id, job);
    this.scheduleNext(job, firstDelay);
    this.emit('scheduled.started', job);
    return toScheduledJobView(job);
  }

  list(sessionId?: string): ScheduledJobView[] {
    const out: ScheduledJobView[] = [];
    for (const job of this.jobs.values()) {
      if (sessionId && job.sessionId !== sessionId) continue;
      out.push(toScheduledJobView(job));
    }
    return out;
  }

  activeCount(sessionId?: string): number {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (sessionId && job.sessionId !== sessionId) continue;
      if (!isTerminalJobStatus(job.status)) count++;
    }
    return count;
  }

  stop(idOrAll: string, sessionId?: string, reason = 'Stopped by user'): ScheduledJobView[] {
    const stopped: ScheduledJobView[] = [];
    const affectedSessions = new Set<string>();
    for (const job of this.jobs.values()) {
      if (sessionId && job.sessionId !== sessionId) continue;
      if (idOrAll !== 'all' && job.id !== idOrAll) continue;
      if (isTerminalJobStatus(job.status)) continue;
      this.markTerminal(job, 'stopped', reason);
      job.abortController.abort();
      stopped.push(toScheduledJobView(job));
      affectedSessions.add(job.sessionId);
      this.emit('scheduled.stopped', job, reason);
    }
    for (const sid of affectedSessions) this.pruneTerminalJobs(sid);
    return stopped;
  }

  stopForSession(sessionId: string, reason = 'Session closed or switched'): ScheduledJobView[] {
    return this.stop('all', sessionId, reason);
  }

  /** Đánh thức ngay các tác vụ đang đợi session rảnh để kiểm tra lại sau khi turn kết thúc. */
  notifyIdle(sessionId: string): void {
    if (this.closed || this.hasRunningJobForSession(sessionId)) return;
    for (const job of this.jobs.values()) {
      if (job.sessionId !== sessionId || job.status !== 'active' || !job.waitingForIdle) continue;
      this.clearJobTimer(job);
      job.waitingForIdle = false;
      void this.tick(job);
      break;
    }
  }

  shutdown(): void {
    this.closed = true;
    this.stop('all', undefined, 'Scheduler shutdown');
  }

  private emit(type: ScheduledJobEvent['type'], job: InternalScheduledJob, message?: string): void {
    const event: ScheduledJobEvent = {type, job: toScheduledJobView(job), ...(message ? {message} : {})};
    try {
      this.options.onEvent?.(event);
    } catch {
      /* observer không được làm hỏng bộ lập lịch */
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        /* observer không được làm hỏng bộ lập lịch */
      }
    }
  }

  private clearJobTimer(job: InternalScheduledJob): void {
    if (job.timer !== undefined) {
      this.clearTimer(job.timer);
      job.timer = undefined;
    }
  }

  private hasRunningJobForSession(sessionId: string): boolean {
    for (const job of this.jobs.values()) {
      if (job.sessionId === sessionId && job.status === 'running') return true;
    }
    return false;
  }

  private markTerminal(job: InternalScheduledJob, status: TerminalJobStatus, stopReason: string): void {
    this.clearJobTimer(job);
    job.waitingForIdle = false;
    job.status = status;
    job.nextRunAt = undefined;
    job.stopReason = stopReason;
    job.terminalSeq = this.nextTerminalSeq++;
  }

  private finalizeJob(
    job: InternalScheduledJob,
    status: TerminalJobStatus,
    eventType: ScheduledJobEvent['type'],
    stopReason: string,
  ): void {
    this.markTerminal(job, status, stopReason);
    this.emit(eventType, job, job.stopReason);
    this.pruneTerminalJobs(job.sessionId);
  }

  private evictExcessTerminal(candidates: InternalScheduledJob[], limit: number): void {
    if (candidates.length <= limit) return;
    candidates.sort((a, b) => (a.terminalSeq ?? 0) - (b.terminalSeq ?? 0));
    const excess = candidates.length - limit;
    for (let i = 0; i < excess; i++) {
      const victim = candidates[i]!;
      this.clearJobTimer(victim);
      this.jobs.delete(victim.id);
    }
  }

  private pruneTerminalJobs(sessionId: string): void {
    const sessionTerminal: InternalScheduledJob[] = [];
    const allTerminal: InternalScheduledJob[] = [];
    for (const job of this.jobs.values()) {
      if (!isTerminalJobStatus(job.status)) continue;
      allTerminal.push(job);
      if (job.sessionId === sessionId) sessionTerminal.push(job);
    }
    this.evictExcessTerminal(sessionTerminal, MAX_TERMINAL_JOBS_PER_SESSION);
    this.evictExcessTerminal(
      allTerminal.filter(job => this.jobs.has(job.id)),
      MAX_TERMINAL_JOBS_TOTAL,
    );
  }

  private scheduleNext(job: InternalScheduledJob, delayMs: number): void {
    if (this.closed || isTerminalJobStatus(job.status)) return;
    this.clearJobTimer(job);
    job.nextRunAt = new Date(this.now() + Math.max(0, delayMs)).toISOString();
    job.timer = this.setTimer(
      () => {
        job.timer = undefined;
        void this.tick(job);
      },
      Math.max(0, delayMs),
    );
  }

  private scheduleNextIteration(job: InternalScheduledJob): void {
    const {delayMs, nextAnchor} = computeNextScheduleDelay(job, this.now());
    if (nextAnchor !== undefined) job.anchorAt = nextAnchor;
    this.scheduleNext(job, delayMs);
  }

  private async tick(job: InternalScheduledJob): Promise<void> {
    if (this.closed || isTerminalJobStatus(job.status) || job.status === 'running') return;
    if (isScheduledJobBudgetExceeded(job, this.options.getSessionCostUSD)) {
      this.finalizeJob(
        job,
        'budget_exceeded',
        'scheduled.completed',
        `Cost cap $${job.spec.maxEstimatedCostUSD!.toFixed(4)} reached.`,
      );
      return;
    }
    if (this.options.isBusy(job.sessionId) || this.hasRunningJobForSession(job.sessionId)) {
      job.waitingForIdle = true;
      this.scheduleNext(job, this.busyRecheckMs);
      return;
    }

    job.waitingForIdle = false;
    job.status = 'running';
    job.nextRunAt = undefined;
    const iteration = job.completedIterations + 1;
    job.lastRunAt = new Date(this.now()).toISOString();
    this.emit('scheduled.tick', job, `Running iteration ${iteration}/${job.spec.maxIterations}`);

    try {
      const outcome = await this.options.execute(toScheduledJobView(job), iteration, job.abortController.signal);
      if (this.closed || job.abortController.signal.aborted || isTerminalJobStatus(job.status)) return;

      job.completedIterations = iteration;
      job.consecutiveErrors = 0;
      if (typeof outcome.costUSD === 'number' && Number.isFinite(outcome.costUSD) && outcome.costUSD > 0) {
        job.cumulativeCostUSD += outcome.costUSD;
      }

      if (
        job.spec.untilSubstring &&
        typeof outcome.text === 'string' &&
        outcome.text.includes(job.spec.untilSubstring)
      ) {
        this.finalizeJob(
          job,
          'completed',
          'scheduled.completed',
          `Matched stop condition "${job.spec.untilSubstring}".`,
        );
        return;
      }
      if (isScheduledJobBudgetExceeded(job, this.options.getSessionCostUSD)) {
        this.finalizeJob(
          job,
          'budget_exceeded',
          'scheduled.completed',
          `Cost cap $${job.spec.maxEstimatedCostUSD!.toFixed(4)} reached.`,
        );
        return;
      }
      if (job.completedIterations >= job.spec.maxIterations) {
        this.finalizeJob(
          job,
          'completed',
          'scheduled.completed',
          `Completed ${job.completedIterations}/${job.spec.maxIterations} iterations.`,
        );
        return;
      }

      job.status = 'active';
      this.scheduleNextIteration(job);
    } catch (error) {
      if (this.closed || job.abortController.signal.aborted || isTerminalJobStatus(job.status)) return;
      if (error instanceof CosmewError && error.code === 'CANCELLED') {
        this.finalizeJob(job, 'stopped', 'scheduled.stopped', 'Cancelled by user.');
        return;
      }
      job.consecutiveErrors += 1;
      const reason = error instanceof Error && error.message ? error.message.slice(0, 160) : 'Scheduled turn failed';
      if (job.consecutiveErrors >= AUTOMATION_LIMITS.maxConsecutiveErrors) {
        this.finalizeJob(
          job,
          'failed',
          'scheduled.failed',
          `Stopped after ${job.consecutiveErrors} consecutive errors: ${reason}`,
        );
        return;
      }
      job.status = 'active';
      this.scheduleNextIteration(job);
    }
  }
}
