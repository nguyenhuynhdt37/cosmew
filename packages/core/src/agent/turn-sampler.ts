import {
  FutrynError,
  codexBackoffMs,
  type ModelEvent,
  type ModelRequest,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import {withModelHooks, type ModelHooksContext} from './model-hooks';
import {requestInstructions} from './request-context';
import {stable, toolMessage, type InFlight} from './tool-locks';
import {defaultRetrySleep, publicTurnError, readModelStream, type TurnSamplerContext} from './turn-stream';
import {SAFETY_LIMITS, type PreparedRequest, type SampleResult, type StagnationAction} from './turn-types';

const MAX_CONSECUTIVE_ERROR_ROUNDS = 12;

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
    const sleep = host.options.sleep ?? defaultRetrySleep;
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
    const preemptable = !ctx.getStop();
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
            const request: ModelRequest = {
              requestId: requests === 0 ? receipt.requestId : crypto.randomUUID(),
              modelId: host.selection.modelId,
              messages: prepared.history,
              maxOutputTokens: ctx.getMaxOutputTokens(),
              maxEstimatedCostUSD: ctx.request.maxEstimatedCostUSD,
              reasoningEffort: ctx.request.reasoningEffort,
              ...(ctx.request.fastMode ? {fastMode: true} : {}),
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
            const iterator = host.model
              .stream(request, AbortSignal.any([signal, requestAbort.signal]))
              [Symbol.asyncIterator]();
            yield* readModelStream(ctx, iterator, requestAbort, preemptable, prepared, result, flights, usageBefore);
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
}
