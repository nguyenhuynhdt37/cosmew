/** Các tác vụ thực thi trực tiếp. Shell ID chính là session ID unified-exec hiện có (ADR 0070). */
export interface BackgroundTask {
  id: string;
  kind: 'shell' | 'agent';
  description: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  /** True khi shell được khởi chạy với pseudo-terminal. */
  tty?: true;
  exitCode?: number;
  outputTail: string;
}

export interface BackgroundTaskStopOptions {
  /** Giữ snapshot shell đã dừng và sự kiện observer mà không gửi tin nhắn về tiến trình cha. */
  notifyParent?: boolean;
}

export interface BackgroundTaskEvent {
  type: 'task.started' | 'task.updated' | 'task.finished';
  task: BackgroundTask;
  parentSessionId?: string;
  /** Trạng thái hoàn tất đã được gửi về tiến trình cha trước khi thông báo cho các observer. */
  delivery?: 'steered' | 'queued';
  /** True khi một lời gọi write_stdin tiền cảnh nhận trực tiếp kết quả thoát của lệnh. */
  foregroundConsumed?: true;
}
