import {FutrynError, ProviderBillingError} from '@cosmew/contracts';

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

export type InputRejectionFlag =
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

export const billingMarker =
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
export async function readErrorFields(response: Response, onActivity?: () => void) {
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

export function billingHint(message: string, sanitize: (text: string) => string): string | undefined {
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
