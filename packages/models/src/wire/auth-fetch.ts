import {FutrynError, type Provider} from '@cosmew/contracts';
import {isResponsesWire} from './prompt-cache';
import {isResponsesPostRequest, maybeWrapResponsesCompatResponse} from './responses-stream-compat';

const PROMPT_CACHE_RETENTION_REJECTION_MARKER = /\b(?:prompt_cache_retention|promptCacheRetention)\b/i;
const TEXT_VERBOSITY_REJECTION_MARKER =
  /(?:\btext\.verbosity\b|\btextVerbosity\b|(?:unknown|unsupported|invalid|unrecognized)[^.\n]{0,60}\bverbosity\b|\bverbosity\b[^.\n]{0,60}(?:unknown|unsupported|not supported|invalid|unrecognized))/i;

export type OpenAITextVerbosity = 'low' | 'medium' | 'high';

export function resolveConfiguredTextVerbosity(
  env: Record<string, string | undefined> = process.env,
): OpenAITextVerbosity | undefined {
  const raw = env.COSMEW_TEXT_VERBOSITY?.trim().toLowerCase();
  if (!raw) return 'medium';
  if (raw === 'off' || raw === 'false' || raw === '0') return undefined;
  if (raw === 'low' || raw === 'medium' || raw === 'high') return raw;
  return 'medium';
}

export function isTextVerbosityRejectionError(error: unknown): boolean {
  if (!error) return false;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof error === 'object' && 'message' in (error as Record<string, unknown>)
          ? String((error as Record<string, unknown>).message)
          : '';
  const body =
    typeof error === 'object' && error !== null && 'responseBody' in (error as Record<string, unknown>)
      ? String((error as Record<string, unknown>).responseBody)
      : '';
  let dataText = '';
  if (typeof error === 'object' && error !== null && 'data' in (error as Record<string, unknown>)) {
    const data = (error as Record<string, unknown>).data;
    if (typeof data === 'string') dataText = data;
    else if (data && typeof data === 'object') {
      try {
        dataText = JSON.stringify(data);
      } catch {
        dataText = '';
      }
    }
  }
  return (
    TEXT_VERBOSITY_REJECTION_MARKER.test(message) ||
    TEXT_VERBOSITY_REJECTION_MARKER.test(body) ||
    (dataText.length <= 8192 && TEXT_VERBOSITY_REJECTION_MARKER.test(dataText))
  );
}

export function isPromptCacheRetentionRejectionError(error: unknown): boolean {
  if (!error) return false;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof error === 'object' && 'message' in (error as Record<string, unknown>)
          ? String((error as Record<string, unknown>).message)
          : '';
  const body =
    typeof error === 'object' && error !== null && 'responseBody' in (error as Record<string, unknown>)
      ? String((error as Record<string, unknown>).responseBody)
      : '';
  return PROMPT_CACHE_RETENTION_REJECTION_MARKER.test(message) || PROMPT_CACHE_RETENTION_REJECTION_MARKER.test(body);
}

/** Điều chỉnh lại ngân sách suy luận cộng thêm của SDK trước khi ProviderTransport ký yêu cầu cuối. */
export function capBedrockThinking(body: RequestInit['body'], cap: number): RequestInit['body'] {
  if (typeof body !== 'string') return body;
  const request = JSON.parse(body) as {
    inferenceConfig?: {maxTokens?: number};
    additionalModelRequestFields?: {thinking?: {budget_tokens?: number}};
  };
  const budget = request.additionalModelRequestFields?.thinking?.budget_tokens;
  const inference = request.inferenceConfig;
  if (budget === undefined || inference?.maxTokens === undefined || inference.maxTokens <= cap) return body;
  if (budget >= cap) throw new FutrynError('UNSUPPORTED');
  inference.maxTokens = cap;
  return JSON.stringify(request);
}

export type WireAuthMode = 'standard' | 'vertex' | 'bedrock';
export type WireDispatch = (url: string | URL | Request, init: RequestInit) => Promise<Response>;
export type WireFetchTransform = (
  url: string | URL | Request,
  init: RequestInit | undefined,
  headers: Headers,
) => {url: string | URL | Request; body: RequestInit['body']};
export type WireResponseTransform = (
  response: Response,
  url: string | URL | Request,
  init: RequestInit | undefined,
  body: RequestInit['body'],
) => Response;

function applyWireAuthHeaders(headers: Headers, provider: Provider, key: string | undefined, mode: WireAuthMode): void {
  if (mode === 'vertex') {
    if (provider.auth === 'api-key' && key) {
      headers.delete('authorization');
      headers.set('x-goog-api-key', key);
    } else if ((provider.auth === 'google-adc' || provider.auth === 'command') && key) {
      headers.delete('x-goog-api-key');
      headers.set('authorization', `Bearer ${key}`);
    } else {
      headers.delete('authorization');
      headers.delete('x-goog-api-key');
    }
    return;
  }
  if (mode === 'bedrock') {
    headers.delete('authorization');
    if ((provider.auth === 'api-key' || provider.auth === 'command') && key) {
      headers.set('authorization', `Bearer ${key}`);
    }
    return;
  }
  // Luôn phân giải xác thực tường minh; không bao giờ cho phép SDK fallback sang biến môi trường.
  if (!key) {
    headers.delete('authorization');
    headers.delete('x-api-key');
    headers.delete('x-goog-api-key');
    headers.delete('api-key');
  }
}

/** Cập nhật header yêu cầu đi ra bằng thông tin xác thực vừa lấy lại trước khi thử lại yêu cầu HTTP. */
export function applyRefreshedAuthHeaders(headers: Headers, provider: Provider, key: string | undefined): void {
  if (provider.protocol === 'vertex' || provider.protocol === 'vertex-anthropic') {
    applyWireAuthHeaders(headers, provider, key, 'vertex');
    return;
  }
  if (provider.protocol === 'bedrock') {
    applyWireAuthHeaders(headers, provider, key, 'bedrock');
    return;
  }
  if (!key) {
    applyWireAuthHeaders(headers, provider, undefined, 'standard');
    return;
  }
  if (provider.protocol === 'azure' && provider.auth === 'api-key') {
    headers.delete('authorization');
    headers.set('api-key', key);
    return;
  }
  if (headers.has('authorization')) {
    headers.set('authorization', `Bearer ${key}`);
  } else if (headers.has('x-api-key')) {
    headers.set('x-api-key', key);
  } else if (headers.has('x-goog-api-key')) {
    headers.set('x-goog-api-key', key);
  } else if (headers.has('api-key')) {
    headers.set('api-key', key);
  } else if (provider.protocol === 'anthropic') {
    headers.set('x-api-key', key);
  } else if (provider.protocol === 'gemini' && provider.auth === 'api-key') {
    headers.set('x-goog-api-key', key);
  } else {
    headers.set('authorization', `Bearer ${key}`);
  }
}

export function createWireFetch(
  provider: Provider,
  key: string | undefined,
  dispatch: WireDispatch,
  responseHeaders: {value?: Headers},
  authMode: WireAuthMode,
  transform?: WireFetchTransform,
  transformResponse?: WireResponseTransform,
): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    applyWireAuthHeaders(headers, provider, key, authMode);
    const next = transform ? transform(url, init, headers) : {url, body: init?.body};
    const rawResponse = await dispatch(next.url, {...init, headers, body: next.body});
    responseHeaders.value = rawResponse.headers;
    return transformResponse ? transformResponse(rawResponse, next.url, init, next.body) : rawResponse;
  }) as typeof fetch;
}

export interface StandardWireFetchConfig {
  modelId?: string;
  resolvedCacheKey?: string;
  useChatSessionHeaders: boolean;
  useCustomSessionHeaders?: boolean;
  useCustomResponsesCompat?: boolean;
  useChatCacheKey: boolean;
  useDefaultReasoningSummary: boolean;
  textVerbositySent: boolean;
  anthropicFastModeSent: boolean;
}

export function createStandardWireFetch(params: {
  provider: Provider;
  key: string | undefined;
  wire: StandardWireFetchConfig;
  providerCacheEnabled: boolean;
  dispatch: WireDispatch;
  responseHeaders: {value?: Headers};
  onPromptCacheRetentionSent?: () => void;
  onTextVerbositySent?: () => void;
  onAnthropicFastModeSent?: () => void;
}): typeof fetch {
  const {
    provider: p,
    key,
    wire,
    providerCacheEnabled,
    dispatch,
    responseHeaders,
    onPromptCacheRetentionSent,
    onTextVerbositySent,
    onAnthropicFastModeSent,
  } = params;
  return createWireFetch(
    p,
    key,
    dispatch,
    responseHeaders,
    'standard',
    (url, init, headers) => {
      // Định tuyến OpenAI/ChatGPT Responses API cần ĐỒNG THỜI `prompt_cache_key` trong JSON body VÀ
      // header HTTP `session_id`: thiếu `session_id`, `chatgpt-api` sẽ ghi đè `prompt_cache_key`
      // bằng UUID ngẫu nhiên mới ở mỗi yêu cầu, làm sụt tỷ lệ trúng KV-cache giữa các vòng.
      if (
        wire.resolvedCacheKey &&
        isResponsesWire(p) &&
        (p.id === 'openai' || p.id === 'chatgpt-api') &&
        (providerCacheEnabled || !headers.has('session_id'))
      ) {
        headers.set('session_id', wire.resolvedCacheKey);
      }
      const useCustomSessionHeaders =
        wire.useChatSessionHeaders ||
        ((wire.useCustomSessionHeaders ?? false) &&
          (!wire.useCustomResponsesCompat || isResponsesPostRequest(url, init)));
      if (useCustomSessionHeaders && wire.resolvedCacheKey) {
        const configuredHeader = (target: string) =>
          Object.keys(p.httpHeaders ?? {}).some(name => name.toLowerCase() === target) ||
          Object.keys(p.envHttpHeaders ?? {}).some(name => name.toLowerCase() === target);
        if (!headers.has('x-session-id') && !configuredHeader('x-session-id')) {
          headers.set('x-session-id', wire.resolvedCacheKey);
        }
        if (!headers.has('x-session-affinity') && !configuredHeader('x-session-affinity')) {
          headers.set('x-session-affinity', wire.resolvedCacheKey);
        }
      }
      if (typeof init?.body === 'string' && init.body.includes('"prompt_cache_retention"')) {
        onPromptCacheRetentionSent?.();
      }
      if (wire.textVerbositySent && typeof init?.body === 'string' && init.body.includes('"verbosity"')) {
        onTextVerbositySent?.();
      }
      if (wire.anthropicFastModeSent && typeof init?.body === 'string' && init.body.includes('"speed"')) {
        onAnthropicFastModeSent?.();
      }
      let body = init?.body;
      if (wire.useChatCacheKey && wire.resolvedCacheKey && typeof body === 'string') {
        body = JSON.stringify({...JSON.parse(body), prompt_cache_key: wire.resolvedCacheKey});
      }
      if (wire.useDefaultReasoningSummary && typeof body === 'string') {
        // SDK bỏ reasoningSummary với các model ID không có trong danh mục reasoning của nó.
        // Bổ sung phần tóm tắt được yêu cầu ở ranh giới wire và giữ effort mặc định của provider.
        const payload: {reasoning?: {summary?: string}} = JSON.parse(body);
        if (payload.reasoning?.summary === undefined) {
          payload.reasoning = {...payload.reasoning, summary: 'auto'};
          body = JSON.stringify(payload);
        }
      }
      return {url, body};
    },
    wire.useCustomResponsesCompat
      ? (response, url, init, body) => maybeWrapResponsesCompatResponse(response, url, init, body, wire.modelId)
      : undefined,
  );
}

export function createVertexAnthropicWireFetch(params: {
  provider: Provider;
  modelId: string;
  key: string | undefined;
  anthropicFastModeSent: boolean;
  dispatch: WireDispatch;
  responseHeaders: {value?: Headers};
  onAnthropicFastModeSent?: () => void;
}): typeof fetch {
  const {provider: p, modelId, key, anthropicFastModeSent, dispatch, responseHeaders, onAnthropicFastModeSent} = params;
  return createWireFetch(p, key, dispatch, responseHeaders, 'vertex', (_url, init, headers) => {
    headers.delete('x-api-key');
    headers.delete('anthropic-version');
    let bodyObj: Record<string, unknown> = {};
    if (typeof init?.body === 'string' && init.body) {
      try {
        const parsed: unknown = JSON.parse(init.body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          bodyObj = {...(parsed as Record<string, unknown>)};
        }
      } catch {
        throw new FutrynError('PROTOCOL');
      }
    }
    if (anthropicFastModeSent && bodyObj.speed === 'fast') {
      onAnthropicFastModeSent?.();
    }
    const betaHeader = headers.get('anthropic-beta');
    if (betaHeader) {
      const headerBetas = betaHeader
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      const existingBetas = Array.isArray(bodyObj.anthropic_beta)
        ? bodyObj.anthropic_beta.filter(
            (value): value is string => typeof value === 'string' && value.trim().length > 0,
          )
        : [];
      const mergedBetas = [...new Set([...existingBetas, ...headerBetas])];
      if (mergedBetas.length > 0) bodyObj.anthropic_beta = mergedBetas;
    }
    headers.delete('anthropic-beta');
    const targetModel = typeof bodyObj.model === 'string' && bodyObj.model ? bodyObj.model : modelId;
    const isStream = bodyObj.stream === true;
    delete bodyObj.model;
    bodyObj.anthropic_version = 'vertex-2023-10-16';
    const endpoint = `${p.baseURL.replace(/\/$/, '')}/models/${encodeURIComponent(targetModel)}:${isStream ? 'streamRawPredict' : 'rawPredict'}`;
    return {url: endpoint, body: JSON.stringify(bodyObj)};
  });
}
