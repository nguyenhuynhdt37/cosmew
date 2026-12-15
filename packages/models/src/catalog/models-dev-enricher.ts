import {FutrynError, modelSchema, type ModelInfo, type Provider} from '@cosmew/contracts';
import {applyAdvertisedCapabilities, firstNonNegativeNumber, normalizeModel, object} from './metadata';
import {providerPresets} from './provider-presets';

/**
 * Enrich cached models with advisory `models.dev` metadata.
 * Advisory metadata never elevates a capability to verified support.
 */
export function enrichModelsDevCatalog(
  currentProvider: Provider,
  cachedModels: readonly ModelInfo[],
  data: unknown,
): ModelInfo[] {
  const providers = object(data);
  // Exact provider key first; custom aliases may match an explicitly advertised API URL.
  // No model names, display names, host substrings or provider-family guesses.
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
    // Advisory evidence may exclude a model from listing without rewriting provider
    // or user capability claims. Only reasoning follows ADR 0078's precedence below.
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
      // Advisory metadata fills gaps but never erases provider-reported values.
      contextLimit: model.contextLimit ?? positive(limit.context),
      outputLimit: model.outputLimit ?? positive(limit.output),
      pricing: model.pricing
        ? // Provider rates win; advisory cache rates only fill missing buckets when the base input
          // rate agrees, so both sources describe the same price list.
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
