import {request as httpRequest, type ClientRequest, type IncomingHttpHeaders, type IncomingMessage} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {isIP} from 'node:net';
import {
  OAUTH_FETCH_TIMEOUT_MS,
  isMcpLoopback,
  validateMcpOAuthFetchTargets,
  type McpOAuthLookup,
  type ResolvedOAuthAddress,
} from './network-addresses';

export {isMcpLoopback, type McpOAuthLookup, type ResolvedOAuthAddress};

const CONNECTION_ERRORS = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
  'ECONNRESET',
  'EPIPE',
  'EADDRNOTAVAIL',
  'EAI_AGAIN',
]);
const FALLBACK_CONNECT_SLICE_MS = 2_500;
const MAX_OAUTH_RESPONSE_BYTES = 256 * 1024;

/** Kiểm tra trước mọi đích HTTP OAuth trước khi SDK tải các URL vừa khám phá. */
export async function validateMcpOAuthFetchTarget(
  root: URL,
  target: URL,
  resolve?: McpOAuthLookup,
  cancellation?: AbortSignal | null,
): Promise<ResolvedOAuthAddress> {
  const targets = await validateMcpOAuthFetchTargets(root, target, resolve, cancellation);
  return targets[0]!;
}

class OAuthConnectFallbackError extends Error {
  constructor(readonly causeError: unknown) {
    super(causeError instanceof Error ? causeError.message : 'OAuth connection failed');
  }
}

function buildResponseHeaders(rawHeaders: IncomingHttpHeaders): Headers {
  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (Array.isArray(value)) for (const part of value) responseHeaders.append(key, part);
    else if (value !== undefined) responseHeaders.set(key, value);
  }
  return responseHeaders;
}

function handlePinnedOAuthResponse(
  request: ClientRequest,
  response: IncomingMessage,
  finishResolve: (res: Response) => void,
  finishReject: (err: unknown) => void,
): void {
  const status = response.statusCode ?? 500;
  if (status >= 300 && status < 400) {
    const redirectError = new Error('MCP_OAUTH_REDIRECT_DENIED');
    finishReject(redirectError);
    if (typeof request.destroy === 'function') request.destroy(redirectError);
    return;
  }
  const chunks: Buffer[] = [];
  let length = 0;
  response.on('data', (chunk: Buffer) => {
    length += chunk.length;
    if (length > MAX_OAUTH_RESPONSE_BYTES) {
      const tooLargeError = new Error('MCP_OAUTH_RESPONSE_TOO_LARGE');
      finishReject(tooLargeError);
      if (typeof request.destroy === 'function') request.destroy(tooLargeError);
      return;
    }
    chunks.push(chunk);
  });
  response.on('error', finishReject);
  response.on('end', () => {
    try {
      finishResolve(
        new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
          status,
          headers: buildResponseHeaders(response.headers),
        }),
      );
    } catch (error) {
      finishReject(error);
    }
  });
}

function attachSocketConnectGuard(request: ClientRequest, protocol: string, onConnected: () => void): void {
  request.on('socket', socket => {
    const event = protocol === 'https:' ? 'secureConnect' : 'connect';
    if ((socket as {authorized?: boolean; connecting?: boolean}).connecting === false) {
      onConnected();
    } else if (typeof socket.once === 'function') {
      socket.once(event, onConnected);
    }
  });
}

interface PinnedOAuthRequestParams {
  target: URL;
  selected: ResolvedOAuthAddress;
  method: string;
  headers: Record<string, string>;
  body: string | Uint8Array | undefined;
  signal: AbortSignal;
  sniServername: string | undefined;
  requestFactory?: typeof httpsRequest;
  connectTimeoutMs?: number;
  allowFallback: boolean;
}

function createPinnedRequestOptions(params: PinnedOAuthRequestParams) {
  const {selected, method, headers, signal, sniServername} = params;
  return {
    method,
    headers,
    signal,
    // Tắt pooling để buộc mọi socket đi qua đúng địa chỉ đã xác thực của thao tác này.
    agent: false as const,
    ...(sniServername ? {servername: sniServername} : {}),
    lookup: (
      _hostname: string,
      options: {all?: boolean},
      callback: (err: NodeJS.ErrnoException | null, address: string | ResolvedOAuthAddress[], family?: number) => void,
    ) => {
      if (options.all) callback(null, [{address: selected.address, family: selected.family}]);
      else callback(null, selected.address, selected.family);
    },
  };
}

function armConnectDeadlineTimer(
  request: ClientRequest,
  connectTimeoutMs: number | undefined,
  shouldAbort: () => boolean,
): ReturnType<typeof setTimeout> | undefined {
  if (connectTimeoutMs === undefined) return undefined;
  // Một họ địa chỉ bị hố đen (vd IPv6 lỗi) không được phép ngốn hết tổng thời hạn trước khi thử IPv4 đã xác thực.
  const timer = setTimeout(
    () => {
      if (shouldAbort()) {
        request.destroy(Object.assign(new Error('Connection deadline'), {code: 'ETIMEDOUT'}));
      }
    },
    Math.max(1, Math.ceil(connectTimeoutMs)),
  );
  timer.unref?.();
  return timer;
}

function attemptPinnedOAuthRequest(params: PinnedOAuthRequestParams): Promise<Response> {
  const {target, body, signal, requestFactory, connectTimeoutMs, allowFallback} = params;
  return new Promise<Response>((resolveResponse, reject) => {
    let receivedHeaders = false;
    let socketConnected = false;
    let settled = false;
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    const clearConnectTimer = () => {
      if (!connectTimer) return;
      clearTimeout(connectTimer);
      connectTimer = undefined;
    };
    const finishResolve = (res: Response) => {
      if (settled) return;
      settled = true;
      clearConnectTimer();
      resolveResponse(res);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearConnectTimer();
      reject(err);
    };
    const factory = requestFactory ?? (target.protocol === 'https:' ? httpsRequest : httpRequest);
    const request = factory(target, createPinnedRequestOptions(params), response => {
      receivedHeaders = true;
      clearConnectTimer();
      handlePinnedOAuthResponse(request, response, finishResolve, finishReject);
    });
    attachSocketConnectGuard(request, target.protocol, () => {
      socketConnected = true;
      clearConnectTimer();
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      const canFallback =
        allowFallback &&
        !signal.aborted &&
        !receivedHeaders &&
        !socketConnected &&
        CONNECTION_ERRORS.has(error.code ?? '');
      finishReject(canFallback ? new OAuthConnectFallbackError(error) : error);
    });
    if (allowFallback) {
      connectTimer = armConnectDeadlineTimer(request, connectTimeoutMs, () => !receivedHeaders && !socketConnected);
    }
    request.end(body);
  });
}

/** Yêu cầu OAuth ghim tập kết quả DNS đã xác thực trong khi vẫn giữ nguyên hostname, Host và xác minh TLS. */
export async function pinnedMcpOAuthFetch(
  root: URL,
  target: URL,
  init: RequestInit = {},
  resolve?: McpOAuthLookup,
  requestFactory?: typeof httpsRequest,
): Promise<Response> {
  const deadlineMs = Date.now() + OAUTH_FETCH_TIMEOUT_MS;
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS)])
    : AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS);
  const targets = await validateMcpOAuthFetchTargets(root, target, resolve, signal);
  if (signal.aborted) throw new Error('MCP_OAUTH_NETWORK_DENIED');
  let body: string | Uint8Array | undefined;
  if (init.body instanceof URLSearchParams) body = init.body.toString();
  else if (typeof init.body === 'string' || init.body instanceof Uint8Array) body = init.body;
  else if (init.body != null) throw new Error('MCP_OAUTH_NETWORK_DENIED');
  const headers = new Headers(init.headers);
  if (init.body instanceof URLSearchParams && !headers.has('content-type'))
    headers.set('content-type', 'application/x-www-form-urlencoded');
  const headerRecord = Object.fromEntries(headers);
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const sniServername = target.protocol === 'https:' && isIP(host) === 0 ? target.hostname : undefined;
  const method = init.method ?? 'GET';

  // Chỉ thử các địa chỉ thuộc cùng tập kết quả DNS đã xác thực; tuyệt đối không tra cứu DNS lần hai.
  for (let index = 0; index < targets.length; index++) {
    if (signal.aborted) throw new Error('MCP_OAUTH_NETWORK_DENIED');
    const allowFallback = index < targets.length - 1;
    const remaining = Math.max(1, deadlineMs - Date.now());
    const connectTimeoutMs = allowFallback
      ? Math.max(1, Math.min(FALLBACK_CONNECT_SLICE_MS, Math.floor(remaining / (targets.length - index))))
      : undefined;
    try {
      return await attemptPinnedOAuthRequest({
        target,
        selected: targets[index]!,
        method,
        headers: headerRecord,
        body,
        signal,
        sniServername,
        requestFactory,
        connectTimeoutMs,
        allowFallback,
      });
    } catch (error) {
      if (error instanceof OAuthConnectFallbackError && allowFallback && !signal.aborted) continue;
      throw error instanceof OAuthConnectFallbackError ? error.causeError : error;
    }
  }
  throw new Error('MCP_OAUTH_NETWORK_DENIED');
}
