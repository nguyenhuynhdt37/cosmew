import {generateText, streamText, NoOutputGeneratedError} from 'ai';
import {
  FutrynError,
  SAMPLED_PROMPT,
  attributeUsage,
  isCommentaryOnlyReplay,
  usageSchema,
  type ForkedPromptPrefix,
  type ModelEvent,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type ProviderReplay,
  type SampledPromptEvent,
  type ToolCall,
  type Usage,
} from '@cosmew/contracts';
import {normalizeError} from '../transport/errors';
import {parseRateLimitHeaders} from '../transport/limits';
import type {ProviderTransport} from '../transport/main';
import {captureProviderReplay, normalizeToolCall, normalizeWireUsage} from '../wire/usage-replay';
import {
  createCompatibilityState,
  requestWithRetries,
  withCompatibilityFallback,
  type CompatibilityAttemptOptions,
} from './fallback-policy';
import {buildAdapterOptions, createReplayBinding, resolveProbeEffort} from './options-builder';
import {
  EarlyPlanCallTracker,
  classifyStreamToolCall,
  collectStreamEvents,
  filterStreamReplay,
  reconcileGenerateReplay,
  type GenerateOutput,
} from './stream-helpers';

export class ProviderAdapter implements ModelPort {
  private readonly compatState = createCompatibilityState();
  constructor(
    private readonly transport: ProviderTransport,
    private readonly modelId: string,
    private readonly info?: ModelInfo,
    private readonly forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>,
    private readonly thinkingBudgetMode: 'configured' | 'minimum' = 'configured',
  ) {}

  static forProbe(transport: ProviderTransport, modelId: string, info: ModelInfo | undefined, maxOutputTokens: number) {
    const adapter = new ProviderAdapter(transport, modelId, info, undefined, 'minimum');
    const effort = resolveProbeEffort(transport.provider, modelId, info, maxOutputTokens);
    return effort ? {adapter, effort} : {adapter};
  }

  private attributedUsage(
    totalUsage: Parameters<typeof normalizeWireUsage>[0],
    headers: Headers | undefined,
    extendedAnthropicCache: boolean,
  ): Usage {
    const quota = headers ? parseRateLimitHeaders(headers) : [];
    const parsed = usageSchema.parse({
      ...normalizeWireUsage(totalUsage, this.info, extendedAnthropicCache),
      ...(quota.length ? {quota} : {}),
    });
    return attributeUsage(parsed, {
      accountId: this.transport.account.id,
      providerId: this.transport.provider.id,
      modelId: this.modelId,
    });
  }

  private captureReplay(content: readonly unknown[]): ProviderReplay | undefined {
    return captureProviderReplay(this.transport.provider, createReplayBinding(this.transport, this.modelId), content);
  }

  private options(
    input: ModelRequest,
    signal?: AbortSignal,
    compat: CompatibilityAttemptOptions = {},
    requestMaxRetries?: number,
  ) {
    return buildAdapterOptions(
      {
        transport: this.transport,
        modelId: this.modelId,
        info: this.info,
        forkedPrompt: this.forkedPrompt,
        thinkingBudgetMode: this.thinkingBudgetMode,
        compatState: this.compatState,
        dispatch: (url, init, activity, maxRetries) =>
          requestWithRetries(this.transport, url, init, activity, maxRetries),
      },
      input,
      signal,
      compat,
      requestMaxRetries,
    );
  }

  /** Một mẫu đánh giá có giới hạn duy nhất, không phát lại để dò tương thích provider. */
  streamOnce(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    return this.doStream(request, signal, false, {disablePromptCacheRetention: true, disableTextVerbosity: true}, 0);
  }

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    let started = false;
    const self = this;
    yield* withCompatibilityFallback(
      this.transport.provider,
      this.compatState,
      request,
      signal,
      true,
      async function* (attempt) {
        for await (const event of self.doStream(attempt.request, signal, started, {
          disablePromptCacheRetention: attempt.disablePromptCacheRetention,
          onPromptCacheRetentionSent: attempt.onPromptCacheRetentionSent,
          disableTextVerbosity: attempt.disableTextVerbosity,
          onTextVerbositySent: attempt.onTextVerbositySent,
          disableAnthropicFastMode: attempt.disableAnthropicFastMode,
          onAnthropicFastModeSent: attempt.onAnthropicFastModeSent,
        })) {
          if (event.type === 'started') started = true;
          else attempt.markObservedOutput();
          yield event;
        }
      },
    );
  }

  private async *doStream(
    request: ModelRequest,
    signal?: AbortSignal,
    skipStarted = false,
    compat: CompatibilityAttemptOptions = {},
    requestMaxRetries?: number,
  ): AsyncIterable<ModelEvent> {
    const options = await this.options(request, signal, compat, requestMaxRetries);
    let complete = false;
    const calls = new Set<string>();
    const pending = new Set<string>();
    const unknownCalls = new Set<string>();
    const recoverableInvalidCalls = new Set<string>();
    // SDK có thể đẩy mảnh đối số bị cắt cụt dưới cả dạng lời gọi không hợp lệ
    // và tool-error. Chờ lý do kết thúc trước khi quyết định kết quả.
    const held = new Map<string, {name: string; input: unknown}>();
    let invalidToolError = false;
    const afterInvalidTool: ToolCall[] = [];
    const emittedCallIds: string[] = [];
    const earlyPlan = new EarlyPlanCallTracker(options.toolNames.has('update_plan'));
    try {
      if (!skipStarted) yield {type: 'started', requestId: request.requestId};
      const result = streamText({...options, onError: () => {}});
      for await (const part of result.fullStream) {
        options.abortSignal.throwIfAborted();
        if (part.type === 'error') {
          if (NoOutputGeneratedError.isInstance(part.error)) throw new FutrynError('PROTOCOL', true);
          throw part.error;
        }
        if (part.type === 'tool-error') {
          if (part.providerExecuted) throw new FutrynError('PROTOCOL');
          if (unknownCalls.delete(part.toolCallId)) continue;
          if (recoverableInvalidCalls.delete(part.toolCallId)) continue;
          if (!held.has(part.toolCallId)) throw new FutrynError('PROTOCOL');
          invalidToolError = true;
        }
        const early = earlyPlan.consumeStreamPart(part as {type: string}, {
          calls,
          pending,
          emittedCallIds,
          invalidToolError,
          normalize: normalizeToolCall,
        });
        if (early.earlyCall) yield {type: 'toolCallComplete', call: early.earlyCall};
        if (early.skipToolCall) continue;
        if (part.type === 'abort') throw new FutrynError('CANCELLED');
        if (part.type === 'reasoning-delta') {
          yield {type: 'reasoningDelta', text: part.text};
        } else if (part.type === 'text-delta') {
          yield {type: 'textDelta', text: part.text};
        } else if (part.type === 'tool-call') {
          // Không áp trần kích thước hay số lượng (Codex); trùng call id vẫn coi là stream hỏng.
          if (calls.has(part.toolCallId)) throw new FutrynError('PROTOCOL');
          calls.add(part.toolCallId);
          pending.delete(part.toolCallId);
          const classified = classifyStreamToolCall(part, request.reportHiddenTools, options.toolNames);
          if (classified.kind === 'held') {
            if (classified.recoverable) recoverableInvalidCalls.add(part.toolCallId);
            held.set(part.toolCallId, {name: classified.name, input: classified.input});
          } else {
            if (classified.unknown) unknownCalls.add(part.toolCallId);
            const call = normalizeToolCall(part.toolCallId, part.toolName, part.input);
            // Lỗi tool không do vượt độ dài sẽ kết thúc phản hồi. Giữ các lời gọi đến sau cho tới khi
            // chắc chắn chúng thuộc một phản hồi bị giới hạn độ dài.
            if (invalidToolError) afterInvalidTool.push(call);
            else {
              emittedCallIds.push(call.id);
              yield {type: 'toolCallComplete', call};
            }
          }
        } else if (part.type === 'finish') {
          const reported = this.attributedUsage(
            part.totalUsage,
            options.responseHeaders.value,
            options.extendedAnthropicCache,
          );
          yield {type: 'usage', usage: reported};
          if (part.finishReason === 'interrupted') throw new FutrynError('PROTOCOL', true);
          const length = part.finishReason === 'length';
          if (
            part.finishReason === 'error' ||
            part.finishReason === 'other' ||
            (!length && (pending.size || invalidToolError))
          )
            throw new FutrynError('PROTOCOL');
          if (length) {
            for (const call of afterInvalidTool) {
              emittedCallIds.push(call.id);
              yield {type: 'toolCallComplete', call};
            }
          } else {
            for (const [id, call] of held) {
              const normalized = normalizeToolCall(id, call.name, call.input);
              emittedCallIds.push(normalized.id);
              yield {type: 'toolCallComplete', call: normalized};
            }
          }
          // Codex Completed { end_turn: Some(false) }: tín hiệu duy nhất các transport này cung cấp là
          // `pause_turn` của Anthropic (AI SDK gộp nó thành "stop" nhưng giữ lại lý do gốc).
          const raw = (part as {rawFinishReason?: unknown}).rawFinishReason;
          const rawReplay =
            length && (pending.size || held.size) ? undefined : this.captureReplay(await result.content);
          const providerReplay = filterStreamReplay(rawReplay, emittedCallIds);
          if (providerReplay) yield {type: 'providerReplay', replay: providerReplay};
          const commentaryOnly =
            calls.size === 0 && part.finishReason === 'stop' && isCommentaryOnlyReplay(providerReplay);
          complete = true;
          const sampled: SampledPromptEvent = {
            type: 'completed',
            finishReason: part.finishReason.replaceAll('-', '_'),
            usage: reported,
            ...(raw === 'pause_turn' ? {endTurn: false} : {}),
          };
          const promptSample = options.promptSample
            ? commentaryOnly
              ? {...options.promptSample, commentaryOnly: true as const}
              : options.promptSample
            : commentaryOnly
              ? {replay: options.replay, commentaryOnly: true as const}
              : undefined;
          if (promptSample) Object.defineProperty(sampled, SAMPLED_PROMPT, {value: promptSample});
          yield sampled;
        }
      }
      if (!complete) throw new FutrynError('PROTOCOL', true);
    } catch (e) {
      if (options.idleSignal.aborted && !signal?.aborted) throw new FutrynError('TIMEOUT', true);
      throw normalizeError(e, options.abortSignal, this.transport.sanitizeErrorText);
    } finally {
      options.controller.abort();
    }
  }

  async generate(request: ModelRequest, signal?: AbortSignal): Promise<GenerateOutput> {
    const self = this;
    let generated!: GenerateOutput;
    for await (const result of withCompatibilityFallback(
      this.transport.provider,
      this.compatState,
      request,
      signal,
      true,
      async function* (attempt) {
        const value = await self.doGenerate(
          attempt.request,
          signal,
          {
            disablePromptCacheRetention: attempt.disablePromptCacheRetention,
            onPromptCacheRetentionSent: attempt.onPromptCacheRetentionSent,
            disableTextVerbosity: attempt.disableTextVerbosity,
            onTextVerbositySent: attempt.onTextVerbositySent,
            disableAnthropicFastMode: attempt.disableAnthropicFastMode,
            onAnthropicFastModeSent: attempt.onAnthropicFastModeSent,
          },
          attempt.markObservedOutput,
        );
        attempt.markObservedOutput();
        yield value;
      },
    )) {
      generated = result;
    }
    return generated;
  }

  private async doGenerate(
    request: ModelRequest,
    signal?: AbortSignal,
    compat: CompatibilityAttemptOptions = {},
    onObservedOutput?: () => void,
  ): Promise<GenerateOutput> {
    // Suy luận gói ChatGPT yêu cầu stream=true và store=false, kể cả các yêu cầu thăm dò kiểm tra.
    if (this.transport.provider.auth === 'oauth' && this.transport.provider.protocol === 'responses') {
      return collectStreamEvents(this.doStream(request, signal, true, compat), onObservedOutput);
    }
    const options = await this.options(request, signal, compat);
    let sseFallback = false;
    try {
      const result = await generateText(options);
      if (
        result.finishReason === 'error' ||
        ['other', 'interrupted'].includes(result.finishReason) ||
        new Set(result.toolCalls.map(c => c.toolCallId)).size !== result.toolCalls.length
      )
        throw new FutrynError('PROTOCOL');
      const rawReplay = this.captureReplay(result.content);
      const calls = result.toolCalls.map(call => normalizeToolCall(call.toolCallId, call.toolName, call.input));
      const {orderedCalls, providerReplay} = reconcileGenerateReplay(calls, rawReplay);
      return {
        ...(providerReplay ? {providerReplay} : {}),
        text: result.text,
        calls: orderedCalls,
        usage: this.attributedUsage(result.totalUsage, options.responseHeaders.value, options.extendedAnthropicCache),
        finishReason: result.finishReason.replaceAll('-', '_'),
      };
    } catch (e) {
      // Các gateway như 9Router có thể luôn trả về SSE (`text/event-stream`) ngay cả khi gọi không streaming.
      const contentType = options.responseHeaders.value?.get('content-type')?.toLowerCase() ?? '';
      if (!signal?.aborted && contentType.includes('text/event-stream')) {
        sseFallback = true;
      } else {
        throw normalizeError(e, options.abortSignal, this.transport.sanitizeErrorText);
      }
    } finally {
      options.controller.abort();
    }
    if (sseFallback) {
      return collectStreamEvents(this.doStream(request, signal, true, compat), onObservedOutput);
    }
    throw new FutrynError('PROTOCOL');
  }
}
