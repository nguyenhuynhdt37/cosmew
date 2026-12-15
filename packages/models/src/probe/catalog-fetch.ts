import {FutrynError, type ModelInfo, type Provider} from '@cosmew/contracts';
import {parseCatalogPage} from '../catalog/metadata';
import {normalizeError, statusError} from '../transport/errors';
import {CONTROL_CHARS, validateQuickBaseURL, type FetchCustomModelsOptions} from './input-parser';

const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
const CUSTOM_FETCH_TIMEOUT_MS = 15_000;
const CUSTOM_FETCH_MAX_TIMEOUT_MS = 30_000;

export async function readBoundedJson(
  response: Response,
  maxBytes = MAX_CATALOG_BYTES,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!response.body) throw new FutrynError('PROTOCOL');
  const reader = response.body.getReader();
  const onAbort = () => void reader.cancel().catch(() => {});
  signal?.addEventListener('abort', onAbort, {once: true});
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new FutrynError('PROTOCOL');
      }
      text += decoder.decode(chunk.value, {stream: true});
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch (error) {
    if (signal?.aborted) throw normalizeError(error, signal);
    if (error instanceof FutrynError) throw error;
    throw new FutrynError('PROTOCOL');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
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

/**
 * Non-billable model discovery for a user-entered custom provider base URL (`GET {base}/models`).
 * Enforces HTTPS (loopback HTTP only), forbids redirects/credentials/query/fragment, and bounds
 * both timeout and response bytes. Never invokes a generation endpoint.
 */
export async function fetchCustomProviderModels(options: FetchCustomModelsOptions): Promise<ModelInfo[]> {
  const baseURL = validateQuickBaseURL(options.baseURL);
  const apiKey = options.apiKey?.trim() || undefined;
  if (apiKey && (apiKey.length > 8192 || CONTROL_CHARS.test(apiKey))) throw new FutrynError('INVALID_INPUT');
  if (!['chat', 'responses', 'anthropic'].includes(options.protocol)) throw new FutrynError('INVALID_INPUT');

  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? CUSTOM_FETCH_TIMEOUT_MS, CUSTOM_FETCH_MAX_TIMEOUT_MS));
  const maxBytes = Math.max(1024, Math.min(options.maxBytes ?? MAX_CATALOG_BYTES, MAX_CATALOG_BYTES));
  const requestSignal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(timeoutMs)]);

  const headers: Record<string, string> = {};
  if (apiKey) {
    if (options.protocol === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers.authorization = `Bearer ${apiKey}`;
    }
  }

  let response: Response;
  try {
    requestSignal.throwIfAborted();
    response = await fetchImpl(`${baseURL}/models`, {method: 'GET', headers, redirect: 'error', signal: requestSignal});
  } catch (error) {
    throw requestSignal.aborted ? normalizeError(error, requestSignal) : new FutrynError('TRANSPORT', true);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw statusError(response.status, response.headers.get('retry-after'));
  }

  const payload = await readBoundedJson(response, maxBytes, requestSignal);
  const kind = detectCatalogKind(payload, options.protocol);
  if (!kind) throw new FutrynError('PROTOCOL');
  try {
    const {models} = parseCatalogPage(payload, kind, baseURL);
    if (!apiKey) return models;
    const encodedKey = JSON.stringify(apiKey).slice(1, -1);
    return models.filter(model => !JSON.stringify(model).includes(encodedKey));
  } catch {
    throw new FutrynError('PROTOCOL');
  }
}
