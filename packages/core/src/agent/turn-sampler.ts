import {
  CosmewError,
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
import {
  SAFETY_LIMITS,
  type PreparedRequest,
  type PromptPrefixSnapshot,
  type SampleResult,
  type StagnationAction,
} from './turn-types';

const MAX_CONSECUTIVE_ERROR_ROUNDS = 12;

/**
 * Stream một phản hồi model, kiểm tra event, điều phối tool call đồng thời ngay khi nhận,
 * gộp lượt ghi text vào journal và theo dõi đình trệ qua các vòng tool liên tiếp.
 */
export class TurnSampler {
  /** Số vòng tool đình trệ liên tiếp (đọc không đổi, bị từ chối hoặc lặp lỗi giống nhau). */
  private stagnant = 0;
  /** Chữ ký vòng lỗi trước để các lỗi debug khác nhau không kích hoạt nhầm dừng STALLED. */
  private lastFailureSignature = '';
  /** Tổng vòng liên tiếp không có bằng chứng `ok` mới (trần an toàn chống lỗi khác nhau vô tận). */
  private consecutiveErrorRounds = 0;
  /** Tránh chèn trùng STAGNATION_NOTICE khi bộ đếm đình trệ vẫn >= 3. */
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
   * Codex run_sampling_request + responses_retry: lỗi stream có thể thử lại sẽ lấy mẫu lại bằng
   * lịch sử đã ghi. Văn bản stream chỉ tạm thời nên bị huỷ công khai;
   * các tool đã xong giữ nguyên kết quả và không chạy lại.
   */
  async *prepareRetry(sample: SampleResult, attempt: number): AsyncGenerator<ModelEvent> {
    const error = sample.streamError;
    const {host, signal} = this.ctx;
    if (signal.aborted) throw new CosmewError('CANCELLED');
    const maxRetries = host.options.streamMaxRetries?.() ?? SAFETY_LIMITS.roundRetries;
    const retryable = error instanceof CosmewError && error.retryable && attempt < maxRetries;
    if (!retryable || !(error instanceof CosmewError)) throw error;
    yield {type: 'responseDiscarded', reason: 'retry', attempt: attempt + 1, maxRetries};
    const sleep = host.options.sleep ?? defaultRetrySleep;
    await sleep(error.retryAfterMs ?? codexBackoffMs(attempt + 1), signal);
  }

  /**
   * Stream một phản hồi model. Tool call hoàn chỉnh được chạy ngay khi tới; output tool trực tiếp
   * xen kẽ với event model; steering mới tới có thể ngắt ngang phản hồi.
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
    const usageBefore = ctx.getModelUsage(); // tổng từ các request cha trước đó
    const state = {requested: false, drained: false};
    const stepId = crypto.randomUUID();
    // Ngắt ngang sẽ gọi thêm model nên bị tắt khi ngân sách hoặc cửa sổ ngữ cảnh đã dừng dùng tool:
    // lúc đó steering sẽ đợi (hoãn lại) thay vì vượt qua lệnh dừng.
    const preemptable = !ctx.getStop();
    // Huỷ request chỉ đóng stream model; các tool đã điều phối vẫn giữ signal của turn.
    const requestAbort = new AbortController();
    const sampler = this;

    return yield* withModelHooks<SampleResult>(
      {
        hooks: host.options.hooks,
        baseInput: ctx.hookBaseInput(),
        samplingKind: 'sampling',
        signal,
        onBlocked: reason => {
          const err = new CosmewError('POLICY');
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
            const buildPromptPrefix = () =>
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
            turn.promptPrefix = buildPromptPrefix;
            turn.promptPrefixSnapshot = (): PromptPrefixSnapshot => ({
              prefix: buildPromptPrefix(),
              selection: structuredClone(host.selection),
              ...(ctx.request.reasoningEffort ? {reasoningEffort: ctx.request.reasoningEffort} : {}),
              ...(ctx.request.fastMode ? {fastMode: true} : {}),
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
            yield* readModelStream({ctx, iterator, requestAbort, preemptable, prepared, result, flights, usageBefore});
          } catch (error) {
            // Caller đã đóng stream và việc đóng stream model bị lỗi: lỗi đó là kết quả của turn
            // (nếu không generator lồng nhau ở chế độ đóng sẽ nuốt mất lỗi này).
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
            if (!terminal || emptyStop) result.streamError = new CosmewError('PROTOCOL', true);
            else {
              ctx.record({type: 'model.completed', stepId});
              const snapshot = turn.promptPrefixSnapshot?.();
              if (snapshot) host.recordPromptPrefix?.(snapshot);
            }
          }

          if (flights.length) {
            yield* sampler.drainTools(flights, result, state);
          }
        } finally {
          const cancelled =
            signal.aborted ||
            result.closedByConsumer ||
            (result.streamError instanceof CosmewError && result.streamError.code === 'CANCELLED');
          // Iterator bị bỏ dở không được để tool chạy sót sau khi turn đã kết thúc.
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

  /** Thu gom tool call đã xong, kích hoạt `PostToolBatch` và cập nhật trạng thái đình trệ. */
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
      // Các lệnh hoàn tất vẫn được trả lời và ghi nhận kể cả khi phản hồi lỗi sau đó,
      // để lần thử lại hoặc turn kế thấy kết quả thật thay vì chạy lại.
      suspended = true;
      const {results, failure} = yield* tools.drain(flights);
      suspended = false;
      state.drained = true;
      if (ctx.hasChildUsage() && receipt.usage) {
        suspended = true;
        yield {type: 'usage', usage: receipt.usage};
        suspended = false;
      }
      // Văn bản dang dở của phản hồi chưa hoàn tất không đưa vào lịch sử (Codex loại các mục
      // chưa đạt OutputItemDone); còn các lời gọi đã xong và kết quả của chúng thì giữ lại.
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
