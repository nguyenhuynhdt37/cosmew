/**
 * Gom các delta luồng `assistant.text` liên tiếp thành một lần ghi nối journal mỗi 250 ms
 * (flush ngay trước sự kiện không phải delta, tool dispatch, hoàn tất/thất bại, hủy bỏ
 * và tắt tiến trình). Thoát đột ngột có thể làm mất đúng một lô văn bản chưa commit.
 */
const TEXT_DELTA_FLUSH_INTERVAL_MS = 250;
const TEXT_DELTA_FLUSH_CHARS = 32 * 1024;

/**
 * Buffer gom nhóm cho các delta `assistant.text` đang streaming. Giữ tần suất ghi nối journal SQLite
 * tối đa mỗi 250 ms hoặc 32 Ki code unit đồng thời flush tất định tại các điểm giao vòng đời.
 */
export class JournalTextBuffer {
  private pendingText = '';
  private flushDeadline = 0;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private readonly onAbortFlush = () => {
    this.flushSafe();
  };
  private readonly onProcessExitFlush = () => {
    this.flushSafe();
  };

  constructor(
    private readonly hasRecorder: () => boolean,
    private readonly canPersist: () => boolean,
    private readonly writeText: (text: string) => void,
  ) {}

  attachLifecycle(signal: AbortSignal): void {
    signal.addEventListener('abort', this.onAbortFlush, {once: true});
    process.once('exit', this.onProcessExitFlush);
  }

  detachLifecycle(signal: AbortSignal): void {
    signal.removeEventListener('abort', this.onAbortFlush);
    process.removeListener('exit', this.onProcessExitFlush);
    this.clearTimer();
  }

  buffer(text: string): void {
    if (!text || !this.hasRecorder()) return;
    const now = performance.now();
    if (!this.pendingText) this.flushDeadline = now + TEXT_DELTA_FLUSH_INTERVAL_MS;
    this.pendingText += text;
    if (now >= this.flushDeadline || this.pendingText.length >= TEXT_DELTA_FLUSH_CHARS) {
      this.flush();
    } else if (this.flushTimer === undefined) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        this.flushSafe();
      }, TEXT_DELTA_FLUSH_INTERVAL_MS);
      this.flushTimer.unref?.();
    }
  }

  flush(): void {
    this.clearTimer();
    if (!this.pendingText) return;
    if (!this.canPersist()) {
      this.pendingText = '';
      return;
    }
    const text = this.pendingText;
    this.pendingText = '';
    this.writeText(text);
  }

  flushSafe(): void {
    try {
      this.flush();
    } catch {
      /* timer chạy nền, abort hoặc thoát tiến trình không được ném lỗi chưa bắt */
    }
  }

  private clearTimer(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
  }
}
