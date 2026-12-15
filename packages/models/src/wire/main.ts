import {createAnthropic} from '@ai-sdk/anthropic';
import {createAmazonBedrock} from '@ai-sdk/amazon-bedrock';
import {createGoogle} from '@ai-sdk/google';
import {createOpenAI} from '@ai-sdk/openai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import type {LanguageModel} from 'ai';
import {streamText} from 'ai';
import {
  FutrynError,
  supportsFastMode,
  type ForkedPromptPrefix,
  type ModelInfo,
  type ModelRequest,
  type Provider,
} from '@cosmew/contracts';
import {
  capBedrockThinking,
  createStandardWireFetch,
  createVertexAnthropicWireFetch,
  createWireFetch,
  resolveConfiguredTextVerbosity,
  type WireDispatch,
} from './auth-fetch';
import {enableChatDeltaValidation} from './chat-delta';
import {isAnthropicWire, isAzureResponses, isChatWire, isResponsesWire} from './prompt-cache';
import {chatUsage} from './usage-replay';

type ProviderOptionsMap = Parameters<typeof streamText>[0]['providerOptions'];

const OPENAI_DEVELOPER_SYSTEM_MODEL = /^(?:gpt-[56]|o[134](?:\b|-))/i;
/** `@ai-sdk/openai` strips `promptCacheRetention` and logs a stderr warning on GPT-6+ models. */
const OPENAI_GPT6_OR_LATER_MODEL = /^gpt-(?:[6-9]|\d{2,})(?:\b|[.-])/i;
const OPENAI_GPT5_OR_LATER_MODEL = /^(?:openai\/)?gpt-(?:[5-9]|\d{2,})(?:\b|[.-])/i;

type BedrockReasoningOptions = {
  bedrock: {
    reasoningConfig:
      | {type: 'disabled'}
      | {type: 'enabled'; budgetTokens: number}
      | {type: 'enabled'; maxReasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'};
  };
};

export interface WireConfiguration {
  useOpenAIPriority: boolean;
  anthropicFastModeSent: boolean;
  directOpenAIResponses: boolean;
  directOpenAIChat: boolean;
  useChatCacheKey: boolean;
  useChatSessionHeaders: boolean;
  useDefaultReasoningSummary: boolean;
  textVerbositySent: boolean;
  resolvedCacheKey?: string;
  bedrockOutputCap?: number;
  bedrockReasoningOptions?: BedrockReasoningOptions;
  providerOptionsByProtocol?: ProviderOptionsMap;
}

function resolveBedrockReasoningOptions(
  provider: Provider,
  modelId: string,
  effort: string | undefined,
): BedrockReasoningOptions | undefined {
  if (provider.protocol !== 'bedrock' || !effort) return undefined;
  if (effort === 'none') return {bedrock: {reasoningConfig: {type: 'disabled'}}};
  const modelDecl = provider.reasoning?.models?.[modelId];
  const budget =
    effort === 'minimal' ||
    effort === 'low' ||
    effort === 'medium' ||
    effort === 'high' ||
    effort === 'xhigh' ||
    effort === 'max'
      ? (modelDecl?.budgets?.[effort] ?? provider.reasoning?.budgets?.[effort])
      : undefined;
  if (budget !== undefined) {
    return {bedrock: {reasoningConfig: {type: 'enabled', budgetTokens: budget}}};
  }
  if (effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh' || effort === 'max') {
    return {bedrock: {reasoningConfig: {type: 'enabled', maxReasoningEffort: effort}}};
  }
  return undefined;
}

export function resolveWireConfiguration(params: {
  provider: Provider;
  modelId: string;
  info?: ModelInfo;
  request: ModelRequest;
  thinkingProviderOptions?: ProviderOptionsMap;
  hasThinking: boolean;
  maxOutputTokens?: number;
  forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>;
  providerCacheEnabled: boolean;
  promptCacheRetentionUnsupported: boolean;
  disablePromptCacheRetention: boolean;
  textVerbosityUnsupported?: boolean;
  disableTextVerbosity?: boolean;
  anthropicFastModeUnsupported?: boolean;
  disableAnthropicFastMode?: boolean;
  resolveCacheKey: (rawKey: string) => string;
}): WireConfiguration {
  const {
    provider: p,
    modelId,
    info,
    request,
    thinkingProviderOptions,
    hasThinking,
    maxOutputTokens,
    forkedPrompt,
    providerCacheEnabled,
    promptCacheRetentionUnsupported,
    disablePromptCacheRetention,
    textVerbosityUnsupported = false,
    disableTextVerbosity = false,
    anthropicFastModeUnsupported = false,
    disableAnthropicFastMode = false,
    resolveCacheKey,
  } = params;

  const useFastMode = request.fastMode === true && supportsFastMode(p, modelId);
  const useAnthropicFastMode =
    useFastMode && isAnthropicWire(p.protocol) && !anthropicFastModeUnsupported && !disableAnthropicFastMode;
  const useOpenAIPriority = useFastMode && (isResponsesWire(p) || isChatWire(p));
  const effort = request.reasoningEffort;
  const supportedEfforts = info?.reasoningEfforts ?? info?.reasoningOptions?.efforts;
  const reasoningSupport = info?.capabilities.reasoning;
  if (effort && !hasThinking && (reasoningSupport === 'unsupported' || !supportedEfforts?.includes(effort))) {
    throw new FutrynError('UNSUPPORTED', false, null, 'levels');
  }
  if (info?.contextLimit && maxOutputTokens !== undefined && maxOutputTokens >= info.contextLimit) {
    throw new FutrynError('CONTEXT_LIMIT');
  }

  const directOpenAIResponses = isResponsesWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
  const useDefaultReasoningSummary =
    directOpenAIResponses &&
    !effort &&
    reasoningSupport !== 'unsupported' &&
    (reasoningSupport === 'supported' || Boolean(supportedEfforts?.length));
  const directOpenAIChat = isChatWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
  const useChatCacheKey = providerCacheEnabled && directOpenAIChat;
  // OpenAI-compatible gateways/routers (e.g. 9Router, LiteLLM, OpenRouter, vLLM/SGLang) rely on
  // sticky-session HTTP headers for shard/account KV-cache affinity across `--resume` invocations
  // without altering the strict Chat Completions JSON body schema (ADR 0183).
  const useChatSessionHeaders = providerCacheEnabled && isChatWire(p) && !directOpenAIChat;
  const resolvedCacheKey =
    (isResponsesWire(p) || useChatCacheKey || useChatSessionHeaders) && request.cacheKey
      ? resolveCacheKey(request.cacheKey)
      : undefined;

  // A fork may use a different effort without changing the role of the cached system prompt.
  const inheritedReasoning =
    forkedPrompt && request.cacheKey === forkedPrompt.cacheKey ? forkedPrompt.usesReasoningEffort : undefined;
  const useDeveloperSystemMessage =
    (inheritedReasoning ?? Boolean(request.reasoningEffort)) || OPENAI_DEVELOPER_SYSTEM_MODEL.test(modelId);
  const systemMessageMode = useDeveloperSystemMessage
    ? 'developer'
    : inheritedReasoning === false
      ? 'system'
      : undefined;
  const usePromptCacheRetention =
    Boolean(request.cacheKey) &&
    (p.id === 'openai' || p.id === 'chatgpt-api') &&
    !OPENAI_GPT6_OR_LATER_MODEL.test(modelId) &&
    !promptCacheRetentionUnsupported &&
    !disablePromptCacheRetention;
  const configuredTextVerbosity =
    isResponsesWire(p) && OPENAI_GPT5_OR_LATER_MODEL.test(modelId) && !textVerbosityUnsupported && !disableTextVerbosity
      ? resolveConfiguredTextVerbosity()
      : undefined;
  const textVerbositySent = configuredTextVerbosity !== undefined;

  const providerOptions = isResponsesWire(p)
    ? {
        store: false,
        include: ['reasoning.encrypted_content'],
        ...(request.tools.length > 0 ? {parallelToolCalls: true} : {}),
        ...(configuredTextVerbosity ? {textVerbosity: configuredTextVerbosity} : {}),
        ...(useOpenAIPriority ? {serviceTier: 'priority' as const} : {}),
        ...(systemMessageMode ? {systemMessageMode} : {}),
        ...(resolvedCacheKey ? {promptCacheKey: resolvedCacheKey} : {}),
        ...(usePromptCacheRetention ? {promptCacheRetention: '24h' as const} : {}),
        ...(effort
          ? {
              reasoningEffort: effort,
              forceReasoning: true,
              // Explicit null suppresses the AI SDK's implicit detailed summary. Verified live:
              // `chatgpt-api` returns `summary: null`, so keep `'auto'` restricted to OpenAI's
              // direct API (`https://api.openai.com/v1`) and pass `null` elsewhere.
              reasoningSummary: directOpenAIResponses ? 'auto' : null,
            }
          : useDefaultReasoningSummary
            ? {reasoningSummary: 'auto'}
            : {}),
      }
    : isChatWire(p) && (request.reasoningEffort || useOpenAIPriority)
      ? {
          ...(request.reasoningEffort ? {reasoningEffort: request.reasoningEffort} : {}),
          ...(useOpenAIPriority ? {serviceTier: 'priority' as const} : {}),
        }
      : undefined;

  const bedrockOutputCap = maxOutputTokens ?? info?.outputLimit ?? undefined;
  const bedrockReasoningOptions = resolveBedrockReasoningOptions(p, modelId, request.reasoningEffort);
  // The OpenAI-compatible AI SDK adapter names its provider options after the configured
  // provider (`<id>.chat` -> `<id>`). This is the only generic Chat transport option we
  // pass through: model metadata must explicitly advertise the effort first (above).
  const providerOptionsByProtocol: ProviderOptionsMap = useAnthropicFastMode
    ? {
        ...thinkingProviderOptions,
        anthropic: {
          ...(thinkingProviderOptions && 'anthropic' in thinkingProviderOptions
            ? thinkingProviderOptions.anthropic
            : {}),
          speed: 'fast',
        },
      }
    : (thinkingProviderOptions ??
      bedrockReasoningOptions ??
      (providerOptions === undefined
        ? undefined
        : isResponsesWire(p) || useOpenAIPriority
          ? {openai: providerOptions}
          : {[p.id]: providerOptions}));

  return {
    useOpenAIPriority,
    anthropicFastModeSent: useAnthropicFastMode,
    directOpenAIResponses,
    directOpenAIChat,
    useChatCacheKey,
    useChatSessionHeaders,
    useDefaultReasoningSummary,
    textVerbositySent,
    resolvedCacheKey,
    bedrockOutputCap,
    bedrockReasoningOptions,
    providerOptionsByProtocol,
  };
}

export function createWireLanguageModel(params: {
  provider: Provider;
  modelId: string;
  key: string | undefined;
  fallbackApiKey: string;
  wire: WireConfiguration;
  providerCacheEnabled: boolean;
  dispatch: WireDispatch;
  responseHeaders: {value?: Headers};
  onPromptCacheRetentionSent?: () => void;
  onTextVerbositySent?: () => void;
  onAnthropicFastModeSent?: () => void;
}): LanguageModel {
  const {
    provider: p,
    modelId,
    key,
    fallbackApiKey,
    wire,
    providerCacheEnabled,
    dispatch,
    responseHeaders,
    onPromptCacheRetentionSent,
    onTextVerbositySent,
    onAnthropicFastModeSent,
  } = params;

  const customFetch = createStandardWireFetch({
    provider: p,
    key,
    wire,
    providerCacheEnabled,
    dispatch,
    responseHeaders,
    onPromptCacheRetentionSent,
    onTextVerbositySent,
    onAnthropicFastModeSent,
  });

  const settings = {baseURL: p.baseURL, apiKey: key ?? fallbackApiKey, fetch: customFetch};
  let model: LanguageModel;

  if (p.protocol === 'anthropic') {
    model = createAnthropic(settings)(modelId);
  } else if (p.protocol === 'vertex-anthropic') {
    const vertexAnthropicFetch = createVertexAnthropicWireFetch({
      provider: p,
      modelId,
      key,
      anthropicFastModeSent: wire.anthropicFastModeSent,
      dispatch,
      responseHeaders,
      onAnthropicFastModeSent,
    });
    model = createAnthropic({baseURL: p.baseURL, apiKey: 'cosmew-vertex-anthropic', fetch: vertexAnthropicFetch})(
      modelId,
    );
  } else if (p.protocol === 'gemini') {
    model = createGoogle(settings)(modelId);
  } else if (p.protocol === 'vertex') {
    const vertexGeminiFetch = createWireFetch(p, key, dispatch, responseHeaders, 'vertex');
    model = createGoogle({baseURL: p.baseURL, apiKey: key ?? 'cosmew-vertex-gemini', fetch: vertexGeminiFetch})(
      modelId,
    );
  } else if (p.protocol === 'bedrock') {
    const bedrockFetch = createWireFetch(p, key, dispatch, responseHeaders, 'bedrock', (url, init) => {
      const reasoningConfig = wire.bedrockReasoningOptions?.bedrock.reasoningConfig;
      const body =
        wire.bedrockOutputCap !== undefined && reasoningConfig && 'budgetTokens' in reasoningConfig
          ? capBedrockThinking(init?.body, wire.bedrockOutputCap)
          : init?.body;
      return {url, body};
    });
    model = createAmazonBedrock({
      region: p.aws?.region ?? 'us-east-1',
      baseURL: p.baseURL,
      apiKey: 'cosmew-managed-bedrock',
      fetch: bedrockFetch,
    })(modelId);
  } else if (p.protocol === 'azure') {
    const azureBaseURL = p.azure?.useDeploymentBasedUrls
      ? `${p.baseURL.replace(/\/$/, '').replace(/\/openai(?:\/v1)?$/i, '')}/openai/deployments/${encodeURIComponent(modelId)}`
      : p.baseURL;
    const azureSettings = {baseURL: azureBaseURL, apiKey: key ?? fallbackApiKey, fetch: customFetch};
    model = isAzureResponses(p)
      ? createOpenAI(azureSettings).responses(modelId)
      : createOpenAICompatible({
          ...azureSettings,
          name: p.id,
          includeUsage: p.streamUsage ?? true,
          convertUsage: chatUsage,
        }).chatModel(modelId);
  } else if (p.protocol === 'responses') {
    model = createOpenAI(settings).responses(modelId);
  } else if (isChatWire(p) && wire.useOpenAIPriority) {
    model = createOpenAI(settings).chat(modelId);
  } else {
    model = createOpenAICompatible({
      ...settings,
      name: p.id,
      includeUsage: p.streamUsage ?? false,
      convertUsage: chatUsage,
    }).chatModel(modelId);
  }

  return enableChatDeltaValidation(model);
}
