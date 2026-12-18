import {FutrynError, modelSchema, type ModelInfo, type Provider} from '@cosmew/contracts';
import type {ProviderTransport} from '../transport/main';

export const fingerprintForProvider = (provider: Provider): string => JSON.stringify(provider);

export const providerFingerprint = (transport: ProviderTransport) => fingerprintForProvider(transport.provider);

export const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FutrynError('PROTOCOL');
  return value as Record<string, unknown>;
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const positiveInteger = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;

const firstPositiveInteger = (...values: unknown[]): number | null => {
  for (const value of values) {
    const parsed = positiveInteger(value);
    if (parsed !== null) return parsed;
  }
  return null;
};

const nonNegativeNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
};

export const firstNonNegativeNumber = (...values: unknown[]): number | null => {
  for (const value of values) {
    const parsed = nonNegativeNumber(value);
    if (parsed !== null) return parsed;
  }
  return null;
};

const EFFORT_LEVEL_RE = /^[^\s\x00-\x1f\x7f]{1,40}$/;

const parseAdvertisedEfforts = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  const values = raw.filter(
    (value): value is string => typeof value === 'string' && EFFORT_LEVEL_RE.test(value) && value !== 'default',
  );
  return [...new Set(values)].slice(0, 20);
};

const capability = (value: unknown): ModelInfo['capabilities'][keyof ModelInfo['capabilities']] | null => {
  if (value === true || value === 'supported') return 'supported';
  if (value === false || value === 'unsupported') return 'unsupported';
  if (value === 'unknown') return 'unknown';
  return null;
};

/** Chỉ áp dụng các khả năng được danh mục provider công bố tường minh. Model ID không phải bằng chứng. */
export const applyAdvertisedCapabilities = (model: ModelInfo, item: Record<string, unknown>): void => {
  const advertised = record(item.capabilities);
  if (advertised) {
    for (const key of ['text', 'tools', 'streaming', 'vision', 'reasoning'] as const) {
      const value = capability(advertised[key]);
      if (value) model.capabilities[key] = value;
    }
    const controls: NonNullable<ModelInfo['reasoningOptions']> = {...model.reasoningOptions};
    if (advertised.thinkingCanDisable === true) controls.toggle = true;
    const range = record(advertised.thinkingRange);
    if (range && typeof range.min === 'number' && Number.isSafeInteger(range.min) && range.min >= 0) {
      controls.budgetMin = controls.budgetMin === undefined ? range.min : Math.max(controls.budgetMin, range.min);
    }
    if (Object.keys(controls).length) model.reasoningOptions = controls;
  }
  const input = Array.isArray(item.input_modalities) ? item.input_modalities : [];
  if (input.some(value => typeof value === 'string' && value.toLowerCase() === 'image'))
    model.capabilities.vision = 'supported';
  if (input.some(value => typeof value === 'string' && value.toLowerCase() === 'text'))
    model.capabilities.text = 'supported';
  const params = Array.isArray(item.supported_parameters) ? item.supported_parameters : [];
  const names = new Set(
    params.filter((value): value is string => typeof value === 'string').map(value => value.toLowerCase()),
  );
  if (names.has('tools') || names.has('tool_choice')) model.capabilities.tools = 'supported';
  if (
    names.has('reasoning') ||
    names.has('reasoning_effort') ||
    names.has('reasoning_efforts') ||
    names.has('thinking_level') ||
    names.has('thinking_levels')
  )
    model.capabilities.reasoning = 'supported';
  const modalities = record(item.modalities);
  const output = modalities ? modalities.output : item.output_modalities;
  if (Array.isArray(output)) model.capabilities.text = output.includes('text') ? 'supported' : 'unsupported';
  if (['image', 'embedding', 'video', 'transcription', 'speech', 'reranking', 'realtime'].includes(String(item.type)))
    model.capabilities.text = 'unsupported';
  if (typeof item.tool_call === 'boolean') model.capabilities.tools = item.tool_call ? 'supported' : 'unsupported';
  const explicitEfforts = parseAdvertisedEfforts(item.reasoning_efforts);
  if (explicitEfforts.length) {
    model.reasoningEfforts = explicitEfforts;
    model.capabilities.reasoning = 'supported';
    return;
  }
  if (model.capabilities.reasoning === 'unsupported') return;
  for (const candidate of [item.thinking_levels, advertised?.thinkingLevels, advertised?.thinking_levels]) {
    const levels = parseAdvertisedEfforts(candidate);
    if (levels.length) {
      model.reasoningEfforts = levels;
      model.capabilities.reasoning = 'supported';
      break;
    }
  }
};

/**
 * Áp dụng giới hạn, khả năng và biểu giá công bố tường minh từ mọi mục `/models` của provider.
 * Chỉ đọc các trường có tài liệu/tường minh của provider; không bao giờ đoán theo model ID (ADR 0078, ADR 0113).
 */
export function applyCatalogMetadata(
  model: ModelInfo,
  item: Record<string, unknown>,
  baseURL: string,
  kind?: Provider['catalog'],
): void {
  applyAdvertisedCapabilities(model, item);
  if (kind === 'gemini' && Array.isArray(item.supportedGenerationMethods)) {
    if (item.supportedGenerationMethods.includes('generateContent') && model.capabilities.text !== 'unsupported')
      model.capabilities.text = 'supported';
    else model.capabilities.text = 'unsupported';
  }
  if (kind === 'bedrock') {
    const inputMods = Array.isArray(item.inputModalities)
      ? item.inputModalities.filter((v): v is string => typeof v === 'string').map(v => v.toUpperCase())
      : [];
    const outputMods = Array.isArray(item.outputModalities)
      ? item.outputModalities.filter((v): v is string => typeof v === 'string').map(v => v.toUpperCase())
      : [];
    if (outputMods.length) model.capabilities.text = outputMods.includes('TEXT') ? 'supported' : 'unsupported';
    if (inputMods.includes('IMAGE')) model.capabilities.vision = 'supported';
    if (typeof item.responseStreamingSupported === 'boolean') {
      model.capabilities.streaming = item.responseStreamingSupported ? 'supported' : 'unsupported';
    }
  }
  const caps = record(item.capabilities);
  const limits = record(item.limits);
  const limit = record(item.limit);
  const top = record(item.top_provider);

  const contextLimit = firstPositiveInteger(
    item.context_length,
    item.context_window,
    item.max_context_length,
    item.input_token_limit,
    item.inputTokenLimit,
    item.max_input_tokens,
    caps?.contextWindow,
    caps?.context_window,
    limits?.context,
    limit?.context,
    top?.context_length,
  );
  if (contextLimit !== null) model.contextLimit = contextLimit;

  const outputLimit = firstPositiveInteger(
    item.max_completion_tokens,
    item.max_output_tokens,
    item.output_token_limit,
    item.outputTokenLimit,
    caps?.maxOutput,
    caps?.max_output_tokens,
    limits?.output,
    limit?.output,
    top?.max_completion_tokens,
    top?.max_output_tokens,
  );
  if (outputLimit !== null) model.outputLimit = outputLimit;

  const pricing = record(item.pricing);
  if (pricing) {
    const promptPerToken = nonNegativeNumber(pricing.prompt);
    const completionPerToken = nonNegativeNumber(pricing.completion);
    if (promptPerToken !== null && completionPerToken !== null) {
      const inputPerMillion = promptPerToken * 1_000_000;
      const outputPerMillion = completionPerToken * 1_000_000;
      if (Number.isFinite(inputPerMillion) && Number.isFinite(outputPerMillion)) {
        const cacheReadPerToken = firstNonNegativeNumber(
          pricing.input_cache_read,
          pricing.cache_read,
          pricing.cached_input,
        );
        const cacheWritePerToken = firstNonNegativeNumber(
          pricing.input_cache_write,
          pricing.cache_write,
          pricing.cache_creation,
        );
        const cacheReadPerMillion =
          cacheReadPerToken !== null && Number.isFinite(cacheReadPerToken * 1_000_000)
            ? cacheReadPerToken * 1_000_000
            : undefined;
        const cacheWritePerMillion =
          cacheWritePerToken !== null && Number.isFinite(cacheWritePerToken * 1_000_000)
            ? cacheWritePerToken * 1_000_000
            : undefined;
        model.pricing = {
          inputPerMillion,
          outputPerMillion,
          ...(cacheReadPerMillion !== undefined ? {cacheReadPerMillion} : {}),
          ...(cacheWritePerMillion !== undefined ? {cacheWritePerMillion} : {}),
          currency: 'USD',
        };
      }
    } else {
      const inputPerMillion = nonNegativeNumber(pricing.input);
      const outputPerMillion = nonNegativeNumber(pricing.output);
      if (inputPerMillion !== null && outputPerMillion !== null) {
        const cacheReadPerMillion = firstNonNegativeNumber(
          pricing.cache_read,
          pricing.cached_input,
          pricing.input_cache_read,
        );
        const cacheWritePerMillion = firstNonNegativeNumber(
          pricing.cache_write,
          pricing.cache_creation,
          pricing.input_cache_write,
        );
        model.pricing = {
          inputPerMillion,
          outputPerMillion,
          ...(cacheReadPerMillion !== null ? {cacheReadPerMillion} : {}),
          ...(cacheWritePerMillion !== null ? {cacheWritePerMillion} : {}),
          currency: 'USD',
        };
      }
    }
  }

  if (model.contextLimit !== null || model.outputLimit !== null || model.pricing !== null) {
    model.metadataSource = (baseURL.replace(/\/$/, '') + '/models').slice(0, 2048);
    model.metadataFetchedAt = model.fetchedAt;
  }
}

/** Phân tích một trang phản hồi JSON `/models` (hoặc `/api/tags`) thành các bản ghi `ModelInfo` chuẩn hóa. */
export function parseCatalogPage(
  raw: unknown,
  kind: Provider['catalog'],
  baseURL: string,
  chatgpt = false,
): {models: ModelInfo[]; data: Record<string, unknown>} {
  const data = object(raw);
  const items =
    chatgpt || kind === 'ollama' || kind === 'gemini'
      ? data.models
      : kind === 'bedrock'
        ? (data.modelSummaries ?? data.inferenceProfileSummaries)
        : data.data;
  if (!Array.isArray(items) || items.length > 10000) throw new FutrynError('PROTOCOL');
  const models: ModelInfo[] = [];
  for (const value of items) {
    const item = object(value);
    // Các endpoint tương thích ChatGPT có thể bỏ trống visibility; chỉ ẩn mục được đánh dấu không hiển thị tường minh.
    if (chatgpt && item.visibility !== undefined && item.visibility !== 'list') continue;
    if (
      kind === 'bedrock' &&
      item.inferenceProfileId !== undefined &&
      item.status !== undefined &&
      String(item.status).toUpperCase() !== 'ACTIVE'
    ) {
      continue;
    }
    const rawID = chatgpt
      ? item.slug
      : kind === 'ollama'
        ? item.name
        : kind === 'gemini'
          ? String(item.name).replace(/^models\//, '')
          : kind === 'bedrock'
            ? (item.modelId ?? item.inferenceProfileId ?? item.id)
            : (item.id ?? item.name);
    const model = normalizeModel(
      rawID,
      chatgpt
        ? (item.display_name ?? item.displayName ?? rawID)
        : kind === 'bedrock'
          ? (item.modelName ?? item.inferenceProfileName ?? rawID)
          : (item.display_name ?? item.displayName ?? item.name ?? rawID),
    );
    applyCatalogMetadata(model, item, baseURL, kind);
    models.push(modelSchema.parse(model));
  }
  return {models, data};
}

/** Phân trang dùng chung cho bước đăng nhập và làm mới danh mục. */
export async function readCatalogPages(
  first: unknown,
  kind: Provider['catalog'],
  baseURL: string,
  nextPage: (cursor: string) => Promise<unknown>,
  chatgpt = false,
): Promise<ModelInfo[]> {
  const models = new Map<string, ModelInfo>();
  const cursors = new Set<string>();
  let payload = first;
  let count = 0;
  for (let page = 0; page < 20; page++) {
    const {models: entries, data} = parseCatalogPage(payload, kind, baseURL, chatgpt);
    count += entries.length;
    if (count > 10000) throw new FutrynError('PROTOCOL');
    for (const model of entries) models.set(model.id, model);
    const next =
      kind === 'gemini'
        ? data.nextPageToken
        : kind === 'bedrock'
          ? data.nextToken
          : data.has_more === true
            ? data.last_id
            : undefined;
    if (data.has_more === true && typeof next !== 'string') throw new FutrynError('PROTOCOL');
    if (!next) return [...models.values()];
    if (typeof next !== 'string' || cursors.has(next) || page === 19) throw new FutrynError('PROTOCOL');
    cursors.add(next);
    payload = await nextPage(next);
  }
  throw new FutrynError('PROTOCOL');
}

export function normalizeModel(id: unknown, name: unknown, source: 'provider' | 'manual' = 'provider'): ModelInfo {
  try {
    return modelSchema.parse({
      id,
      name: typeof name === 'string' ? name : id,
      capabilities: {},
      contextLimit: null,
      outputLimit: null,
      pricing: null,
      source,
      fetchedAt: new Date().toISOString(),
      metadataSource: null,
      metadataFetchedAt: null,
    });
  } catch {
    throw new FutrynError('PROTOCOL');
  }
}
