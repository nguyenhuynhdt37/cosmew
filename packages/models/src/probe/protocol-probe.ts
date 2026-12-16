import {
  CosmewError,
  providerSchema,
  type Account,
  type CredentialVault,
  type ModelInfo,
  type NetworkPolicy,
  type Provider,
} from '@cosmew/contracts';
import {ProviderAdapter} from '../adapter/main';
import {normalizeError} from '../transport/errors';
import {ProviderTransport} from '../transport/main';

const STOP_PROBING_ERRORS = new Set(['AUTH', 'FORBIDDEN', 'CANCELLED', 'RATE_LIMIT', 'PROVIDER_BILLING']);
const FALLBACK_PROTOCOL_ERRORS = new Set(['NOT_FOUND', 'PROTOCOL', 'UNSUPPORTED', 'INVALID_INPUT']);
const STREAM_USAGE_RETRY_ERRORS = new Set(['INVALID_INPUT', 'PROTOCOL', 'UNSUPPORTED']);

export interface ProbeProtocolOptions {
  providerId: string;
  baseURL: string;
  apiKey?: string;
  detectedCatalog: Provider['catalog'];
  selectedModel: ModelInfo;
  defaultProtocols: readonly Provider['protocol'][];
  fetchImpl: typeof fetch;
  timeoutMs: number;
  signal?: AbortSignal;
}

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
  if (!completed) throw new CosmewError('PROTOCOL');
}

function createEphemeralProbeContext(
  providerId: string,
  apiKey: string | undefined,
): {
  account: Account;
  vault: CredentialVault;
  policy: NetworkPolicy;
  sanitizeErrorText: (text: string) => string;
} {
  const probeKeyId = crypto.randomUUID();
  const account: Account = {
    id: crypto.randomUUID(),
    providerId,
    alias: providerId,
    credential: apiKey ? {kind: 'keyring', key: probeKeyId} : {kind: 'none'},
    status: 'unvalidated',
    validatedAt: null,
    authGeneration: 1,
  };
  const vault: CredentialVault = {
    get: async ref => (ref.kind === 'keyring' && ref.key === probeKeyId ? apiKey : undefined),
    set: async () => {},
    delete: async () => {},
  };
  const policy: NetworkPolicy = {authorize: () => {}};
  const encodedApiKey = apiKey ? JSON.stringify(apiKey).slice(1, -1) : undefined;
  const sanitizeErrorText = (text: string) => {
    if (!apiKey) return text;
    const redacted = text.replaceAll(apiKey, '[REDACTED]');
    return encodedApiKey && encodedApiKey !== apiKey ? redacted.replaceAll(encodedApiKey, '[REDACTED]') : redacted;
  };
  return {account, vault, policy, sanitizeErrorText};
}

function orderedProtocolsForCatalog(
  detectedCatalog: Provider['catalog'],
  defaultProtocols: readonly Provider['protocol'][],
): readonly Provider['protocol'][] {
  if (detectedCatalog === 'anthropic') return ['anthropic', 'chat', 'responses', 'gemini'];
  if (detectedCatalog === 'gemini') return ['gemini', 'chat', 'responses', 'anthropic'];
  return defaultProtocols;
}

/**
 * Thăm dò các giao thức wire ứng viên bằng yêu cầu sinh nhẹ dùng tài khoản và vault tạm trong
 * bộ nhớ, trả về định nghĩa provider đầu tiên hoàn tất một stream.
 */
export async function probeWorkingProtocol(options: ProbeProtocolOptions): Promise<Provider> {
  const {providerId, baseURL, apiKey, detectedCatalog, selectedModel, defaultProtocols, fetchImpl, timeoutMs, signal} =
    options;
  const {account, vault, policy, sanitizeErrorText} = createEphemeralProbeContext(providerId, apiKey);
  const orderedProtocols = orderedProtocolsForCatalog(detectedCatalog, defaultProtocols);

  let lastError: CosmewError | undefined;

  for (const protocol of orderedProtocols) {
    // Một số Chat gateway stream thành công nhưng từ chối phần mở rộng usage tùy chọn.
    for (const streamUsage of protocol === 'chat' ? [true, false] : [undefined]) {
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      const probeSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]);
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
          account,
          vault,
          policy,
          fetchImpl,
          undefined,
          sanitizeErrorText,
        );
        await drainStreamProbe(
          new ProviderAdapter(transport, selectedModel.id, selectedModel),
          selectedModel.id,
          probeSignal,
        );
        return candidate;
      } catch (error) {
        const safe = normalizeError(error, probeSignal, sanitizeErrorText);
        lastError = safe;
        if (signal?.aborted) throw new CosmewError('CANCELLED');
        if (STOP_PROBING_ERRORS.has(safe.code) || safe.code === 'TIMEOUT') throw safe;
        if (!FALLBACK_PROTOCOL_ERRORS.has(safe.code) && safe.code !== 'TRANSPORT') throw safe;
        if (!STREAM_USAGE_RETRY_ERRORS.has(safe.code)) break;
      }
    }
  }

  throw lastError ?? new CosmewError('PROTOCOL');
}
