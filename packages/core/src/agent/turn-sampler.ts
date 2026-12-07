import {
  FutrynError,
  SAMPLED_PROMPT,
  attributeUsage,
  codexBackoffMs,
  isCommentaryOnlyReplay,
  providerReplaySchema,
  type HookPort,
  type ModelEvent,
  type ModelRequest,
  type SampledPromptEvent,
  type ToolCall,
  type ToolResult,
  type Usage,
} from '@cosmew/contracts';
import {requestInstructions} from './request-context';
import {stable, toolMessage, type InFlight, type TurnTools} from './turn-tools';
import {
  SAFETY_LIMITS,
  type HookBasePayload,
  type PreparedRequest,
  type SampleResult,
  type StagnationAction,
  type TurnSharedContext,
  type TurnToolHeader,
} from './turn-types';

/**
 * Coalesce consecutive `assistant.text` stream deltas into one journal append per 250 ms
 * (flushed immediately before non-delta events, tool dispatch, completion/failure, cancellation
 * and process shutdown). An abrupt exit can lose the one uncommitted text batch.
 */
const TEXT_DELTA_FLUSH_INTERVAL_MS = 250;
const TEXT_DELTA_FLUSH_CHARS = 32 * 1024;
const MAX_CONSECUTIVE_ERROR_ROUNDS = 12;

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new FutrynError('CANCELLED'));
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new FutrynError('CANCELLED'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, {once: true});
  });

/** Pending steering entries marked non-preemptive (e.g. background task notifications) wait for the current stream to finish. */
const nonPreemptivePending = new WeakSet<object>();

export function markNonPreemptivePending(entry: object): void {
  nonPreemptivePending.add(entry);
}

/** True when a pending steering entry should preempt active model or QA sampling. */
export function isPreemptivePending(entry: object): boolean {
  return !nonPreemptivePending.has(entry);
}

/** Normalize an unknown failure to the public error surfaced by a turn. */
export function publicTurnError(error: unknown, signal: AbortSignal): FutrynError {
  // A cancelled turn reports cancellation, not whichever provider error raced with it.
  if (signal.aborted) return new FutrynError('CANCELLED');
  if (error instanceof FutrynError) return error;
  return new FutrynError('PROTOCOL');
}

export interface ModelHookOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  errorCode?: string;
  usage?: Usage;
  suppressPostEvents?: () => boolean;
  postSignal?: AbortSignal;
}

export interface ModelHooksContext {
  markDispatched: () => void;
  setOutcome: (outcome: ModelHookOutcome) => void;
}

export interface ModelHooksSpec<T> {
  hooks?: HookPort;
  baseInput: HookBasePayload;
  samplingKind: 'sampling' | 'compaction';
  signal: AbortSignal;
  onBlocked: (reason?: string) => T | Promise<T>;
}

function tokenUsageField(usage?: Usage) {
  if (!usage || (usage.inputTokens === null && usage.outputTokens === null)) return {};
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  return {
    tokenUsage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
  };
}

function resolveHookOutcome(
  explicit: ModelHookOutcome | undefined,
  caught: unknown,
  signal: AbortSignal,
  closedByConsumer = false,
): ModelHookOutcome {
  if (explicit) return explicit;
  const cancelled =
    closedByConsumer || signal.aborted || (caught instanceof FutrynError && caught.code === 'CANCELLED');
  return {
    status: cancelled ? 'cancelled' : 'failed',
    errorCode: cancelled ? 'CANCELLED' : caught instanceof FutrynError ? caught.code : 'ERROR',
    suppressPostEvents: () => true,
  };
}

/**
 * Shared `PreModelRequest` / `PostModelRequest` lifecycle guard used by both main turn sampling
 * and in-turn model compaction so hook payloads, billing telemetry and cancellation order stay identical.
 */
export async function* withModelHooks<T>(
  spec: ModelHooksSpec<T>,
  execute: (ctx: ModelHooksContext) => AsyncGenerator<ModelEvent, T>,
): AsyncGenerator<ModelEvent, T> {
  const {hooks, baseInput, samplingKind, signal} = spec;
  signal.throwIfAborted();
  if (hooks) {
    const preModel = await hooks.run({...baseInput, event: 'PreModelRequest', samplingKind}, signal);
    signal.throwIfAborted();
    for (const ev of preModel.events) yield ev;
    if (preModel.action === 'block') return await spec.onBlocked(preModel.reason);
  }
  let dispatched = false;
  let outcome: ModelHookOutcome | undefined;
  let caught: unknown;
  const ctx: ModelHooksContext = {
    markDispatched: () => {
      dispatched = true;
    },
    setOutcome: value => {
      outcome = value;
    },
  };
  let finished = false;
  try {
    const result = yield* execute(ctx);
    finished = true;
    return result;
  } catch (error) {
    caught = error;
    finished = true;
    throw error;
  } finally {
    if (dispatched && hooks) {
      const resolved = resolveHookOutcome(outcome, caught, signal, !finished);
      const postOutcome = await hooks
        .run(
          {
            ...baseInput,
            event: 'PostModelRequest',
            samplingKind,
            modelRequestStatus: resolved.status,
            ...(resolved.errorCode ? {errorCode: resolved.errorCode} : {}),
            ...tokenUsageField(resolved.usage),
          },
          resolved.postSignal,
        )
        .catch(() => undefined);
      if (finished && postOutcome && !resolved.suppressPostEvents?.()) {
        for (const ev of postOutcome.events) yield ev;
      }
    }
  }
}

/** Promise-returning adapter over `withModelHooks` for callers that collect hook events into a queue. */
export async function runWithModelHooks<T>(
  spec: ModelHooksSpec<T> & {notices: ModelEvent[]},
  run: (ctx: ModelHooksContext) => Promise<T>,
): Promise<T> {
  const iter = withModelHooks(spec, async function* (ctx) {
    return await run(ctx);
  });
  for (;;) {
    const next = await iter.next();
    if (next.done) return next.value;
    spec.notices.push(next.value);
  }
}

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

export interface TurnSamplerContext extends TurnSharedContext {
  tools: TurnTools;
  textBuffer: JournalTextBuffer;
  getMaxOutputTokens(): number | undefined;
  getModelWindow(): number | null;
  getModelUsage(): Usage | null;
  recordModelUsage(usageBefore: Usage | null, usage: Usage): void;
  hasChildUsage(): boolean;
  onMeasuredUsage(inputTokens: number | null | undefined, outputTokens: number | null | undefined): void;
  onToolHeader(header: TurnToolHeader): void;
  onLessonNoticeShown(notice: NonNullable<PreparedRequest['lessonNotice']>): void;
  hasVerification(): boolean;
  verificationSignal(): AbortSignal | undefined;
  verificationOutputLimit(estimateTokens: number): number | undefined;
}

/**
 * Streams one model response, validates events, dispatches tool calls concurrently as they arrive,
 * coalesces journal text writes, and tracks stagnation across consecutive tool rounds.
 */
export class TurnSampler {
  /** Consecutive stagnant tool rounds (unchanged reads, denials, or repeated identical failures). */
  private stagnant = 0;
  /** Signature of the previous non-ok round so distinct debugging errors do not trigger false STALLED kills. */
  private lastFailureSignature = '';
  /** Total consecutive rounds with zero `ok` non-unchanged evidence (safety ceiling against endless distinct errors). */
  private consecutiveErrorRounds = 0;
  /** Avoid appending duplicate STAGNATION_NOTICE entries while stagnant stays >= 3. */
  private stagnationNoticeShown = false;

  constructor(private readonly ctx: TurnSamplerContext) {}

  takeStagnationAction(): StagnationAction {
    if (this.stagnant >= 6) return 'stalled';
    if (this.stagnant >= 3 && !this.stagnationNoticeShown) {
      this.stagnationNoticeShown = true;
      return 'notice';
    }
    return 'none';
  }

  /**
   * Codex run_sampling_request + responses_retry: a retryable stream error re-samples with the
   * history recorded so far. Streamed text stays provisional, so it is discarded visibly;
   * completed tools keep their results and never re-run.
   */
  async *prepareRetry(sample: SampleResult, attempt: number): AsyncGenerator<ModelEvent> {
    const error = sample.streamError;
    const {host, signal} = this.ctx;
    if (signal.aborted) throw new FutrynError('CANCELLED');
    const maxRetries = host.options.streamMaxRetries?.() ?? SAFETY_LIMITS.roundRetries;
    const retryable = error instanceof FutrynError && error.retryable && attempt < maxRetries;
    if (!retryable || !(error instanceof FutrynError)) throw error;
    yield {type: 'responseDiscarded', reason: 'retry', attempt: attempt + 1, maxRetries};
    const sleep = host.options.sleep ?? defaultSleep;
    await sleep(error.retryAfterMs ?? codexBackoffMs(attempt + 1), signal);
  }

  /**
   * Stream one model response. Complete tool calls are dispatched as they arrive; live tool output
   * is interleaved with model events; arriving steering may preempt the response.
   */
  async *sample(prepared: PreparedRequest, requests: number, round: number): AsyncGenerator<ModelEvent, SampleResult> {
    const {ctx} = this;
    const {host, turn, receipt, signal, turnAbort, flags} = ctx;
    const result: SampleResult = {
      text: '',
      reasoned: false,
      reasoningText: '',
      calls: [],
      preempted: false,
    };
    const flights: InFlight[] = [];
    const usageBefore = ctx.getModelUsage(); // totals of earlier parent requests
    const state = {requested: false, drained: false};
    const stepId = crypto.randomUUID();
    // Preemption requests another model call, so it is off once a budget or the context window has
    // stopped tool use: then steering waits (deferred) instead of bypassing the stop.
    const preemptable = !ctx.getStop() && !prepared.reportAuthorizationBlock;
    // Aborting the request closes only the model stream; dispatched tools keep the turn signal.
    const requestAbort = new AbortController();
    const sampler = this;

    return yield* withModelHooks<SampleResult>(
      {
        hooks: host.options.hooks,
        baseInput: ctx.hookBaseInput(),
        samplingKind: 'sampling',
        signal,
        onBlocked: reason => {
          const err = new FutrynError('POLICY');
          err.message = reason || 'Model request was blocked by a PreModelRequest hook.';
          throw err;
        },
      },
      async function* (hookCtx: ModelHooksContext) {
        try {
          try {
            signal.throwIfAborted();
            ctx.record({
              type: 'model.requested',
              stepId,
              protocol: 2,
              context: prepared.context,
              ...(prepared.integrity ? {integrity: prepared.integrity} : {}),
            });
            if (prepared.lessonNotice) ctx.onLessonNoticeShown(prepared.lessonNotice);
            state.requested = true;
            turn.requestContext = prepared.context;
            turn.tokenOptimization = prepared.tokenOptimization;
            const {cacheKey, additionalInstructions} = prepared;
            const instructions = requestInstructions(prepared.instructions, additionalInstructions);
            turn.promptPrefix = () =>
              structuredClone({
                cacheKey,
                instructions: prepared.instructions,
                ...(additionalInstructions ? {additionalInstructions} : {}),
                usesReasoningEffort: prepared.usesReasoningEffort,
                tools: prepared.available,
                projectMessages: prepared.history.slice(0, prepared.projectMessageCount),
                messages: prepared.history,
                ...(prepared.archiveOutputIds.length ? {archiveOutputIds: prepared.archiveOutputIds} : {}),
              });
            const hiddenTools = prepared.offerTools ? (host.tools?.hiddenToolNames?.() ?? []) : [];
            const baseMaxOutput = ctx.getMaxOutputTokens();
            const provisionalLimit = ctx.verificationOutputLimit(prepared.context.estimateTokens);
            const request: ModelRequest = {
              requestId: requests === 0 ? receipt.requestId : crypto.randomUUID(),
              modelId: host.selection.modelId,
              messages: prepared.history,
              maxOutputTokens:
                provisionalLimit !== undefined ? Math.min(baseMaxOutput ?? Infinity, provisionalLimit) : baseMaxOutput,
              maxEstimatedCostUSD: ctx.request.maxEstimatedCostUSD,
              reasoningEffort: ctx.request.reasoningEffort,
              ...(ctx.request.fastMode ? {fastMode: true} : {}),
              ...(ctx.hasVerification() ? {reportHiddenVerificationCalls: true} : {}),
              ...(hiddenTools.length ? {reportHiddenTools: [...hiddenTools].slice(0, 500)} : {}),
              tools: prepared.tools,
              ...(prepared.toolChoice ? {toolChoice: prepared.toolChoice} : {}),
              ...(instructions ? {instructions} : {}),
              cacheKey,
            };
            if (prepared.presentedReads?.length) host.readVisibility.presented(prepared.presentedReads);
            if ((flags.providerCache || flags.toolSchema) && prepared.offerTools) {
              ctx.onToolHeader({
                tools: structuredClone(prepared.tools),
                instructions: prepared.instructions,
                additionalInstructions,
              });
            }
            result.cachePrefix = host.cacheTracker.begin(
              request,
              round,
              prepared.projectMessageCount,
              prepared.cacheProjection,
            );
            result.requestedAt = Date.now();
            result.previousSampleAt = host.cacheTracker.noteAttempt(host.selection, cacheKey, result.requestedAt);
            hookCtx.markDispatched();
            const verificationSignal = ctx.verificationSignal();
            const iterator = host.model
              .stream(
                request,
                AbortSignal.any([
                  signal,
                  requestAbort.signal,
                  ...(prepared.reportAuthorizationBlock ? [prepared.reportAuthorizationBlock] : []),
                  ...(verificationSignal ? [verificationSignal] : []),
                ]),
              )
              [Symbol.asyncIterator]();
            yield* sampler.readStream(iterator, requestAbort, preemptable, prepared, result, flights, usageBefore);
          } catch (error) {
            // The caller closed the stream and closing the model stream failed: that error is the
            // turn's outcome (a nested generator in closing mode would otherwise swallow it).
            if (result.closedByConsumer) throw error;
            result.streamError = error;
          }

          if (!result.preempted && result.streamError === undefined) {
            const terminal = result.terminal;
            const emptyStop =
              terminal?.finishReason === 'stop' &&
              terminal.endTurn !== false &&
              !result.text.trim() &&
              !result.calls.length;
            if (!terminal || emptyStop) result.streamError = new FutrynError('PROTOCOL', true);
            else ctx.record({type: 'model.completed', stepId});
          }

          if (flights.length) {
            yield* sampler.drainTools(flights, result, state);
          }
        } finally {
          const cancelled =
            signal.aborted ||
            result.closedByConsumer ||
            (result.streamError instanceof FutrynError && result.streamError.code === 'CANCELLED');
          // An abandoned iterator must not leave tools running after the turn is finalized.
          if (flights.length && !state.drained) {
            turnAbort.abort();
            await Promise.all(flights.map(flight => flight.settled));
          }
          if (state.requested) {
            const errorCode = cancelled
              ? 'CANCELLED'
              : result.streamError !== undefined
                ? publicTurnError(result.streamError, signal).code
                : undefined;
            ctx.record({
              type: 'model.finished',
              stepId,
              outcome:
                errorCode === 'CANCELLED'
                  ? 'cancelled'
                  : errorCode
                    ? 'failed'
                    : result.preempted
                      ? 'preempted'
                      : 'completed',
              ...(errorCode ? {errorCode} : {}),
              inputTokens: result.usage?.inputTokens ?? null,
              outputTokens: result.usage?.outputTokens ?? null,
            });
            const modelRequestStatus = errorCode === 'CANCELLED' ? 'cancelled' : errorCode ? 'failed' : 'completed';
            hookCtx.setOutcome({
              status: modelRequestStatus,
              errorCode,
              usage: result.usage,
              postSignal: modelRequestStatus === 'cancelled' ? undefined : signal,
              suppressPostEvents: () => signal.aborted || !!result.closedByConsumer,
            });
          }
        }
        return result;
      },
    );
  }

  /** Drain completed tool calls, fire `PostToolBatch`, and update stagnation state. */
  private async *drainTools(
    flights: InFlight[],
    result: SampleResult,
    state: {drained: boolean},
  ): AsyncGenerator<ModelEvent> {
    const {ctx} = this;
    const {host, tools, receipt, signal} = ctx;
    let suspended = false;
    let errored = false;
    try {
      // Complete calls are answered and recorded even when the response failed afterwards, so a
      // retry or a later turn sees their real outcome instead of repeating them.
      suspended = true;
      const {results, failure} = yield* tools.drain(flights);
      suspended = false;
      state.drained = true;
      if (ctx.hasChildUsage() && receipt.usage) {
        suspended = true;
        yield {type: 'usage', usage: receipt.usage};
        suspended = false;
      }
      // Unfinished text of a response that did not complete is not history (Codex discards items
      // that never reached OutputItemDone); its completed calls and their results are.
      const committed = result.terminal && result.streamError === undefined && !result.preempted;
      ctx.pushSteps(
        {
          role: 'assistant',
          content: committed ? result.text : '',
          toolCalls: result.calls,
          ...(committed && result.providerReplay ? {providerReplay: result.providerReplay} : {}),
          ...(result.reasoningText ? {reasoning: result.reasoningText} : {}),
        },
        ...result.calls.map((call, index) => toolMessage(call, results[index]!)),
      );
      if (host.options.hooks && !signal.aborted && !result.closedByConsumer) {
        const batchOutcome = await host.options.hooks
          .run(
            {
              ...ctx.hookBaseInput(),
              event: 'PostToolBatch',
              toolBatch: {
                count: result.calls.length,
                toolNames: result.calls.map(c => c.name),
                failedCount: results.filter(r => r.status !== 'ok').length,
              },
            },
            signal,
          )
          .catch(() => undefined);
        if (batchOutcome && !signal.aborted && !result.closedByConsumer) {
          for (const ev of batchOutcome.events) {
            suspended = true;
            yield ev;
            suspended = false;
          }
          if (batchOutcome.additionalContext) {
            ctx.pushRuntimeNotice(
              'PostToolBatch hook context (user/project hook output; lower priority than host and security rules):\n' +
                batchOutcome.additionalContext,
            );
          }
        }
      }
      if (failure && !result.streamError) result.streamError = failure;
      this.updateStagnation(result.calls, results);
    } catch (error) {
      errored = true;
      throw error;
    } finally {
      if (suspended && !errored) result.closedByConsumer = true;
    }
  }

  private updateStagnation(calls: ToolCall[], results: ToolResult[]): void {
    const {tools} = this.ctx;
    if (results.length === 0) return;
    const newEvidence = results.some(r => r.status === 'ok' && !tools.wasUnchanged(r));
    if (newEvidence) {
      this.stagnant = 0;
      this.lastFailureSignature = '';
      this.consecutiveErrorRounds = 0;
      this.stagnationNoticeShown = false;
      return;
    }
    const allUnchangedOrDenied = results.every(
      r => r.status === 'denied' || (r.status === 'ok' && tools.wasUnchanged(r)),
    );
    const sig = calls
      .map((call, index) => {
        const res = results[index];
        return `${call.name}:${stable(call.input)}:${res?.status ?? ''}:${res?.code ?? ''}`;
      })
      .join('|');
    if (allUnchangedOrDenied) {
      this.stagnant++;
      this.lastFailureSignature = sig;
      return;
    }
    this.consecutiveErrorRounds++;
    if (sig === this.lastFailureSignature || this.consecutiveErrorRounds >= MAX_CONSECUTIVE_ERROR_ROUNDS) {
      this.stagnant++;
    } else {
      this.stagnant = 1;
      this.stagnationNoticeShown = false;
    }
    this.lastFailureSignature = sig;
  }

  /** Read events until the stream ends or is preempted; validate each event and act on it. */
  private async *readStream(
    iterator: AsyncIterator<ModelEvent>,
    requestAbort: AbortController,
    preemptable: boolean,
    prepared: PreparedRequest,
    result: SampleResult,
    flights: InFlight[],
    usageBefore: Usage | null,
  ): AsyncGenerator<ModelEvent> {
    const {turn, progress, textBuffer} = this.ctx;
    let next: Promise<IteratorResult<ModelEvent>> | undefined;
    let failed = false;
    // Code after a `yield` never runs when the caller closes the generator there; only `finally` does.
    let suspended = false;
    try {
      for (;;) {
        if (progress.size) {
          suspended = true;
          yield progress.take();
          suspended = false;
          continue;
        }
        next ??= iterator.next();
        const preempt =
          preemptable && !result.terminal
            ? new Promise<'preempt'>(resolve => {
                turn.wake = () => resolve('preempt');
                if (turn.pending.some(isPreemptivePending)) resolve('preempt');
              })
            : undefined;
        const step = await Promise.race([
          next.then(
            r => ({r}),
            (e: unknown) => ({e}),
          ),
          progress.ready(),
          ...(preempt ? [preempt] : []),
        ]);
        turn.wake = undefined;
        if (step === 'preempt') {
          result.preempted = true;
          break;
        }
        if (!step) continue; // progress arrived
        next = undefined;
        if ('e' in step) throw step.e;
        if (step.r.done) break;

        const forward = this.handleEvent(step.r.value, prepared, result, flights, usageBefore);
        if (forward) {
          suspended = true;
          yield forward;
          suspended = false;
        }
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      textBuffer.flushSafe();
      if (suspended) result.closedByConsumer = true;
      progress.clearWaiter();
      turn.wake = undefined;
      if (next) {
        requestAbort.abort();
        await next.catch(() => undefined);
      }
      // Same as `for await`: closing errors surface unless the body is already failing.
      if (failed) await iterator.return?.()?.catch(() => undefined);
      else await iterator.return?.();
    }
  }

  /** Validate and apply one model event. Returns the event to forward to the caller, if any. */
  private handleEvent(
    event: ModelEvent,
    prepared: PreparedRequest,
    result: SampleResult,
    flights: InFlight[],
    usageBefore: Usage | null,
  ): ModelEvent | undefined {
    const {ctx} = this;
    const {host, tools, receipt, signal, flags, textBuffer} = ctx;
    if (result.terminal) throw new FutrynError('PROTOCOL');
    let usageChanged = false;
    if (event.type === 'usage' || event.type === 'completed') {
      const usage = attributeUsage(event.usage, {sessionId: host.id});
      // Providers usually repeat the final usage on completed. Persist changes
      // immediately (including cancelled turns), and skip identical observations.
      if (!Bun.deepEquals(usage, result.usage)) {
        usageChanged = true;
        result.usage = usage;
        ctx.recordModelUsage(usageBefore, usage);
        ctx.onMeasuredUsage(usage.inputTokens, usage.outputTokens);
        if (usage.inputTokens != null || usage.outputTokens != null) {
          const snapshot = host.state.snapshot;
          receipt.responseContext = {
            usedTokens: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
            modelLimitTokens: ctx.getModelWindow(),
            ...(snapshot ? {checkpoint: {createdAt: snapshot.createdAt, sourceHash: snapshot.sourceHash}} : {}),
          };
        }
        ctx.observeTurn();
      }
    }
    if (signal.aborted) throw new FutrynError('CANCELLED');
    // toolOutputDelta and subagent.* are Cosmew's own events: a provider stream cannot fabricate them.
    if (event.type === 'toolOutputDelta' || event.type.startsWith('subagent.')) throw new FutrynError('PROTOCOL');

    if (event.type === 'providerReplay') {
      if (result.providerReplay) throw new FutrynError('PROTOCOL');
      result.providerReplay = providerReplaySchema.parse(event.replay);
      return undefined;
    }
    if (event.type === 'textDelta') {
      result.text += event.text;
      textBuffer.buffer(event.text);
    }
    if (event.type === 'reasoningDelta') {
      result.reasoned = true;
      result.reasoningText += event.text;
    }
    if (event.type === 'context') {
      receipt.context = event.context;
      ctx.observeTurn();
    }

    if (event.type === 'toolCallComplete') {
      if (prepared.reportAuthorizationBlock) return undefined;
      // A complete call (adapters emit it only once its arguments parsed) is dispatched now, while
      // the rest of the response streams. Incomplete argument deltas never reach here.
      if (!prepared.offerTools || !prepared.available.length || prepared.toolChoice === 'none')
        throw new FutrynError('UNSUPPORTED');
      const repeated = result.calls.some(c => c.id === event.call.id) || tools.journalCalls.has(event.call.id);
      if (repeated) throw new FutrynError('PROTOCOL');
      tools.recordCall(event.call);
      result.calls.push(event.call);
      flights.push(
        tools.dispatch(event.call, event.call.name === 'read' ? prepared.readInvocation?.(event.call.id) : undefined),
      );
    }
    // Only Cosmew runs tools: a provider stream can never report a tool result.
    if (event.type === 'toolResult') throw new FutrynError('PROTOCOL');

    if (event.type === 'completed') {
      result.terminal = event;
      const commentaryOnly =
        result.calls.length === 0 &&
        event.finishReason === 'stop' &&
        (Boolean((event as SampledPromptEvent)[SAMPLED_PROMPT]?.commentaryOnly) ||
          isCommentaryOnlyReplay(result.providerReplay));
      if (commentaryOnly) result.commentaryOnly = true;
      host.cacheTracker.finish(result.cachePrefix, event.usage, {
        metadata: (event as SampledPromptEvent)[SAMPLED_PROMPT],
        cacheKey: prepared.cacheKey,
        estimate: prepared.context.estimateTokens,
        requestedAt: result.requestedAt ?? Date.now(),
        previousSampleAt: result.previousSampleAt,
        projection: prepared.cacheProjection,
        providerCache: flags.providerCache,
      });
    }
    if (event.type === 'usage' || (event.type === 'completed' && usageChanged))
      return {type: 'usage', usage: receipt.usage!};
    if (event.type === 'completed') return undefined;
    return event;
  }
}
