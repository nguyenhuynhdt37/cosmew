import type {CommandOutputChunk, HookRanEvent, ModelEvent, SubagentEvent, ToolCall} from '@cosmew/contracts';

/** Giới hạn đầu ra lệnh trực tiếp được đệm giữa tool và luồng sự kiện. */
const MAX_QUEUED_EVENTS = 128;
const MAX_QUEUED_BYTES = 64000;

/**
 * Tiến độ trực tiếp của các tool đang chạy (đầu ra lệnh và vòng đời/tiến độ subagent), phát ra giữa
 * sự kiện model và kết quả tool. Đầu ra lệnh có giới hạn: vượt ngưỡng thì delta chỉ bị bỏ khỏi luồng
 * trực tiếp; kết quả tool cuối cùng vẫn mang đầu ra đã giới hạn.
 */
export class ProgressQueue {
  private readonly events: ModelEvent[] = [];
  private queuedBytes = 0;
  private waiter?: () => void;

  get size(): number {
    return this.events.length;
  }

  publish(call: ToolCall, chunk: CommandOutputChunk): void {
    const bytes = Buffer.byteLength(chunk.text);
    if (this.queuedBytes + bytes > MAX_QUEUED_BYTES || this.events.length >= MAX_QUEUED_EVENTS) return;
    this.events.push({type: 'toolOutputDelta', callId: call.id, name: call.name, ...chunk});
    this.queuedBytes += bytes;
    this.wake();
  }

  publishSubagent(event: SubagentEvent): void {
    if (event.type === 'subagent.progress') {
      const existingIndex = this.events.findIndex(
        queued => queued.type === 'subagent.progress' && queued.callId === event.callId,
      );
      if (existingIndex >= 0) {
        this.events[existingIndex] = event;
        this.wake();
        return;
      }
      if (this.events.length >= MAX_QUEUED_EVENTS) return;
    }
    this.events.push(event);
    this.wake();
  }

  publishHook(event: HookRanEvent): void {
    if (this.events.length >= MAX_QUEUED_EVENTS) return;
    this.events.push(event);
    this.wake();
  }

  take(): ModelEvent {
    const next = this.events.shift()!;
    if (next.type === 'toolOutputDelta') this.queuedBytes -= Buffer.byteLength(next.text);
    return next;
  }

  /** Resolve khi có sự kiện xếp hàng hoặc gọi `wake()`. Chỉ đánh thức bên chờ mới nhất. */
  ready(): Promise<undefined> {
    return new Promise(resolve => {
      this.waiter = () => resolve(undefined);
      if (this.events.length) resolve(undefined);
    });
  }

  wake(): void {
    this.waiter?.();
  }

  clearWaiter(): void {
    this.waiter = undefined;
  }
}
