import {
  FutrynError,
  ProviderBillingError,
  idSchema,
  isCodingModel,
  modelIdSchema,
  providerSchema,
  type Account,
  type CredentialVault,
  type ModelInfo,
  type NetworkPolicy,
  type Provider,
} from '@cosmew/contracts';
import {ProviderAdapter} from '../adapter/main';
import {normalizeModel, readCatalogPages} from '../catalog/metadata';
import {normalizeError, retryAfter, statusError} from '../transport/errors';
import {ProviderTransport} from '../transport/main';
import {detectCatalogKind, readBoundedJson} from './catalog-fetch';
import {
  CONTROL_CHARS,
  deriveProviderId,
  protocolOrderFor,
  validateQuickBaseURL,
  type ProbeCustomProviderOptions,
  type ProbeCustomProviderResult,
} from './input-parser';

const PROBE_TIMEOUT_MS = 20_000;
const STOP_PROBING_ERRORS = new Set(['AUTH', 'FORBIDDEN', 'CANCELLED', 'RATE_LIMIT', 'PROVIDER_BILLING']);
const FALLBACK_PROTOCOL_ERRORS = new Set(['NOT_FOUND', 'PROTOCOL', 'UNSUPPORTED', 'INVALID_INPUT']);

async function drainStreamProbe(adapter: ProviderAdapter, modelId: string, signal: AbortSignal): Promise<void> {
  let completed = false;
  for await (const event of adapter.stream(
    {
      requestId: crypto.randomUUID(),
      modelId,
      messages: [{role: 'user', content: 'Reply with OK.'}],
      maxOutputTokens: 16,
      tools: [],
    },
    signal,
  )) {
    if (event.type === 'completed') completed = true;
  }
  if (!completed) throw new FutrynError('PROTOCOL');
}

/**
 * Auto-probe a third-party provider endpoint:
 * 1. Fetch `GET <baseURL>/models` to detect catalog format and parse full metadata (context/output limits, capabilities, pricing).
 * 2. Pick target model (`modelId` if provided, otherwise first coding-capable model).
 * 3. Probe generation with `maxOutputTokens: 16` across candidate wire protocols (`chat` first for gateways).
 */
export async function probeCustomProvider(options: ProbeCustomProviderOptions): Promise<ProbeCustomProviderResult> {
  let baseURL = validateQuickBaseURL(options.baseURL);
  const apiKey = options.apiKey?.trim() || undefined;
  if (apiKey && (apiKey.length > 8192 || CONTROL_CHARS.test(apiKey))) throw new FutrynError('INVALID_INPUT');
  let modelId = options.modelId?.trim() || undefined;
  if (modelId && !modelIdSchema.safeParse(modelId).success) throw new FutrynError('INVALID_INPUT');

  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const existingIds = options.existingProviderIds ?? new Set<string>();
  const reservedIds = options.reservedProviderIds ?? new Set<string>();
  const providerId = options.providerId ?? deriveProviderId(baseURL, existingIds, reservedIds);
  if (!idSchema.safeParse(providerId).success) throw new FutrynError('INVALID_INPUT');

  const protocols = protocolOrderFor(baseURL);
  const firstProtocol = protocols[0]!;
  let detectedCatalog: Provider['catalog'] = 'manual';
  let discoveredModels: ModelInfo[] = [];

  // Step 1: Probe GET <baseURL>/models
  const catalogSignal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(timeoutMs)]);
  const headers: Record<string, string> = {};
  if (apiKey) {
    if (firstProtocol === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (firstProtocol === 'gemini') {
      headers['x-goog-api-key'] = apiKey;
    } else {
      headers.authorization = `Bearer ${apiKey}`;
    }
  }
  const fetchCatalog = async (url: string): Promise<Response> => {
    try {
      return await fetchImpl(url, {method: 'GET', headers, redirect: 'error', signal: catalogSignal});
    } catch (error) {
      throw catalogSignal.aborted ? normalizeError(error, catalogSignal) : new FutrynError('TRANSPORT', true);
    }
  };
  let response = await fetchCatalog(`${baseURL}/models`);
  if ((response.status === 404 || response.status === 405) && new URL(baseURL).pathname === '/') {
    const fallback = await fetchCatalog(`${baseURL}/v1/models`);
    if (fallback.status === 404 || fallback.status === 405) await fallback.body?.cancel().catch(() => {});
    else {
      await response.body?.cancel().catch(() => {});
      response = fallback;
      baseURL += '/v1';
    }
  }

  if (response.status === 401) {
    await response.body?.cancel().catch(() => {});
    throw new FutrynError('AUTH');
  }
  if (response.status === 402) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderBillingError();
  }
  if (response.status === 403) {
    await response.body?.cancel().catch(() => {});
    throw new FutrynError('FORBIDDEN');
  }
  if (response.status === 429) {
    const retry = response.headers.get('retry-after');
    await response.body?.cancel().catch(() => {});
    throw new FutrynError('RATE_LIMIT', true, retryAfter(retry));
  }
  if (response.status === 404 || response.status === 405) {
    await response.body?.cancel().catch(() => {});
    detectedCatalog = 'manual';
    if (!modelId && !options.chooseModel) throw new FutrynError('NOT_FOUND');
  } else if (!response.ok) {
    const retry = response.headers.get('retry-after');
    await response.body?.cancel().catch(() => {});
    throw statusError(response.status, retry);
  } else {
    let payload: unknown;
    try {
      payload = await readBoundedJson(response);
    } catch (error) {
      if ((!modelId && !options.chooseModel) || catalogSignal.aborted) throw error;
      detectedCatalog = 'manual';
      payload = null;
    }
    if (payload !== null) {
      const kind = detectCatalogKind(payload, firstProtocol);
      if (kind) {
        detectedCatalog = kind;
        discoveredModels = await readCatalogPages(payload, kind, baseURL, async cursor => {
          const next = new URL(`${baseURL}/models`);
          next.searchParams.set(kind === 'gemini' ? 'pageToken' : 'after_id', cursor);
          const page = await fetchCatalog(next.href);
          if (page.ok) return readBoundedJson(page);
          await page.body?.cancel().catch(() => {});
          throw statusError(page.status, page.headers.get('retry-after'));
        });
      } else if (modelId || options.chooseModel) {
        detectedCatalog = 'manual';
      } else {
        throw new FutrynError('PROTOCOL');
      }
    }
  }

  // Step 2: Choose target model (preserve rich catalog metadata when modelId exists in /models)
  if (!modelId && options.chooseModel) {
    modelId = (await options.chooseModel(structuredClone(discoveredModels), options.signal)).trim();
    if (options.signal?.aborted) throw new FutrynError('CANCELLED');
    if (!modelIdSchema.safeParse(modelId).success) throw new FutrynError('INVALID_INPUT');
  }
  let selectedModel: ModelInfo | undefined;
  if (modelId) {
    selectedModel = discoveredModels.find(model => model.id === modelId);
    if (!selectedModel) {
      selectedModel = normalizeModel(modelId, modelId, 'manual');
      selectedModel.manualOrigin = 'user';
    }
  } else {
    selectedModel = discoveredModels.find(model => isCodingModel(model)) ?? discoveredModels[0];
  }
  if (!selectedModel) throw new FutrynError('NOT_FOUND');

  // Step 3: Probe wire protocol with a lightweight generation request
  const probeKeyId = crypto.randomUUID();
  const probeAccount: Account = {
    id: crypto.randomUUID(),
    providerId,
    alias: providerId,
    credential: apiKey ? {kind: 'keyring', key: probeKeyId} : {kind: 'none'},
    status: 'unvalidated',
    validatedAt: null,
    authGeneration: 1,
  };
  const probeVault: CredentialVault = {
    get: async ref => (ref.kind === 'keyring' && ref.key === probeKeyId ? apiKey : undefined),
    set: async () => {},
    delete: async () => {},
  };
  const probePolicy: NetworkPolicy = {authorize: () => {}};

  const orderedProtocols: Provider['protocol'][] =
    detectedCatalog === 'anthropic'
      ? ['anthropic', 'chat', 'responses', 'gemini']
      : detectedCatalog === 'gemini'
        ? ['gemini', 'chat', 'responses', 'anthropic']
        : protocols;

  let workingProvider: Provider | undefined;
  let lastError: FutrynError | undefined;
  const encodedApiKey = apiKey ? JSON.stringify(apiKey).slice(1, -1) : undefined;
  const sanitizeErrorText = (text: string) => {
    if (!apiKey) return text;
    const redacted = text.replaceAll(apiKey, '[REDACTED]');
    return encodedApiKey && encodedApiKey !== apiKey ? redacted.replaceAll(encodedApiKey, '[REDACTED]') : redacted;
  };

  for (const protocol of orderedProtocols) {
    // Some Chat gateways stream successfully but reject the optional usage extension.
    for (const streamUsage of protocol === 'chat' ? [true, false] : [undefined]) {
      if (options.signal?.aborted) throw new FutrynError('CANCELLED');
      const probeSignal = AbortSignal.any([
        ...(options.signal ? [options.signal] : []),
        AbortSignal.timeout(timeoutMs),
      ]);
      const candidate = providerSchema.parse({
        id: providerId,
        name: providerId,
        protocol,
        baseURL,
        auth: apiKey ? 'api-key' : 'none',
        catalog: detectedCatalog,
        metadataVersion: 1,
        timeoutMs,
        requestMaxRetries: 0,
        streamUsage,
        ...(detectedCatalog === 'manual' ? {models: [selectedModel.id]} : {}),
      });
      try {
        const transport = new ProviderTransport(
          candidate,
          probeAccount,
          probeVault,
          probePolicy,
          fetchImpl,
          undefined,
          sanitizeErrorText,
        );
        await drainStreamProbe(
          new ProviderAdapter(transport, selectedModel.id, selectedModel),
          selectedModel.id,
          probeSignal,
        );
        workingProvider = candidate;
        break;
      } catch (error) {
        const safe = normalizeError(error, probeSignal, sanitizeErrorText);
        lastError = safe;
        if (options.signal?.aborted) throw new FutrynError('CANCELLED');
        if (STOP_PROBING_ERRORS.has(safe.code) || safe.code === 'TIMEOUT') throw safe;
        if (!FALLBACK_PROTOCOL_ERRORS.has(safe.code) && safe.code !== 'TRANSPORT') throw safe;
        if (!['INVALID_INPUT', 'PROTOCOL', 'UNSUPPORTED'].includes(safe.code)) break;
      }
    }
    if (workingProvider) break;
  }

  if (!workingProvider) throw lastError ?? new FutrynError('PROTOCOL');

  const displayName = new URL(baseURL).host.replace(CONTROL_CHARS, '').slice(0, 100) || providerId;
  const provider = providerSchema.parse({
    ...workingProvider,
    name: displayName,
    timeoutMs: 60000,
    requestMaxRetries: undefined,
    source: 'config',
  });

  return {
    provider,
    models: discoveredModels,
    selectedModel,
    protocol: provider.protocol,
    catalog: detectedCatalog,
    validation: 'generation',
  };
}
