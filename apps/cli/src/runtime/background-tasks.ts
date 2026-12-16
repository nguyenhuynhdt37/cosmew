import {
  readOptimizationFlags,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type BackgroundTaskStopOptions,
  type CommandRuntime,
} from '@cosmew/contracts';

import type {BackgroundTaskHistory} from '@cosmew/persistence';

const UPDATE_INTERVAL_MS = 100;
const MAX_PENDING_UPDATES = 200;

function summarizeCommandDescription(description: string): string {
  const singleLine = description.replace(/\s+/g, ' ').trim();
  return singleLine.length > 160 ? singleLine.slice(0, 159) + '…' : singleLine;
}

/** Quyền sở hữu session và chuyển phát thông báo hoàn tất cho các session unified-exec hiện có (ADR 0070). */
export class BackgroundTasks {
  private readonly runtime = readOptimizationFlags().runtime;
  private readonly pendingUpdates = new Map<string, {event: BackgroundTaskEvent; parentSessionId: string}>();
  private updateTimer?: ReturnType<typeof setTimeout>;
  private readonly owners = new Map<string, string>();
  private readonly sources = new Map<string, CommandRuntime>();
  private readonly finished = new Set<string>();
  private readonly silentStops = new Set<string>();
  private readonly listeners = new Set<(event: BackgroundTaskEvent) => void>();
  constructor(
    private readonly options: {
      runtime: () => CommandRuntime;
      history?: BackgroundTaskHistory;
      currentSession: () => string | undefined;
      redact: (text: string) => string;
      deliver: (parentSessionId: string, text: string) => 'steered' | 'queued';
    },
  ) {}

  observe(listener: (event: BackgroundTaskEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  accept(event: BackgroundTaskEvent, sourceRuntime?: CommandRuntime): void {
    if (this.finished.has(event.task.id)) return;
    const existingSource = this.sources.get(event.task.id);
    if (sourceRuntime && existingSource && sourceRuntime !== existingSource) return;
    const parentSessionId = this.owners.get(event.task.id) ?? event.parentSessionId ?? this.options.currentSession();
    if (!parentSessionId) return;
    this.owners.set(event.task.id, parentSessionId);
    this.sources.set(event.task.id, existingSource ?? sourceRuntime ?? this.options.runtime());
    if (
      this.runtime &&
      event.type === 'task.updated' &&
      event.task.kind === 'shell' &&
      event.task.status === 'running'
    ) {
      if (!this.pendingUpdates.has(event.task.id) && this.pendingUpdates.size >= MAX_PENDING_UPDATES)
        this.flushUpdates();
      this.pendingUpdates.set(event.task.id, {event: {...event, task: {...event.task}}, parentSessionId});
      if (!this.updateTimer) {
        this.updateTimer = setTimeout(() => this.flushUpdates(), UPDATE_INTERVAL_MS);
        this.updateTimer.unref?.();
      }
      return;
    }
    this.pendingUpdates.delete(event.task.id);
    this.publish(event, parentSessionId);
  }

  /** Tiến độ đang chờ chỉ là snapshot hiển thị. Bắt đầu/kết thúc và chuyển phát hoàn tất diễn ra đồng bộ. */
  flushUpdates(): void {
    clearTimeout(this.updateTimer);
    this.updateTimer = undefined;
    const updates = [...this.pendingUpdates.values()];
    this.pendingUpdates.clear();
    for (const {event, parentSessionId} of updates) {
      if (this.finished.has(event.task.id)) continue;
      try {
        this.publish(event, parentSessionId);
      } catch {
        // Lỗi ghi tiến độ không được chặn các lần cập nhật sau hay quá trình hoàn tất đồng bộ.
      }
    }
  }

  private publish(event: BackgroundTaskEvent, parentSessionId: string): void {
    const task = {
      ...event.task,
      description: this.options.redact(event.task.description).slice(0, 1024),
      outputTail: this.options.redact(event.task.outputTail).slice(-8192),
    };
    this.options.history?.save(parentSessionId, task);
    // Không bao giờ phát thông báo hoàn tất cho tới khi dữ liệu đầu vào đã bền vững hoặc được turn đang chạy tiếp nhận.
    const delivery =
      event.type === 'task.finished' &&
      !event.foregroundConsumed &&
      !(task.status === 'stopped' && this.silentStops.has(task.id))
        ? this.options.deliver(
            parentSessionId,
            `<task-notification>\nBackground command ${JSON.stringify(summarizeCommandDescription(task.description))} ${task.status === 'done' ? 'completed' : task.status}${task.exitCode === undefined ? '' : ` (exit code ${task.exitCode})`}\nThis background command has already exited; do not call write_stdin on this session if the output below is sufficient.\n${JSON.stringify(task)}\n</task-notification>`,
          )
        : undefined;
    if (event.type === 'task.finished') {
      this.finished.add(event.task.id);
      if (this.finished.size > 200) {
        const oldest = this.finished.values().next().value!;
        this.finished.delete(oldest);
        this.owners.delete(oldest);
        this.sources.delete(oldest);
      }
    }
    for (const listener of [...this.listeners]) {
      try {
        listener({...event, task, parentSessionId, ...(delivery ? {delivery} : {})});
      } catch {
        /* observer không được làm gián đoạn quá trình hoàn tất */
      }
    }
  }

  list(sessionId: string): BackgroundTask[] {
    const tasks = new Map<string, BackgroundTask>();
    for (const task of this.options.history?.list(sessionId) ?? []) {
      tasks.set(task.id, {
        ...task,
        // Snapshot lưu bền vững chỉ chứng minh lịch sử, không chứng minh tiến trình còn sống hay quyền dừng nó.
        status: task.status === 'running' ? 'stopped' : task.status,
        description: this.options.redact(task.description).slice(0, 1024),
        outputTail: this.options.redact(task.outputTail).slice(-8192),
      });
    }
    for (const source of new Set(this.sources.values())) {
      for (const task of source.backgroundTasks?.() ?? []) {
        if (this.owners.get(task.id) !== sessionId || this.sources.get(task.id) !== source) continue;
        if (this.finished.has(task.id) && tasks.has(task.id)) continue;
        tasks.set(task.id, {
          ...task,
          description: this.options.redact(task.description).slice(0, 1024),
          outputTail: this.options.redact(task.outputTail).slice(-8192),
        });
      }
    }
    return [...tasks.values()];
  }

  /** Danh sách tác vụ shell đang chạy theo từng session sở hữu, chỉ lấy từ runtime sống (snapshot bền vững không chứng minh tiến trình còn sống). */
  runningCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const source of new Set(this.sources.values())) {
      for (const task of source.backgroundTasks?.() ?? []) {
        const owner = this.owners.get(task.id);
        if (!owner || this.sources.get(task.id) !== source || this.finished.has(task.id)) continue;
        if (task.status === 'running' && task.kind === 'shell') counts.set(owner, (counts.get(owner) ?? 0) + 1);
      }
    }
    return counts;
  }

  async stop(id: string, sessionId: string, options?: BackgroundTaskStopOptions): Promise<boolean> {
    if (this.finished.has(id) || this.silentStops.has(id) || this.owners.get(id) !== sessionId) return false;
    const source = this.sources.get(id);
    const live = source?.backgroundTasks?.().find(task => task.id === id);
    if (live?.status !== 'running' || !source?.stopBackgroundTask) return false;
    if (options?.notifyParent !== false) return source.stopBackgroundTask(id);
    this.silentStops.add(id);
    try {
      // Runtime phát sự kiện kết thúc trước khi promise dừng hoàn tất.
      return await source.stopBackgroundTask(id);
    } finally {
      this.silentStops.delete(id);
    }
  }

  background(sessionId: string) {
    if (this.options.currentSession() !== sessionId) return undefined;
    return this.options.runtime().backgroundCurrentTask?.(sessionId);
  }
}
