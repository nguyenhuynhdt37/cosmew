import type {streamText} from 'ai';
import {
  CosmewError,
  supportsFastMode,
  type ForkedPromptPrefix,
  type ModelInfo,
  type ModelRequest,
  type Provider,
} from '@cosmew/contracts';
import {resolveConfiguredTextVerbosity, type OpenAITextVerbosity} from './auth-fetch';
import {isAnthropicWire, isChatWire, isResponsesWire} from './prompt-cache';

export type ProviderOptionsMap = Parameters<typeof streamText>[0]['providerOptions'];

const OPENAI_DEVELOPER_SYSTEM_MODEL = /^(?:gpt-[56]|o[134](?:\b|-))/i;
/** `@ai-sdk/openai` gỡ `promptCacheRetention` và ghi cảnh báo ra stderr trên các model GPT-6+. */
const OPENAI_GPT6_OR_LATER_MODEL = /^gpt-(?:[6-9]|\d{2,})(?:\b|[.-])/i;
const OPENAI_GPT5_OR_LATER_MODEL = /^(?:openai\/)?gpt-(?:[5-9]|\d{2,})(?:\b|[.-])/i;

export type BedrockReasoningOptions = {
  bedrock: {
    reasoningConfig:
      | {type: 'disabled'}
      | {type: 'enabled'; budgetTokens: number}
      | {type: 'enabled'; maxReasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'};
  };
};

export interface WireConfiguration {
  modelId: string;
  useOpenAIPriority: boolean;
  anthropicFastModeSent: boolean;
  directOpenAIResponses: boolean;
  directOpenAIChat: boolean;
  useChatCacheKey: boolean;
  useChatSessionHeaders: boolean;
  useCustomSessionHeaders: boolean;
  useCustomResponsesCompat: boolean;
  useDefaultReasoningSummary: boolean;
  textVerbositySent: boolean;
  resolvedCacheKey?: string;
  bedrockOutputCap?: number;
  bedrockReasoningOptions?: BedrockReasoningOptions;
  providerOptionsByProtocol?: ProviderOptionsMap;
}

export interface ResolveWireConfigurationParams {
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

function resolveSystemMessageMode(
  modelId: string,
  request: ModelRequest,
  forkedPrompt: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'> | undefined,
): 'developer' | 'system' | undefined {
  // Nhánh fork có thể dùng mức effort khác mà không làm thay đổi vai trò của system prompt đã cache.
  const inheritedReasoning =
    forkedPrompt && request.cacheKey === forkedPrompt.cacheKey ? forkedPrompt.usesReasoningEffort : undefined;
  const useDeveloperSystemMessage =
    (inheritedReasoning ?? Boolean(request.reasoningEffort)) || OPENAI_DEVELOPER_SYSTEM_MODEL.test(modelId);
  if (useDeveloperSystemMessage) return 'developer';
  return inheritedReasoning === false ? 'system' : undefined;
}

function buildOpenAIProviderOptions(params: {
  provider: Provider;
  request: ModelRequest;
  directOpenAIResponses: boolean;
  useDefaultReasoningSummary: boolean;
  useOpenAIPriority: boolean;
  usePromptCacheRetention: boolean;
  systemMessageMode: 'developer' | 'system' | undefined;
  resolvedCacheKey: string | undefined;
  configuredTextVerbosity: OpenAITextVerbosity | undefined;
}) {
  const {
    provider: p,
    request,
    directOpenAIResponses,
    useDefaultReasoningSummary,
    useOpenAIPriority,
    usePromptCacheRetention,
    systemMessageMode,
    resolvedCacheKey,
    configuredTextVerbosity,
  } = params;
  const effort = request.reasoningEffort;
  if (isResponsesWire(p)) {
    return {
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
            // Truyền null tường minh để chặn tóm tắt chi tiết ngầm định của AI SDK. Đã xác minh live:
            // `chatgpt-api` trả về `summary: null`, nên chỉ giữ `'auto'` cho API trực tiếp của OpenAI
            // (`https://api.openai.com/v1`) và truyền `null` ở các nơi khác.
            reasoningSummary: directOpenAIResponses ? 'auto' : null,
          }
        : useDefaultReasoningSummary
          ? {reasoningSummary: 'auto'}
          : {}),
    };
  }
  if (isChatWire(p) && (effort || useOpenAIPriority)) {
    return {
      ...(effort ? {reasoningEffort: effort} : {}),
      ...(useOpenAIPriority ? {serviceTier: 'priority' as const} : {}),
    };
  }
  return undefined;
}

export function resolveWireConfiguration(params: ResolveWireConfigurationParams): WireConfiguration {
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
    throw new CosmewError('UNSUPPORTED', false, null, 'levels');
  }
  if (info?.contextLimit && maxOutputTokens !== undefined && maxOutputTokens >= info.contextLimit) {
    throw new CosmewError('CONTEXT_LIMIT');
  }

  const directOpenAIResponses = isResponsesWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
  const useDefaultReasoningSummary =
    directOpenAIResponses &&
    !effort &&
    reasoningSupport !== 'unsupported' &&
    (reasoningSupport === 'supported' || Boolean(supportedEfforts?.length));
  const directOpenAIChat = isChatWire(p) && p.id === 'openai' && p.baseURL === 'https://api.openai.com/v1';
  const useChatCacheKey = providerCacheEnabled && directOpenAIChat;
  const useCustomResponsesCompat =
    isResponsesWire(p) && p.protocol !== 'azure' && p.id !== 'openai' && p.id !== 'chatgpt-api';
  // Các gateway/router tương thích OpenAI (vd 9Router, LiteLLM, OpenRouter, vLLM/SGLang) dựa vào
  // header HTTP sticky-session để bám dính KV-cache theo shard/tài khoản qua các lần `--resume`
  // trên cả Chat Completions lẫn custom Responses gateways mà không đụng `session_id` trực tiếp (ADR 0183).
  const useChatSessionHeaders = providerCacheEnabled && isChatWire(p) && !directOpenAIChat;
  const useCustomSessionHeaders = useChatSessionHeaders || (providerCacheEnabled && useCustomResponsesCompat);
  const resolvedCacheKey =
    (isResponsesWire(p) || useChatCacheKey || useCustomSessionHeaders) && request.cacheKey
      ? resolveCacheKey(request.cacheKey)
      : undefined;

  const systemMessageMode = resolveSystemMessageMode(modelId, request, forkedPrompt);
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

  const providerOptions = buildOpenAIProviderOptions({
    provider: p,
    request,
    directOpenAIResponses,
    useDefaultReasoningSummary,
    useOpenAIPriority,
    usePromptCacheRetention,
    systemMessageMode,
    resolvedCacheKey,
    configuredTextVerbosity,
  });

  const bedrockOutputCap = maxOutputTokens ?? info?.outputLimit ?? undefined;
  const bedrockReasoningOptions = resolveBedrockReasoningOptions(p, modelId, request.reasoningEffort);
  // Adapter AI SDK tương thích OpenAI đặt tên tùy chọn provider theo đúng provider đã cấu hình
  // (`<id>.chat` -> `<id>`). Đây là tùy chọn transport Chat chung duy nhất ta truyền qua:
  // metadata model phải công bố effort tường minh trước (ở trên).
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
    modelId,
    useOpenAIPriority,
    anthropicFastModeSent: useAnthropicFastMode,
    directOpenAIResponses,
    directOpenAIChat,
    useChatCacheKey,
    useChatSessionHeaders,
    useCustomSessionHeaders,
    useCustomResponsesCompat,
    useDefaultReasoningSummary,
    textVerbositySent,
    resolvedCacheKey,
    bedrockOutputCap,
    bedrockReasoningOptions,
    providerOptionsByProtocol,
  };
}
