import {CosmewError, ProviderBillingError, type ModelInfo, type Provider} from '@cosmew/contracts';
import {parseCatalogPage, readCatalogPages} from '../catalog/metadata';
import {DEFAULT_MAX_JSON_BYTES, readBoundedJson} from '../transport/bounded-json';
import {normalizeError, retryAfter, statusError} from '../transport/errors';
import {CONTROL_CHARS, validateQuickBaseURL, type FetchCustomModelsOptions} from './input-parser';

const MAX_CATALOG_BYTES = DEFAULT_MAX_JSON_BYTES;
const CUSTOM_FETCH_TIMEOUT_MS = 15_000;
const CUSTOM_FETCH_MAX_TIMEOUT_MS = 30_000;

export interface ProbeCatalogOptions {
  baseURL: string;
  apiKey?: string;
  preferredProtocol: Provider['protocol'];
  allowManualFallback: boolean;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ProbeCatalogResult {
  baseURL: string;
  catalog: Provider['catalog'];
  models: ModelInfo[];
}

function buildCatalogAuthHeaders(apiKey: string | undefined, protocol: Provider['protocol']): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!apiKey) return headers;
  if (protocol === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (protocol === 'gemini') {
    headers['x-goog-api-key'] = apiKey;
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export function detectCatalogKind(data: unknown, preferred: Provider['protocol']): Provider['catalog'] | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const envelope = data as Record<string, unknown>;
  if (Array.isArray(envelope.data)) {
    const first = envelope.data[0];
    if (
      preferred === 'anthropic' &&
      first &&
      typeof first === 'object' &&
      (first as Record<string, unknown>).type === 'model'
    ) {
      return 'anthropic';
    }
    return 'openai';
  }
  if (Array.isArray(envelope.models)) {
    const first = envelope.models[0];
    if (first && typeof first === 'object') {
      const item = first as Record<string, unknown>;
      if (
        'supportedGenerationMethods' in item ||
        'inputTokenLimit' in item ||
        (typeof item.name === 'string' && item.name.startsWith('models/'))
      ) {
        return 'gemini';
      }
    }
    return preferred === 'gemini' ? 'gemini' : 'ollama';
  }
  return null;
}

async function throwForCatalogStatus(response: Response): Promise<never> {
  const retry = response.headers.get('retry-after');
  await response.body?.cancel().catch(() => {});
  if (response.status === 401) throw new CosmewError('AUTH');
  if (response.status === 402) throw new ProviderBillingError();
  if (response.status === 403) throw new CosmewError('FORBIDDEN');
  if (response.status === 429) throw new CosmewError('RATE_LIMIT', true, retryAfter(retry));
  throw statusError(response.status, retry);
}

/**
 * Thăm dò `GET <baseURL>/models` (fallback sang `/v1/models` cho URL gốc), nhận diện định dạng
 * danh mục và đọc các trang model phân trang.
 */
export async function probeProviderCatalog(options: ProbeCatalogOptions): Promise<ProbeCatalogResult> {
  const {apiKey, preferredProtocol, allowManualFallback, fetchImpl, timeoutMs, signal} = options;
  let baseURL = options.baseURL;
  const catalogSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]);
  const headers = buildCatalogAuthHeaders(apiKey, preferredProtocol);

  const fetchCatalog = async (url: string): Promise<Response> => {
    try {
      return await fetchImpl(url, {method: 'GET', headers, redirect: 'error', signal: catalogSignal});
    } catch (error) {
      throw catalogSignal.aborted ? normalizeError(error, catalogSignal) : new CosmewError('TRANSPORT', true);
    }
  };

  let response = await fetchCatalog(`${baseURL}/models`);
  if ((response.status === 404 || response.status === 405) && new URL(baseURL).pathname === '/') {
    const fallback = await fetchCatalog(`${baseURL}/v1/models`);
    if (fallback.status === 404 || fallback.status === 405) {
      await fallback.body?.cancel().catch(() => {});
    } else {
      await response.body?.cancel().catch(() => {});
      response = fallback;
      baseURL += '/v1';
    }
  }

  if (response.status === 404 || response.status === 405) {
    await response.body?.cancel().catch(() => {});
    if (!allowManualFallback) throw new CosmewError('NOT_FOUND');
    return {baseURL, catalog: 'manual', models: []};
  }
  if (!response.ok) return await throwForCatalogStatus(response);

  let payload: unknown;
  try {
    payload = await readBoundedJson(response, MAX_CATALOG_BYTES, catalogSignal);
  } catch (error) {
    if (!allowManualFallback || catalogSignal.aborted) throw error;
    return {baseURL, catalog: 'manual', models: []};
  }

  const kind = detectCatalogKind(payload, preferredProtocol);
  if (!kind) {
    if (allowManualFallback) return {baseURL, catalog: 'manual', models: []};
    throw new CosmewError('PROTOCOL');
  }

  const models = await readCatalogPages(payload, kind, baseURL, async cursor => {
    const next = new URL(`${baseURL}/models`);
    next.searchParams.set(kind === 'gemini' ? 'pageToken' : 'after_id', cursor);
    const page = await fetchCatalog(next.href);
    if (page.ok) return readBoundedJson(page, MAX_CATALOG_BYTES, catalogSignal);
    await page.body?.cancel().catch(() => {});
    throw statusError(page.status, page.headers.get('retry-after'));
  });
  return {baseURL, catalog: kind, models};
}

/**
 * Khám phá model không tính phí cho base URL provider tùy chỉnh người dùng nhập (`GET {base}/models`).
 * Bắt buộc HTTPS (chỉ cho HTTP loopback), cấm redirect/thông tin xác thực/query/fragment và giới hạn
 * cả timeout lẫn số byte phản hồi. Không bao giờ gọi endpoint sinh nội dung.
 */
export async function fetchCustomProviderModels(options: FetchCustomModelsOptions): Promise<ModelInfo[]> {
  const baseURL = validateQuickBaseURL(options.baseURL);
  const apiKey = options.apiKey?.trim() || undefined;
  if (apiKey && (apiKey.length > 8192 || CONTROL_CHARS.test(apiKey))) throw new CosmewError('INVALID_INPUT');
  if (!['chat', 'responses', 'anthropic'].includes(options.protocol)) throw new CosmewError('INVALID_INPUT');

  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? CUSTOM_FETCH_TIMEOUT_MS, CUSTOM_FETCH_MAX_TIMEOUT_MS));
  const maxBytes = Math.max(1024, Math.min(options.maxBytes ?? MAX_CATALOG_BYTES, MAX_CATALOG_BYTES));
  const requestSignal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(timeoutMs)]);
  const headers = buildCatalogAuthHeaders(apiKey, options.protocol);

  let response: Response;
  try {
    requestSignal.throwIfAborted();
    response = await fetchImpl(`${baseURL}/models`, {method: 'GET', headers, redirect: 'error', signal: requestSignal});
  } catch (error) {
    throw requestSignal.aborted ? normalizeError(error, requestSignal) : new CosmewError('TRANSPORT', true);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw statusError(response.status, response.headers.get('retry-after'));
  }

  const payload = await readBoundedJson(response, maxBytes, requestSignal);
  const kind = detectCatalogKind(payload, options.protocol);
  if (!kind) throw new CosmewError('PROTOCOL');
  try {
    const {models} = parseCatalogPage(payload, kind, baseURL);
    if (!apiKey) return models;
    const encodedKey = JSON.stringify(apiKey).slice(1, -1);
    return models.filter(model => !JSON.stringify(model).includes(encodedKey));
  } catch {
    throw new CosmewError('PROTOCOL');
  }
}
