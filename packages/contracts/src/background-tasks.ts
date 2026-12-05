/** Live execution tasks. Shell IDs are the existing unified-exec session IDs (ADR 0070). */
export interface BackgroundTask {
  id: string;
  kind: 'shell' | 'agent';
  description: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  /** True when a shell was launched with a pseudo-terminal. */
  tty?: true;
  exitCode?: number;
  outputTail: string;
}

export interface BackgroundTaskStopOptions {
  /** Keep the stopped shell snapshot and observer event without delivering a parent message. */
  notifyParent?: boolean;
}

export interface BackgroundTaskEvent {
  type: 'task.started' | 'task.updated' | 'task.finished';
  task: BackgroundTask;
  parentSessionId?: string;
  /** Completion has already been delivered to the parent before observers are notified. */
  delivery?: 'steered' | 'queued';
  /** True when a foreground write_stdin call directly received the command's exit outcome. */
  foregroundConsumed?: true;
}
