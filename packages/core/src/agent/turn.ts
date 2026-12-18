import {
  FutrynError,
  combineUsage,
  isSyntheticSystemNotification,
  readOptimizationFlags,
  type Message,
  type ModelEvent,
  type TurnBudget,
  type TurnReceipt,
} from '@cosmew/contracts';
import {JournalTextBuffer} from './journal-text-buffer';
import {ProgressQueue} from './progress-queue';
import {TurnCompletion, sampleAssistantMessage} from './turn-completion';
import {TurnProjector} from './turn-projector';
import {TurnSampler} from './turn-sampler';
import {TurnSettlement, createTurnReceipt} from './turn-settlement';
import {deliverTurnSteering, markNonPreemptivePending} from './turn-stream';
import {TurnTools} from './turn-tools';
import {
  SAFETY_LIMITS,
  type ActiveTurn,
  type PreparedRequest,
  type RuntimeNoticeEntry,
  type TurnHost,
  type TurnRequest,
  type TurnSharedContext,
} from './turn-types';

export {markNonPreemptivePending};

const OUTPUT_CONTINUATIONS = 2;
const MAX_EMPTY_PAUSE_TURNS = 2;
const OUTPUT_CONTINUATION_NOTICE =
  'The previous response reached its output limit. Continue from the point where it stopped. Keep any completed tool results and avoid repeating work already done.';

/**
 * Một turn của hội thoại (Codex `run_turn`). Điều phối vòng đời turn, chuyển phát steering,
 * các vòng stream/tool qua `TurnSampler`, dựng request ổn định tiền tố qua `TurnProjector`,
 * cổng hoàn tất qua `TurnCompletion` và chốt turn/hạch toán ngân sách qua `TurnSettlement`.
 */
export class TurnRun {
  readonly receipt: TurnReceipt;
  private readonly turn: ActiveTurn;
  private readonly turnAbort = new AbortController();
  private readonly signal: AbortSignal;
  private readonly budget: TurnBudget;
  private readonly startedAt = Date.now();
  private readonly progress = new ProgressQueue();
  private readonly tools: TurnTools;
  private readonly flags = readOptimizationFlags();

  /** Input đã nhận nhưng chưa gửi từ các turn trước dùng để mở đầu turn này. */
  private carried: Message[] = [];
  /** Các vòng tool của turn: message tool call của assistant, kết quả tool và steering đã gửi. */
  private readonly steps: Message[] = [];
  private readonly deliveredSteering = new Set<string>();
  /**
   * Thông báo runtime trong turn neo vào một vị trí của `this.steps`. Đặt ngoài `instructions`
   * giúp giữ tiền tố KV-cache qua các vòng mà không làm bẩn lịch sử SQLite bền vững.
   */
  private readonly runtimeNotices: RuntimeNoticeEntry[] = [];
  /** Khác undefined khi một hook vòng đời chặn turn này trước bước lấy mẫu model. */
  private promptHookBlocked?: string;
  /** Các event compaction và startup hook xếp hàng chờ phát trước request model kế tiếp. */
  private notices: ModelEvent[] = [];

  private readonly textBuffer: JournalTextBuffer;
  private readonly settlement: TurnSettlement;
  private readonly completion: TurnCompletion;
  private readonly sampler: TurnSampler;
  private readonly projector: TurnProjector;

  constructor(
    private readonly host: TurnHost,
    private readonly user: Message,
    private readonly request: TurnRequest,
  ) {
    this.signal = request.signal ? AbortSignal.any([request.signal, this.turnAbort.signal]) : this.turnAbort.signal;
    this.budget = host.options.budget?.() ?? {};
    this.receipt = createTurnReceipt(host, this.startedAt);
    this.turn = {
      id: this.receipt.requestId,
      accepting: false,
      pending: [],
      addUsage: usage => this.settlement.addChildUsage(usage),
      limits: () => this.settlement.limitsSnapshot(this.request),
      inTurnMessages: () => [...this.host.state.messages, ...this.carried, this.user, ...this.steps],
    };
    this.textBuffer = new JournalTextBuffer(
      () => !!host.store.recordExecution,
      () => this.settlement.canPersistText(),
      text => {
        host.store.recordExecution?.(host.id, this.receipt.requestId, {type: 'assistant.text', text});
      },
    );
    this.settlement = new TurnSettlement({
      host,
      user,
      turn: this.turn,
      receipt: this.receipt,
      signal: this.signal,
      turnAbort: this.turnAbort,
      budget: this.budget,
      startedAt: this.startedAt,
      textBuffer: this.textBuffer,
      carried: this.carried,
      steps: this.steps,
      runtimeNotices: this.runtimeNotices,
    });
    const shared: TurnSharedContext = {
      host,
      turnId: this.receipt.requestId,
      user,
      request,
      signal: this.signal,
      turnAbort: this.turnAbort,
      budget: this.budget,
      flags: this.flags,
      turn: this.turn,
      receipt: this.receipt,
      progress: this.progress,
      startedAt: this.startedAt,
      hookBaseInput: () => this.settlement.hookBaseInput(),
      getStop: () => this.settlement.stop,
      setStop: reason => void (this.settlement.stop = reason),
      record: event => this.settlement.record(event),
      observeTurn: () => this.settlement.observeTurn(),
      pushRuntimeNotice: (text, artifact) => this.settlement.pushRuntimeNotice(text, artifact),
      pushSteps: (...messages) => this.steps.push(...messages),
      workExhausted: () => this.settlement.workExhausted(),
    };
    this.completion = new TurnCompletion({
      ...shared,
      getTools: () => this.tools,
      getWindow: () => this.projector.usableWindow,
      getDeliveredSteering: () => this.deliveredSteering,
      budgetStop: round => this.settlement.budgetStop(round, this.tools.executed),
      takeStagnationAction: () => this.sampler.takeStagnationAction(),
    });
    const configuredSlots = host.options.parallelSlots?.();
    this.tools = new TurnTools({
      port: host.tools,
      readElision: this.flags.readElision,
      sessionId: host.id,
      budget: this.budget,
      workspaceRoot: host.options.workspaceRoot,
      signal: this.signal,
      progress: this.progress,
      parallelSlots:
        configuredSlots === undefined || !Number.isFinite(configuredSlots)
          ? SAFETY_LIMITS.parallelTools
          : Math.max(1, Math.floor(configuredSlots)),
      record: shared.record,
      workExhausted: shared.workExhausted,
      onSettled: (call, result, sequence) => this.settlement.observeTaskResult(call, result, sequence),
      saveAttachments: (callId, attachments) => host.store.saveAttachments?.(host.id, callId, attachments),
    });
    this.projector = new TurnProjector({
      ...shared,
      tools: this.tools,
      lessons: this.completion.lessons,
      carried: this.carried,
      steps: this.steps,
      runtimeNotices: this.runtimeNotices,
      deliveredSteering: this.deliveredSteering,
      anchorNotice: (message, persist) =>
        this.runtimeNotices.push({
          afterStep: this.steps.length,
          message,
          artifact: false,
          ...(persist ? {persist} : {}),
        }),
      pushNotices: (...events) => this.notices.push(...events),
      getLessonCorrection: () => this.completion.lessonCorrectionText,
      clearLessonCorrection: () => this.completion.clearLessonCorrection(),
      addCompactionUsage: usage =>
        this.settlement.syncUsage(combineUsage(this.settlement.modelUsage, usage), this.settlement.childUsage),
      onCompacted: () => {
        this.receipt.responseContext = null;
        this.settlement.observeTurn();
      },
    });
    this.sampler = new TurnSampler({
      ...shared,
      tools: this.tools,
      textBuffer: this.textBuffer,
      getMaxOutputTokens: () => this.projector.maxOutputTokenLimit,
      getModelWindow: () => this.projector.modelWindowSize,
      getModelUsage: () => this.settlement.modelUsage,
      recordModelUsage: (usageBefore, usage) =>
        this.settlement.syncUsage(combineUsage(usageBefore, usage), this.settlement.childUsage, false),
      hasChildUsage: () => this.settlement.childUsage !== null,
      onMeasuredUsage: (inputTokens, outputTokens, cacheReadTokens) =>
        this.projector.noteMeasuredUsage(inputTokens, outputTokens, cacheReadTokens),
      onToolHeader: header => this.projector.noteToolHeader(header),
      onLessonNoticeShown: ({message, ids, correction}) => {
        this.runtimeNotices.push({
          afterStep: this.steps.length,
          message,
          artifact: false,
          persist: {kind: 'lesson'},
        });
        this.completion.lessons?.markShown(ids);
        if (correction) this.completion.clearLessonCorrection();
      },
    });
  }

  async *run(): AsyncGenerator<ModelEvent> {
    try {
      yield* this.loop();
    } catch (error) {
      const failure = this.settlement.failure(error, this.tools.appliedSteps);
      yield* this.settlement.runInterruptHooks(failure);
      throw failure;
    } finally {
      this.settlement.cleanup(this.tools.appliedSteps);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Vòng lặp chính

  private async *loop(): AsyncGenerator<ModelEvent> {
    await this.begin();
    if (this.promptHookBlocked !== undefined) {
      yield* this.flushNotices();
      const err = new FutrynError('POLICY');
      err.message = this.promptHookBlocked;
      throw err;
    }

    // Mỗi lượt lặp = một request model. `round` đếm phản hồi hoàn tất (ngân sách bước người dùng);
    // `attempt` đếm số lần thử lại stream của lượt hiện tại.
    let outputContinuations = 0;
    let emptyPauseTurns = 0;
    let recoveredOverflow = false;
    let forceCompaction = false;
    let rejectedContext: PreparedRequest['context'] | undefined;

    for (let round = 0, attempt = 0, requests = 0; ; requests++) {
      this.settlement.stop ??= this.settlement.budgetStop(round, this.tools.executed);
      // Bất biến Codex run_turn + tái dựng journal: steering đang chờ chỉ được đẩy vào lịch sử
      // trước các request không phải đầu tiên (`requests > 0`), khớp `reconstructTurn()` và
      // `retractQueuedInput()` để steering xếp trước request 0 không bị mất hay phát lại.
      const shouldDeliverPending = () => requests > 0 && this.turn.pending.length > 0;
      if (shouldDeliverPending()) {
        if (this.turn.pending.some(item => !isSyntheticSystemNotification(item.message.content))) {
          outputContinuations = 0;
        }
        yield* this.deliverSteering();
      }

      const prepared = await this.projector.prepareRequest(round, forceCompaction);
      forceCompaction = false;
      yield* this.flushNotices();
      // Input nhận được trong lúc chuẩn bị request này được gửi kèm luôn, giữ thứ tự trong
      // journal (steering trước request không phải đầu) khớp hoàn toàn với thứ tự model thấy.
      if (shouldDeliverPending()) {
        requests--;
        continue;
      }
      if (rejectedContext && prepared.context.estimateTokens >= rejectedContext.estimateTokens) {
        throw new FutrynError('CONTEXT_LIMIT');
      }
      rejectedContext = undefined;

      const sample = yield* this.sampler.sample(prepared, requests, round);

      if (sample.streamError !== undefined) {
        if (sample.streamError instanceof FutrynError && sample.streamError.code === 'CONTEXT_LIMIT') {
          if (
            recoveredOverflow ||
            this.host.options.autoCompact?.() === false ||
            sample.terminal ||
            sample.text ||
            sample.reasoned ||
            sample.providerReplay ||
            sample.calls.length
          )
            throw sample.streamError;
          recoveredOverflow = true;
          forceCompaction = true;
          rejectedContext = prepared.context;
          continue;
        }
        yield* this.sampler.prepareRetry(sample, attempt);
        attempt++;
        continue;
      }
      if (sample.preempted) {
        // Codex try_run_sampling_request khi bị ngắt: cần gọi tiếp, input chờ được đẩy ở lượt sau.
        if (sample.text || sample.reasoned) yield {type: 'responseDiscarded', reason: 'preempted'};
        attempt = 0;
        round++;
        continue;
      }
      attempt = 0;
      round++;

      if (sample.calls.length || sample.text.trim() || sample.providerReplay) emptyPauseTurns = 0;
      else if (sample.terminal?.endTurn === false && ++emptyPauseTurns > MAX_EMPTY_PAUSE_TURNS)
        throw new FutrynError('PROTOCOL');

      if (sample.terminal?.finishReason === 'length') {
        // Giữ các đoạn output chỉ chứa văn bản cho request tiếp theo và câu trả lời đang stream.
        if (!sample.calls.length && (sample.text || sample.providerReplay)) {
          this.steps.push(sampleAssistantMessage(sample));
        }
        if (this.settlement.stop || outputContinuations++ >= OUTPUT_CONTINUATIONS)
          throw new FutrynError('OUTPUT_LIMIT');
        this.settlement.pushRuntimeNotice(OUTPUT_CONTINUATION_NOTICE);
        continue;
      }
      outputContinuations = 0;

      const resolution = yield* this.completion.resolve(sample, prepared, round);
      if (resolution.kind === 'follow-up') continue;
      yield* this.settlement.complete(
        sample,
        resolution.next,
        resolution.suffix,
        next => this.completion.finalTaskState(next),
        (messages, carriedCount) => this.projector.commitMidTurnCompaction(messages, carriedCount),
        carriedCount => this.projector.commitTurnProjections(carriedCount),
      );
      return;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Vòng đời: khởi đầu và steering

  /** Khôi phục trạng thái bền vững, ghi journal tin nhắn user, kích hoạt turn và nạp ngữ cảnh dự án. */
  private async begin(): Promise<void> {
    const {recoveryNeeded, userIsSynthetic} = this.settlement.beginDurableTurn(this.request.queuedInputId);
    const {promptHookBlocked} = await this.projector.initializeContext(recoveryNeeded, userIsSynthetic);
    this.promptHookBlocked = promptHookBlocked;
  }

  private async *deliverSteering(): AsyncGenerator<ModelEvent> {
    yield* deliverTurnSteering({
      host: this.host,
      turn: this.turn,
      signal: this.signal,
      deliveredSteering: this.deliveredSteering,
      steps: this.steps,
      runtimeNotices: this.runtimeNotices,
      clearWriteDenial: () => this.tools.clearWriteDenial(),
      resetContinuations: () => this.completion.resetContinuations(),
      resetArtifactCorrections: () => this.completion.resetArtifactCorrections(),
    });
  }

  private *flushNotices(): Generator<ModelEvent> {
    while (this.notices.length) yield this.notices.shift()!;
  }
}
