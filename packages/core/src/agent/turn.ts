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
 * One turn of a conversation (Codex `run_turn`). Coordinates turn lifecycle, steering delivery,
 * streaming/tool rounds via `TurnSampler`, prefix-stable request building via `TurnProjector`,
 * completion gates via `TurnCompletion`, and settlement/budget accounting via `TurnSettlement`.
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

  /** Accepted-but-undelivered input of earlier turns that opens this one. */
  private carried: Message[] = [];
  /** Tool rounds of this turn: assistant tool-call messages, their tool results and delivered steering. */
  private readonly steps: Message[] = [];
  private readonly deliveredSteering = new Set<string>();
  /**
   * In-turn runtime notices anchored to a `this.steps` position. Keeping them out of
   * `instructions` preserves the KV-cache prefix across rounds without polluting durable SQLite history.
   */
  private readonly runtimeNotices: RuntimeNoticeEntry[] = [];
  /** Non-undefined when a lifecycle hook blocked this turn before model sampling. */
  private promptHookBlocked?: string;
  /** Compaction and startup hook events queued for emission before the next model request. */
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
      anchorNotice: message => this.runtimeNotices.push({afterStep: this.steps.length, message, artifact: false}),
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
        this.runtimeNotices.push({afterStep: this.steps.length, message, artifact: false});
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
  // The loop

  private async *loop(): AsyncGenerator<ModelEvent> {
    await this.begin();
    if (this.promptHookBlocked !== undefined) {
      yield* this.flushNotices();
      const err = new FutrynError('POLICY');
      err.message = this.promptHookBlocked;
      throw err;
    }

    // One iteration = one model request. `round` counts completed responses (user step budget);
    // `attempt` counts stream retries of the current one.
    let outputContinuations = 0;
    let emptyPauseTurns = 0;
    let recoveredOverflow = false;
    let forceCompaction = false;
    let rejectedContext: PreparedRequest['context'] | undefined;

    for (let round = 0, attempt = 0, requests = 0; ; requests++) {
      this.settlement.stop ??= this.settlement.budgetStop(round, this.tools.executed);
      // Codex run_turn + journal-reconstruction invariant: pending steering is drained into history
      // only before non-first model requests (`requests > 0`), matching `reconstructTurn()` and
      // `retractQueuedInput()` so steering queued before request 0 is never lost or replayed.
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
      // Input accepted while this request was being prepared is delivered with it, keeping the
      // journal (steering before a non-first request) and the model-visible order identical.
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
        // Codex try_run_sampling_request on preempt: needs_follow_up, pending input drained next.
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
        // Retain text-only output segments for the next request and the streamed answer.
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
      );
      return;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Lifecycle: begin and steering

  /** Recover durable state, journal the user message, become the active turn, load project context. */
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
