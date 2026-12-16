import {FutrynError, modelSchema, type ModelInfo, type Provider} from '@cosmew/contracts';
import {applyAdvertisedCapabilities, firstNonNegativeNumber, normalizeModel, object} from './metadata';
import {providerPresets} from './provider-presets';

/**
 * Bổ sung metadata tham khảo từ `models.dev` cho các model đã lưu cache.
 * Metadata tham khảo không bao giờ nâng một khả năng lên mức đã xác minh.
 */
export function enrichModelsDevCatalog(
  currentProvider: Provider,
  cachedModels: readonly ModelInfo[],
  data: unknown,
): ModelInfo[] {
  const providers = object(data);
  // Ưu tiên khớp chính xác khóa provider; alias tùy chỉnh có thể khớp URL API được công bố tường minh.
  // Không suy đoán theo tên model, tên hiển thị, chuỗi con của host hay họ provider.
  const endpoint = currentProvider.baseURL.replace(/\/$/, '');
  const matches = Object.values(providers).filter(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const api = (value as Record<string, unknown>).api;
    return typeof api === 'string' && api.replace(/\/$/, '') === endpoint;
  });
  const presetKeys = [
    ...new Set(
      providerPresets.filter(p => p.baseURL.replace(/\/$/, '') === endpoint && providers[p.id]).map(p => p.id),
    ),
  ];
  const provider =
    providers[currentProvider.id] ??
    (matches.length === 1
      ? matches[0]
      : matches.length === 0 && presetKeys.length === 1
        ? providers[presetKeys[0]!]
        : undefined);
  if (!provider) throw new FutrynError('NOT_FOUND');
  const entries = object(object(provider).models);
  const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  return cachedModels.map(model => {
    const raw = entries[model.id];
    if (!raw) return model;
    const item = object(raw);
    const enriched = {...model, capabilities: {...model.capabilities}};
    const advisory = normalizeModel(model.id, model.name);
    applyAdvertisedCapabilities(advisory, item);
    // Bằng chứng tham khảo có thể loại model khỏi danh sách hiển thị mà không ghi đè tuyên bố khả năng
    // của provider hay người dùng. Chỉ reasoning tuân theo thứ tự ưu tiên của ADR 0078 bên dưới.
    enriched.codingEvidence = {text: advisory.capabilities.text, tools: advisory.capabilities.tools};
    const options = Array.isArray(item.reasoning_options) ? item.reasoning_options : [];
    const efforts: string[] = [];
    const controls: NonNullable<ModelInfo['reasoningOptions']> = {};
    let reasoning = item.reasoning === true;
    for (const option of options) {
      if (!option || typeof option !== 'object') continue;
      const entry = option as Record<string, unknown>;
      if (['effort', 'toggle', 'budget_tokens'].includes(String(entry.type))) reasoning = true;
      if (entry.type === 'toggle') controls.toggle = true;
      if (
        entry.type === 'budget_tokens' &&
        typeof entry.min === 'number' &&
        Number.isSafeInteger(entry.min) &&
        entry.min >= 0
      )
        controls.budgetMin = Math.max(controls.budgetMin ?? 0, entry.min);
      if (entry.type === 'effort' && Array.isArray(entry.values)) {
        for (const value of entry.values) {
          if (
            typeof value === 'string' &&
            ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value) &&
            !efforts.includes(value) &&
            efforts.length < 20
          )
            efforts.push(value);
        }
      }
    }
    if (efforts.length) controls.efforts = efforts;
    if (Object.keys(controls).length) enriched.reasoningOptions = {...enriched.reasoningOptions, ...controls};
    else if (!model.reasoningOptions) delete enriched.reasoningOptions;
    if (reasoning && enriched.capabilities.reasoning !== 'unsupported') enriched.capabilities.reasoning = 'supported';
    const limit = item.limit ? object(item.limit) : {};
    const cost = item.cost ? object(item.cost) : {};
    const input = typeof cost.input === 'number' && Number.isFinite(cost.input) && cost.input >= 0 ? cost.input : null;
    const output =
      typeof cost.output === 'number' && Number.isFinite(cost.output) && cost.output >= 0 ? cost.output : null;
    const cacheRead = firstNonNegativeNumber(cost.cache_read, cost.cached_input, cost.input_cache_read);
    const cacheWrite = firstNonNegativeNumber(cost.cache_write, cost.cache_creation, cost.input_cache_write);
    return modelSchema.parse({
      ...enriched,
      // Metadata tham khảo chỉ điền chỗ thiếu, không bao giờ xóa giá trị do provider báo cáo.
      contextLimit: model.contextLimit ?? positive(limit.context),
      outputLimit: model.outputLimit ?? positive(limit.output),
      pricing: model.pricing
        ? // Giá provider được ưu tiên; giá cache tham khảo chỉ điền phần thiếu khi giá đầu vào gốc
          // khớp nhau, đảm bảo cả hai nguồn cùng mô tả một bảng giá.
          input === model.pricing.inputPerMillion
          ? {
              ...model.pricing,
              ...(model.pricing.cacheReadPerMillion === undefined && cacheRead !== null
                ? {cacheReadPerMillion: cacheRead}
                : {}),
              ...(model.pricing.cacheWritePerMillion === undefined && cacheWrite !== null
                ? {cacheWritePerMillion: cacheWrite}
                : {}),
            }
          : model.pricing
        : input !== null && output !== null
          ? {
              inputPerMillion: input,
              outputPerMillion: output,
              ...(cacheRead !== null ? {cacheReadPerMillion: cacheRead} : {}),
              ...(cacheWrite !== null ? {cacheWritePerMillion: cacheWrite} : {}),
              currency: 'USD',
            }
          : null,
      metadataSource: model.metadataSource ?? 'https://models.dev/api.json',
      metadataFetchedAt: model.metadataFetchedAt ?? new Date().toISOString(),
    });
  });
}
