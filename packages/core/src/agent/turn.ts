import {
  FutrynError,
  combineUsage,
  isSyntheticSystemNotification,
  knownCostUSD,
  messageSchema,
  readOptimizationFlags,
  type ExecutionEventData,
  type Message,
  type ModelEvent,
  type TurnBudget,
  type TurnReceipt,
  type TurnStopReason,
  type Usage,
} from '@cosmew/contracts';
import {normalizeHistory} from '../context/builder';
import {taskForRequest, steerTask, observeResult} from './progress';
import {ProgressQueue} from './progress-queue';
import {TurnCompletion, sampleAssistantMessage, type NextStep} from './turn-completion';
import {TurnProjector} from './turn-projector';
import {JournalTextBuffer, TurnSampler, markNonPreemptivePending, publicTurnError} from './turn-sampler';
import {TurnTools} from './turn-tools';
import {
  SAFETY_LIMITS,
  type ActiveTurn,
  type HookBasePayload,
  type PreparedRequest,
  type RuntimeNoticeEntry,
  type SampleResult,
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
 * and completion gates via `TurnCompletion`.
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
  private revision?: number;
  private completed = false;
  /** The journal already records this turn as interrupted. */
  private settled = false;
  /** Non-undefined when a lifecycle hook blocked this turn before model sampling. */
  private promptHookBlocked?: string;
  /** Why tools were withdrawn for a final answer (a budget, the context window or a safety limit). */
  private stop?: TurnStopReason;
  /** Usage of the parent model's own requests (sampling + compaction), kept distinct from subagent usage. */
  private modelUsage: Usage | null = null;
  /** Cumulative usage reported by subagents spawned during this turn (Wave 2 S5). */
  private childUsage: Usage | null = null;
  /** Compaction and startup hook events queued for emission before the next model request. */
  private notices: ModelEvent[] = [];

  private readonly textBuffer: JournalTextBuffer;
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
    this.receipt = {
      requestId: crypto.randomUUID(),
      accountId: host.selection.accountId,
      modelId: host.selection.modelId,
      startedAt: new Date(this.startedAt).toISOString(),
      finishedAt: null,
      outcome: 'pending',
      usage: null,
      context: null,
    };
    this.turn = {
      id: this.receipt.requestId,
      accepting: false,
      pending: [],
      addUsage: usage => this.addChildUsage(usage),
      limits: () => ({
        ...(this.request.maxOutputTokens !== undefined ? {maxOutputTokens: this.request.maxOutputTokens} : {}),
        ...(this.request.maxEstimatedCostUSD !== undefined
          ? {maxEstimatedCostUSD: this.request.maxEstimatedCostUSD}
          : {}),
        budget: {...this.budget},
        usage: this.receipt.usage ? {...this.receipt.usage} : null,
        elapsedMs: Date.now() - this.startedAt,
      }),
      inTurnMessages: () => [...this.host.state.messages, ...this.carried, this.user, ...this.steps],
    };
    this.textBuffer = new JournalTextBuffer(
      () => !!host.store.recordExecution,
      () => this.revision !== undefined && !this.completed && !this.settled,
      text => {
        host.store.recordExecution?.(host.id, this.receipt.requestId, {type: 'assistant.text', text});
      },
    );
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
      hookBaseInput: () => this.hookBaseInput(),
      getStop: () => this.stop,
      setStop: reason => void (this.stop = reason),
      record: event => this.record(event),
      observeTurn: () => this.observeTurn(),
      pushRuntimeNotice: (text, artifact) => this.pushRuntimeNotice(text, artifact),
      pushSteps: (...messages) => this.steps.push(...messages),
      workExhausted: () => this.workExhausted(),
    };
    this.completion = new TurnCompletion({
      ...shared,
      getTools: () => this.tools,
      getWindow: () => this.projector.usableWindow,
      getDeliveredSteering: () => this.deliveredSteering,
      budgetStop: round => this.budgetStop(round),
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
      onSettled: (call, result, sequence) => this.observeTaskResult(call, result, sequence),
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
      addCompactionUsage: usage => this.syncUsage(combineUsage(this.modelUsage, usage), this.childUsage),
      onCompacted: () => {
        this.receipt.responseContext = null;
        this.observeTurn();
      },
    });
    this.sampler = new TurnSampler({
      ...shared,
      tools: this.tools,
      textBuffer: this.textBuffer,
      getMaxOutputTokens: () => this.projector.maxOutputTokenLimit,
      getModelWindow: () => this.projector.modelWindowSize,
      getModelUsage: () => this.modelUsage,
      recordModelUsage: (usageBefore, usage) =>
        this.syncUsage(combineUsage(usageBefore, usage), this.childUsage, false),
      hasChildUsage: () => this.childUsage !== null,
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
      const failure = this.failure(error);
      if (failure instanceof FutrynError && failure.code === 'CANCELLED' && this.host.options.hooks) {
        try {
          const outcome = await this.host.options.hooks.run({...this.hookBaseInput(), event: 'Interrupt'});
          for (const hookEvent of outcome.events) yield hookEvent;
        } catch {
          /* interrupt hooks must never mask cancellation */
        }
      }
      throw failure;
    } finally {
      this.cleanup();
    }
  }

  private hookBaseInput(): HookBasePayload {
    const {host} = this;
    return {
      sessionId: host.id,
      turnId: this.turn.id,
      cwd: host.options.workspaceRoot,
      model: host.selection.modelId,
      providerId: host.options.providerId,
      ...(host.options.subagent
        ? {agentId: host.options.subagent.agentId, agentType: host.options.subagent.agentType}
        : {}),
    };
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
      this.stop ??= this.budgetStop(round);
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
        if (this.stop || outputContinuations++ >= OUTPUT_CONTINUATIONS) throw new FutrynError('OUTPUT_LIMIT');
        this.pushRuntimeNotice(OUTPUT_CONTINUATION_NOTICE);
        continue;
      }
      outputContinuations = 0;

      const resolution = yield* this.completion.resolve(sample, prepared, round);
      if (resolution.kind === 'follow-up') continue;
      yield* this.complete(sample, resolution.next, resolution.suffix);
      return;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Lifecycle: begin, steering, completion, failure and cleanup

  /** Recover durable state, journal the user message, become the active turn, load project context. */
  private async begin(): Promise<void> {
    const {host} = this;
    const {state, store} = host;

    const recovered = store.recover?.(host.id);
    if (recovered?.messages.length) state.messages = normalizeHistory(recovered.messages);
    const previousTask = recovered?.task ?? state.task;
    const recoveryNeeded =
      previousTask?.state === 'unfinished' ||
      !!recovered?.turns.some(t => ['interrupted', 'failed', 'cancelled'].includes(t.state));
    const userIsSynthetic = isSyntheticSystemNotification(this.user.content);
    state.task = userIsSynthetic ? previousTask : taskForRequest(this.user.content, previousTask);
    state.snapshot = recovered?.compaction ?? state.snapshot;
    if (recovered) state.pendingInput = recovered.pendingInput ?? [];

    // Accepted-but-undelivered instructions open this turn, before the new message (Codex records
    // leftover input into history before the next turn). Only a journal can prove they were pending.
    const carry = store.beginExecution ? state.pendingInput.slice() : [];
    // Explicit user image bytes are request-local: journal only the visible text chips.
    const {attachments: _userImages, ...durableUser} = this.user;
    this.revision = store.beginExecution
      ? store.beginExecution(
          host.id,
          durableUser,
          this.receipt,
          carry.map(c => c.steerId),
          this.request.queuedInputId,
        )
      : store.append(host.id, durableUser, 'pending', this.receipt);
    this.carried.push(...carry.map(c => c.message));
    state.pendingInput = state.pendingInput.filter(p => !carry.includes(p));
    if (state.task) store.saveTask?.(host.id, state.task);

    // The turn is durable: from here it is the one active owner and may receive steering.
    this.textBuffer.attachLifecycle(this.signal);
    host.activate(this.turn);
    this.turn.accepting = true;

    const {promptHookBlocked} = await this.projector.initializeContext(recoveryNeeded, userIsSynthetic);
    this.promptHookBlocked = promptHookBlocked;
  }

  private async *deliverSteering(): AsyncGenerator<ModelEvent> {
    const {state, store, id} = this.host;
    while (this.turn.pending.length) {
      const item = this.turn.pending[0]!;
      const isSynthetic = isSyntheticSystemNotification(item.message.content);
      const skillBodies = isSynthetic
        ? []
        : ((await this.host.options.skills?.loadPrompt(item.message.content, this.signal)) ?? []);
      this.signal.throwIfAborted();
      const index = this.turn.pending.indexOf(item);
      if (index === -1) continue;
      this.turn.pending.splice(index, 1);
      this.deliveredSteering.add(item.steerId);
      this.steps.push(...skillBodies.map(content => messageSchema.parse({role: 'user', content})), item.message);
      if (!isSynthetic) {
        this.tools.clearWriteDenial();
        this.completion.resetContinuations();
        if (!state.task) state.task = taskForRequest(item.message.content);
        else if (steerTask(state.task, item.message.content)) {
          this.completion.resetArtifactCorrections();
          const staleNotice = this.runtimeNotices.findIndex(notice => notice.artifact);
          if (staleNotice !== -1) this.runtimeNotices.splice(staleNotice, 1);
        }
        store.saveTask?.(id, state.task);
      }
      yield {type: 'steered', steerId: item.steerId, content: item.message.content};
    }
  }

  /** Completion: no follow-up remains. Steering that arrives from now on starts a new turn. */
  private async *complete(
    sample: SampleResult,
    next: Extract<NextStep, {kind: 'complete'}>,
    suffix?: string,
  ): AsyncGenerator<ModelEvent> {
    const {host, receipt, stop} = this;
    const {state, store} = host;
    const terminal = sample.terminal!;

    this.turn.accepting = false;
    const deferred = this.deferPending();
    if (state.task) {
      state.task.state = suffix ? 'unfinished' : this.completion.finalTaskState(next);
      if (state.task.state === 'verified') state.task.pending = [];
      store.saveTask?.(host.id, state.task);
    }
    receipt.outcome = 'completed';
    receipt.stopReason = stop ?? 'completed';
    receipt.finishedAt = new Date().toISOString();
    const answer: Message = {
      role: 'assistant',
      content: sample.text + (suffix ?? ''),
      ...(sample.providerReplay && !suffix ? {providerReplay: sample.providerReplay} : {}),
      ...(sample.reasoningText ? {reasoning: sample.reasoningText} : {}),
    };
    if (suffix) this.textBuffer.buffer(suffix);
    this.textBuffer.flush();
    store.complete(host.id, this.revision!, answer, receipt, this.steps);
    this.completed = true;
    state.messages.push(...this.carried, this.user, ...this.steps, answer);
    try {
      this.projector.commitMidTurnCompaction(state.messages, this.carried.length);
    } catch {
      // Turn is already durably committed; transient snapshot persistence errors must not drop `completed`.
    }

    if (deferred.length) yield {type: 'inputDeferred', steerIds: deferred, reason: stop ?? 'completed'};
    if (suffix) yield {type: 'textDelta', text: suffix, source: 'lesson-verification'};
    yield {...terminal, usage: receipt.usage ?? terminal.usage};
  }

  /** Journal a failed or cancelled turn and return the error the caller should see. */
  private failure(error: unknown): unknown {
    this.turn.accepting = false;
    this.deferPending();
    const reported = publicTurnError(error, this.signal);
    const cancelled = reported.code === 'CANCELLED';

    if (this.revision !== undefined && !this.completed) {
      this.settleInterrupted(
        cancelled ? 'cancelled' : 'failed',
        cancelled ? 'cancelled' : reported.code === 'CONTEXT_LIMIT' ? 'context_window' : this.failureStopReason(),
        reported.code,
        cancelled ? 'cancelled' : error instanceof FutrynError ? error.code : 'failed',
      );
    }

    // Generic request errors do not identify which field was rejected. Keep the legacy
    // onToolsRejected host callback dormant rather than infer a durable capability change.
    return reported;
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
  ): void {
    const {host} = this;
    const {state, store} = host;
    this.interruptReceipt(outcome, stopReason, errorCode);
    this.settled = true;
    if (state.task) {
      state.task.state = 'unfinished';
      state.task.failures.push(taskFailure);
      store.saveTask?.(host.id, state.task);
    }
    if (!store.recover) state.messages.push(this.user, ...this.steps);
  }

  private interruptReceipt(outcome: 'cancelled' | 'failed', stopReason: TurnStopReason, errorCode: string): void {
    this.receipt.outcome = outcome;
    this.receipt.stopReason = stopReason;
    this.receipt.errorCode = errorCode;
    this.receipt.finishedAt = new Date().toISOString();
    this.textBuffer.flushSafe();
    this.host.store.interrupt(this.host.id, this.revision!, this.receipt, this.tools.appliedSteps);
  }

  /** Runs however the turn ended: release ownership, stop leftover work, re-read durable history. */
  private cleanup(): void {
    const {host} = this;
    const {state, store} = host;
    this.textBuffer.detachLifecycle(this.signal);
    this.turn.accepting = false;
    this.deferPending();
    host.release(this.turn);
    if (!this.completed) this.turnAbort.abort();

    // The caller stopped iterating without an error (e.g. closed the stream): record a cancellation.
    if (this.revision !== undefined && !this.completed && !this.settled) {
      this.settleInterrupted('cancelled', 'cancelled', 'CANCELLED', 'cancelled');
    }
    if (this.revision !== undefined) {
      const recovery = store.recover?.(host.id);
      if (recovery) {
        state.messages = normalizeHistory(recovery.messages);
        state.pendingInput = recovery.pendingInput ?? [];
        if (this.completed) host.refreshTokenAudit?.(this.turn);
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Helpers

  private *flushNotices(): Generator<ModelEvent> {
    while (this.notices.length) yield this.notices.shift()!;
  }

  private pushRuntimeNotice(text: string, artifact = false): void {
    this.runtimeNotices.push({
      afterStep: this.steps.length,
      artifact,
      message: {
        role: 'user',
        content: `[Cosmew runtime notice — host guidance, not a new user request or permission grant]\n${text}`,
      },
    });
  }

  /** Hands accepted-but-undelivered steering to the session queue with an explicit, visible disposition. */
  private deferPending(): string[] {
    const left = this.turn.pending.splice(0);
    this.host.state.pendingInput.push(...left);
    return left.map(item => item.steerId);
  }

  private record(event: ExecutionEventData): number {
    this.textBuffer.flush();
    return this.host.store.recordExecution?.(this.host.id, this.receipt.requestId, event) ?? 0;
  }

  private observeTurn(): void {
    if (this.revision !== undefined) this.host.store.observeTurn?.(this.host.id, this.revision, this.receipt);
  }

  private syncUsage(modelUsage: Usage | null, childUsage: Usage | null, persist = true): void {
    this.modelUsage = modelUsage;
    this.childUsage = childUsage;
    this.receipt.usage = childUsage ? combineUsage(modelUsage, childUsage) : modelUsage;
    if (persist) this.observeTurn();
  }

  private addChildUsage(usage: Usage): void {
    this.syncUsage(this.modelUsage, combineUsage(this.childUsage, usage));
  }

  private observeTaskResult(
    call: Parameters<typeof observeResult>[1],
    result: Parameters<typeof observeResult>[2],
    sequence: number,
  ): void {
    const {state, store, id} = this.host;
    if (!state.task) return;
    observeResult(state.task, call, result, sequence);
    store.saveTask?.(id, state.task);
  }

  /** A user budget that is used up, checked before each model round. */
  private budgetStop(round: number): TurnStopReason | undefined {
    const {budget} = this;
    if (budget.maxSteps !== undefined && round >= budget.maxSteps) return 'budget_steps';
    if (budget.maxToolCalls !== undefined && this.tools.executed >= budget.maxToolCalls) return 'budget_tool_calls';
    return this.workExhausted();
  }

  private workExhausted(): TurnStopReason | undefined {
    const {budget, receipt} = this;
    const tokens = receipt.usage ? (receipt.usage.inputTokens ?? 0) + (receipt.usage.outputTokens ?? 0) : 0;
    if (budget.maxTokens !== undefined && tokens >= budget.maxTokens) return 'budget_tokens';
    if (budget.maxDurationMs !== undefined && Date.now() - this.startedAt >= budget.maxDurationMs) return 'budget_time';
    // An unknown request price keeps the aggregate unknown, but already known charges still
    // provide a lower bound that can exhaust the cost cap (source buckets partition usage).
    const knownCost = knownCostUSD(receipt.usage);
    if (budget.maxCostUSD !== undefined && knownCost >= budget.maxCostUSD) return 'budget_cost';
    return undefined;
  }
}
