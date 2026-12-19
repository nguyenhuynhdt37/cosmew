export {AccountManager} from './auth/accounts';
export {parseAwsIni, resolveAwsCredentials, type ResolveAwsCredentialsOptions} from './auth/aws-auth';
export {
  awsUriEncode,
  canonicalAwsQuery,
  canonicalAwsUri,
  signAwsSigV4,
  type AwsSigV4Credentials,
  type AwsSigV4SignInput,
} from './auth/aws-sigv4';
export {GoogleAdcTokenProvider, createGoogleServiceAccountJwt, type GoogleAdcTokenOptions} from './auth/google-auth';

export {
  bedrockControlPlaneOrigin,
  decorate,
  type CloudTransportOptions,
  type TokenSource,
} from './transport/cloud-signing';
export {
  FAST_MODE_REJECTION_MARKER,
  PROMPT_CACHE_RETENTION_REJECTION_MARKER,
  cacheControlRejectionMarker,
  encryptedHistoryMarker,
  fastModeRejectionMarker,
  isCacheControlRejectionError,
  isContextLimitError,
  isEncryptedHistoryError,
  isFastModeRejectionError,
  isPromptCacheRetentionRejectionError,
  normalizeError,
  promptCacheRetentionRejectionMarker,
  retryAfter,
  retryDelay,
  statusError,
  wait,
} from './transport/errors';
export {
  parseDurationMs,
  parseOpenRouterKeyLimits,
  parseRateLimitHeaders,
  type ProviderLimitItem,
} from './transport/limits';
export {ProviderTransport} from './transport/main';

export {ModelCatalog} from './catalog/main';
export {
  applyCatalogMetadata,
  fingerprintForProvider,
  normalizeModel,
  parseCatalogPage,
  providerFingerprint,
  readCatalogPages,
} from './catalog/metadata';
export {providerPresets, reservedProviderIds} from './catalog/provider-presets';
export {AuthMethodRegistry, IntegrationRegistry, ModelSelector, ProviderRegistry} from './catalog/registry';
export {ModelRouter} from './catalog/router';

export {
  applyAnthropicCacheControl,
  applyBedrockCachePoints,
  estimateRequestInputTokens,
  stripProviderReplay,
} from './wire/prompt-cache';

export {ProviderAdapter} from './adapter/main';
export {promptCacheKey, toModelMessages, type MediaOptions} from './adapter/message-mapper';
export {compileOutputJsonSchema, extractStructuredJson, type CompiledOutputSchema} from './adapter/schema-validator';

export {validateBaseURL} from './config/cloud-parser';
export {loadHostConfig} from './config/provider-parser';
export {appendProvider, removeProvider, renderProviderToml, replaceProvider} from './config/provider-writer';
export {loadHostAgents, loadHostModelRouting, loadHostPermissions} from './config/sections-parser';
export {loadHostVoiceConfig} from './config/voice-parser';
export type {
  HostAgentsLoadedConfig,
  HostConfig,
  HostConfigDiagnostic,
  HostModelRoutingConfig,
  HostPermissionConfig,
  HostProviderEntry,
  HostVoiceTomlConfig,
  TokenCommand,
} from './config/types';

export {fetchCustomProviderModels} from './probe/catalog-fetch';
export {
  deriveProviderId,
  formatTokenCount,
  parseQuickProviderInput,
  validateQuickBaseURL,
  type FetchCustomModelsOptions,
  type ParsedQuickProviderInput,
  type ProbeCustomProviderOptions,
  type ProbeCustomProviderResult,
} from './probe/input-parser';
export {probeCustomProvider} from './probe/main';

export {
  discoverImageCandidates,
  inferImageWire,
  isImageSupportedProvider,
  resolveImageCandidate,
} from './image/catalog';
export {ImageGenerationRouter} from './image/main';
export type {
  ImageCatalogAccountEntry,
  ImageCatalogSnapshot,
  ImageGenerationRouterOptions,
  ImageWireCallInput,
  ImageWireOutput,
  ModelSpec,
  ResolvedImageCandidate,
} from './image/types';
export {
  MAX_IMAGE_GENERATION_BYTES,
  invokeImageWire,
  mapAspectRatioToOpenAISize,
  mapOpenAIImageQuality,
  sniffImageBytes,
} from './image/wire';

export {
  discoverVoiceCandidates,
  inferVoiceWire,
  isVoiceSupportedProvider,
  resolveVoiceCandidate,
} from './voice/catalog';
export {VoiceTranscriptionRouter} from './voice/main';
export {
  candidateVoiceId,
  inferDefaultVoiceModelForWire,
  type DedicatedVoiceEndpointInput,
  type LocalVoiceBackendInfo,
  type LocalVoiceWireCallInput,
  type ResolvedVoiceCandidate,
  type VoiceAccountWireCallInput,
  type VoiceCatalogAccountEntry,
  type VoiceCatalogSnapshot,
  type VoiceDedicatedWireCallInput,
  type VoiceModelSpec,
  type VoiceTranscriptionRouterOptions,
  type VoiceWireOutput,
} from './voice/types';
export {
  createSilentProbeWavBytes,
  encodeMultipartFormData,
  invokeDedicatedVoiceWire,
  invokeVoiceAccountWire,
} from './voice/wire';
