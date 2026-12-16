import {
  CosmewError,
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

/** Các mục steering đang chờ đánh dấu không ngắt ngang (vd thông báo tác vụ nền) sẽ đợi stream hiện tại kết thúc. */
const nonPreemptivePending = new WeakSet<object>();

export function markNonPreemptivePending(entry: object): void {
  nonPreemptivePending.add(entry);
}

/** Bằng true khi có mục steering đang chờ cần ngắt ngang phiên sampling model. */
export function isPreemptivePending(entry: object): boolean {
  return !nonPreemptivePending.has(entry);
}

/** Chuẩn hoá lỗi chưa rõ kiểu thành lỗi công khai mà turn trả ra. */
export function publicTurnError(error: unknown, signal: AbortSignal): CosmewError {
  // Turn đã huỷ phải báo huỷ bỏ, không báo lỗi provider nào tình cờ xảy ra đồng thời.
  if (signal.aborted) return new CosmewError('CANCELLED');
  if (error instanceof CosmewError) return error;
  return new CosmewError('PROTOCOL');
}

export const defaultRetrySleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CosmewError('CANCELLED'));
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new CosmewError('CANCELLED'));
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

export interface ReadModelStreamParams {
  ctx: TurnSamplerContext;
  iterator: AsyncIterator<ModelEvent>;
  requestAbort: AbortController;
  preemptable: boolean;
  prepared: PreparedRequest;
  result: SampleResult;
  flights: InFlight[];
  usageBefore: Usage | null;
}

export interface HandleModelEventParams {
  ctx: TurnSamplerContext;
  event: ModelEvent;
  prepared: PreparedRequest;
  result: SampleResult;
  flights: InFlight[];
  usageBefore: Usage | null;
}

/** Đọc các event tới khi stream kết thúc hoặc bị ngắt ngang; kiểm tra và xử lý từng event. */
export async function* readModelStream(params: ReadModelStreamParams): AsyncGenerator<ModelEvent> {
  const {ctx, iterator, requestAbort, preemptable, prepared, result, flights, usageBefore} = params;
  const {turn, progress, textBuffer} = ctx;
  let next: Promise<IteratorResult<ModelEvent>> | undefined;
  let failed = false;
  // Mã sau `yield` sẽ không chạy nếu caller đóng generator ngay đó; chỉ khối `finally` chạy.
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
      if (!step) continue; // đã có tiến triển
      next = undefined;
      if ('e' in step) throw step.e;
      if (step.r.done) break;

      const forward = handleModelEvent({ctx, event: step.r.value, prepared, result, flights, usageBefore});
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
    // Giống `for await`: lỗi khi đóng được nổi lên trừ khi thân vòng lặp đã có lỗi.
    if (failed) await iterator.return?.()?.catch(() => undefined);
    else await iterator.return?.();
  }
}

/** Kiểm tra và áp dụng một event model; trả về event cần chuyển tiếp cho caller nếu có. */
export function handleModelEvent(params: HandleModelEventParams): ModelEvent | undefined {
  const {ctx, event, prepared, result, flights, usageBefore} = params;
  const {host, tools, receipt, signal, flags, textBuffer} = ctx;
  if (result.terminal) throw new CosmewError('PROTOCOL');
  let usageChanged = false;
  if (event.type === 'usage' || event.type === 'completed') {
    const usage = attributeUsage(event.usage, {sessionId: host.id});
    // Provider thường lặp lại mức dùng cuối ở event completed. Lưu thay đổi
    // ngay lập tức (kể cả turn đã huỷ) và bỏ qua bản ghi trùng lặp.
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
  if (signal.aborted) throw new CosmewError('CANCELLED');
  // toolOutputDelta và subagent.* là event nội bộ của Cosmew: stream provider không thể tự tạo chúng.
  if (event.type === 'toolOutputDelta' || event.type.startsWith('subagent.')) throw new CosmewError('PROTOCOL');

  if (event.type === 'providerReplay') {
    if (result.providerReplay) throw new CosmewError('PROTOCOL');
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
    // Lời gọi hoàn chỉnh (adapter chỉ phát sau khi parse xong tham số) được chạy ngay trong khi
    // phần phản hồi còn lại tiếp tục stream. Delta tham số chưa đủ không đi tới đây.
    if (!prepared.offerTools || !prepared.available.length || prepared.toolChoice === 'none')
      throw new CosmewError('UNSUPPORTED');
    const repeated = result.calls.some(c => c.id === event.call.id) || tools.journalCalls.has(event.call.id);
    if (repeated) throw new CosmewError('PROTOCOL');
    tools.recordCall(event.call);
    result.calls.push(event.call);
    flights.push(
      tools.dispatch(event.call, event.call.name === 'read' ? prepared.readInvocation?.(event.call.id) : undefined),
    );
  }
  // Chỉ Cosmew mới chạy tool: stream từ provider không bao giờ được báo kết quả tool.
  if (event.type === 'toolResult') throw new CosmewError('PROTOCOL');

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

/** Đẩy các mục steering đang chờ vào `steps`, nạp skill được tham chiếu và làm mới trạng thái tác vụ. */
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
