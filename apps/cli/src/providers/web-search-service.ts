import {createHash} from 'node:crypto';
import {
  CosmewError,
  WEB_SEARCH_PROVIDERS,
  WEB_SEARCH_PROVIDER_CATALOG,
  isWebSearchProviderId,
  isWebSearchProviderPreference,
  type CredentialVault,
  type WebSearchConfigPatch,
  type WebSearchKeySource,
  type WebSearchPort,
  type WebSearchProviderEntry,
  type WebSearchProviderId,
  type WebSearchProviderPreference,
  type WebSearchStatus,
  type WebSearchTestResult,
} from '@cosmew/contracts';
import {WebSearchClient, selectSearchProvider, searchEndpoint, type SearchKeys} from '@cosmew/mcp';
import type {Redactor} from '@cosmew/security';

const VAULT_KEY_NAMESPACE = 'cosmew-web-search-v1:';
const MAX_API_KEY_LENGTH = 4096;
const TEST_QUERY = 'Cosmew CLI';
const TEST_TIMEOUT_MS = 12_000;

/** Khóa vault UUID v4 tất định cho từng nhà cung cấp Web Search, khớp chuẩn `credentialRefSchema`. */
export function webSearchVaultKey(provider: WebSearchProviderId): string {
  const hash = createHash('sha256').update(`${VAULT_KEY_NAMESPACE}${provider}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export interface WebSearchPreferenceStore {
  readWebSearchPreference(): WebSearchProviderPreference;
  writeWebSearchPreference(preference: WebSearchProviderPreference): void;
  notices?(): readonly string[];
}

export interface WebSearchServiceOptions {
  vault: CredentialVault;
  redactor: Redactor;
  preferences: WebSearchPreferenceStore;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  onStatusChange?: () => void;
}

function readEnvKeys(env: Record<string, string | undefined>): SearchKeys {
  return {
    EXA_API_KEY: env.EXA_API_KEY?.trim() || undefined,
    TAVILY_API_KEY: env.TAVILY_API_KEY?.trim() || undefined,
    FIRECRAWL_API_KEY: env.FIRECRAWL_API_KEY?.trim() || undefined,
    PARALLEL_API_KEY: env.PARALLEL_API_KEY?.trim() || undefined,
  };
}

function envKeyFor(provider: WebSearchProviderId, envKeys: SearchKeys): string | undefined {
  if (provider === 'exa') return envKeys.EXA_API_KEY;
  if (provider === 'tavily') return envKeys.TAVILY_API_KEY;
  if (provider === 'firecrawl') return envKeys.FIRECRAWL_API_KEY;
  return envKeys.PARALLEL_API_KEY;
}

function validateApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_API_KEY_LENGTH || /[\r\n\0]/.test(trimmed)) {
    const err = new CosmewError('INVALID_INPUT');
    err.message = 'API key must be a non-empty single-line string (at most 4096 characters).';
    throw err;
  }
  return trimmed;
}

function countSearchResultItems(text: string): number {
  const matches = text.match(/^\d+\.\s+/gm);
  return matches ? matches.length : 0;
}

function describeTestFailure(provider: WebSearchProviderId, keySource: WebSearchKeySource, error: unknown): string {
  const label = WEB_SEARCH_PROVIDER_CATALOG.find(item => item.id === provider)?.label ?? provider;
  if (error instanceof CosmewError) {
    if (error.code === 'CANCELLED') return 'Connection test cancelled.';
    if (error.code === 'TIMEOUT') return `${label} timed out while responding to the test query.`;
    if (error.code === 'AUTH') {
      return keySource === 'none'
        ? `${label} rejected the request (missing API key). Add a key to use ${label}.`
        : `${label} rejected authentication (HTTP 401/403). Verify your ${keySource === 'vault' ? 'saved' : 'environment'} API key.`;
    }
    if (error.code === 'RATE_LIMIT') {
      return `${label} rate limit or quota reached (HTTP 429/402). Add or replace the API key, or switch providers.`;
    }
  }
  return `Could not reach ${label}. Check network connectivity and API key configuration.`;
}

/**
 * Dịch vụ quản lý cấu hình & thông tin xác thực tìm kiếm web.
 * Tùy chọn provider lưu ở tệp người dùng `~/.cosmew/settings.json`; toàn bộ API key lưu mã hóa
 * trong `SecureVault`, tự động đăng ký vào `Redactor` và áp dụng hot-reload tức thì (ADR 0201).
 */
export class WebSearchService implements WebSearchPort {
  readonly client: WebSearchClient;
  readonly ready: Promise<void>;

  private readonly envKeys: SearchKeys;
  private readonly vaultKeys = new Map<WebSearchProviderId, string>();
  private preference: WebSearchProviderPreference;
  private hydrated = false;
  private vaultNotice: string | undefined;
  private onStatusChange?: () => void;

  constructor(private readonly options: WebSearchServiceOptions) {
    this.onStatusChange = options.onStatusChange;
    this.envKeys = readEnvKeys(options.env ?? process.env);
    for (const secret of Object.values(this.envKeys)) {
      if (secret) options.redactor.register(secret);
    }
    this.preference = options.preferences.readWebSearchPreference();
    this.client = new WebSearchClient({
      keys: this.effectiveKeys(),
      preferredProvider: this.preference,
      redact: text => options.redactor.text(text),
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    });
    this.ready = this.hydrateFromVault();
  }

  get endpoint(): string {
    return this.client.endpoint;
  }

  get provider(): WebSearchProviderId {
    return this.client.provider;
  }

  setStatusChangeListener(listener: (() => void) | undefined): void {
    this.onStatusChange = listener;
  }

  private effectiveKeys(): SearchKeys {
    return {
      EXA_API_KEY: this.vaultKeys.get('exa') ?? this.envKeys.EXA_API_KEY,
      TAVILY_API_KEY: this.vaultKeys.get('tavily') ?? this.envKeys.TAVILY_API_KEY,
      FIRECRAWL_API_KEY: this.vaultKeys.get('firecrawl') ?? this.envKeys.FIRECRAWL_API_KEY,
      PARALLEL_API_KEY: this.vaultKeys.get('parallel') ?? this.envKeys.PARALLEL_API_KEY,
    };
  }

  private keySourceFor(provider: WebSearchProviderId): WebSearchKeySource {
    if (this.vaultKeys.has(provider)) return 'vault';
    if (envKeyFor(provider, this.envKeys)) return 'env';
    return 'none';
  }

  private async hydrateFromVault(): Promise<void> {
    let loadedAny = false;
    try {
      for (const provider of WEB_SEARCH_PROVIDERS) {
        const stored = await this.options.vault.get({kind: 'keyring', key: webSearchVaultKey(provider)});
        const trimmed = stored?.trim();
        if (!trimmed) continue;
        this.vaultKeys.set(provider, trimmed);
        this.options.redactor.register(trimmed);
        loadedAny = true;
      }
      this.vaultNotice = undefined;
    } catch {
      this.vaultNotice = 'Could not read saved Web Search keys from the credential vault; using environment keys.';
    }
    this.hydrated = true;
    if (loadedAny) {
      await this.client.reconfigure(this.effectiveKeys(), this.preference);
      this.onStatusChange?.();
    }
  }

  async ensureHydrated(): Promise<void> {
    if (!this.hydrated) await this.ready;
  }

  async search(query: string, numResults = 8, signal?: AbortSignal): Promise<string> {
    await this.ensureHydrated();
    return this.client.search(query, numResults, signal);
  }

  status(): WebSearchStatus {
    const keys = this.effectiveKeys();
    const activeProvider = selectSearchProvider(keys, this.preference);
    const providers: WebSearchProviderEntry[] = WEB_SEARCH_PROVIDER_CATALOG.map(meta => ({
      ...meta,
      keySource: this.keySourceFor(meta.id),
      hasVaultKey: this.vaultKeys.has(meta.id),
      hasEnvKey: Boolean(envKeyFor(meta.id, this.envKeys)),
      active: meta.id === activeProvider,
    }));
    const prefNotices = this.options.preferences.notices?.() ?? [];
    const notice = [this.vaultNotice, ...prefNotices].filter(Boolean).join(' ') || undefined;
    return {
      preference: this.preference,
      activeProvider,
      activeEndpoint: searchEndpoint(activeProvider),
      activeKeySource: this.keySourceFor(activeProvider),
      lastStatus: this.client.connectionState,
      providers,
      ...(notice ? {notice} : {}),
    };
  }

  async update(patch: WebSearchConfigPatch): Promise<WebSearchStatus> {
    await this.ensureHydrated();
    if (!patch || typeof patch !== 'object') throw new CosmewError('INVALID_INPUT');

    if (patch.preference !== undefined) {
      if (!isWebSearchProviderPreference(patch.preference)) {
        const err = new CosmewError('INVALID_INPUT');
        err.message = `Unsupported Web Search provider preference: ${String(patch.preference)}`;
        throw err;
      }
      this.preference = patch.preference;
      this.options.preferences.writeWebSearchPreference(patch.preference);
    }

    if (patch.setKey !== undefined) {
      if (!isWebSearchProviderId(patch.setKey.provider)) throw new CosmewError('INVALID_INPUT');
      const secret = validateApiKey(patch.setKey.apiKey);
      this.options.redactor.register(secret);
      await this.options.vault.set(webSearchVaultKey(patch.setKey.provider), secret);
      this.vaultKeys.set(patch.setKey.provider, secret);
      this.vaultNotice = undefined;
    }

    if (patch.clearKey !== undefined) {
      if (!isWebSearchProviderId(patch.clearKey)) throw new CosmewError('INVALID_INPUT');
      await this.options.vault.delete({kind: 'keyring', key: webSearchVaultKey(patch.clearKey)});
      this.vaultKeys.delete(patch.clearKey);
      this.vaultNotice = undefined;
    }

    await this.client.reconfigure(this.effectiveKeys(), this.preference);
    this.onStatusChange?.();
    return this.status();
  }

  async test(provider?: WebSearchProviderId, signal?: AbortSignal): Promise<WebSearchTestResult> {
    await this.ensureHydrated();
    if (provider !== undefined && !isWebSearchProviderId(provider)) throw new CosmewError('INVALID_INPUT');
    const keys = this.effectiveKeys();
    const target = provider ?? selectSearchProvider(keys, this.preference);
    const keySource = this.keySourceFor(target);
    const endpoint = searchEndpoint(target);
    const label = WEB_SEARCH_PROVIDER_CATALOG.find(item => item.id === target)?.label ?? target;
    const startedAt = Date.now();

    if (target !== 'exa' && keySource === 'none') {
      return {
        ok: false,
        provider: target,
        endpoint,
        keySource,
        latencyMs: 0,
        message: `${label} requires an API key. Press Ctrl+K to save one in SecureVault.`,
      };
    }

    const probe =
      target === this.client.provider
        ? this.client
        : new WebSearchClient({
            keys,
            preferredProvider: target,
            redact: text => this.options.redactor.text(text),
            fetch: this.options.fetch,
            timeoutMs: this.options.timeoutMs ?? TEST_TIMEOUT_MS,
          });
    try {
      const output = await probe.search(TEST_QUERY, 1, signal);
      const resultCount = countSearchResultItems(output);
      const latencyMs = Math.max(0, Date.now() - startedAt);
      if (probe === this.client) this.onStatusChange?.();
      return {
        ok: true,
        provider: target,
        endpoint,
        keySource,
        latencyMs,
        resultCount,
        message: `${label} connected (${latencyMs}ms${resultCount ? `, ${resultCount} result` : ''}).`,
      };
    } catch (error) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      if (probe === this.client) this.onStatusChange?.();
      return {
        ok: false,
        provider: target,
        endpoint,
        keySource,
        latencyMs,
        message: this.options.redactor.text(describeTestFailure(target, keySource, error)),
      };
    } finally {
      if (probe !== this.client) await probe.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
