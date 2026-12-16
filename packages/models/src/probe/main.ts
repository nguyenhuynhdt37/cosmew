import {CosmewError, idSchema, isCodingModel, modelIdSchema, providerSchema, type ModelInfo} from '@cosmew/contracts';
import {normalizeModel} from '../catalog/metadata';
import {probeProviderCatalog} from './catalog-fetch';
import {
  CONTROL_CHARS,
  deriveProviderId,
  protocolOrderFor,
  validateQuickBaseURL,
  type ProbeCustomProviderOptions,
  type ProbeCustomProviderResult,
} from './input-parser';
import {probeWorkingProtocol} from './protocol-probe';

const PROBE_TIMEOUT_MS = 20_000;

async function selectProbeModel(
  discoveredModels: ModelInfo[],
  requestedModelId: string | undefined,
  chooseModel: ProbeCustomProviderOptions['chooseModel'],
  signal: AbortSignal | undefined,
): Promise<ModelInfo> {
  let modelId = requestedModelId;
  if (!modelId && chooseModel) {
    modelId = (await chooseModel(structuredClone(discoveredModels), signal)).trim();
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    if (!modelIdSchema.safeParse(modelId).success) throw new CosmewError('INVALID_INPUT');
  }
  if (modelId) {
    const existing = discoveredModels.find(model => model.id === modelId);
    if (existing) return existing;
    const manual = normalizeModel(modelId, modelId, 'manual');
    manual.manualOrigin = 'user';
    return manual;
  }
  const selected = discoveredModels.find(model => isCodingModel(model)) ?? discoveredModels[0];
  if (!selected) throw new CosmewError('NOT_FOUND');
  return selected;
}

/**
 * Tự động thăm dò endpoint provider bên thứ ba:
 * 1. Gọi `GET <baseURL>/models` để nhận diện định dạng danh mục và phân tích đủ metadata (giới hạn ngữ cảnh/output, khả năng, biểu giá).
 * 2. Chọn model đích (`modelId` nếu có, ngược lại chọn model hỗ trợ lập trình đầu tiên).
 * 3. Thăm dò sinh nội dung với `maxOutputTokens: 16` qua các giao thức wire ứng viên (ưu tiên `chat` trước cho gateway).
 */
export async function probeCustomProvider(options: ProbeCustomProviderOptions): Promise<ProbeCustomProviderResult> {
  const initialBaseURL = validateQuickBaseURL(options.baseURL);
  const apiKey = options.apiKey?.trim() || undefined;
  if (apiKey && (apiKey.length > 8192 || CONTROL_CHARS.test(apiKey))) throw new CosmewError('INVALID_INPUT');
  const requestedModelId = options.modelId?.trim() || undefined;
  if (requestedModelId && !modelIdSchema.safeParse(requestedModelId).success) throw new CosmewError('INVALID_INPUT');

  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const providerId =
    options.providerId ??
    deriveProviderId(
      initialBaseURL,
      options.existingProviderIds ?? new Set(),
      options.reservedProviderIds ?? new Set(),
    );
  if (!idSchema.safeParse(providerId).success) throw new CosmewError('INVALID_INPUT');

  const protocols = protocolOrderFor(initialBaseURL);
  const catalogResult = await probeProviderCatalog({
    baseURL: initialBaseURL,
    apiKey,
    preferredProtocol: protocols[0]!,
    allowManualFallback: Boolean(requestedModelId || options.chooseModel),
    fetchImpl,
    timeoutMs,
    signal: options.signal,
  });

  const selectedModel = await selectProbeModel(
    catalogResult.models,
    requestedModelId,
    options.chooseModel,
    options.signal,
  );

  const workingProvider = await probeWorkingProtocol({
    providerId,
    baseURL: catalogResult.baseURL,
    apiKey,
    detectedCatalog: catalogResult.catalog,
    selectedModel,
    defaultProtocols: protocols,
    fetchImpl,
    timeoutMs,
    signal: options.signal,
  });

  const displayName = new URL(catalogResult.baseURL).host.replace(CONTROL_CHARS, '').slice(0, 100) || providerId;
  const provider = providerSchema.parse({
    ...workingProvider,
    name: displayName,
    timeoutMs: 60000,
    requestMaxRetries: undefined,
    source: 'config',
  });

  return {
    provider,
    models: catalogResult.models,
    selectedModel,
    protocol: provider.protocol,
    catalog: catalogResult.catalog,
    validation: 'generation',
  };
}
