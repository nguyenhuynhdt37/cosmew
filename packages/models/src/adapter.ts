import {
  generateText,
  streamText,
  InvalidToolInputError,
  JSONParseError,
  NoOutputGeneratedError,
  NoSuchToolError,
  type ModelMessage,
} from 'ai';
import {prepareToolSchemas} from './tool-schemas';
import {parseRateLimitHeaders} from './limits';
import {resolveThinkingWire, thinkingProtocolFor} from './effort-wire';
import {
  isCacheControlRejectionError,
  isEncryptedHistoryError,
  isFastModeRejectionError,
  isPromptCacheRetentionRejectionError,
  normalizeError,
  ProviderTransport,
  wait,
} from './http';
import {
  ANTHROPIC_WRITE_RATE,
  applyAnthropicCacheControl,
  applyBedrockCachePoints,
  applyRefreshedAuthHeaders,
  captureProviderReplay,
  createWireLanguageModel,
  estimateRequestInputTokens,
  idleDeadline,
  isAnthropicWire,
  isChatWire,
  isResponsesWire,
  isTextVerbosityRejectionError,
  normalizeToolCall,
  normalizeWireUsage,
  replayNamespaceFor,
  resolveCacheEconomics,
  resolveWireConfiguration,
  stripProviderReplay,
  type AnthropicCacheTtl,
} from './protocol-wires';
import {
  FutrynError,
  SAMPLED_PROMPT,
  budgetEfforts,
  idSchema,
  isCommentaryOnlyReplay,
  readOptimizationFlags,
  requestSchema,
  type ForkedPromptPrefix,
  type Message,
  type Provider,
  type ProviderReplay,
  providerReplaySchema,
  type ModelEvent,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type PromptReplayProfile,
  type SampledPromptEvent,
  type ToolCall,
  type Usage,
  usageSchema,
  attributeUsage,
  GENERATION_LIMITS,
  codexBackoffMs,
} from '@cosmew/contracts';

export {applyAnthropicCacheControl, applyBedrockCachePoints, estimateRequestInputTokens, stripProviderReplay};

export interface MediaOptions {
  /** Private continuation state is replayed only to its exact originating endpoint/model. */
  replayBinding?: Pick<ProviderReplay, 'providerId' | 'accountId' | 'protocol' | 'modelId' | 'endpointHash'>;
  /** Send assistant reasoning back as `reasoning_content` (DeepSeek, ADR 0048). */
  replayReasoning?: boolean;
  /** Wire protocol of the provider; decides where tool media goes (ADR 0041). */
  protocol?: Provider['protocol'];
  /** Override whether fallback user messages may carry PDF attachments (Chat Completions cannot). */
  supportsPdf?: boolean;
  /** The model's vision capability; `unsupported` never receives media. */
  vision?: 'supported' | 'unsupported' | 'unknown';
}

type UserPart = Exclude<Extract<ModelMessage, {role: 'user'}>['content'], string>[number];
type AssistantPart = Exclude<Extract<ModelMessage, {role: 'assistant'}>['content'], string>[number];

const mediaNote = (count: number) =>
  `[${count} attachment(s) from this result were not sent: the current model cannot view images or PDFs.]`;

/**
 * Cosmew messages → AI SDK messages, including assistant tool calls and tool results. Tool media
 * (ADR 0041): Anthropic carries images and PDFs inside the tool result; other protocols cannot, so
 * the media follows the run of tool results as one user message (OpenAI chat: images only). A model
 * known to lack vision gets a note instead of the media.
 */
export function toModelMessages(messages: Message[], media: MediaOptions = {}): ModelMessage[] {
  const out: ModelMessage[] = [];
  let pending: UserPart[] = [];
  const flush = () => {
    if (!pending.length) return;
    out.push({
      role: 'user',
      content: [{type: 'text', text: 'Attachments returned by the tool results above:'}, ...pending],
    });
    pending = [];
  };
  for (const m of messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'tool') {
      const attachments = m.attachments ?? [];
      const blocked = attachments.length > 0 && media.vision === 'unsupported';
      if (attachments.length && !blocked && isAnthropicWire(media.protocol)) {
        out.push({
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: m.toolCallId!,
              toolName: m.toolName!,
              output: {
                type: 'content',
                value: [
                  {type: 'text', text: m.content},
                  ...attachments.map(a => ({
                    type: 'file' as const,
                    data: {type: 'data' as const, data: a.data},
                    mediaType: a.mime,
                    filename: a.name,
                  })),
                ],
              },
            },
          ],
        });
        continue;
      }
      let text = m.content;
      if (blocked) text += '\n' + mediaNote(attachments.length);
      else if (attachments.length) {
        const allowPdf = media.supportsPdf ?? media.protocol !== 'chat';
        const sendable = attachments.filter(a => a.mime !== 'application/pdf' || allowPdf);
        if (sendable.length < attachments.length)
          text += `\n[${attachments.length - sendable.length} PDF attachment(s) not sent: this provider protocol cannot carry PDFs.]`;
        for (const a of sendable) pending.push({type: 'file', data: a.data, mediaType: a.mime, filename: a.name});
      }
      out.push({
        role: 'tool',
        content: [
          {type: 'tool-result', toolCallId: m.toolCallId!, toolName: m.toolName!, output: {type: 'text', value: text}},
        ],
      });
      continue;
    }
    if (m.role === 'user' && m.attachments?.length) {
      out.push({
        role: 'user',
        content:
          media.vision === 'unsupported'
            ? m.content + '\n' + mediaNote(m.attachments.length)
            : [
                {type: 'text', text: m.content},
                ...m.attachments.map(a => ({type: 'file' as const, data: a.data, mediaType: a.mime, filename: a.name})),
              ],
      });
      continue;
    }
    if (m.role === 'assistant' && m.providerReplay && media.replayBinding) {
      const replay = providerReplaySchema.parse(m.providerReplay);
      const bound = media.replayBinding;
      if (
        (replay.protocol !== 'chat' || media.replayReasoning) &&
        replay.providerId === bound.providerId &&
        replay.accountId === bound.accountId &&
        replay.protocol === bound.protocol &&
        replay.modelId === bound.modelId &&
        replay.endpointHash === bound.endpointHash
      ) {
        const namespace = replayNamespaceFor(replay.protocol);
        const parts: AssistantPart[] = [];
        for (const part of replay.parts) {
          if (part.type === 'text' && part.text === '' && part.metadata?.type !== 'compaction') continue;
          const providerOptions = part.metadata ? {[namespace]: part.metadata} : undefined;
          if (part.type === 'tool-call') {
            const call = m.toolCalls?.find(c => c.id === part.callId);
            if (!call) throw new FutrynError('INVALID_INPUT');
            parts.push({
              type: 'tool-call',
              toolCallId: call.id,
              toolName: call.name,
              input: call.input,
              providerOptions,
            });
            continue;
          }
          parts.push({type: part.type, text: part.text, providerOptions});
        }
        if (parts.length > 0) {
          out.push({role: 'assistant', content: parts});
          continue;
        }
      }
    }
    if (m.role === 'assistant' && m.toolCalls) {
      out.push({
        role: 'assistant',
        content: [
          // Bound Chat envelopes from the same Chat provider cannot cross model/account switches (ADR 0082),
          // while histories from other providers/protocols preserve `reasoning` for DeepSeek Reasoner.
          ...(media.replayReasoning &&
          m.reasoning &&
          (!m.providerReplay ||
            m.providerReplay.protocol !== 'chat' ||
            (media.replayBinding !== undefined && m.providerReplay.providerId !== media.replayBinding.providerId))
            ? [{type: 'reasoning' as const, text: m.reasoning}]
            : []),
          ...(m.content ? [{type: 'text' as const, text: m.content}] : []),
          ...m.toolCalls.map(c => ({type: 'tool-call' as const, toolCallId: c.id, toolName: c.name, input: c.input})),
        ],
      });
      continue;
    }
    out.push({role: m.role, content: m.content} as ModelMessage);
  }
  flush();
  return out;
}

const DEFAULT_GATEWAY_OUTPUT_TOKENS = 32_768;

type CompatibilityAttemptOptions = {
  disablePromptCacheRetention?: boolean;
  onPromptCacheRetentionSent?: () => void;
  disableTextVerbosity?: boolean;
  onTextVerbositySent?: () => void;
  disableAnthropicFastMode?: boolean;
  onAnthropicFastModeSent?: () => void;
};

export class ProviderAdapter implements ModelPort {
  /** Set on an Anthropic/Bedrock endpoint that rejects prompt-caching markers before any output. */
  private promptCacheUnsupported = false;
  private extendedAnthropicCacheUnsupported = false;
  /** Set on an OpenAI/ChatGPT Responses endpoint that rejects `prompt_cache_retention` before any output. */
  private promptCacheRetentionUnsupported = false;
  /** Set on an OpenAI/ChatGPT Responses endpoint that rejects `text.verbosity` before any output. */
  private textVerbosityUnsupported = false;
  /** Set on an Anthropic endpoint/model that rejects Fast Mode `speed: 'fast'` before any output. */
  private anthropicFastModeUnsupported = false;
  constructor(
    private readonly transport: ProviderTransport,
    private readonly modelId: string,
    private readonly info?: ModelInfo,
    private readonly forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>,
    private readonly thinkingBudgetMode: 'configured' | 'minimum' = 'configured',
  ) {}

  static forProbe(transport: ProviderTransport, modelId: string, info: ModelInfo | undefined, maxOutputTokens: number) {
    const adapter = new ProviderAdapter(transport, modelId, info, undefined, 'minimum');
    const levels = info?.reasoningEfforts ?? info?.reasoningOptions?.efforts;
    const effort =
      info?.capabilities.reasoning === 'supported'
        ? (['none', ...budgetEfforts] as const).find(level => levels?.includes(level))
        : undefined;
    if (!effort) return {adapter};

    const provider = transport.provider;
    const protocol = thinkingProtocolFor(provider.protocol);
    if (protocol) {
      try {
        resolveThinkingWire(provider, protocol, info, effort, maxOutputTokens, 'minimum');
      } catch (error) {
        // A budget model may have no room for thinking under the probe's small output cap.
        if (error instanceof FutrynError && error.code === 'UNSUPPORTED') return {adapter};
        throw error;
      }
    } else if (
      provider.protocol === 'bedrock' &&
      effort !== 'none' &&
      (effort === 'minimal' ||
        (provider.reasoning?.models?.[modelId]?.budgets?.[effort] ?? provider.reasoning?.budgets?.[effort]) !==
          undefined)
    ) {
      // Bedrock's configured budgets do not describe a provider minimum.
      return {adapter};
    }
    return {adapter, effort};
  }

  private attributedUsage(value: Usage): Usage {
    return attributeUsage(value, {
      accountId: this.transport.account.id,
      providerId: this.transport.provider.id,
      modelId: this.modelId,
    });
  }
  private replayBinding() {
    const p = this.transport.provider;
    return {
      providerId: p.id,
      accountId: this.transport.account.id,
      protocol: p.protocol as ProviderReplay['protocol'],
      modelId: this.modelId,
      endpointHash: new Bun.CryptoHasher('sha256').update(p.baseURL).digest('hex'),
    };
  }
  private captureReplay(content: readonly unknown[]): ProviderReplay | undefined {
    return captureProviderReplay(this.transport.provider, this.replayBinding(), content);
  }
  private async options(
    input: ModelRequest,
    signal?: AbortSignal,
    compat: CompatibilityAttemptOptions = {},
    requestMaxRetries?: number,
  ) {
    let request: ModelRequest;
    try {
      request = requestSchema.parse(input);
    } catch {
      throw new FutrynError('INVALID_INPUT');
    }
    if (request.modelId !== this.modelId) throw new FutrynError('INVALID_INPUT');
    const p = this.transport.provider;
    const flags = readOptimizationFlags();
    const useAnthropicCache = isAnthropicWire(p.protocol) && !this.promptCacheUnsupported;
    const ttl = this.anthropicCacheTtl(flags.providerCache);
    const extendedAnthropicCache = useAnthropicCache && ttl === '1h';
    const replayReasoning = isChatWire(p) && p.replayReasoning === true;
    const replay: PromptReplayProfile = {
      accountId: this.transport.account.id,
      modelId: this.modelId,
      binding: this.replayBinding(),
      replayReasoning,
    };
    const effort = request.reasoningEffort;
    const thinkingProtocol = thinkingProtocolFor(p.protocol);
    const thinking =
      effort && thinkingProtocol
        ? resolveThinkingWire(p, thinkingProtocol, this.info, effort, request.maxOutputTokens, this.thinkingBudgetMode)
        : undefined;
    let cachedInputEstimate: number | undefined;
    const getInputEstimate = () =>
      (cachedInputEstimate ??= estimateRequestInputTokens(request, flags.cacheAwarePrune ? replay : undefined));
    const needsHeadroomEstimate =
      thinking?.maxOutputTokens === undefined &&
      request.maxOutputTokens === undefined &&
      !isAnthropicWire(p.protocol) &&
      this.isCappedGateway() &&
      this.info?.outputLimit != null &&
      this.info.outputLimit > 0 &&
      Boolean(this.info?.contextLimit);
    const maxOutputTokens =
      thinking?.maxOutputTokens ?? this.outputCap(request, needsHeadroomEstimate ? getInputEstimate() : undefined);
    // The Anthropic SDK adds the budget back to max_tokens. Keep the wire cap
    // within the request/model ceiling and reserve at least one output token.
    const sdkMaxOutputTokens =
      maxOutputTokens === undefined ? undefined : maxOutputTokens - (thinking?.thinkingBudget ?? 0);
    // Unknown capability is tried (ADR 0017); only a model known to reject tools is refused up front.
    if (request.tools.length && this.info?.capabilities.tools === 'unsupported') throw new FutrynError('UNSUPPORTED');
    if (request.maxEstimatedCostUSD !== undefined) {
      const prices = this.info?.pricing;
      if (!prices) throw new FutrynError('BUDGET');
      // Deliberately an estimate guard, not an exact tokenizer or provider billing ceiling.
      const inputEstimate = getInputEstimate();
      const outputEstimate =
        maxOutputTokens ?? this.info?.outputLimit ?? GENERATION_LIMITS.anthropicFallbackOutputTokens;
      if (
        (inputEstimate * prices.inputPerMillion * (extendedAnthropicCache ? ANTHROPIC_WRITE_RATE['1h'] : 1) +
          outputEstimate * prices.outputPerMillion) /
          1000000 >
        request.maxEstimatedCostUSD
      )
        throw new FutrynError('BUDGET');
    }
    const wire = resolveWireConfiguration({
      provider: p,
      modelId: this.modelId,
      info: this.info,
      request,
      thinkingProviderOptions: thinking?.providerOptions,
      hasThinking: Boolean(thinking),
      maxOutputTokens,
      forkedPrompt: this.forkedPrompt,
      providerCacheEnabled: flags.providerCache,
      promptCacheRetentionUnsupported: this.promptCacheRetentionUnsupported,
      disablePromptCacheRetention: compat.disablePromptCacheRetention ?? false,
      textVerbosityUnsupported: this.textVerbosityUnsupported,
      disableTextVerbosity: compat.disableTextVerbosity ?? false,
      anthropicFastModeUnsupported: this.anthropicFastModeUnsupported,
      disableAnthropicFastMode: compat.disableAnthropicFastMode ?? false,
      resolveCacheKey: promptCacheKey,
    });
    const key = await this.transport.credential(signal);
    const responseHeaders: {value?: Headers} = {};
    // Adapters convert, never decide (ADR 0029): a call with wrong arguments or an unknown name is
    // passed to the Cosmew ToolRouter, which answers the model with INVALID_INPUT / UNKNOWN_TOOL, as
    // Codex responds-to-model. Only genuine wire faults (duplicate ids, >32 calls, oversize) fail here.
    const {tools, toolNames} = prepareToolSchemas(request.tools);
    // Codex stream_idle_timeout_ms: the provider timeout bounds silence (waiting for headers or
    // between chunks), not the whole response, so a long streamed answer or file is never cut.
    const idle = idleDeadline(p.streamIdleTimeoutMs ?? GENERATION_LIMITS.streamIdleTimeoutMs);
    const controller = new AbortController();
    const cleanupIdle = () => {
      idle.stop();
      signal?.removeEventListener('abort', cleanupIdle);
    };
    const abortSignal = AbortSignal.any([controller.signal, ...(signal ? [signal] : []), idle.signal]);
    controller.signal.addEventListener('abort', cleanupIdle, {once: true});
    signal?.addEventListener('abort', cleanupIdle, {once: true});
    let handedOff = false;
    try {
      const model = createWireLanguageModel({
        provider: p,
        modelId: this.modelId,
        key,
        fallbackApiKey: 'hannes-no-credential',
        wire,
        providerCacheEnabled: flags.providerCache,
        dispatch: (url, init) => this.requestWithRetries(url, init, idle.touch, requestMaxRetries),
        responseHeaders,
        onPromptCacheRetentionSent: compat.onPromptCacheRetentionSent,
        onTextVerbositySent: compat.onTextVerbositySent,
        onAnthropicFastModeSent: compat.onAnthropicFastModeSent,
      });
      const baseMessages = toModelMessages(request.messages, {
        protocol: p.protocol,
        supportsPdf: !isChatWire(p),
        replayBinding: replay.binding,
        vision: this.info?.capabilities.vision,
        replayReasoning,
      });
      const useBedrockCache = p.protocol === 'bedrock' && !this.promptCacheUnsupported;
      const cached = useAnthropicCache
        ? applyAnthropicCacheControl(
            request.instructions,
            baseMessages,
            tools,
            toolNames,
            flags.providerCache ? {ttl} : undefined,
          )
        : useBedrockCache
          ? applyBedrockCachePoints(request.instructions, baseMessages, tools, toolNames)
          : null;
      const finalMessages = cached ? cached.messages : baseMessages;
      const finalTools = cached ? cached.tools : tools;
      const systemPrompt = cached ? cached.system : request.instructions || undefined;
      handedOff = true;
      return {
        model,
        ...(systemPrompt ? {system: systemPrompt} : {}),
        messages: finalMessages,
        ...(sdkMaxOutputTokens !== undefined ? {maxOutputTokens: sdkMaxOutputTokens} : {}),
        ...(request.temperature !== undefined ? {temperature: request.temperature} : {}),
        ...(request.stopSequences?.length ? {stopSequences: [...request.stopSequences]} : {}),
        ...(wire.providerOptionsByProtocol ? {providerOptions: wire.providerOptionsByProtocol} : {}),
        maxRetries: 0,
        abortSignal,
        idleSignal: idle.signal,
        tools: request.tools.length ? finalTools : undefined,
        ...(request.toolChoice !== undefined && request.tools.length > 0 ? {toolChoice: request.toolChoice} : {}),
        experimental_telemetry: {isEnabled: false, recordInputs: false, recordOutputs: false},
        controller,
        responseHeaders,
        extendedAnthropicCache,
        replay,
        toolNames: new Set(toolNames),
        promptSample:
          flags.cacheAwarePrune || flags.providerCache
            ? {
                replay,
                ...(flags.providerCache && wire.resolvedCacheKey ? {keyRouting: true as const} : {}),
                cache: resolveCacheEconomics(
                  p,
                  this.info,
                  useAnthropicCache,
                  ttl,
                  wire.directOpenAIResponses || wire.directOpenAIChat || p.id === 'chatgpt-api',
                ),
              }
            : undefined,
      };
    } finally {
      if (!handedOff) cleanupIdle();
    }
  }

  private anthropicCacheTtl(enabled = readOptimizationFlags().providerCache): AnthropicCacheTtl {
    return enabled &&
      this.transport.provider.protocol === 'anthropic' &&
      !this.extendedAnthropicCacheUnsupported &&
      process.env.COSMEW_ANTHROPIC_CACHE_TTL === '1h'
      ? '1h'
      : '5m';
  }

  private reduceAnthropicCache(error: unknown): boolean {
    if (
      this.promptCacheUnsupported ||
      !(isAnthropicWire(this.transport.provider.protocol) || this.transport.provider.protocol === 'bedrock') ||
      !isCacheControlRejectionError(error)
    )
      return false;
    if (this.anthropicCacheTtl() === '1h') this.extendedAnthropicCacheUnsupported = true;
    else this.promptCacheUnsupported = true;
    return true;
  }
  private isCappedGateway(): boolean {
    const p = this.transport.provider;
    const directOpenAIChat = isChatWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
    if (isResponsesWire(p) || p.auth === 'oauth' || directOpenAIChat) return false;
    return p.protocol === 'gemini' || p.protocol === 'bedrock' || isChatWire(p);
  }

  /**
   * Output cap sent to the provider. OpenAI Responses, OAuth, and direct OpenAI Chat omit a default
   * cap unless the caller asked for one; Anthropic requires `max_tokens`; Gemini, Bedrock, and
   * third-party Chat gateways receive a safe headroom-aware cap when the model declares `outputLimit`.
   */
  private outputCap(request: ModelRequest, estimatedInputTokens?: number): number | undefined {
    const limit = this.info?.outputLimit ?? undefined;
    if (request.maxOutputTokens !== undefined) return Math.min(request.maxOutputTokens, limit ?? Infinity);
    if (isAnthropicWire(this.transport.provider.protocol))
      return limit ?? GENERATION_LIMITS.anthropicFallbackOutputTokens;
    if (this.isCappedGateway() && limit !== undefined && limit >= 16_384) {
      let cap = Math.min(limit, DEFAULT_GATEWAY_OUTPUT_TOKENS);
      if (this.info?.contextLimit) {
        const inputEstimate = estimatedInputTokens ?? estimateRequestInputTokens(request);
        const headroom = this.info.contextLimit - inputEstimate - 1_024;
        if (headroom < 1_024) return undefined;
        cap = Math.min(cap, headroom);
        if (cap >= this.info.contextLimit) return undefined;
      }
      return Math.floor(cap);
    }
    return undefined;
  }

  private withRefreshedAuth(init: RequestInit, key: string | undefined): RequestInit {
    const headers = new Headers(init.headers);
    applyRefreshedAuthHeaders(headers, this.transport.provider, key);
    return {...init, headers};
  }

  /**
   * Codex request retries (`request_max_retries`, retry_5xx + retry_transport, not 429): a request
   * that fails before its response streams is resent with backoff; a failed stream is the agent
   * loop's to re-sample. Short-lived credential sources (ADC, token command, OAuth) also get a
   * single invalidate-and-refresh retry on HTTP 401.
   */
  private async requestWithRetries(
    url: string | URL | Request,
    init: RequestInit,
    activity: () => void,
    maxRetries = this.transport.provider.requestMaxRetries ?? GENERATION_LIMITS.requestMaxRetries,
  ) {
    let authRefreshed = false;
    let transportAttempt = 0;
    let currentInit = init;
    for (;;) {
      try {
        return await this.transport.request(url, currentInit, Infinity, activity);
      } catch (error) {
        if (
          error instanceof FutrynError &&
          error.code === 'AUTH' &&
          !authRefreshed &&
          this.transport.canInvalidateCredential() &&
          !init.signal?.aborted
        ) {
          authRefreshed = true;
          this.transport.invalidateCredential();
          activity();
          const freshKey = await this.transport.credential(init.signal ?? undefined);
          currentInit = this.withRefreshedAuth(currentInit, freshKey);
          continue;
        }
        const retry =
          error instanceof FutrynError &&
          error.code === 'TRANSPORT' &&
          error.retryable &&
          transportAttempt < maxRetries &&
          !init.signal?.aborted;
        if (!retry) throw error;
        transportAttempt++;
        activity();
        await wait(error.retryAfterMs ?? codexBackoffMs(transportAttempt), init.signal ?? undefined);
        const freshKey = await this.transport.credential(init.signal ?? undefined);
        currentInit = this.withRefreshedAuth(currentInit, freshKey);
      }
    }
  }

  private async *withCompatibilityFallback<T>(
    request: ModelRequest,
    signal: AbortSignal | undefined,
    allowFallback: boolean,
    attempt: (state: {
      request: ModelRequest;
      disablePromptCacheRetention: boolean;
      onPromptCacheRetentionSent: () => void;
      disableTextVerbosity: boolean;
      onTextVerbositySent: () => void;
      disableAnthropicFastMode: boolean;
      onAnthropicFastModeSent: () => void;
      markObservedOutput: () => void;
    }) => AsyncIterable<T>,
  ): AsyncIterable<T> {
    let current = request;
    let strippedReplay = false;
    let retriedWithoutRetention = false;
    let retriedWithoutTextVerbosity = false;
    let retriedWithoutAnthropicFastMode = false;
    for (;;) {
      let observedOutput = false;
      let sentPromptCacheRetention = false;
      let sentTextVerbosity = false;
      let sentAnthropicFastMode = false;
      const markObservedOutput = () => {
        observedOutput = true;
        if (retriedWithoutRetention) this.promptCacheRetentionUnsupported = true;
        if (retriedWithoutTextVerbosity) this.textVerbosityUnsupported = true;
        if (retriedWithoutAnthropicFastMode) this.anthropicFastModeUnsupported = true;
      };
      try {
        yield* attempt({
          request: current,
          disablePromptCacheRetention: retriedWithoutRetention,
          onPromptCacheRetentionSent: () => {
            sentPromptCacheRetention = true;
          },
          disableTextVerbosity: retriedWithoutTextVerbosity,
          onTextVerbositySent: () => {
            sentTextVerbosity = true;
          },
          disableAnthropicFastMode: retriedWithoutAnthropicFastMode,
          onAnthropicFastModeSent: () => {
            sentAnthropicFastMode = true;
          },
          markObservedOutput,
        });
        if (retriedWithoutRetention) this.promptCacheRetentionUnsupported = true;
        if (retriedWithoutTextVerbosity) this.textVerbosityUnsupported = true;
        if (retriedWithoutAnthropicFastMode) this.anthropicFastModeUnsupported = true;
        return;
      } catch (e) {
        // A streamed tool may already have executed in core. Retrying here after
        // observable output would duplicate work without the loop's discard protocol.
        if (allowFallback && !observedOutput && !signal?.aborted) {
          if (!strippedReplay && current.messages.some(m => m.providerReplay) && isEncryptedHistoryError(e)) {
            strippedReplay = true;
            current = stripProviderReplay(current);
            continue;
          }
          if (this.reduceAnthropicCache(e)) continue;
          const anthropicWire = isAnthropicWire(this.transport.provider.protocol);
          if (
            anthropicWire &&
            !this.anthropicFastModeUnsupported &&
            !retriedWithoutAnthropicFastMode &&
            isFastModeRejectionError(e)
          ) {
            this.anthropicFastModeUnsupported = true;
            retriedWithoutAnthropicFastMode = true;
            continue;
          }
          if (
            anthropicWire &&
            !this.anthropicFastModeUnsupported &&
            !retriedWithoutAnthropicFastMode &&
            sentAnthropicFastMode &&
            e instanceof FutrynError &&
            e.code === 'INVALID_INPUT' &&
            !isEncryptedHistoryError(e) &&
            !isCacheControlRejectionError(e)
          ) {
            retriedWithoutAnthropicFastMode = true;
            continue;
          }
          const responsesWire = isResponsesWire(this.transport.provider);
          const explicitRetentionRejection = isPromptCacheRetentionRejectionError(e);
          if (
            responsesWire &&
            !this.promptCacheRetentionUnsupported &&
            !retriedWithoutRetention &&
            explicitRetentionRejection
          ) {
            this.promptCacheRetentionUnsupported = true;
            retriedWithoutRetention = true;
            continue;
          }
          const explicitTextVerbosityRejection = isTextVerbosityRejectionError(e);
          if (
            responsesWire &&
            !this.textVerbosityUnsupported &&
            !retriedWithoutTextVerbosity &&
            explicitTextVerbosityRejection
          ) {
            this.textVerbosityUnsupported = true;
            retriedWithoutTextVerbosity = true;
            continue;
          }
          if (
            responsesWire &&
            !this.promptCacheRetentionUnsupported &&
            !retriedWithoutRetention &&
            sentPromptCacheRetention &&
            ((e instanceof FutrynError && e.code === 'INVALID_INPUT' && !isEncryptedHistoryError(e)) ||
              isCacheControlRejectionError(e))
          ) {
            retriedWithoutRetention = true;
            continue;
          }
          if (
            responsesWire &&
            !this.textVerbosityUnsupported &&
            !retriedWithoutTextVerbosity &&
            sentTextVerbosity &&
            e instanceof FutrynError &&
            e.code === 'INVALID_INPUT' &&
            !isEncryptedHistoryError(e)
          ) {
            retriedWithoutTextVerbosity = true;
            continue;
          }
        }
        throw e;
      }
    }
  }

  /** Single bounded review sample, without provider compatibility replays. */
  streamOnce(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    return this.doStream(request, signal, false, {disablePromptCacheRetention: true, disableTextVerbosity: true}, 0);
  }

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
    let started = false;
    const self = this;
    yield* this.withCompatibilityFallback(request, signal, true, async function* (attempt) {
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
    });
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
    // The SDK may flush a truncated argument fragment as both an invalid call
    // and a tool-error. Wait for the finish reason before deciding its outcome.
    const held = new Map<string, {name: string; input: unknown}>();
    let invalidToolError = false;
    const afterInvalidTool: ToolCall[] = [];
    const emittedCallIds: string[] = [];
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
        if (part.type === 'tool-input-start') {
          pending.add(part.id);
        }
        if (part.type === 'abort') throw new FutrynError('CANCELLED');
        if (part.type === 'reasoning-delta') {
          yield {type: 'reasoningDelta', text: part.text};
        } else if (part.type === 'text-delta') {
          yield {type: 'textDelta', text: part.text};
        } else if (part.type === 'tool-call') {
          // No size or count ceiling (Codex); a repeated call id is still a broken stream.
          if (calls.has(part.toolCallId)) throw new FutrynError('PROTOCOL');
          calls.add(part.toolCallId);
          pending.delete(part.toolCallId);
          const invalid = 'invalid' in part && part.invalid;
          // The SDK emits a synthetic tool-error for a runtime-available tool withheld from `tools`
          // by policy/deferral. Pass only those well-formed calls to the router/dispatcher
          // (UNKNOWN_TOOL / DENIED); truly unadvertised capabilities stay PROTOCOL.
          const allowedHidden = request.reportHiddenTools?.includes(part.toolName) ?? false;
          const unknown =
            allowedHidden &&
            invalid &&
            !part.providerExecuted &&
            NoSuchToolError.isInstance(part.error) &&
            typeof part.input === 'object' &&
            part.input !== null;
          const recoverableInvalid =
            invalid &&
            !unknown &&
            !part.providerExecuted &&
            idSchema.safeParse(part.toolName).success &&
            options.toolNames.has(part.toolName) &&
            (InvalidToolInputError.isInstance(part.error) ||
              JSONParseError.isInstance(part.error) ||
              (part.error !== undefined && !NoSuchToolError.isInstance(part.error)));
          if (recoverableInvalid) {
            recoverableInvalidCalls.add(part.toolCallId);
            const safeInput =
              part.input !== null && typeof part.input === 'object' && !Array.isArray(part.input)
                ? part.input
                : {
                    __cosmew_invalid_json__:
                      typeof part.input === 'string' ? part.input : (JSON.stringify(part.input ?? '') ?? ''),
                  };
            held.set(part.toolCallId, {name: part.toolName, input: safeInput});
          } else if (invalid && !unknown) {
            held.set(part.toolCallId, {name: part.toolName, input: part.input});
          } else {
            if (unknown) unknownCalls.add(part.toolCallId);
            const call = normalizeToolCall(part.toolCallId, part.toolName, part.input);
            // A non-length tool error ends the response. Hold later calls until
            // we know they belong to a length-limited response.
            if (invalidToolError) afterInvalidTool.push(call);
            else {
              emittedCallIds.push(call.id);
              yield {type: 'toolCallComplete', call};
            }
          }
        } else if (part.type === 'finish') {
          const quota = options.responseHeaders.value ? parseRateLimitHeaders(options.responseHeaders.value) : [];
          const reported = this.attributedUsage(
            usageSchema.parse({
              ...normalizeWireUsage(part.totalUsage, this.info, options.extendedAnthropicCache),
              ...(quota.length ? {quota} : {}),
            }),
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
          // Codex Completed { end_turn: Some(false) }: the only such signal these transports expose is
          // Anthropic's `pause_turn` (the AI SDK folds it into "stop" but keeps the raw reason).
          const raw = (part as {rawFinishReason?: unknown}).rawFinishReason;
          // The SDK replay envelope may contain omitted or differently ordered call parts (e.g. when
          // recoverable invalid calls were held until finish); drop replay whenever its tool-call
          // sequence diverges from emitted calls so subsequent requests / --resume never hit INVALID_INPUT.
          const rawReplay =
            length && (pending.size || held.size) ? undefined : this.captureReplay(await result.content);
          const replayCallIds = rawReplay?.parts.filter(p => p.type === 'tool-call').map(p => p.callId) ?? [];
          const replayMatchesCalls =
            replayCallIds.length === emittedCallIds.length &&
            replayCallIds.every((id, index) => id === emittedCallIds[index]);
          const providerReplay = rawReplay && replayMatchesCalls ? rawReplay : undefined;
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

  async generate(
    request: ModelRequest,
    signal?: AbortSignal,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}> {
    const self = this;
    let generated!: {
      text: string;
      calls: ToolCall[];
      usage: Usage;
      finishReason: string;
      providerReplay?: ProviderReplay;
    };
    for await (const result of this.withCompatibilityFallback(request, signal, true, async function* (attempt) {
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
    })) {
      generated = result;
    }
    return generated;
  }

  private async collectStream(
    request: ModelRequest,
    signal?: AbortSignal,
    compat: CompatibilityAttemptOptions = {},
    onObservedOutput?: () => void,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}> {
    let text = '';
    const calls: ToolCall[] = [];
    let providerReplay: ProviderReplay | undefined;
    let completion: {usage: Usage; finishReason: string} | undefined;
    for await (const event of this.doStream(request, signal, true, compat)) {
      if (event.type !== 'started') onObservedOutput?.();
      if (event.type === 'responseDiscarded') {
        text = '';
        calls.length = 0;
        providerReplay = undefined;
      } else if (event.type === 'textDelta') text += event.text;
      else if (event.type === 'toolCallComplete') calls.push(event.call);
      else if (event.type === 'providerReplay') providerReplay = event.replay;
      else if (event.type === 'completed') completion = event;
    }
    if (!completion) throw new FutrynError('PROTOCOL');
    return {
      text,
      calls,
      usage: completion.usage,
      finishReason: completion.finishReason,
      ...(providerReplay ? {providerReplay} : {}),
    };
  }

  private async doGenerate(
    request: ModelRequest,
    signal?: AbortSignal,
    compat: CompatibilityAttemptOptions = {},
    onObservedOutput?: () => void,
  ): Promise<{text: string; calls: ToolCall[]; usage: Usage; finishReason: string; providerReplay?: ProviderReplay}> {
    // ChatGPT plan inference requires stream=true and store=false, including validation probes.
    if (this.transport.provider.auth === 'oauth' && this.transport.provider.protocol === 'responses') {
      return this.collectStream(request, signal, compat, onObservedOutput);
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
      let providerReplay = rawReplay;
      let orderedCalls = calls;
      if (rawReplay) {
        const replayCallIds = rawReplay.parts.filter(p => p.type === 'tool-call').map(p => p.callId);
        const byId = new Map(calls.map(c => [c.id, c]));
        if (replayCallIds.length === calls.length && replayCallIds.every(id => byId.has(id))) {
          orderedCalls = replayCallIds.map(id => byId.get(id)!);
        } else {
          providerReplay = undefined;
        }
      }
      const quota = options.responseHeaders.value ? parseRateLimitHeaders(options.responseHeaders.value) : [];
      return {
        ...(providerReplay ? {providerReplay} : {}),
        text: result.text,
        calls: orderedCalls,
        usage: this.attributedUsage(
          usageSchema.parse({
            ...normalizeWireUsage(result.totalUsage, this.info, options.extendedAnthropicCache),
            ...(quota.length ? {quota} : {}),
          }),
        ),
        finishReason: result.finishReason.replaceAll('-', '_'),
      };
    } catch (e) {
      // Gateways such as 9Router may always return SSE (`text/event-stream`) even for non-streaming calls.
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
      return this.collectStream(request, signal, compat, onObservedOutput);
    }
    throw new FutrynError('PROTOCOL');
  }
}

/** Stable, non-reversible per-conversation cache key (`prompt_cache_key`). */
export function promptCacheKey(conversationId: string): string {
  return (
    'futryn-' +
    new Bun.CryptoHasher('sha256')
      .update('futryn-prompt-cache:' + conversationId)
      .digest('hex')
      .slice(0, 32)
  );
}
