import {FutrynError, modelSchema, type ModelInfo, type SettingsStore} from '@cosmew/contracts';
import {bedrockControlPlaneOrigin} from '../transport/cloud-signing';
import type {ProviderTransport} from '../transport/main';
import {selectableReasoningEfforts} from '../wire/effort-wire';
import {normalizeModel, providerFingerprint, readCatalogPages} from './metadata';
import {enrichModelsDevCatalog} from './models-dev-enricher';

export class ModelCatalog {
  constructor(
    private readonly store: SettingsStore,
    private readonly transport: ProviderTransport,
    private readonly loadMetadata?: (signal?: AbortSignal) => Promise<unknown>,
  ) {}
  /** Một ranh giới phân giải thống nhất cho khám phá, cache và ID thủ công; cấu hình người dùng luôn ưu tiên cao nhất. */
  private resolve(model: ModelInfo): ModelInfo {
    const config = this.transport.provider.reasoning;
    const local = config?.models?.[model.id];
    const supported =
      local?.supported ?? (local?.efforts ? true : (config?.supported ?? (config?.efforts ? true : undefined)));
    const efforts = local?.efforts ?? config?.efforts ?? model.reasoningEfforts ?? model.reasoningOptions?.efforts;
    const resolved = {...model, capabilities: {...model.capabilities}};
    const declaredLimits = this.transport.provider.limits;
    const modelLimits =
      declaredLimits?.models && Object.hasOwn(declaredLimits.models, model.id)
        ? declaredLimits.models[model.id]
        : undefined;
    const contextLimit = modelLimits?.contextLimit ?? declaredLimits?.contextLimit ?? model.contextLimit;
    let outputLimit = modelLimits?.outputLimit ?? declaredLimits?.outputLimit ?? model.outputLimit;
    const contextTier =
      modelLimits?.contextLimit !== undefined ? 2 : declaredLimits?.contextLimit !== undefined ? 1 : 0;
    const outputTier = modelLimits?.outputLimit !== undefined ? 2 : declaredLimits?.outputLimit !== undefined ? 1 : 0;
    if (contextTier > outputTier && contextLimit !== null && outputLimit !== null && outputLimit >= contextLimit) {
      outputLimit = contextLimit > 1 ? contextLimit - 1 : null;
    }
    if (contextLimit !== resolved.contextLimit) resolved.contextLimit = contextLimit;
    if (outputLimit !== resolved.outputLimit) resolved.outputLimit = outputLimit;
    if (supported !== undefined) resolved.capabilities.reasoning = supported ? 'supported' : 'unsupported';
    if (resolved.capabilities.reasoning === 'unsupported') {
      delete resolved.reasoningEfforts;
      delete resolved.defaultReasoningEffort;
    } else if (efforts) {
      resolved.reasoningEfforts = [...efforts];
      if (resolved.defaultReasoningEffort && !efforts.includes(resolved.defaultReasoningEffort))
        delete resolved.defaultReasoningEffort;
    }
    return resolved;
  }
  cached(includeConfigured = false): ModelInfo[] {
    const cached = this.rawCache();
    return (includeConfigured ? this.withConfiguredModels(cached) : cached).map(model => this.selectable(model));
  }
  private selectable(model: ModelInfo): ModelInfo {
    return selectableReasoningEfforts(this.transport.provider, this.resolve(model));
  }
  private rawCache(): ModelInfo[] {
    return (
      this.store
        .read()
        .catalogs.find(
          c =>
            c.accountId === this.transport.account.id && c.providerFingerprint === providerFingerprint(this.transport),
        )?.models ?? []
    );
  }
  private save(models: ModelInfo[]): void {
    const accountId = this.transport.account.id;
    const fingerprint = providerFingerprint(this.transport);
    this.store.update(s => {
      // Một tài khoản có thể hợp lệ sở hữu nhiều provider/endpoint. Thay thế toàn bộ
      // danh mục tài khoản sẽ khiến việc khám phá lại một provider âm thầm xóa mất các provider khác.
      s.catalogs = s.catalogs.filter(c => !(c.accountId === accountId && c.providerFingerprint === fingerprint));
      s.catalogs.push({
        accountId,
        providerFingerprint: fingerprint,
        fetchedAt: new Date().toISOString(),
        models,
      });
    });
  }
  /** Khởi tạo sẵn cho tài khoản mới kết nối bằng danh mục đã dùng để chọn và xác minh model. */
  async seedVerifiedCatalog(models: readonly ModelInfo[], selected: ModelInfo, signal?: AbortSignal) {
    this.save(models.some(model => model.id === selected.id) ? [...models] : [...models, selected]);
    return this.refreshMetadata(signal);
  }
  /** Ghi nhớ việc provider đã từ chối dùng tool cho model này (ADR 0017); khám phá lại sẽ đặt lại trạng thái. */
  markToolsUnsupported(id: string): void {
    this.save(
      this.rawCache().map(model =>
        model.id === id
          ? modelSchema.parse({...model, capabilities: {...model.capabilities, tools: 'unsupported'}})
          : model,
      ),
    );
  }
  manual(id: string): ModelInfo {
    const existing = this.rawCache().find(m => m.id === id);
    const model = existing
      ? modelSchema.parse({
          ...existing,
          source: 'manual',
          manualOrigin: 'user',
        })
      : {
          ...normalizeModel(id, id, 'manual'),
          manualOrigin: 'user' as const,
        };
    const cache = this.rawCache().filter(m => m.id !== id);
    this.save([...cache, model]);
    return this.selectable(model);
  }
  private withConfiguredModels(cached: ModelInfo[]): ModelInfo[] {
    const known = new Set(cached.map(model => model.id));
    const missing = (this.transport.provider.models ?? []).filter(id => !known.has(id));
    return [
      ...cached,
      ...missing.map(id => ({
        ...normalizeModel(id, id, 'manual'),
        manualOrigin: 'provider-config' as const,
        fetchedAt: new Date(0).toISOString(),
      })),
    ];
  }
  /** Các model liệt kê trong cấu hình host (`models = [...]`) được gộp vào danh mục dưới dạng mục thủ công. */
  cacheConfiguredModels(): ModelInfo[] {
    const cached = this.rawCache();
    const merged = this.withConfiguredModels(cached);
    if (merged.length !== cached.length) this.save(merged);
    return merged;
  }
  private async enriched(models: ModelInfo[], signal?: AbortSignal): Promise<ModelInfo[]> {
    if (!this.loadMetadata) return models;
    try {
      this.enrichModelsDev(await this.loadMetadata(signal));
      return this.cached();
    } catch {
      // Lỗi metadata tham khảo không bao giờ được cản trở việc dùng provider hoặc cache của nó.
      return models;
    }
  }
  /** Làm mới metadata tham khảo trên các danh mục hiện có mà không khám phá lại model từ provider. */
  async refreshMetadata(signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.enriched(this.cached(), signal);
  }
  async discover(signal?: AbortSignal): Promise<{models: ModelInfo[]; stale: boolean; warning?: string}> {
    const chatgpt = this.transport.provider.auth === 'oauth' && this.transport.provider.protocol === 'responses';
    if (this.transport.provider.catalog === 'manual' && !chatgpt)
      return {
        models: await this.enriched(
          this.cacheConfiguredModels().map(model => this.selectable(model)),
          signal,
        ),
        stale: false,
        warning: 'Manual catalog; model availability is unverified until generation succeeds.',
      };
    try {
      const kind = this.transport.provider.catalog;
      const azureBasePath =
        this.transport.provider.protocol === 'azure'
          ? new URL(this.transport.provider.baseURL).pathname.replace(/\/$/, '').toLowerCase()
          : '';
      const azureHasOpenAIPrefix = azureBasePath.endsWith('/openai') || azureBasePath.endsWith('/openai/v1');
      const readPage = (cursor?: string) => {
        const path = this.transport.provider.modelCatalogURL
          ? (() => {
              const url = new URL(this.transport.provider.modelCatalogURL!);
              if (cursor) url.searchParams.set(kind === 'gemini' ? 'pageToken' : 'after_id', cursor);
              return url.href;
            })()
          : kind === 'ollama'
            ? '/api/tags'
            : kind === 'bedrock'
              ? (() => {
                  const controlOrigin = bedrockControlPlaneOrigin(this.transport.provider);
                  const query = 'foundation-models?byOutputModality=TEXT&byInferenceType=ON_DEMAND';
                  return controlOrigin ? `${controlOrigin}/${query}` : query;
                })()
              : this.transport.provider.protocol === 'azure' && this.transport.provider.azure?.useDeploymentBasedUrls
                ? azureHasOpenAIPrefix
                  ? 'models'
                  : 'openai/models'
                : 'models' +
                  (cursor
                    ? kind === 'gemini'
                      ? '?pageToken=' + encodeURIComponent(cursor)
                      : '?after_id=' + encodeURIComponent(cursor)
                    : '');
        return this.transport.json(path, signal);
      };
      const discoverBedrockInferenceProfiles = async (): Promise<ModelInfo[]> => {
        if (kind !== 'bedrock' || this.transport.provider.modelCatalogURL) return [];
        const controlOrigin = bedrockControlPlaneOrigin(this.transport.provider);
        const readProfilesPage = (cursor?: string) => {
          const query = cursor ? `inference-profiles?nextToken=${encodeURIComponent(cursor)}` : 'inference-profiles';
          return this.transport.json(controlOrigin ? `${controlOrigin}/${query}` : query, signal);
        };
        try {
          return await readCatalogPages(
            await readProfilesPage(),
            kind,
            this.transport.provider.baseURL,
            readProfilesPage,
            false,
          );
        } catch (error) {
          // Hạ cấp êm ái khi IAM thiếu quyền bedrock:ListInferenceProfiles hoặc gateway không có endpoint này.
          if (signal?.aborted) throw error;
          return [];
        }
      };
      const [primaryModels, bedrockProfiles] = await Promise.all([
        (async () => readCatalogPages(await readPage(), kind, this.transport.provider.baseURL, readPage, chatgpt))(),
        discoverBedrockInferenceProfiles(),
      ]);
      const models: ModelInfo[] = [...primaryModels];
      if (bedrockProfiles.length > 0) {
        const byId = new Map(primaryModels.map(m => [m.id, m]));
        for (const profile of bedrockProfiles) {
          if (byId.has(profile.id)) continue;
          const baseId = profile.id.replace(/^(?:us|eu|apac|global)\./i, '');
          const foundation = byId.get(baseId);
          if (foundation) {
            for (const cap of ['text', 'tools', 'streaming', 'vision', 'reasoning'] as const) {
              if (profile.capabilities[cap] === 'unknown' && foundation.capabilities[cap] !== 'unknown') {
                profile.capabilities[cap] = foundation.capabilities[cap];
              }
            }
          }
          byId.set(profile.id, profile);
          models.push(profile);
        }
      }
      const merged = new Map(
        // Danh mục tài khoản của ChatGPT ghi đè các preset fallback cấu hình sẵn. Giữ lại ID người dùng
        // tường minh, bao gồm các ID thủ công cũ không thuộc danh sách fallback.
        (chatgpt
          ? this.rawCache().filter(
              m =>
                m.manualOrigin === 'user' ||
                (m.manualOrigin === undefined && !this.transport.provider.models?.includes(m.id)),
            )
          : this.cacheConfiguredModels()
        )
          .filter(m => m.source === 'manual')
          .map(m => [m.id, m]),
      );
      for (const model of models) {
        const previous = merged.get(model.id);
        if (previous?.source === 'manual') {
          model.source = 'manual';
          if (previous.manualOrigin) model.manualOrigin = previous.manualOrigin;
        }
        merged.set(model.id, model);
      }
      const result = [...merged.values()];
      if (chatgpt && !result.length) throw new FutrynError('NOT_FOUND');
      this.save(result);
      return {
        models: await this.enriched(
          result.map(model => this.selectable(model)),
          signal,
        ),
        stale: false,
      };
    } catch (error) {
      if (
        error instanceof FutrynError &&
        ['TRANSPORT', 'TIMEOUT', 'RATE_LIMIT'].includes(error.code) &&
        this.cached().length &&
        !signal?.aborted
      ) {
        return {
          models: await this.enriched(this.cached(), signal),
          stale: true,
          warning: 'Offline cached catalog; availability and entitlements may have changed.',
        };
      }
      throw error;
    }
  }
  search(query: string, models = this.cached()): ModelInfo[] {
    const q = query.toLowerCase();
    return models.filter(m => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
  }
  // Metadata tham khảo không bao giờ nâng một khả năng lên mức đã xác minh.
  enrichModelsDev(data: unknown): void {
    this.save(enrichModelsDevCatalog(this.transport.provider, this.rawCache(), data));
  }
}
