/**
 * Coalesce consecutive `assistant.text` stream deltas into one journal append per 250 ms
 * (flushed immediately before non-delta events, tool dispatch, completion/failure, cancellation
 * and process shutdown). An abrupt exit can lose the one uncommitted text batch.
 */
const TEXT_DELTA_FLUSH_INTERVAL_MS = 250;
const TEXT_DELTA_FLUSH_CHARS = 32 * 1024;

/**
 * Coalescing buffer for streamed `assistant.text` deltas. Keeps SQLite journal appends bounded to
 * at most once every 250 ms or 32 Ki code units while flushing deterministically at lifecycle seams.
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
      /* background timer, abort or process exit must not throw unhandled */
    }
  }

  private clearTimer(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
  }
}
