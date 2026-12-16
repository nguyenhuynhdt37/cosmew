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
  /** Trình đọc động cho `[model_routing]` (`image_model` và `image_fallback`). */
  routing?: () => {imageModel?: string; imageFallback?: boolean};
  /** Giá trị mặc định tĩnh dùng khi không cung cấp `routing`. */
  configuredModel?: string | null;
  fallbackEnabled?: boolean;
  /** Bộ gọi wire tùy chỉnh (tùy chọn) phục vụ kiểm thử. */
  invokeWire?: (input: ImageWireCallInput) => Promise<ImageWireOutput>;
}
