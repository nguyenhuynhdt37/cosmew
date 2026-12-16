import {
  CosmewError,
  GENERATION_LIMITS,
  budgetEfforts,
  readOptimizationFlags,
  requestSchema,
  type ForkedPromptPrefix,
  type ModelInfo,
  type ModelRequest,
  type PromptReplayProfile,
  type Provider,
  type ProviderReplay,
} from '@cosmew/contracts';
import type {ProviderTransport} from '../transport/main';
import {resolveThinkingWire, thinkingProtocolFor} from '../wire/effort-wire';
import {createWireLanguageModel} from '../wire/main';
import {resolveWireConfiguration} from '../wire/wire-config';
import {
  ANTHROPIC_WRITE_RATE,
  applyAnthropicCacheControl,
  applyBedrockCachePoints,
  estimateRequestInputTokens,
  isAnthropicWire,
  isChatWire,
  isResponsesWire,
  resolveCacheEconomics,
} from '../wire/prompt-cache';
import {idleDeadline} from '../wire/usage-replay';
import {anthropicCacheTtl, type AdapterCompatibilityState, type CompatibilityAttemptOptions} from './fallback-policy';
import {promptCacheKey, toModelMessages} from './message-mapper';
import {prepareToolSchemas} from './tool-schemas';

const DEFAULT_GATEWAY_OUTPUT_TOKENS = 32_768;

export function createReplayBinding(transport: ProviderTransport, modelId: string) {
  const p = transport.provider;
  return {
    providerId: p.id,
    accountId: transport.account.id,
    protocol: p.protocol as ProviderReplay['protocol'],
    modelId,
    endpointHash: new Bun.CryptoHasher('sha256').update(p.baseURL).digest('hex'),
  };
}

export function resolveProbeEffort(
  provider: Provider,
  modelId: string,
  info: ModelInfo | undefined,
  maxOutputTokens: number,
): string | undefined {
  const levels = info?.reasoningEfforts ?? info?.reasoningOptions?.efforts;
  const effort =
    info?.capabilities.reasoning === 'supported'
      ? (['none', ...budgetEfforts] as const).find(level => levels?.includes(level))
      : undefined;
  if (!effort) return undefined;

  const protocol = thinkingProtocolFor(provider.protocol);
  if (protocol) {
    try {
      resolveThinkingWire(provider, protocol, info, effort, maxOutputTokens, 'minimum');
    } catch (error) {
      // Model giá rẻ có thể không đủ chỗ cho suy luận dưới trần output nhỏ của lệnh thăm dò.
      if (error instanceof CosmewError && error.code === 'UNSUPPORTED') return undefined;
      throw error;
    }
  } else if (
    provider.protocol === 'bedrock' &&
    effort !== 'none' &&
    (effort === 'minimal' ||
      (provider.reasoning?.models?.[modelId]?.budgets?.[effort] ?? provider.reasoning?.budgets?.[effort]) !== undefined)
  ) {
    // Các mức ngân sách cấu hình của Bedrock không đại diện cho ngưỡng tối thiểu của provider.
    return undefined;
  }
  return effort;
}

function isCappedGateway(provider: Provider): boolean {
  const directOpenAIChat =
    isChatWire(provider) && provider.id === 'openai' && provider.baseURL === 'https://api.openai.com/v1';
  if (isResponsesWire(provider) || provider.auth === 'oauth' || directOpenAIChat) return false;
  return provider.protocol === 'gemini' || provider.protocol === 'bedrock' || isChatWire(provider);
}

/**
 * Trần output gửi tới provider. OpenAI Responses, OAuth và OpenAI Chat trực tiếp bỏ qua trần mặc định
 * trừ khi caller yêu cầu; Anthropic bắt buộc có `max_tokens`; Gemini, Bedrock và các
 * gateway Chat bên thứ ba nhận trần an toàn có dự phòng khi model khai báo `outputLimit`.
 */
function outputCap(
  provider: Provider,
  info: ModelInfo | undefined,
  request: ModelRequest,
  estimatedInputTokens?: number,
): number | undefined {
  const limit = info?.outputLimit ?? undefined;
  if (request.maxOutputTokens !== undefined) return Math.min(request.maxOutputTokens, limit ?? Infinity);
  if (isAnthropicWire(provider.protocol)) return limit ?? GENERATION_LIMITS.anthropicFallbackOutputTokens;
  if (isCappedGateway(provider) && limit !== undefined && limit >= 16_384) {
    let cap = Math.min(limit, DEFAULT_GATEWAY_OUTPUT_TOKENS);
    if (info?.contextLimit) {
      const inputEstimate = estimatedInputTokens ?? estimateRequestInputTokens(request);
      const headroom = info.contextLimit - inputEstimate - 1_024;
      if (headroom < 1_024) return undefined;
      cap = Math.min(cap, headroom);
      if (cap >= info.contextLimit) return undefined;
    }
    return Math.floor(cap);
  }
  return undefined;
}

function assertRequestBudget(params: {
  request: ModelRequest;
  info: ModelInfo | undefined;
  maxOutputTokens: number | undefined;
  extendedAnthropicCache: boolean;
  getInputEstimate: () => number;
}): void {
  const {request, info, maxOutputTokens, extendedAnthropicCache, getInputEstimate} = params;
  if (request.maxEstimatedCostUSD === undefined) return;
  const prices = info?.pricing;
  if (!prices) throw new CosmewError('BUDGET');
  // Cố ý chỉ là ngưỡng ước lượng bảo vệ, không phải bộ tách token chính xác hay trần tính phí của provider.
  const inputEstimate = getInputEstimate();
  const outputEstimate = maxOutputTokens ?? info?.outputLimit ?? GENERATION_LIMITS.anthropicFallbackOutputTokens;
  const estimatedCost =
    (inputEstimate * prices.inputPerMillion * (extendedAnthropicCache ? ANTHROPIC_WRITE_RATE['1h'] : 1) +
      outputEstimate * prices.outputPerMillion) /
    1_000_000;
  if (estimatedCost > request.maxEstimatedCostUSD) throw new CosmewError('BUDGET');
}

function createIdleAbortController(streamIdleTimeoutMs: number | undefined, signal?: AbortSignal) {
  // Codex stream_idle_timeout_ms: timeout của provider chỉ giới hạn thời gian im lặng (chờ header hoặc
  // giữa các chunk), không giới hạn toàn bộ phản hồi, nên câu trả lời hay tệp stream dài không bao giờ bị cắt.
  const idle = idleDeadline(streamIdleTimeoutMs ?? GENERATION_LIMITS.streamIdleTimeoutMs);
  const controller = new AbortController();
  const cleanup = () => {
    idle.stop();
    signal?.removeEventListener('abort', cleanup);
  };
  const abortSignal = AbortSignal.any([controller.signal, ...(signal ? [signal] : []), idle.signal]);
  controller.signal.addEventListener('abort', cleanup, {once: true});
  signal?.addEventListener('abort', cleanup, {once: true});
  return {idle, controller, abortSignal, cleanup};
}

export interface AdapterOptionsContext {
  transport: ProviderTransport;
  modelId: string;
  info?: ModelInfo;
  forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>;
  thinkingBudgetMode: 'configured' | 'minimum';
  compatState: Readonly<AdapterCompatibilityState>;
  dispatch: (
    url: string | URL | Request,
    init: RequestInit,
    activity: () => void,
    maxRetries?: number,
  ) => Promise<Response>;
}

export async function buildAdapterOptions(
  ctx: AdapterOptionsContext,
  input: ModelRequest,
  signal?: AbortSignal,
  compat: CompatibilityAttemptOptions = {},
  requestMaxRetries?: number,
) {
  let request: ModelRequest;
  try {
    request = requestSchema.parse(input);
  } catch {
    throw new CosmewError('INVALID_INPUT');
  }
  if (request.modelId !== ctx.modelId) throw new CosmewError('INVALID_INPUT');
  const p = ctx.transport.provider;
  const flags = readOptimizationFlags();
  const useAnthropicCache = isAnthropicWire(p.protocol) && !ctx.compatState.promptCacheUnsupported;
  const ttl = anthropicCacheTtl(p, ctx.compatState, flags.providerCache);
  const extendedAnthropicCache = useAnthropicCache && ttl === '1h';
  const replayReasoning = isChatWire(p) && p.replayReasoning === true;
  const replay: PromptReplayProfile = {
    accountId: ctx.transport.account.id,
    modelId: ctx.modelId,
    binding: createReplayBinding(ctx.transport, ctx.modelId),
    replayReasoning,
  };
  const effort = request.reasoningEffort;
  const thinkingProtocol = thinkingProtocolFor(p.protocol);
  const thinking =
    effort && thinkingProtocol
      ? resolveThinkingWire(p, thinkingProtocol, ctx.info, effort, request.maxOutputTokens, ctx.thinkingBudgetMode)
      : undefined;
  let cachedInputEstimate: number | undefined;
  const getInputEstimate = () =>
    (cachedInputEstimate ??= estimateRequestInputTokens(request, flags.cacheAwarePrune ? replay : undefined));
  const needsHeadroomEstimate =
    thinking?.maxOutputTokens === undefined &&
    request.maxOutputTokens === undefined &&
    !isAnthropicWire(p.protocol) &&
    isCappedGateway(p) &&
    ctx.info?.outputLimit != null &&
    ctx.info.outputLimit > 0 &&
    Boolean(ctx.info?.contextLimit);
  const maxOutputTokens =
    thinking?.maxOutputTokens ??
    outputCap(p, ctx.info, request, needsHeadroomEstimate ? getInputEstimate() : undefined);
  // Anthropic SDK tự cộng ngược phần ngân sách vào max_tokens. Giữ trần truyền tải
  // trong giới hạn của yêu cầu/model và chừa ít nhất một output token.
  const sdkMaxOutputTokens =
    maxOutputTokens === undefined ? undefined : maxOutputTokens - (thinking?.thinkingBudget ?? 0);
  // Khả năng chưa rõ sẽ được thử (ADR 0017); chỉ từ chối trước với model đã biết không hỗ trợ tool.
  if (request.tools.length && ctx.info?.capabilities.tools === 'unsupported') throw new CosmewError('UNSUPPORTED');
  assertRequestBudget({
    request,
    info: ctx.info,
    maxOutputTokens,
    extendedAnthropicCache,
    getInputEstimate,
  });
  const wire = resolveWireConfiguration({
    provider: p,
    modelId: ctx.modelId,
    info: ctx.info,
    request,
    thinkingProviderOptions: thinking?.providerOptions,
    hasThinking: Boolean(thinking),
    maxOutputTokens,
    forkedPrompt: ctx.forkedPrompt,
    providerCacheEnabled: flags.providerCache,
    promptCacheRetentionUnsupported: ctx.compatState.promptCacheRetentionUnsupported,
    disablePromptCacheRetention: compat.disablePromptCacheRetention ?? false,
    textVerbosityUnsupported: ctx.compatState.textVerbosityUnsupported,
    disableTextVerbosity: compat.disableTextVerbosity ?? false,
    anthropicFastModeUnsupported: ctx.compatState.anthropicFastModeUnsupported,
    disableAnthropicFastMode: compat.disableAnthropicFastMode ?? false,
    resolveCacheKey: promptCacheKey,
  });
  const key = await ctx.transport.credential(signal);
  const responseHeaders: {value?: Headers} = {};
  // Adapter chỉ chuyển đổi, không quyết định (ADR 0029): lời gọi sai đối số hoặc tên lạ được chuyển
  // sang ToolRouter của Cosmew để trả về INVALID_INPUT / UNKNOWN_TOOL cho model, giống cách
  // Codex phản hồi model. Chỉ lỗi truyền tải thực sự (trùng id, >32 lời gọi, quá cỡ) mới thất bại tại đây.
  const {tools, toolNames} = prepareToolSchemas(request.tools);
  const {
    idle,
    controller,
    abortSignal,
    cleanup: cleanupIdle,
  } = createIdleAbortController(p.streamIdleTimeoutMs, signal);
  let handedOff = false;
  try {
    const model = createWireLanguageModel({
      provider: p,
      modelId: ctx.modelId,
      key,
      fallbackApiKey: 'hannes-no-credential',
      wire,
      providerCacheEnabled: flags.providerCache,
      dispatch: (url, init) => ctx.dispatch(url, init, idle.touch, requestMaxRetries),
      responseHeaders,
      onPromptCacheRetentionSent: compat.onPromptCacheRetentionSent,
      onTextVerbositySent: compat.onTextVerbositySent,
      onAnthropicFastModeSent: compat.onAnthropicFastModeSent,
    });
    const baseMessages = toModelMessages(request.messages, {
      protocol: p.protocol,
      supportsPdf: !isChatWire(p),
      replayBinding: replay.binding,
      vision: ctx.info?.capabilities.vision,
      replayReasoning,
    });
    const useBedrockCache = p.protocol === 'bedrock' && !ctx.compatState.promptCacheUnsupported;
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
                ctx.info,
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
