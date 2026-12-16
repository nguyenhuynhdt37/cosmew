import type {
  Account,
  ImageGenerationRequest,
  ImageMimeType,
  ImageModelCandidate,
  ImageSelectionSource,
  ModelInfo,
  Provider,
  Selection,
  SettingsStore,
} from '@cosmew/contracts';
import type {ProviderTransport} from '../transport/main';

export interface ImageCatalogAccountEntry {
  accountId: string;
  providerFingerprint?: string;
  models: readonly ModelInfo[];
}

export interface ImageCatalogSnapshot {
  providers: readonly Provider[];
  accounts: readonly Account[];
  catalogs: readonly ImageCatalogAccountEntry[];
  activeAccountId: string | null;
  pinned: Selection | null;
  configuredModel?: string | null;
}

export interface ResolvedImageCandidate {
  candidate: ImageModelCandidate;
  source: ImageSelectionSource;
}

export interface ModelSpec {
  raw: string;
  scope?: string;
  modelId: string;
}

export interface ImageWireOutput {
  bytes: Uint8Array;
  mimeType: ImageMimeType;
  revisedPrompt?: string;
}

export interface ImageWireCallInput {
  transport: ProviderTransport;
  candidate: ImageModelCandidate;
  request: ImageGenerationRequest;
  signal?: AbortSignal;
  maxBytes?: number;
}

export interface ImageGenerationRouterOptions {
  store: SettingsStore;
  transport: (account: Account) => ProviderTransport;
  /** Dynamic reader for `[model_routing]` (`image_model` and `image_fallback`). */
  routing?: () => {imageModel?: string; imageFallback?: boolean};
  /** Static defaults used when `routing` is not provided. */
  configuredModel?: string | null;
  fallbackEnabled?: boolean;
  /** Optional custom wire invoker for tests. */
  invokeWire?: (input: ImageWireCallInput) => Promise<ImageWireOutput>;
}
