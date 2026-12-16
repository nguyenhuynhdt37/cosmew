import {z} from 'zod';

/** Các nhà cung cấp tìm kiếm web công khai được tích hợp sẵn trong Cosmew (ADR 0201). */
export const WEB_SEARCH_PROVIDERS = ['exa', 'tavily', 'firecrawl', 'parallel'] as const;
export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDERS)[number];

export const WEB_SEARCH_PROVIDER_PREFERENCES = ['auto', ...WEB_SEARCH_PROVIDERS] as const;
export type WebSearchProviderPreference = (typeof WEB_SEARCH_PROVIDER_PREFERENCES)[number];

export type WebSearchKeySource = 'vault' | 'env' | 'none';
export type WebSearchConnectionState = 'connected' | 'failed' | 'disabled';

export const webSearchProviderSchema = z.enum(WEB_SEARCH_PROVIDERS);
export const webSearchPreferenceSchema = z.enum(WEB_SEARCH_PROVIDER_PREFERENCES);

export interface WebSearchProviderMeta {
  readonly id: WebSearchProviderId;
  readonly label: string;
  readonly endpoint: string;
  readonly envVar: 'EXA_API_KEY' | 'TAVILY_API_KEY' | 'FIRECRAWL_API_KEY' | 'PARALLEL_API_KEY';
  readonly supportsFreeTier: boolean;
}

export const WEB_SEARCH_PROVIDER_CATALOG: readonly WebSearchProviderMeta[] = [
  {
    id: 'exa',
    label: 'Exa',
    endpoint: 'https://mcp.exa.ai/mcp',
    envVar: 'EXA_API_KEY',
    supportsFreeTier: true,
  },
  {
    id: 'tavily',
    label: 'Tavily',
    endpoint: 'https://api.tavily.com/search',
    envVar: 'TAVILY_API_KEY',
    supportsFreeTier: false,
  },
  {
    id: 'firecrawl',
    label: 'Firecrawl',
    endpoint: 'https://mcp.firecrawl.dev/v2/mcp',
    envVar: 'FIRECRAWL_API_KEY',
    supportsFreeTier: false,
  },
  {
    id: 'parallel',
    label: 'Parallel',
    endpoint: 'https://search.parallel.ai/mcp',
    envVar: 'PARALLEL_API_KEY',
    supportsFreeTier: false,
  },
] as const;

export interface WebSearchProviderEntry {
  readonly id: WebSearchProviderId;
  readonly label: string;
  readonly endpoint: string;
  readonly envVar: WebSearchProviderMeta['envVar'];
  readonly supportsFreeTier: boolean;
  readonly keySource: WebSearchKeySource;
  readonly hasVaultKey: boolean;
  readonly hasEnvKey: boolean;
  readonly active: boolean;
}

/** Bản chụp trạng thái cấu hình Web Search an toàn (tuyệt đối không chứa API key thô). */
export interface WebSearchStatus {
  readonly preference: WebSearchProviderPreference;
  readonly activeProvider: WebSearchProviderId;
  readonly activeEndpoint: string;
  readonly activeKeySource: WebSearchKeySource;
  readonly lastStatus: WebSearchConnectionState;
  readonly providers: readonly WebSearchProviderEntry[];
  readonly notice?: string;
}

export interface WebSearchConfigPatch {
  readonly preference?: WebSearchProviderPreference;
  readonly setKey?: {readonly provider: WebSearchProviderId; readonly apiKey: string};
  readonly clearKey?: WebSearchProviderId;
}

export interface WebSearchTestResult {
  readonly ok: boolean;
  readonly provider: WebSearchProviderId;
  readonly endpoint: string;
  readonly keySource: WebSearchKeySource;
  readonly latencyMs: number;
  readonly message: string;
  readonly resultCount?: number;
}

export interface WebSearchPort {
  status(): WebSearchStatus;
  update(patch: WebSearchConfigPatch): Promise<WebSearchStatus>;
  test(provider?: WebSearchProviderId, signal?: AbortSignal): Promise<WebSearchTestResult>;
}

export function isWebSearchProviderId(value: unknown): value is WebSearchProviderId {
  return typeof value === 'string' && (WEB_SEARCH_PROVIDERS as readonly string[]).includes(value);
}

export function isWebSearchProviderPreference(value: unknown): value is WebSearchProviderPreference {
  return typeof value === 'string' && (WEB_SEARCH_PROVIDER_PREFERENCES as readonly string[]).includes(value);
}

export function emptyWebSearchStatus(): WebSearchStatus {
  const defaultMeta = WEB_SEARCH_PROVIDER_CATALOG[0]!;
  return {
    preference: 'auto',
    activeProvider: defaultMeta.id,
    activeEndpoint: defaultMeta.endpoint,
    activeKeySource: 'none',
    lastStatus: 'disabled',
    providers: WEB_SEARCH_PROVIDER_CATALOG.map(meta => ({
      ...meta,
      keySource: 'none',
      hasVaultKey: false,
      hasEnvKey: false,
      active: meta.id === defaultMeta.id,
    })),
  };
}
