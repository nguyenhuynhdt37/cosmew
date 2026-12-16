import {
  type Attachment,
  FutrynError,
  toolResultSchema,
  withReadVisibility,
  type ExecutionEventData,
  type Message,
  type ModelEvent,
  type ToolCall,
  type ToolDescriptor,
  type ToolPort,
  type ToolResult,
  type TurnBudget,
  type TurnStopReason,
} from '@cosmew/contracts';
import type {ProgressQueue} from './progress-queue';
import type {ReadInvocation} from '../context/read-visibility';
import {
  applyWriteDenial,
  executionLockMode,
  lockPath,
  markUnchangedResult,
  resolveToolRefusal,
  stable,
  toolErrorResult,
  toolMessage,
  withoutAttachments,
  type InFlight,
  type WriteDenialState,
} from './tool-locks';
import {ExecutionGate} from './tool-runtime';

export {stable, toolMessage, withoutAttachments, type InFlight};

export interface TurnToolsOptions {
  port?: ToolPort;
  readElision?: boolean;
  sessionId?: string;
  workspaceRoot?: string;
  budget: TurnBudget;
  /** Signal của turn: huỷ cả các lệnh đang chờ và đang chạy. */
  signal: AbortSignal;
  progress: ProgressQueue;
  parallelSlots: number;
  /** Ghi nối vào journal thực thi; trả về số thứ tự của event. */
  record(event: ExecutionEventData): number;
  /** Ngân sách thời gian, token hoặc chi phí đã cạn, nếu có. */
  workExhausted(): TurnStopReason | undefined;
  /** Lưu bền vững media của kết quả tách riêng khỏi journal (ADR 0041). */
  saveAttachments?(callId: string, attachments: Attachment[]): void;
  /** Gọi sau khi mỗi kết quả được ghi journal (theo dõi tiến độ tác vụ). */
  onSettled(call: ToolCall, result: ToolResult, sequence: number): void;
}

/**
 * Thực thi tool cho một turn (Codex `ToolCallRuntime`). Mọi lời gọi qua `run`: ngân sách
 * người dùng, ToolPort (bộ quyền), ghi journal và kiểm tra đọc lại.
 */
export class TurnTools {
  /** Các lệnh đã thực chạy trong turn; lệnh bị từ chối do vượt ngân sách không tính. */
  executed = 0;
  readonly outcomes = new Map<string, ToolResult>();
  /** Các call id đã được ghi xuống journal. */
  readonly journalCalls = new Set<string>();
  /** Lệnh ghi có thể đã sửa file; turn bị gián đoạn vẫn giữ chúng trong lịch sử. */
  readonly appliedSteps: Message[] = [];
  /** Theo dõi từ chối ghi phạm vi turn (toàn cục hoặc theo đường dẫn đích đã chuẩn hoá). */
  private readonly denials: WriteDenialState = {
    globalWriteDenied: false,
    deniedWritePaths: new Set<string>(),
    deniedWriteTargets: new Map<string, string>(),
  };
  /** Kết quả đọc thành công theo tool + tham số để phát hiện đọc lại nội dung không đổi. */
  private readonly seen = new Map<string, {fingerprint: string; message: Message}>();
  private readonly repeatedReads = new WeakSet<ToolResult>();
  private readonly gate: ExecutionGate;
  private workspaceRoot?: string;
  private readonly schemaOrder = new Map<string, ToolDescriptor>();
  private microtaskDescriptors?: Map<string, ToolDescriptor>;

  constructor(private readonly options: TurnToolsOptions) {
    this.gate = new ExecutionGate(options.parallelSlots);
    this.workspaceRoot = options.workspaceRoot;
  }

  /** Bằng true khi lệnh từ chối ghi toàn cục (cả turn) đang có hiệu lực. */
  get writeDenied(): boolean {
    return this.denials.globalWriteDenied;
  }

  /** Bằng true khi ít nhất một đường dẫn ghi cụ thể bị từ chối trong turn này. */
  hasDeniedWritePaths(): boolean {
    return this.denials.deniedWritePaths.size > 0;
  }

  /** Bằng true khi việc ghi vào `path` đang bị từ chối trong turn (toàn cục hoặc theo đích). */
  isPathWriteDenied(path: string): boolean {
    if (this.denials.globalWriteDenied) return true;
    if (this.denials.deniedWritePaths.size === 0) return false;
    const key = lockPath(path, this.workspaceRoot ?? process.cwd());
    return key !== undefined && this.denials.deniedWritePaths.has(key);
  }

  /** Gắn thư mục gốc từ ngữ cảnh dự án trước khi gọi model lần đầu. */
  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  /** Xoá trạng thái từ chối ghi cấp turn khi có chỉ dẫn steering thật từ người dùng. */
  clearWriteDenial(): void {
    this.denials.globalWriteDenied = false;
    this.denials.deniedWritePaths.clear();
    this.denials.deniedWriteTargets.clear();
  }

  /**
   * Chỉ bằng chứng đầy đủ còn trong request gửi đi mới hợp lệ để lược bỏ; tóm tắt hay trang cắt không thay thế kết quả gốc.
   * Trạng thái archive có thể đổi; nếu thiếu bằng chứng đầy đủ, hãy gửi lại bản đọc mới.
   */
  retainVisibleEvidence(history: Message[]): void {
    if (this.seen.size === 0) return;
    const visible = new Map<string | undefined, Message>();
    for (const m of history) {
      if (m.role === 'tool') visible.set(m.toolCallId, m);
    }
    for (const [key, entry] of this.seen) {
      const message = visible.get(entry.message.toolCallId);
      if (
        !message ||
        message.content !== entry.message.content ||
        stable(message.attachments) !== stable(entry.message.attachments)
      )
        this.seen.delete(key);
    }
  }

  /** Giữ ổn định thứ tự chèn schema qua các vòng; descriptor trực tiếp luôn thắng, kể cả bản thay MCP. */
  orderToolSchemas(live: ToolDescriptor[]): ToolDescriptor[] {
    const current = new Set(live.map(tool => tool.name));
    for (const [name] of this.schemaOrder) if (!current.has(name)) this.schemaOrder.delete(name);
    for (const tool of live) this.schemaOrder.set(tool.name, tool);
    return [...this.schemaOrder.values()];
  }

  private descriptor(call: ToolCall) {
    if (!this.microtaskDescriptors) {
      const list = this.options.port?.descriptors();
      if (!list) return undefined;
      const map = new Map<string, ToolDescriptor>();
      for (const d of list) map.set(d.name, d);
      this.microtaskDescriptors = map;
      queueMicrotask(() => {
        this.microtaskDescriptors = undefined;
      });
    }
    return this.microtaskDescriptors.get(call.name);
  }

  recordCall(call: ToolCall): void {
    if (this.journalCalls.has(call.id)) return;
    this.options.record({type: 'tool.call', call});
    this.journalCalls.add(call.id);
  }

  async run(call: ToolCall, toolSignal?: AbortSignal, read?: ReadInvocation): Promise<ToolResult> {
    this.recordCall(call);
    const descriptor = this.descriptor(call);
    const refusal = resolveToolRefusal(call, descriptor, {
      budget: this.options.budget,
      executed: this.executed,
      workExhausted: this.options.workExhausted,
      denials: this.denials,
      workspaceRoot: this.workspaceRoot,
    });
    if (refusal) {
      this.settle(call, refusal);
      return refusal;
    }

    this.executed++;
    const capability = descriptor?.capability;
    const started = Date.now();
    this.options.record({
      type: 'tool.intent',
      callId: call.id,
      executionId: crypto.randomUUID(),
      capability: capability ?? 'unknown',
    });

    let result: ToolResult;
    try {
      const invoke = (bound: ToolCall) =>
        this.options.port!.invoke(
          bound,
          toolSignal,
          chunk => this.options.progress.publish(call, chunk),
          event =>
            event.type === 'hook.ran'
              ? this.options.progress.publishHook(event)
              : this.options.progress.publishSubagent(event),
        );
      const {sessionId} = this.options;
      const output = await (read && sessionId
        ? withReadVisibility(call, sessionId, read.snapshot, invoke)
        : invoke(call));
      result = toolResultSchema.parse(output);
      if (result.callId !== call.id || result.name !== call.name) throw new FutrynError('PROTOCOL');
      if (!toolSignal?.aborted) read?.complete(result);
    } catch (error) {
      // Codex trả lời lệnh bị huỷ là "aborted by user after Xs". Cosmew không thể chắc lệnh bị ngắt
      // chưa tạo tác động nào, nên kết quả được giữ rõ là chưa xác định.
      const seconds = Math.max(0.1, (Date.now() - started) / 1000).toFixed(1);
      const unknown = toolErrorResult(
        call,
        'EXECUTION_UNKNOWN',
        `Execution was interrupted after ${seconds}s without a confirmed outcome. Inspect current state before another mutation; do not replay this call or restore its approval.`,
      );
      if (capability === 'fs.write') {
        this.appliedSteps.push({role: 'assistant', content: '', toolCalls: [call]}, toolMessage(call, unknown));
      }
      try {
        this.settle(call, unknown);
      } catch {
        /* Bước kết thúc journal vẫn đánh dấu turn bị gián đoạn. */
      }
      throw error;
    }

    if (capability === 'fs.write' && result.status !== 'denied') {
      this.appliedSteps.push({role: 'assistant', content: '', toolCalls: [call]}, toolMessage(call, result));
    }
    if (result.status === 'ok' && capability === 'fs.read' && this.repeatedRead(call, result)) {
      if (this.options.readElision && call.name === 'read') this.repeatedReads.add(result);
      else result = markUnchangedResult(result);
    }
    // Thu hồi chỉ vô hiệu hoá lần duyệt này. Lệnh gọi model mới vẫn phải qua
    // policy/duyệt quyền lại từ đầu và không cấp phép chạy lại lệnh cũ.
    if (capability === 'fs.write' && result.status === 'denied' && result.code !== 'APPROVAL_REVOKED') {
      applyWriteDenial(this.denials, call, descriptor, result, this.workspaceRoot);
    }
    this.settle(call, result);
    return result;
  }

  /** Đợi slot thực thi cùng mọi khoá file xung đột rồi mới chạy lời gọi. */
  dispatch(call: ToolCall, read?: ReadInvocation): InFlight {
    const {signal} = this.options;
    const settled = (async () => {
      let release: (() => void) | undefined;
      try {
        const lock = executionLockMode(call, this.descriptor(call), this.workspaceRoot);
        release = await this.gate.acquire(lock, signal);
      } catch {
        /* bị huỷ khi đang xếp hàng */
      }
      if (!release || signal.aborted) {
        release?.();
        // Codex aborted_before_dispatch: chưa chạy gì nên kết quả là chắc chắn, không mơ hồ.
        const aborted = toolErrorResult(
          call,
          'CANCELLED',
          'aborted before dispatch: the turn was cancelled before this call started. Nothing was run.',
        );
        try {
          this.settle(call, aborted);
        } catch {
          /* khôi phục báo lệnh gọi này chưa thực thi */
        }
        return {result: aborted, error: new FutrynError('CANCELLED')};
      }
      try {
        return {result: await this.run(call, signal, read)};
      } catch (error) {
        const result =
          this.outcomes.get(call.id) ??
          toolErrorResult(call, 'EXECUTION_UNKNOWN', 'Execution was interrupted without a confirmed outcome.');
        return {result, error};
      } finally {
        release();
      }
    })();
    return {call, settled};
  }

  /** Codex `drain_in_flight`: trả kết quả theo thứ tự model xuất, xen kẽ output lệnh trực tiếp. */
  async *drain(flights: InFlight[]): AsyncGenerator<ModelEvent, {results: ToolResult[]; failure?: unknown}> {
    const {progress} = this.options;
    const results: ToolResult[] = [];
    let failure: unknown;
    try {
      for (const flight of flights) {
        let outcome: {result: ToolResult; error?: unknown} | undefined;
        void flight.settled.then(value => {
          outcome = value;
          progress.wake();
        });
        while (!outcome || progress.size) {
          if (progress.size) {
            yield progress.take();
            continue;
          }
          await progress.ready();
        }
        results.push(outcome.result);
        failure ??= outcome.error;
        yield {type: 'toolResult', result: withoutAttachments(outcome.result)};
      }
      return {results, failure};
    } finally {
      progress.clearWaiter();
    }
  }

  /** Theo dõi tiến độ độc lập với cách hiển thị trang đọc lặp. */
  wasUnchanged(result: ToolResult): boolean {
    return this.repeatedReads.has(result) || result.content.startsWith('[unchanged]');
  }

  private repeatedRead(call: ToolCall, result: ToolResult): boolean {
    const key = call.name + '\0' + stable(call.input);
    // Tệp đính kèm là phần nội dung đã đọc: ảnh thay đổi dù tóm tắt giống vẫn không phải không đổi.
    const fingerprint =
      (result.evidenceDigest ?? result.content) + '\0' + stable(result.attachments) + '\0' + !!result.truncated;
    if (this.seen.get(key)?.fingerprint === fingerprint) return true;
    this.seen.set(key, {fingerprint, message: toolMessage(call, result)});
    return false;
  }

  private settle(call: ToolCall, result: ToolResult): void {
    this.microtaskDescriptors = undefined;
    this.outcomes.set(call.id, result);
    // Media được lưu tách khỏi journal và chịu giới hạn bởi store (ADR 0041).
    if (result.attachments?.length) this.options.saveAttachments?.(call.id, result.attachments);
    const sequence = this.options.record({type: 'tool.result', result: withoutAttachments(result)});
    this.options.onSettled(call, result, sequence);
  }
}
