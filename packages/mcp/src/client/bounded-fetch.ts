import type {FutrynError} from '@cosmew/contracts';
import {pinnedMcpOAuthFetch, validateMcpOAuthFetchTarget} from '../oauth/network';
import {coordinateMcpRefresh, extractOAuthRefreshToken} from '../oauth/refresh-coordinator';
import {createSseEventByteTracker, linkAbortSignals} from './handlers';
import type {McpClientOptions} from './types';

export interface BoundedMcpFetchOptions {
  endpoint: URL;
  headers?: Record<string, string>;
  timeoutMs: number;
  maxResponseBytes: number;
  fetchImpl: typeof fetch;
  hasCustomFetch: boolean;
  authProvider?: McpClientOptions['authProvider'];
  oauthLookup?: McpClientOptions['oauthLookup'];
  lifetimeSignal: AbortSignal;
  attemptSignal: AbortSignal;
  onOversize: () => FutrynError;
}

/**
 * Tạo lớp bọc `fetch` có giới hạn cho `StreamableHTTPClientTransport` nhằm áp đặt kiểm tra OAuth
 * khác nguồn, ghim DNS, điều phối làm mới single-flight, hạn thời gian request và giới hạn
 * kích thước phản hồi/event SSE.
 */
export function createBoundedMcpFetch(
  options: BoundedMcpFetchOptions,
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  const {
    endpoint,
    headers: configuredHeaders,
    timeoutMs,
    maxResponseBytes,
    fetchImpl,
    hasCustomFetch,
    authProvider,
    oauthLookup,
    lifetimeSignal,
    attemptSignal,
    onOversize,
  } = options;

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const linked = linkAbortSignals([lifetimeSignal, attemptSignal, ...(init?.signal ? [init.signal] : [])]);
    const signal = linked.controller.signal;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    const clearTimeoutTimer = () => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
    };
    const cleanupFetchControl = () => {
      clearTimeoutTimer();
      linked.unlink();
    };
    if (!signal.aborted) {
      timeoutTimer = setTimeout(() => {
        linked.controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
      }, timeoutMs);
      timeoutTimer.unref?.();
    }
    try {
      const target = new URL(input instanceof Request ? input.url : input);
      const sameOrigin = target.origin === endpoint.origin;
      if (!sameOrigin) await validateMcpOAuthFetchTarget(endpoint, target, oauthLookup, signal);
      // Header cấu hình không đưa vào SDK requestInit vì lớp bọc đó tái dùng chúng cho OAuth discovery.
      const headers = new Headers(sameOrigin ? configuredHeaders : undefined);
      new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((value, key) =>
        headers.set(key, value),
      );
      // SDK không bao giờ được tự theo redirect, rò rỉ thông tin xác thực khác nguồn hay dùng cookie nền.
      const requestInit: RequestInit = {
        ...init,
        headers,
        redirect: 'error',
        credentials: 'omit',
        signal,
      };
      const refreshToken = extractOAuthRefreshToken(requestInit);
      const dispatchFetch = (fetchSignal: AbortSignal) => {
        const nextInit: RequestInit = {...requestInit, signal: fetchSignal};
        return !sameOrigin && !hasCustomFetch
          ? pinnedMcpOAuthFetch(endpoint, target, nextInit, oauthLookup)
          : fetchImpl(input, nextInit);
      };
      const response =
        refreshToken !== undefined && authProvider
          ? await coordinateMcpRefresh(authProvider, signal, dispatchFetch, refreshToken)
          : await dispatchFetch(signal);
      if (!response.body) {
        cleanupFetchControl();
        return response;
      }
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const acceptHeader = headers.get('accept')?.toLowerCase() ?? '';
      const contentType = response.headers.get('content-type')?.toLowerCase().split(';', 1)[0]?.trim() ?? '';
      const isSseResponse =
        contentType === 'text/event-stream' ||
        (!contentType && method === 'GET' && acceptHeader.includes('text/event-stream'));
      if (isSseResponse) {
        // Stream SSE sống lâu chỉ áp dụng timeout trong giai đoạn kết nối và nhận response header.
        clearTimeoutTimer();
      }
      const reader = response.body.getReader();
      const trackSseEvent = isSseResponse ? createSseEventByteTracker(maxResponseBytes) : undefined;
      let total = 0;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              cleanupFetchControl();
              controller.close();
              return;
            }
            if (trackSseEvent) {
              if (!trackSseEvent(chunk.value)) {
                cleanupFetchControl();
                await reader.cancel();
                controller.error(onOversize());
                return;
              }
            } else {
              total += chunk.value.byteLength;
              if (total > maxResponseBytes) {
                cleanupFetchControl();
                await reader.cancel();
                controller.error(onOversize());
                return;
              }
            }
            controller.enqueue(chunk.value);
          } catch (error) {
            cleanupFetchControl();
            controller.error(error);
          }
        },
        cancel: reason => {
          cleanupFetchControl();
          return reader.cancel(reason);
        },
      });
      return new Response(stream, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      cleanupFetchControl();
      throw error;
    }
  };
}
