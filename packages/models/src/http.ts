import {
  FutrynError,
  ProviderBillingError,
  type Account,
  type CredentialVault,
  type NetworkPolicy,
  type Provider,
} from '@cosmew/contracts';
import {resolveAwsCredentials} from './aws-auth';
import {signAwsSigV4} from './aws-sigv4';
import {GoogleAdcTokenProvider} from './google-auth';

function unwrapCosmewError(error: unknown): FutrynError | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth <= 10 && current && typeof current === 'object'; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    if (current instanceof FutrynError) return current;
    current = (current as {cause?: unknown}).cause;
  }
  return undefined;
}

type InputRejectionFlag =
  'encryptedHistory' | 'cacheControlRejected' | 'promptCacheRetentionRejected' | 'fastModeRejected';

function normalizedErrorFields(error: unknown): {message: string; markers: string[]} {
  if (!error || typeof error !== 'object') return {message: '', markers: []};
  const value = error as Record<string, unknown>;
  const messages: string[] = [];
  const markers: string[] = [];
  const collect = (source: unknown) => {
    const fields = errorFields(source);
    if (fields.message && !messages.includes(fields.message)) messages.push(fields.message);
    for (const marker of fields.markers) if (marker && !markers.includes(marker)) markers.push(marker);
  };
  collect(value);
  if (value.data && typeof value.data === 'object') collect(value.data);
  if (typeof value.responseBody === 'string' && value.responseBody.length <= 8192) {
    try {
      collect(JSON.parse(value.responseBody));
    } catch {
      messages.push(value.responseBody);
    }
  }
  return {message: messages.join(' '), markers};
}

export function normalizeError(
  error: unknown,
  signal?: AbortSignal,
  sanitizeErrorText?: (text: string) => string,
): FutrynError {
  if (signal?.aborted) return new FutrynError(signal.reason?.name === 'TimeoutError' ? 'TIMEOUT' : 'CANCELLED');
  const wrapped = unwrapCosmewError(error);
  if (wrapped) {
    if (isEncryptedHistoryError(wrapped) || isEncryptedHistoryError(error))
      (wrapped as unknown as {encryptedHistory?: boolean}).encryptedHistory = true;
    if (isCacheControlRejectionError(wrapped) || isCacheControlRejectionError(error))
      (wrapped as unknown as {cacheControlRejected?: boolean}).cacheControlRejected = true;
    if (isPromptCacheRetentionRejectionError(wrapped) || isPromptCacheRetentionRejectionError(error))
      (wrapped as unknown as {promptCacheRetentionRejected?: boolean}).promptCacheRetentionRejected = true;
    if (isFastModeRejectionError(wrapped) || isFastModeRejectionError(error))
      (wrapped as unknown as {fastModeRejected?: boolean}).fastModeRejected = true;
    return wrapped;
  }
  const inputFlags: ReadonlyArray<readonly [InputRejectionFlag, boolean, RegExp, string]> = [
    [
      'encryptedHistory',
      isEncryptedHistoryError(error),
      encryptedHistoryMarker,
      'This conversation contains encrypted history for the original account.',
    ],
    [
      'cacheControlRejected',
      isCacheControlRejectionError(error),
      cacheControlRejectionMarker,
      'Provider rejected cache_control prompt caching fields.',
    ],
    [
      'promptCacheRetentionRejected',
      isPromptCacheRetentionRejectionError(error),
      PROMPT_CACHE_RETENTION_REJECTION_MARKER,
      'Provider rejected prompt_cache_retention field.',
    ],
    [
      'fastModeRejected',
      isFastModeRejectionError(error),
      FAST_MODE_REJECTION_MARKER,
      'Provider rejected Fast Mode speed field.',
    ],
  ];
  const matchedInputFlags = inputFlags.filter(([, matched]) => matched);
  if (matchedInputFlags.length > 0) {
    const err = new FutrynError('INVALID_INPUT');
    for (const [flag] of matchedInputFlags) {
      (err as unknown as Partial<Record<InputRejectionFlag, boolean>>)[flag] = true;
    }
    let safeMessage: string | undefined;
    if (error instanceof Error && error.message) {
      safeMessage = sanitizeErrorText ? billingHint(error.message, sanitizeErrorText) : error.message;
    }
    if (safeMessage && matchedInputFlags.every(([, , marker]) => marker.test(safeMessage))) {
      err.message = safeMessage;
    } else {
      const notes = matchedInputFlags.map(([, , , fallback]) => fallback).join(' ');
      err.message = safeMessage ? `${notes} Provider says: ${safeMessage}` : notes;
    }
    return err;
  }
  const status = (() => {
    if (!error || typeof error !== 'object') return undefined;
    const value = error as Record<string, unknown>;
    const response = value.response;
    const responseStatus =
      response && typeof response === 'object' ? (response as Record<string, unknown>).status : undefined;
    for (const candidate of [value.statusCode, value.status, responseStatus]) {
      const n = typeof candidate === 'number' ? candidate : typeof candidate === 'string' ? Number(candidate) : NaN;
      if (Number.isInteger(n) && n >= 100 && n <= 599) return n;
    }
    return undefined;
  })();
  const fields = normalizedErrorFields(error);
  const contextStatus = status === undefined || status === 400 || status === 413 || status === 422;
  if (
    fields.markers.some(marker => contextErrorCodes.has(marker)) ||
    (contextStatus && isContextLimitError(fields.markers, fields.message))
  ) {
    return new FutrynError('CONTEXT_LIMIT');
  }
  if ([...fields.markers, fields.message].some(text => billingMarker.test(text.replaceAll('_', ' ')))) {
    return new ProviderBillingError(sanitizeErrorText && billingHint(fields.message, sanitizeErrorText));
  }
  if (status && status >= 400) return statusError(status, null);
  if (error && typeof error === 'object') {
    const value = error as Record<string, unknown>;
    const cause = value.cause;
    const message = typeof value.message === 'string' ? value.message : '';
    const causeMessage = cause instanceof Error ? cause.message : '';
    if (
      value.isRetryable === true ||
      cause instanceof TypeError ||
      /\b(?:socket|network|econnreset|epipe|etimedout|premature close|terminated|fetch failed)\b/i.test(
        `${message} ${causeMessage}`,
      )
    ) {
      return new FutrynError('TRANSPORT', true);
    }
  }
  return new FutrynError('PROTOCOL');
}
export function retryAfter(value: string | null, now = Date.now()): number | null {
  if (value === null) return null;
  const n = Number(value);
  const ms = Number.isFinite(n) ? n * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, Math.min(30000, ms)) : null;
}
export function statusError(status: number, retry: string | null): FutrynError {
  if (status === 401) return new FutrynError('AUTH');
  if (status === 402) return new ProviderBillingError();
  if (status === 403) return new FutrynError('FORBIDDEN');
  if (status === 404) return new FutrynError('NOT_FOUND');
  if (status === 429) return new FutrynError('RATE_LIMIT', true, retryAfter(retry));
  if (status >= 500) return new FutrynError('TRANSPORT', true, retryAfter(retry));
  return new FutrynError('INVALID_INPUT');
}

const billingMarker =
  /\b(?:insufficient[ -](?:quota|credits|balance)|credit[ -]balance|out of credits|spending[ -]limit|usage[ -]limit(?:[ -](?:exceeded|reached))?|billing|payment[ -]required|subscription (?:is )?required|needs? a [\w -]*subscription)\b/i;
const contextErrorCodes = new Set(['context_length_exceeded', 'context_window_exceeded']);
const contextLimitRateLimitExclusion =
  /\b(?:rate[- ]?limit(?:ed|s)?|tokens?[- ]?per[- ]?(?:min(?:ute)?|sec(?:ond)?)|\btpm\b|\brpm\b|quota|throttl(?:e|ed|ing))\b/i;
const contextLimitMessagePattern = new RegExp(
  [
    '\\bmaximum context length\\b',
    '\\bcontext[- ]length[- ]exceeded\\b',
    '\\bcontext[- ]window[- ]exceeded\\b',
    '\\bprompt is too long\\b',
    '\\binput length and max_tokens exceed context limit\\b',
    '\\bexceeds? the maximum number of tokens\\b',
    '\\btoken count exceeds\\b',
    '\\binput token count\\b[^.\\n]{0,80}\\b(?:exceed(?:s|ed|ing)?|limit|max(?:imum)?|greater than|more than|over|too (?:large|long|many))\\b',
    "\\bexceeds? the model(?:'s|s)? context\\b",
    '\\binput is too long(?: for requested model)?\\b',
    '(?:\\b(?:exceed(?:s|ed|ing)?|over|beyond|larger than|greater than|surpass(?:es|ed)?)\\b[^.\\n]{0,60}\\bcontext[- ]window\\b|\\bcontext[- ]window\\b[^.\\n]{0,60}\\b(?:exceed(?:s|ed)?|limit|full|too (?:large|long|big)|overflow)\\b)',
    '\\btoo many (?:input |prompt )?tokens\\b(?!\\s*(?:per|in|requested|for\\s+max_tokens|output))',
  ].join('|'),
  'i',
);

export function isContextLimitError(markers: readonly string[], message: string, rawBody = ''): boolean {
  if (markers.some(marker => contextErrorCodes.has(marker))) return true;
  const normalizedMarkers = markers.map(marker => marker.replaceAll('_', ' '));
  const candidates = [message, ...normalizedMarkers];
  if (rawBody && rawBody.length <= 8192) candidates.push(rawBody);
  const combined = candidates.filter(Boolean).join(' ');
  if (!combined || contextLimitRateLimitExclusion.test(combined)) return false;
  return candidates.some(text => Boolean(text) && contextLimitMessagePattern.test(text));
}

export const encryptedHistoryMarker = /\b(?:encrypted history|reasoning\.encrypted_content|original account)\b/i;

function matchesErrorMarker(error: unknown, flag: InputRejectionFlag, marker: RegExp): boolean {
  if (!error) return false;
  if (typeof error === 'object' && (error as Record<string, unknown>)[flag]) return true;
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
  return marker.test(message) || marker.test(body) || (dataText.length <= 8192 && marker.test(dataText));
}

export function isEncryptedHistoryError(error: unknown): boolean {
  return matchesErrorMarker(error, 'encryptedHistory', encryptedHistoryMarker);
}

export const cacheControlRejectionMarker = /\b(?:cache_control|cache[ _-]?point|prompt[_ -]caching)\b/i;

export function isCacheControlRejectionError(error: unknown): boolean {
  return matchesErrorMarker(error, 'cacheControlRejected', cacheControlRejectionMarker);
}

export const PROMPT_CACHE_RETENTION_REJECTION_MARKER = /\b(?:prompt_cache_retention|promptCacheRetention)\b/i;
export const promptCacheRetentionRejectionMarker = PROMPT_CACHE_RETENTION_REJECTION_MARKER;

export function isPromptCacheRetentionRejectionError(error: unknown): boolean {
  return matchesErrorMarker(error, 'promptCacheRetentionRejected', PROMPT_CACHE_RETENTION_REJECTION_MARKER);
}

export const FAST_MODE_REJECTION_MARKER =
  /(?:\bfast-mode-2026-\d{2}-\d{2}\b|\bfast[_ -]mode\b|\bspeed\b[^.\n]{0,60}(?:unknown|unsupported|not supported|invalid|unrecognized|extra inputs|not permitted|not available|unavailable)|(?:unknown|unsupported|invalid|unrecognized|extra|unexpected)[^.\n]{0,60}\bspeed\b)/i;
export const fastModeRejectionMarker = FAST_MODE_REJECTION_MARKER;

export function isFastModeRejectionError(error: unknown): boolean {
  return matchesErrorMarker(error, 'fastModeRejected', FAST_MODE_REJECTION_MARKER);
}

function errorFields(value: unknown) {
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const unwrapped = Array.isArray(value) && value.length > 0 ? value[0] : value;
  const envelope = unwrapped && typeof unwrapped === 'object' ? (unwrapped as Record<string, unknown>) : {};
  const error = envelope.error && typeof envelope.error === 'object' ? (envelope.error as Record<string, unknown>) : {};
  return {
    message: text(error.message) || text(envelope.message) || text(envelope.error),
    markers: [text(error.code), text(error.type), text(envelope.code), text(envelope.type), text(envelope.error)],
  };
}

/** Inspect small error bodies only. Cancel oversized bodies without buffering the rest. */
async function readErrorFields(response: Response, onActivity?: () => void) {
  const reader = response.body?.getReader();
  if (!reader) return {...errorFields(null), rawBody: ''};
  let size = 0;
  let body = '';
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const chunk = await reader.read();
      onActivity?.();
      if (chunk.done) {
        const rawBody = body + decoder.decode();
        try {
          return {...errorFields(JSON.parse(rawBody)), rawBody};
        } catch {
          return {message: rawBody, markers: [] as string[], rawBody};
        }
      }
      size += chunk.value.byteLength;
      if (size > 8192) return {...errorFields(null), rawBody: ''};
      body += decoder.decode(chunk.value, {stream: true});
    }
  } catch {
    return {...errorFields(null), rawBody: ''};
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function billingHint(message: string, sanitize: (text: string) => string): string | undefined {
  // Omit embedded diagnostic dumps. Only publish the single human-readable error line.
  if (/[{}]|\b(?:headers?|authorization|api[ -]key|cookie|request body|payload)\s*:/i.test(message)) return;
  const safe = sanitize(message.split(/[\r\n]/, 1)[0] ?? '')
    .replace(/https?:\/\/[^\s<>"'`]+/gi, url => url.replace(/[?#].*$/, '').replace(/^(https?:\/\/)[^/]*@/i, '$1'))
    .replace(/\s+/g, ' ')
    .trim();
  return safe.length > 200 ? `${safe.slice(0, 199).trimEnd()}…` : safe || undefined;
}
export async function wait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      reject(normalizeError(null, signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, {once: true});
  });
}
export function retryDelay(attempt: number, retryMs: number | null, random = Math.random): number {
  return Math.min(30000, Math.max(retryMs ?? 0, Math.floor(250 * 2 ** attempt * (0.5 + random()))));
}

/** Supplies the bearer token of a `command` or `oauth` provider; may optionally expose `invalidate` for HTTP 401 refresh. */
export type TokenSource = ((
  provider: Provider,
  account: Account,
  signal?: AbortSignal,
) => Promise<string | undefined>) & {
  invalidate?: (provider: Provider, account: Account) => void;
};

/**
 * Host-config request decoration (ADR 0046): query parameters, static headers and headers whose value
 * comes from an environment variable. Credential headers already set by the adapter are never replaced
 * by static headers; env headers are applied only when the variable is set and non-empty (Codex).
 */
export function decorate(
  provider: Provider,
  target: URL,
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): void {
  for (const [name, value] of Object.entries(provider.queryParams ?? {}))
    if (!target.searchParams.has(name)) target.searchParams.set(name, value);
  for (const [name, value] of Object.entries(provider.httpHeaders ?? {}))
    if (!headers.has(name)) headers.set(name, value);
  for (const [name, variable] of Object.entries(provider.envHttpHeaders ?? {})) {
    const value = env[variable];
    if (value) headers.set(name, value);
  }
}

/** Inspect the first complete SSE data without consuming frames from the SDK's stream. */
function inspectProbeStream() {
  const decoder = new TextDecoder();
  let pending = '';
  let bytes = 0;
  return (chunk: Uint8Array): 'pending' | 'accept' | 'pass' | 'failed' => {
    bytes += chunk.byteLength;
    if (bytes > 64 * 1024) return 'pass';
    pending += decoder.decode(chunk, {stream: true});
    // Hold a trailing CR across chunk boundaries so `\r\n\r` followed by `\n` in the next chunk
    // is never split prematurely as an event terminator.
    const trailingCr = pending.endsWith('\r');
    let inspectable = trailingCr ? pending.slice(0, -1) : pending;
    const boundary = /(?:\r\n|\r(?!\n)|\n){2}/;
    let accepted = false;
    for (let end = boundary.exec(inspectable); end; end = boundary.exec(inspectable)) {
      const lines = inspectable.slice(0, end.index).split(/\r\n|\r|\n/);
      inspectable = inspectable.slice(end.index + end[0].length);
      const data = lines
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) continue;
      if (data === '[DONE]') {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return accepted ? 'accept' : 'pass';
      }
      const event = lines
        .find(line => line.startsWith('event:'))
        ?.slice(6)
        .trim();
      let frame: {type?: unknown; error?: unknown; response?: {error?: unknown}} | null;
      try {
        frame = JSON.parse(data);
      } catch {
        // Leave malformed frames and stream terminators to the SDK.
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      // The SDK classifies an error payload. A failure without details is a
      // protocol error even if the endpoint keeps its stream open.
      if (frame.type === 'response.failed' && frame.response?.error == null) {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'failed';
      }
      if (
        event === 'error' ||
        event === 'response.failed' ||
        frame.type === 'error' ||
        frame.type === 'response.failed' ||
        frame.error != null
      ) {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      accepted = true;
    }
    pending = trailingCr ? inspectable + '\r' : inspectable;
    // Inspect all frames in this read before accepting, including any failure
    // that arrived with the initial success frame.
    return accepted ? 'accept' : 'pending';
  };
}

export interface CloudTransportOptions {
  /** Optional host diagnostic. Called at HTTP dispatch, returning a hook for the first body chunk. */
  observeRequest?: () => () => void;
  /** First-party verification only. Stop after the first successful SSE data frame. */
  acceptProbeStream?: () => void;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  onSecret?: (secret: string) => void;
  googleAdc?: GoogleAdcTokenProvider;
  googleTokenEndpointOverride?: string;
  now?: () => Date;
  /** Optional callback to invalidate short-lived cached credentials (e.g. token command or OAuth) on HTTP 401. */
  invalidateCredential?: (provider: Provider, account: Account) => void;
}

const MAX_SHARED_GOOGLE_ADC_PROVIDERS = 64;
const sharedGoogleAdcProviders = new Map<string, GoogleAdcTokenProvider>();

function resolveDefaultGoogleAdc(
  provider: Provider,
  account: Account,
  fetchImpl: typeof fetch,
  cloudOptions?: CloudTransportOptions,
): GoogleAdcTokenProvider {
  if (cloudOptions?.googleAdc) return cloudOptions.googleAdc;
  // Isolate tests or callers that inject custom fetch/clock overrides from the shared cache.
  if (fetchImpl !== fetch || cloudOptions?.now) return new GoogleAdcTokenProvider();
  const key = JSON.stringify([
    provider.id,
    account.id,
    provider.vertex?.credentialFile ?? '',
    cloudOptions?.homeDir ?? '',
    cloudOptions?.googleTokenEndpointOverride ?? '',
  ]);
  const existing = sharedGoogleAdcProviders.get(key);
  if (existing) {
    sharedGoogleAdcProviders.delete(key);
    sharedGoogleAdcProviders.set(key, existing);
    return existing;
  }
  const created = new GoogleAdcTokenProvider();
  sharedGoogleAdcProviders.set(key, created);
  if (sharedGoogleAdcProviders.size > MAX_SHARED_GOOGLE_ADC_PROVIDERS) {
    const oldest = sharedGoogleAdcProviders.keys().next().value;
    if (oldest !== undefined) sharedGoogleAdcProviders.delete(oldest);
  }
  return created;
}

function inferAwsRegion(provider: Provider, baseHost: string, env: Record<string, string | undefined>): string {
  if (provider.aws?.region) return provider.aws.region;
  const hostMatch = /^bedrock(?:-runtime)?\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com(?:\.cn)?$/i.exec(baseHost);
  if (hostMatch?.[1]) return hostMatch[1].toLowerCase();
  const envRegion = (env.AWS_REGION ?? env.AWS_DEFAULT_REGION)?.trim();
  if (envRegion && /^[a-z]{2}(?:-[a-z]+)+-\d$/.test(envRegion)) return envRegion;
  return 'us-east-1';
}

/** Controlled AWS Bedrock control-plane catalog host matching the configured Bedrock runtime endpoint. */
export function bedrockControlPlaneOrigin(provider: Provider): string | undefined {
  if (provider.protocol !== 'bedrock') return undefined;
  const base = new URL(provider.baseURL);
  if (base.protocol === 'https:' && base.hostname.startsWith('bedrock-runtime.')) {
    return `https://bedrock.${base.hostname.slice('bedrock-runtime.'.length)}`;
  }
  return undefined;
}

function isAllowedBedrockCatalogTarget(provider: Provider, target: URL): boolean {
  if (provider.protocol !== 'bedrock' || provider.catalog !== 'bedrock') return false;
  const controlOrigin = bedrockControlPlaneOrigin(provider);
  if (!controlOrigin || target.origin !== controlOrigin) return false;
  return target.pathname === '/foundation-models' || target.pathname === '/inference-profiles';
}

function toSignableBody(payload: BodyInit | null | undefined): Uint8Array | string | null {
  if (payload == null) return null;
  if (typeof payload === 'string') return payload;
  if (payload instanceof Uint8Array) return payload;
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  if (ArrayBuffer.isView(payload)) return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  throw new FutrynError('PROTOCOL');
}

export class ProviderTransport {
  private readonly defaultGoogleAdc: GoogleAdcTokenProvider;
  constructor(
    readonly provider: Provider,
    readonly account: Account,
    private readonly vault: CredentialVault,
    private readonly policy: NetworkPolicy,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly tokenSource?: TokenSource,
    readonly sanitizeErrorText?: (text: string) => string,
    private readonly cloudOptions?: CloudTransportOptions,
  ) {
    this.defaultGoogleAdc = resolveDefaultGoogleAdc(provider, account, fetchImpl, cloudOptions);
  }
  /** True when this transport uses a short-lived credential source that supports invalidation and re-fetch on HTTP 401. */
  canInvalidateCredential(): boolean {
    if (this.provider.auth === 'google-adc') return true;
    if (this.provider.auth === 'command' || this.provider.auth === 'oauth') {
      return Boolean(this.cloudOptions?.invalidateCredential || this.tokenSource?.invalidate);
    }
    return false;
  }
  /** Invalidate cached short-lived credentials so the next `credential()` fetches a fresh token. */
  invalidateCredential(): void {
    if (this.provider.auth === 'google-adc') {
      this.defaultGoogleAdc.invalidate();
      this.cloudOptions?.invalidateCredential?.(this.provider, this.account);
      return;
    }
    if (this.provider.auth === 'command' || this.provider.auth === 'oauth') {
      if (this.cloudOptions?.invalidateCredential) {
        this.cloudOptions.invalidateCredential(this.provider, this.account);
      } else {
        this.tokenSource?.invalidate?.(this.provider, this.account);
      }
    }
  }
  async credential(signal?: AbortSignal): Promise<string | undefined> {
    this.policy.authorize(this.provider, this.account);
    if (this.provider.auth === 'command' || this.provider.auth === 'oauth') {
      const token = await this.tokenSource?.(this.provider, this.account, signal);
      if (!token) throw new FutrynError('AUTH');
      this.cloudOptions?.onSecret?.(token);
      return token;
    }
    if (this.provider.auth === 'google-adc') {
      return this.defaultGoogleAdc.getAccessToken({
        credentialFile: this.provider.vertex?.credentialFile,
        env: this.cloudOptions?.env,
        homeDir: this.cloudOptions?.homeDir,
        fetchImpl: this.fetchImpl,
        tokenEndpointOverride: this.cloudOptions?.googleTokenEndpointOverride,
        now: this.cloudOptions?.now ? () => this.cloudOptions!.now!().getTime() : undefined,
        onSecret: this.cloudOptions?.onSecret,
        signal,
      });
    }
    if (this.provider.auth === 'aws-sigv4') {
      // Validate AWS credentials eagerly so missing credentials surface as AUTH before invoking the SDK.
      resolveAwsCredentials({
        profile: this.provider.aws?.profile,
        env: this.cloudOptions?.env,
        homeDir: this.cloudOptions?.homeDir,
        onSecret: this.cloudOptions?.onSecret,
      });
      return undefined;
    }
    const key = await this.vault.get(this.account.credential);
    if (this.provider.auth === 'api-key' && !key) throw new FutrynError('AUTH');
    if (key) this.cloudOptions?.onSecret?.(key);
    return key;
  }
  /** `onActivity` runs when headers arrive and on every body chunk (idle-timeout bookkeeping). */
  async request(
    url: string | URL | Request,
    init: RequestInit = {},
    limit = 4 * 1024 * 1024,
    onActivity?: () => void,
  ): Promise<Response> {
    this.policy.authorize(this.provider, this.account);
    const target = new URL(url instanceof Request ? url.url : url.toString());
    const base = new URL(this.provider.baseURL);
    const allowedBedrockControl = isAllowedBedrockCatalogTarget(this.provider, target);
    const allowedPath =
      allowedBedrockControl ||
      target.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/') ||
      (this.provider.catalog === 'ollama' && target.pathname === '/api/tags');
    if (
      (!allowedBedrockControl && target.origin !== base.origin) ||
      !allowedPath ||
      target.username ||
      target.password ||
      target.hash ||
      target.searchParams.has('key')
    )
      throw new FutrynError('POLICY');
    const headers = new Headers(init.headers);
    const env = this.cloudOptions?.env ?? process.env;
    decorate(this.provider, target, headers, env);
    if (
      this.provider.protocol === 'azure' &&
      this.provider.azure?.apiVersion &&
      !target.searchParams.has('api-version')
    ) {
      target.searchParams.set('api-version', this.provider.azure.apiVersion);
    }
    if (this.provider.protocol === 'azure' && this.provider.auth === 'api-key') {
      const bearer = headers.get('authorization');
      if (bearer && /^Bearer\s+/i.test(bearer) && !headers.has('api-key')) {
        headers.set('api-key', bearer.replace(/^Bearer\s+/i, ''));
        headers.delete('authorization');
      }
    }
    let payload: BodyInit | null | undefined = init.body;
    // Large request bodies are zstd-compressed where the provider requires it (ADR 0047).
    if (
      this.provider.requestEncoding === 'zstd' &&
      typeof payload === 'string' &&
      Buffer.byteLength(payload) > 256 * 1024
    ) {
      payload = new Uint8Array(await Bun.zstdCompress(new TextEncoder().encode(payload))) as unknown as BodyInit;
      headers.set('content-encoding', 'zstd');
    }
    if (this.provider.protocol === 'bedrock' && this.provider.auth === 'aws-sigv4') {
      const credentials = resolveAwsCredentials({
        profile: this.provider.aws?.profile,
        env,
        homeDir: this.cloudOptions?.homeDir,
        onSecret: this.cloudOptions?.onSecret,
      });
      const region = inferAwsRegion(this.provider, base.hostname, env);
      signAwsSigV4({
        method: init.method ?? 'GET',
        url: target,
        headers,
        body: toSignableBody(payload),
        service: 'bedrock',
        region,
        credentials,
        now: this.cloudOptions?.now?.(),
      });
    }
    let response: Response;
    const firstBodyChunk = this.cloudOptions?.observeRequest?.();
    try {
      response = await this.fetchImpl(target, {...init, body: payload, headers, redirect: 'error'});
    } catch {
      throw init.signal?.aborted ? normalizeError(null, init.signal) : new FutrynError('TRANSPORT', true);
    }
    onActivity?.();
    if (!response.ok) {
      const contextStatus = response.status === 400 || response.status === 413 || response.status === 422;
      let providerDetail: string | undefined;
      if (contextStatus || [402, 403, 429].includes(response.status)) {
        const {message, markers, rawBody} = await readErrorFields(response, onActivity);
        if (init.signal?.aborted) throw normalizeError(null, init.signal);
        if (contextStatus) {
          if (isContextLimitError(markers, message, rawBody)) throw new FutrynError('CONTEXT_LIMIT');
          const matchesError = (pattern: RegExp) =>
            pattern.test(message) || markers.some(m => pattern.test(m)) || pattern.test(rawBody);
          const safeHint = this.sanitizeErrorText ? billingHint(message, this.sanitizeErrorText) : undefined;
          const inputRejections: ReadonlyArray<readonly [RegExp, InputRejectionFlag, string]> = [
            [
              encryptedHistoryMarker,
              'encryptedHistory',
              'This conversation contains encrypted history for the original account.',
            ],
            [
              cacheControlRejectionMarker,
              'cacheControlRejected',
              'Provider rejected cache_control prompt caching fields.',
            ],
            [
              promptCacheRetentionRejectionMarker,
              'promptCacheRetentionRejected',
              'Provider rejected prompt_cache_retention field.',
            ],
            [fastModeRejectionMarker, 'fastModeRejected', 'Provider rejected Fast Mode speed field.'],
          ];
          const matchedRejections = inputRejections.filter(([pattern]) => matchesError(pattern));
          if (matchedRejections.length > 0) {
            const err = new FutrynError('INVALID_INPUT');
            const notes: string[] = [];
            for (const [, flag, fallback] of matchedRejections) {
              (err as unknown as Partial<Record<InputRejectionFlag, boolean>>)[flag] = true;
              notes.push(fallback);
            }
            const joinedNotes = notes.join(' ');
            err.message =
              safeHint && matchedRejections.every(([pattern]) => pattern.test(safeHint))
                ? safeHint
                : safeHint
                  ? `${joinedNotes} Provider says: ${safeHint}`
                  : joinedNotes;
            throw err;
          }
          providerDetail = safeHint;
        } else if (
          response.status === 402 ||
          [...markers, message].some(text => billingMarker.test(text.replaceAll('_', ' ')))
        ) {
          this.policy.authorize(this.provider, this.account);
          throw new ProviderBillingError(this.sanitizeErrorText && billingHint(message, this.sanitizeErrorText));
        }
      } else {
        await response.body?.cancel();
      }
      const retryMsHeader = response.headers.get('retry-after-ms');
      const retryMs = retryMsHeader && /^\d+(?:\.\d+)?$/.test(retryMsHeader) ? Number(retryMsHeader) : NaN;
      const retry = Number.isFinite(retryMs)
        ? String(Math.min(30000, retryMs) / 1000)
        : response.headers.get('retry-after');
      const err = statusError(response.status, retry);
      if (err.code === 'INVALID_INPUT' && providerDetail) {
        err.message = `${err.message} Provider says: ${providerDetail}`;
      }
      throw err;
    }
    if (!response.body) throw new FutrynError('PROTOCOL');
    const reader = response.body.getReader();
    const acceptProbe = this.cloudOptions?.acceptProbeStream;
    let inspectProbe =
      acceptProbe &&
      response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === 'text/event-stream'
        ? inspectProbeStream()
        : undefined;
    let size = 0;
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    const fail = async (error: unknown) => {
      await reader.cancel().catch(() => {});
      if (cancelled) return;
      controller.error(
        error instanceof FutrynError
          ? error
          : init.signal?.aborted
            ? normalizeError(null, init.signal)
            : new FutrynError('TRANSPORT', true),
      );
    };
    // Reuse both handlers for every read. Preserve the original byte view,
    // letting the provider's one streaming decoder own UTF-8 and SSE framing.
    const forward = (chunk: Awaited<ReturnType<typeof reader.read>>) => {
      if (cancelled) return;
      try {
        this.policy.authorize(this.provider, this.account);
        onActivity?.();
        if (chunk.done) {
          controller.close();
          return;
        }
        if (size === 0 && chunk.value.byteLength > 0) firstBodyChunk?.();
        size += chunk.value.byteLength;
        if (size > limit) return fail(new FutrynError('PROTOCOL'));
        if (inspectProbe) {
          const result = inspectProbe(chunk.value);
          if (result !== 'pending') inspectProbe = undefined;
          if (result === 'failed') return fail(new FutrynError('PROTOCOL'));
          if (result === 'accept' && !init.signal?.aborted) {
            acceptProbe?.();
            return fail(new FutrynError('CANCELLED'));
          }
        }
        controller.enqueue(chunk.value);
      } catch (error) {
        return fail(error);
      }
    };
    const body = new ReadableStream<Uint8Array>(
      {
        start(value) {
          controller = value;
        },
        pull() {
          return reader.read().then(forward, fail);
        },
        cancel(reason) {
          cancelled = true;
          return reader.cancel(reason);
        },
      },
      {highWaterMark: 0},
    );
    return new Response(body, {status: response.status, headers: response.headers});
  }
  async json(path: string, signal?: AbortSignal): Promise<unknown> {
    const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(this.provider.timeoutMs)]);
    const buildHeaders = (key: string | undefined): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (key) {
        if (this.provider.protocol === 'anthropic') {
          headers['x-api-key'] = key;
          headers['anthropic-version'] = '2023-06-01';
        } else if (
          this.provider.protocol === 'gemini' ||
          ((this.provider.protocol === 'vertex' || this.provider.protocol === 'vertex-anthropic') &&
            this.provider.auth === 'api-key')
        ) {
          headers['x-goog-api-key'] = key;
        } else if (this.provider.protocol === 'azure' && this.provider.auth === 'api-key') {
          headers['api-key'] = key;
        } else {
          headers.authorization = `Bearer ${key}`;
        }
      }
      return headers;
    };
    const url = /^https?:\/\//.test(path)
      ? path
      : path.startsWith('/api/')
        ? new URL(path, this.provider.baseURL).href
        : this.provider.baseURL.replace(/\/$/, '') + '/' + path;
    let authRefreshed = false;
    let retryAttempt = 0;
    for (;;) {
      const key = await this.credential(combined);
      const headers = buildHeaders(key);
      try {
        return await (await this.request(url, {headers, signal: combined})).json();
      } catch (error) {
        const safe = normalizeError(error, combined);
        if (safe.code === 'AUTH' && !authRefreshed && this.canInvalidateCredential() && !combined.aborted) {
          authRefreshed = true;
          this.invalidateCredential();
          continue;
        }
        if (!safe.retryable || retryAttempt >= 2 || combined.aborted) throw safe;
        await wait(retryDelay(retryAttempt, safe.retryAfterMs), combined);
        retryAttempt++;
      }
    }
  }
}
