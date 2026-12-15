import {
  FutrynError,
  SAMPLED_PROMPT,
  attributeUsage,
  isCommentaryOnlyReplay,
  isSyntheticSystemNotification,
  messageSchema,
  providerReplaySchema,
  type Message,
  type ModelEvent,
  type SampledPromptEvent,
  type Usage,
} from '@cosmew/contracts';
import type {JournalTextBuffer} from './journal-text-buffer';
import {steerTask, taskForRequest} from './progress';
import type {InFlight} from './tool-locks';
import type {TurnTools} from './turn-tools';
import type {
  ActiveTurn,
  PreparedRequest,
  RuntimeNoticeEntry,
  SampleResult,
  TurnHost,
  TurnSharedContext,
  TurnToolHeader,
} from './turn-types';

/** Pending steering entries marked non-preemptive (e.g. background task notifications) wait for the current stream to finish. */
const nonPreemptivePending = new WeakSet<object>();

export function markNonPreemptivePending(entry: object): void {
  nonPreemptivePending.add(entry);
}

/** True when a pending steering entry should preempt active model sampling. */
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

export const defaultRetrySleep = (ms: number, signal?: AbortSignal) =>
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

export interface TurnSamplerContext extends TurnSharedContext {
  tools: TurnTools;
  textBuffer: JournalTextBuffer;
  getMaxOutputTokens(): number | undefined;
  getModelWindow(): number | null;
  getModelUsage(): Usage | null;
  recordModelUsage(usageBefore: Usage | null, usage: Usage): void;
  hasChildUsage(): boolean;
  onMeasuredUsage(
    inputTokens: number | null | undefined,
    outputTokens: number | null | undefined,
    cacheReadTokens?: number | null,
  ): void;
  onToolHeader(header: TurnToolHeader): void;
  onLessonNoticeShown(notice: NonNullable<PreparedRequest['lessonNotice']>): void;
}

/** Read events until the stream ends or is preempted; validate each event and act on it. */
export async function* readModelStream(
  ctx: TurnSamplerContext,
  iterator: AsyncIterator<ModelEvent>,
  requestAbort: AbortController,
  preemptable: boolean,
  prepared: PreparedRequest,
  result: SampleResult,
  flights: InFlight[],
  usageBefore: Usage | null,
): AsyncGenerator<ModelEvent> {
  const {turn, progress, textBuffer} = ctx;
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

      const forward = handleModelEvent(ctx, step.r.value, prepared, result, flights, usageBefore);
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
export function handleModelEvent(
  ctx: TurnSamplerContext,
  event: ModelEvent,
  prepared: PreparedRequest,
  result: SampleResult,
  flights: InFlight[],
  usageBefore: Usage | null,
): ModelEvent | undefined {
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
      ctx.onMeasuredUsage(usage.inputTokens, usage.outputTokens, usage.cacheReadTokens);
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

/** Drain queued steering items into `steps`, load any referenced skills, and refresh task state. */
export async function* deliverTurnSteering(deps: {
  host: TurnHost;
  turn: ActiveTurn;
  signal: AbortSignal;
  deliveredSteering: Set<string>;
  steps: Message[];
  runtimeNotices: RuntimeNoticeEntry[];
  clearWriteDenial(): void;
  resetContinuations(): void;
  resetArtifactCorrections(): void;
}): AsyncGenerator<ModelEvent> {
  const {host, turn, signal, deliveredSteering, steps, runtimeNotices} = deps;
  const {state, store, id} = host;
  while (turn.pending.length) {
    const item = turn.pending[0]!;
    const isSynthetic = isSyntheticSystemNotification(item.message.content);
    const skillBodies = isSynthetic
      ? []
      : ((await host.options.skills?.loadPrompt(item.message.content, signal)) ?? []);
    signal.throwIfAborted();
    const index = turn.pending.indexOf(item);
    if (index === -1) continue;
    turn.pending.splice(index, 1);
    deliveredSteering.add(item.steerId);
    steps.push(...skillBodies.map(content => messageSchema.parse({role: 'user', content})), item.message);
    if (!isSynthetic) {
      deps.clearWriteDenial();
      deps.resetContinuations();
      if (!state.task) state.task = taskForRequest(item.message.content);
      else if (steerTask(state.task, item.message.content)) {
        deps.resetArtifactCorrections();
        const staleNotice = runtimeNotices.findIndex(notice => notice.artifact);
        if (staleNotice !== -1) runtimeNotices.splice(staleNotice, 1);
      }
      store.saveTask?.(id, state.task);
    }
    yield {type: 'steered', steerId: item.steerId, content: item.message.content};
  }
}
