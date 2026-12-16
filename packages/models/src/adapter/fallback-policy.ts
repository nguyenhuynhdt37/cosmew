import {
  FutrynError,
  GENERATION_LIMITS,
  codexBackoffMs,
  readOptimizationFlags,
  type ModelRequest,
  type Provider,
} from '@cosmew/contracts';
import {
  isCacheControlRejectionError,
  isEncryptedHistoryError,
  isFastModeRejectionError,
  isPromptCacheRetentionRejectionError,
  wait,
} from '../transport/errors';
import type {ProviderTransport} from '../transport/main';
import {applyRefreshedAuthHeaders, isTextVerbosityRejectionError} from '../wire/auth-fetch';
import {isAnthropicWire, isResponsesWire, stripProviderReplay, type AnthropicCacheTtl} from '../wire/prompt-cache';

export interface AdapterCompatibilityState {
  /** Bật trên endpoint Anthropic/Bedrock từ chối dấu đánh dấu prompt-caching trước khi phát output. */
  promptCacheUnsupported: boolean;
  extendedAnthropicCacheUnsupported: boolean;
  /** Bật trên endpoint OpenAI/ChatGPT Responses từ chối `prompt_cache_retention` trước khi phát output. */
  promptCacheRetentionUnsupported: boolean;
  /** Bật trên endpoint OpenAI/ChatGPT Responses từ chối `text.verbosity` trước khi phát output. */
  textVerbosityUnsupported: boolean;
  /** Bật trên endpoint/model Anthropic từ chối Fast Mode `speed: 'fast'` trước khi phát output. */
  anthropicFastModeUnsupported: boolean;
}

export function createCompatibilityState(): AdapterCompatibilityState {
  return {
    promptCacheUnsupported: false,
    extendedAnthropicCacheUnsupported: false,
    promptCacheRetentionUnsupported: false,
    textVerbosityUnsupported: false,
    anthropicFastModeUnsupported: false,
  };
}

export type CompatibilityAttemptOptions = {
  disablePromptCacheRetention?: boolean;
  onPromptCacheRetentionSent?: () => void;
  disableTextVerbosity?: boolean;
  onTextVerbositySent?: () => void;
  disableAnthropicFastMode?: boolean;
  onAnthropicFastModeSent?: () => void;
};

export interface CompatibilityAttemptState {
  request: ModelRequest;
  disablePromptCacheRetention: boolean;
  onPromptCacheRetentionSent: () => void;
  disableTextVerbosity: boolean;
  onTextVerbositySent: () => void;
  disableAnthropicFastMode: boolean;
  onAnthropicFastModeSent: () => void;
  markObservedOutput: () => void;
}

export function anthropicCacheTtl(
  provider: Provider,
  state: Readonly<AdapterCompatibilityState>,
  enabled = readOptimizationFlags().providerCache,
): AnthropicCacheTtl {
  return enabled &&
    provider.protocol === 'anthropic' &&
    !state.extendedAnthropicCacheUnsupported &&
    process.env.COSMEW_ANTHROPIC_CACHE_TTL === '1h'
    ? '1h'
    : '5m';
}

function reduceAnthropicCache(provider: Provider, state: AdapterCompatibilityState, error: unknown): boolean {
  if (
    state.promptCacheUnsupported ||
    !(isAnthropicWire(provider.protocol) || provider.protocol === 'bedrock') ||
    !isCacheControlRejectionError(error)
  )
    return false;
  if (anthropicCacheTtl(provider, state) === '1h') state.extendedAnthropicCacheUnsupported = true;
  else state.promptCacheUnsupported = true;
  return true;
}

function withRefreshedAuth(provider: Provider, init: RequestInit, key: string | undefined): RequestInit {
  const headers = new Headers(init.headers);
  applyRefreshedAuthHeaders(headers, provider, key);
  return {...init, headers};
}

/**
 * Cơ chế thử lại yêu cầu kiểu Codex (`request_max_retries`, retry_5xx + retry_transport, không retry 429): yêu cầu
 * thất bại trước khi response bắt đầu streaming sẽ được gửi lại có backoff; stream lỗi sẽ do
 * vòng lặp agent tự lấy mẫu lại. Nguồn thông tin xác thực ngắn hạn (ADC, lệnh lấy token, OAuth) cũng được
 * thử làm mới một lần duy nhất khi gặp HTTP 401.
 */
export async function requestWithRetries(
  transport: ProviderTransport,
  url: string | URL | Request,
  init: RequestInit,
  activity: () => void,
  maxRetries = transport.provider.requestMaxRetries ?? GENERATION_LIMITS.requestMaxRetries,
): Promise<Response> {
  let authRefreshed = false;
  let transportAttempt = 0;
  let currentInit = init;
  for (;;) {
    try {
      return await transport.request(url, currentInit, Infinity, activity);
    } catch (error) {
      if (
        error instanceof FutrynError &&
        error.code === 'AUTH' &&
        !authRefreshed &&
        transport.canInvalidateCredential() &&
        !init.signal?.aborted
      ) {
        authRefreshed = true;
        transport.invalidateCredential();
        activity();
        const freshKey = await transport.credential(init.signal ?? undefined);
        currentInit = withRefreshedAuth(transport.provider, currentInit, freshKey);
        continue;
      }
      const retry =
        error instanceof FutrynError &&
        error.code === 'TRANSPORT' &&
        error.retryable &&
        transportAttempt < maxRetries &&
        !init.signal?.aborted;
      if (!retry) throw error;
      transportAttempt++;
      activity();
      await wait(error.retryAfterMs ?? codexBackoffMs(transportAttempt), init.signal ?? undefined);
      const freshKey = await transport.credential(init.signal ?? undefined);
      currentInit = withRefreshedAuth(transport.provider, currentInit, freshKey);
    }
  }
}

export async function* withCompatibilityFallback<T>(
  provider: Provider,
  state: AdapterCompatibilityState,
  request: ModelRequest,
  signal: AbortSignal | undefined,
  allowFallback: boolean,
  attempt: (attemptState: CompatibilityAttemptState) => AsyncIterable<T>,
): AsyncIterable<T> {
  let current = request;
  let strippedReplay = false;
  let retriedWithoutRetention = false;
  let retriedWithoutTextVerbosity = false;
  let retriedWithoutAnthropicFastMode = false;
  for (;;) {
    let observedOutput = false;
    let sentPromptCacheRetention = false;
    let sentTextVerbosity = false;
    let sentAnthropicFastMode = false;
    const markObservedOutput = () => {
      observedOutput = true;
      if (retriedWithoutRetention) state.promptCacheRetentionUnsupported = true;
      if (retriedWithoutTextVerbosity) state.textVerbosityUnsupported = true;
      if (retriedWithoutAnthropicFastMode) state.anthropicFastModeUnsupported = true;
    };
    try {
      yield* attempt({
        request: current,
        disablePromptCacheRetention: retriedWithoutRetention,
        onPromptCacheRetentionSent: () => {
          sentPromptCacheRetention = true;
        },
        disableTextVerbosity: retriedWithoutTextVerbosity,
        onTextVerbositySent: () => {
          sentTextVerbosity = true;
        },
        disableAnthropicFastMode: retriedWithoutAnthropicFastMode,
        onAnthropicFastModeSent: () => {
          sentAnthropicFastMode = true;
        },
        markObservedOutput,
      });
      if (retriedWithoutRetention) state.promptCacheRetentionUnsupported = true;
      if (retriedWithoutTextVerbosity) state.textVerbosityUnsupported = true;
      if (retriedWithoutAnthropicFastMode) state.anthropicFastModeUnsupported = true;
      return;
    } catch (e) {
      // Tool đang streaming có thể đã chạy trong core. Thử lại tại đây sau khi có
      // output quan sát được sẽ lặp việc mà thiếu giao thức hủy bỏ của vòng lặp.
      if (allowFallback && !observedOutput && !signal?.aborted) {
        if (!strippedReplay && current.messages.some(m => m.providerReplay) && isEncryptedHistoryError(e)) {
          strippedReplay = true;
          current = stripProviderReplay(current);
          continue;
        }
        if (reduceAnthropicCache(provider, state, e)) continue;
        const anthropicWire = isAnthropicWire(provider.protocol);
        if (
          anthropicWire &&
          !state.anthropicFastModeUnsupported &&
          !retriedWithoutAnthropicFastMode &&
          isFastModeRejectionError(e)
        ) {
          state.anthropicFastModeUnsupported = true;
          retriedWithoutAnthropicFastMode = true;
          continue;
        }
        if (
          anthropicWire &&
          !state.anthropicFastModeUnsupported &&
          !retriedWithoutAnthropicFastMode &&
          sentAnthropicFastMode &&
          e instanceof FutrynError &&
          e.code === 'INVALID_INPUT' &&
          !isEncryptedHistoryError(e) &&
          !isCacheControlRejectionError(e)
        ) {
          retriedWithoutAnthropicFastMode = true;
          continue;
        }
        const responsesWire = isResponsesWire(provider);
        const explicitRetentionRejection = isPromptCacheRetentionRejectionError(e);
        if (
          responsesWire &&
          !state.promptCacheRetentionUnsupported &&
          !retriedWithoutRetention &&
          explicitRetentionRejection
        ) {
          state.promptCacheRetentionUnsupported = true;
          retriedWithoutRetention = true;
          continue;
        }
        const explicitTextVerbosityRejection = isTextVerbosityRejectionError(e);
        if (
          responsesWire &&
          !state.textVerbosityUnsupported &&
          !retriedWithoutTextVerbosity &&
          explicitTextVerbosityRejection
        ) {
          state.textVerbosityUnsupported = true;
          retriedWithoutTextVerbosity = true;
          continue;
        }
        if (
          responsesWire &&
          !state.promptCacheRetentionUnsupported &&
          !retriedWithoutRetention &&
          sentPromptCacheRetention &&
          ((e instanceof FutrynError && e.code === 'INVALID_INPUT' && !isEncryptedHistoryError(e)) ||
            isCacheControlRejectionError(e))
        ) {
          retriedWithoutRetention = true;
          continue;
        }
        if (
          responsesWire &&
          !state.textVerbosityUnsupported &&
          !retriedWithoutTextVerbosity &&
          sentTextVerbosity &&
          e instanceof FutrynError &&
          e.code === 'INVALID_INPUT' &&
          !isEncryptedHistoryError(e)
        ) {
          retriedWithoutTextVerbosity = true;
          continue;
        }
      }
      throw e;
    }
  }
}
