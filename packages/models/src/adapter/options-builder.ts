import {
  FutrynError,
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
import {createWireLanguageModel, resolveWireConfiguration} from '../wire/main';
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
      // A budget model may have no room for thinking under the probe's small output cap.
      if (error instanceof FutrynError && error.code === 'UNSUPPORTED') return undefined;
      throw error;
    }
  } else if (
    provider.protocol === 'bedrock' &&
    effort !== 'none' &&
    (effort === 'minimal' ||
      (provider.reasoning?.models?.[modelId]?.budgets?.[effort] ?? provider.reasoning?.budgets?.[effort]) !== undefined)
  ) {
    // Bedrock's configured budgets do not describe a provider minimum.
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
 * Output cap sent to the provider. OpenAI Responses, OAuth, and direct OpenAI Chat omit a default
 * cap unless the caller asked for one; Anthropic requires `max_tokens`; Gemini, Bedrock, and
 * third-party Chat gateways receive a safe headroom-aware cap when the model declares `outputLimit`.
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
    throw new FutrynError('INVALID_INPUT');
  }
  if (request.modelId !== ctx.modelId) throw new FutrynError('INVALID_INPUT');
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
  // The Anthropic SDK adds the budget back to max_tokens. Keep the wire cap
  // within the request/model ceiling and reserve at least one output token.
  const sdkMaxOutputTokens =
    maxOutputTokens === undefined ? undefined : maxOutputTokens - (thinking?.thinkingBudget ?? 0);
  // Unknown capability is tried (ADR 0017); only a model known to reject tools is refused up front.
  if (request.tools.length && ctx.info?.capabilities.tools === 'unsupported') throw new FutrynError('UNSUPPORTED');
  if (request.maxEstimatedCostUSD !== undefined) {
    const prices = ctx.info?.pricing;
    if (!prices) throw new FutrynError('BUDGET');
    // Deliberately an estimate guard, not an exact tokenizer or provider billing ceiling.
    const inputEstimate = getInputEstimate();
    const outputEstimate = maxOutputTokens ?? ctx.info?.outputLimit ?? GENERATION_LIMITS.anthropicFallbackOutputTokens;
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
