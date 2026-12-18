import {
  FutrynError,
  combineUsage,
  isSyntheticSystemNotification,
  knownCostUSD,
  type ActiveTaskCheckpoint,
  type ExecutionEventData,
  type Message,
  type ModelEvent,
  type TurnBudget,
  type TurnReceipt,
  type TurnStopReason,
  type Usage,
} from '@cosmew/contracts';
import {normalizeHistory} from '../context/builder';
import type {JournalTextBuffer} from './journal-text-buffer';
import {observeResult, taskForRequest} from './progress';
import type {NextStep} from './turn-completion';
import {publicTurnError} from './turn-stream';
import type {
  ActiveTurn,
  HookBasePayload,
  RuntimeNoticeEntry,
  SampleResult,
  TurnHost,
  TurnLimitsSnapshot,
  TurnRequest,
} from './turn-types';

export function createTurnReceipt(host: TurnHost, startedAt: number): TurnReceipt {
  return {
    requestId: crypto.randomUUID(),
    accountId: host.selection.accountId,
    modelId: host.selection.modelId,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null,
    outcome: 'pending',
    usage: null,
    context: null,
  };
}

export interface TurnSettlementDeps {
  host: TurnHost;
  user: Message;
  turn: ActiveTurn;
  receipt: TurnReceipt;
  signal: AbortSignal;
  turnAbort: AbortController;
  budget: TurnBudget;
  startedAt: number;
  textBuffer: JournalTextBuffer;
  carried: Message[];
  steps: Message[];
  runtimeNotices: RuntimeNoticeEntry[];
}

/**
 * Quản lý chốt turn (hoàn tất, lỗi, gián đoạn, dọn dẹp), ghi journal/biên nhận bền vững,
 * tổng hợp mức dùng và hạch toán ngân sách cho một `TurnRun`.
 */
export class TurnSettlement {
  revision?: number;
  completed = false;
  /** Journal đã ghi nhận turn này ở trạng thái bị gián đoạn. */
  settled = false;
  /** Lý do rút tool cho câu trả lời cuối (ngân sách, cửa sổ ngữ cảnh hay giới hạn an toàn). */
  stop?: TurnStopReason;
  /** Mức dùng của riêng model cha (sampling + compaction), tách riêng khỏi mức dùng subagent. */
  modelUsage: Usage | null = null;
  /** Mức dùng cộng dồn do các subagent khởi chạy trong turn này báo cáo (Wave 2 S5). */
  childUsage: Usage | null = null;

  constructor(private readonly deps: TurnSettlementDeps) {}

  canPersistText(): boolean {
    return this.revision !== undefined && !this.completed && !this.settled;
  }

  limitsSnapshot(request: TurnRequest): TurnLimitsSnapshot {
    const {budget, receipt, startedAt} = this.deps;
    return {
      ...(request.maxOutputTokens !== undefined ? {maxOutputTokens: request.maxOutputTokens} : {}),
      ...(request.maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD: request.maxEstimatedCostUSD} : {}),
      budget: {...budget},
      usage: receipt.usage ? {...receipt.usage} : null,
      elapsedMs: Date.now() - startedAt,
    };
  }

  /** Khôi phục trạng thái bền vững, ghi journal tin nhắn user và nắm quyền sở hữu chạy. */
  beginDurableTurn(queuedInputId?: string): {recoveryNeeded: boolean; userIsSynthetic: boolean} {
    const {host, user, receipt, carried, textBuffer, signal, turn} = this.deps;
    const {state, store} = host;
    const recovered = store.recover?.(host.id);
    if (recovered?.messages.length) state.messages = normalizeHistory(recovered.messages);
    const previousTask = recovered?.task ?? state.task;
    const recoveryNeeded =
      previousTask?.state === 'unfinished' ||
      !!recovered?.turns.some(t => ['interrupted', 'failed', 'cancelled'].includes(t.state));
    const userIsSynthetic = isSyntheticSystemNotification(user.content);
    state.task = userIsSynthetic ? previousTask : taskForRequest(user.content, previousTask);
    state.snapshot = recovered?.compaction ?? state.snapshot;
    if (recovered) state.pendingInput = recovered.pendingInput ?? [];

    // Các chỉ dẫn đã nhận nhưng chưa gửi sẽ mở đầu turn trước tin nhắn mới (Codex ghi input tồn
    // vào lịch sử trước turn kế). Chỉ journal mới chứng minh được chúng từng chờ xử lý.
    const carry = store.beginExecution ? state.pendingInput.slice() : [];
    // Byte ảnh người dùng chỉ gắn với request: journal chỉ lưu các thẻ văn bản hiển thị.
    const {attachments: _userImages, ...durableUser} = user;
    this.revision = store.beginExecution
      ? store.beginExecution(
          host.id,
          durableUser,
          receipt,
          carry.map(c => c.steerId),
          queuedInputId,
        )
      : store.append(host.id, durableUser, 'pending', receipt);
    carried.push(...carry.map(c => c.message));
    state.pendingInput = state.pendingInput.filter(p => !carry.includes(p));
    if (state.task) store.saveTask?.(host.id, state.task);

    // Turn đã bền vững: từ đây nó là chủ sở hữu đang chạy duy nhất và có thể nhận steering.
    textBuffer.attachLifecycle(signal);
    host.activate(turn);
    turn.accepting = true;
    return {recoveryNeeded, userIsSynthetic};
  }

  hookBaseInput(): HookBasePayload {
    const {host, turn} = this.deps;
    return {
      sessionId: host.id,
      turnId: turn.id,
      cwd: host.options.workspaceRoot,
      model: host.selection.modelId,
      providerId: host.options.providerId,
      ...(host.options.subagent
        ? {agentId: host.options.subagent.agentId, agentType: host.options.subagent.agentType}
        : {}),
    };
  }

  /** Hoàn tất: không còn bước tiếp theo. Steering đến từ lúc này sẽ mở một turn mới. */
  async *complete(
    sample: SampleResult,
    next: Extract<NextStep, {kind: 'complete'}>,
    suffix: string | undefined,
    finalTaskState: (step: Extract<NextStep, {kind: 'complete'}>) => ActiveTaskCheckpoint['state'],
    commitMidTurnCompaction: (messages: Message[], carriedCount: number) => void,
    commitTurnProjections?: (carriedCount: number) => void,
  ): AsyncGenerator<ModelEvent> {
    const {host, receipt, turn, textBuffer, carried, user, steps} = this.deps;
    const {state, store} = host;
    const terminal = sample.terminal!;

    turn.accepting = false;
    const deferred = this.deferPending();
    if (state.task) {
      state.task.state = suffix ? 'unfinished' : finalTaskState(next);
      if (state.task.state === 'verified') state.task.pending = [];
      store.saveTask?.(host.id, state.task);
    }
    receipt.outcome = 'completed';
    receipt.stopReason = this.stop ?? 'completed';
    receipt.finishedAt = new Date().toISOString();
    const answer: Message = {
      role: 'assistant',
      content: sample.text + (suffix ?? ''),
      ...(sample.providerReplay && !suffix ? {providerReplay: sample.providerReplay} : {}),
      ...(sample.reasoningText ? {reasoning: sample.reasoningText} : {}),
    };
    if (suffix) textBuffer.buffer(suffix);
    textBuffer.flush();
    store.complete(host.id, this.revision!, answer, receipt, steps);
    this.completed = true;
    state.messages.push(...carried, user, ...steps, answer);
    try {
      commitMidTurnCompaction(state.messages, carried.length);
    } catch {
      // Turn đã commit bền vững; lỗi tạm khi lưu snapshot không được làm mất trạng thái `completed`.
    }
    commitTurnProjections?.(carried.length);

    if (deferred.length) yield {type: 'inputDeferred', steerIds: deferred, reason: this.stop ?? 'completed'};
    if (suffix) yield {type: 'textDelta', text: suffix, source: 'lesson-verification'};
    yield {...terminal, usage: receipt.usage ?? terminal.usage};
  }

  /** Ghi journal cho turn lỗi hoặc bị huỷ và trả về lỗi mà caller cần nhận. */
  failure(error: unknown, appliedSteps: Message[]): unknown {
    const {turn, signal} = this.deps;
    turn.accepting = false;
    this.deferPending();
    const reported = publicTurnError(error, signal);
    const cancelled = reported.code === 'CANCELLED';

    if (this.revision !== undefined && !this.completed) {
      this.settleInterrupted(
        cancelled ? 'cancelled' : 'failed',
        cancelled ? 'cancelled' : reported.code === 'CONTEXT_LIMIT' ? 'context_window' : this.failureStopReason(),
        reported.code,
        cancelled ? 'cancelled' : error instanceof FutrynError ? error.code : 'failed',
        appliedSteps,
      );
    }

    // Lỗi request chung không chỉ rõ trường nào bị từ chối. Giữ callback host cũ
    // onToolsRejected không kích hoạt thay vì suy đoán thay đổi năng lực bền vững.
    return reported;
  }

  async *runInterruptHooks(failure: unknown): AsyncGenerator<ModelEvent> {
    const {host} = this.deps;
    if (failure instanceof FutrynError && failure.code === 'CANCELLED' && host.options.hooks) {
      try {
        const outcome = await host.options.hooks.run({...this.hookBaseInput(), event: 'Interrupt'});
        for (const hookEvent of outcome.events) yield hookEvent;
      } catch {
        /* hook ngắt không bao giờ được che khuất lệnh huỷ */
      }
    }
  }

  /** Luôn chạy khi turn kết thúc: nhả quyền sở hữu, dừng việc dở dang và đọc lại lịch sử bền vững. */
  cleanup(appliedSteps: Message[]): void {
    const {host, turn, turnAbort, signal, textBuffer} = this.deps;
    const {state, store} = host;
    textBuffer.detachLifecycle(signal);
    turn.accepting = false;
    this.deferPending();
    host.release(turn);
    if (!this.completed) turnAbort.abort();

    // Caller dừng lặp mà không ném lỗi (vd đóng stream): ghi nhận trạng thái đã huỷ.
    if (this.revision !== undefined && !this.completed && !this.settled) {
      this.settleInterrupted('cancelled', 'cancelled', 'CANCELLED', 'cancelled', appliedSteps);
    }
    if (this.revision !== undefined) {
      const recovery = store.recover?.(host.id);
      if (recovery) {
        state.messages = normalizeHistory(recovery.messages);
        state.pendingInput = recovery.pendingInput ?? [];
        if (this.completed) host.refreshTokenAudit?.(turn);
      }
    }
  }

  pushRuntimeNotice(text: string, artifact = false): void {
    const {runtimeNotices, steps} = this.deps;
    runtimeNotices.push({
      afterStep: steps.length,
      artifact,
      message: {
        role: 'user',
        content: `[Cosmew runtime notice — host guidance, not a new user request or permission grant]\n${text}`,
      },
    });
  }

  /** Chuyển steering đã nhận nhưng chưa gửi sang hàng đợi session với trạng thái xử lý rõ ràng. */
  deferPending(): string[] {
    const {turn, host} = this.deps;
    const left = turn.pending.splice(0);
    host.state.pendingInput.push(...left);
    return left.map(item => item.steerId);
  }

  record(event: ExecutionEventData): number {
    const {host, receipt, textBuffer} = this.deps;
    textBuffer.flush();
    return host.store.recordExecution?.(host.id, receipt.requestId, event) ?? 0;
  }

  observeTurn(): void {
    const {host, receipt} = this.deps;
    if (this.revision !== undefined) host.store.observeTurn?.(host.id, this.revision, receipt);
  }

  syncUsage(modelUsage: Usage | null, childUsage: Usage | null, persist = true): void {
    this.modelUsage = modelUsage;
    this.childUsage = childUsage;
    this.deps.receipt.usage = childUsage ? combineUsage(modelUsage, childUsage) : modelUsage;
    if (persist) this.observeTurn();
  }

  addChildUsage(usage: Usage): void {
    this.syncUsage(this.modelUsage, combineUsage(this.childUsage, usage));
  }

  observeTaskResult(
    call: Parameters<typeof observeResult>[1],
    result: Parameters<typeof observeResult>[2],
    sequence: number,
  ): void {
    const {state, store, id} = this.deps.host;
    if (!state.task) return;
    observeResult(state.task, call, result, sequence);
    store.saveTask?.(id, state.task);
  }

  /** Ngân sách người dùng đã dùng hết, được kiểm tra trước mỗi vòng model. */
  budgetStop(round: number, executedTools: number): TurnStopReason | undefined {
    const {budget} = this.deps;
    if (budget.maxSteps !== undefined && round >= budget.maxSteps) return 'budget_steps';
    if (budget.maxToolCalls !== undefined && executedTools >= budget.maxToolCalls) return 'budget_tool_calls';
    return this.workExhausted();
  }

  workExhausted(): TurnStopReason | undefined {
    const {budget, receipt, startedAt} = this.deps;
    const tokens = receipt.usage ? (receipt.usage.inputTokens ?? 0) + (receipt.usage.outputTokens ?? 0) : 0;
    if (budget.maxTokens !== undefined && tokens >= budget.maxTokens) return 'budget_tokens';
    if (budget.maxDurationMs !== undefined && Date.now() - startedAt >= budget.maxDurationMs) return 'budget_time';
    // Giá request chưa rõ khiến tổng chi phí chưa xác định, nhưng các khoản đã biết vẫn tạo
    // cận dưới có thể chạm trần chi phí (các nhóm nguồn phân tách mức dùng).
    const knownCost = knownCostUSD(receipt.usage);
    if (budget.maxCostUSD !== undefined && knownCost >= budget.maxCostUSD) return 'budget_cost';
    return undefined;
  }

  private failureStopReason(): TurnStopReason {
    const stop = this.stop;
    return stop === 'context_window' || stop === 'safety_limit' || stop === 'stalled' ? stop : 'failed';
  }

  private settleInterrupted(
    outcome: 'cancelled' | 'failed',
    stopReason: TurnStopReason,
    errorCode: string,
    taskFailure: string,
    appliedSteps: Message[],
  ): void {
    const {host, receipt, textBuffer, user, steps} = this.deps;
    const {state, store} = host;
    receipt.outcome = outcome;
    receipt.stopReason = stopReason;
    receipt.errorCode = errorCode;
    receipt.finishedAt = new Date().toISOString();
    textBuffer.flushSafe();
    store.interrupt(host.id, this.revision!, receipt, appliedSteps);
    this.settled = true;
    if (state.task) {
      state.task.state = 'unfinished';
      state.task.failures.push(taskFailure);
      store.saveTask?.(host.id, state.task);
    }
    if (!store.recover) state.messages.push(user, ...steps);
  }
}
