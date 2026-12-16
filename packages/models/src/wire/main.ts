import {createAnthropic} from '@ai-sdk/anthropic';
import {createAmazonBedrock} from '@ai-sdk/amazon-bedrock';
import {createGoogle} from '@ai-sdk/google';
import {createOpenAI} from '@ai-sdk/openai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import type {LanguageModel} from 'ai';
import type {Provider} from '@cosmew/contracts';
import {
  capBedrockThinking,
  createStandardWireFetch,
  createVertexAnthropicWireFetch,
  createWireFetch,
  type WireDispatch,
} from './auth-fetch';
import {enableChatDeltaValidation} from './chat-delta';
import {isAzureResponses, isChatWire} from './prompt-cache';
import {chatUsage} from './usage-replay';
import type {WireConfiguration} from './wire-config';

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
