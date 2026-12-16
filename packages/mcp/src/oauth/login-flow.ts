import {randomBytes, timingSafeEqual} from 'node:crypto';
import {createServer, type Server} from 'node:http';
import {auth, extractWWWAuthenticateParams} from '@modelcontextprotocol/sdk/client/auth.js';
import type {FetchLike} from '@modelcontextprotocol/sdk/shared/transport.js';
import {LATEST_PROTOCOL_VERSION} from '@modelcontextprotocol/sdk/types.js';
import type {McpOAuthIssue} from '@cosmew/contracts';
import {BoundProvider} from './bound-provider';
import {
  canonicalMcpEndpoint,
  extractOAuthRefreshToken,
  failed,
  issuerOf,
  UNREACHABLE_SERVER_MESSAGE,
} from './refresh-coordinator';
import type {Login, McpBoundProviderHost} from './types';

export interface McpLoginFlowHost extends McpBoundProviderHost {
  readonly timeoutMs?: number;
  readonly logins: Map<string, Login>;
  readonly issues: Map<string, McpOAuthIssue>;
  generationOf(endpoint: string): number;
  fetchFor(endpoint: string, input: string | URL, init?: RequestInit): Promise<Response>;
  runInTokenContext<T>(fn: () => Promise<T>): Promise<T>;
  singleFlightRefresh(
    serverKey: string,
    generation: number,
    callerSignal: AbortSignal | undefined,
    execute: (sharedSignal: AbortSignal) => Promise<Response>,
    submittedRefreshToken?: string,
  ): Promise<Response>;
  oauthErrorIssue(error: unknown): McpOAuthIssue | undefined;
}

const TRANSIENT_TRANSPORT_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function isTransientTransportError(
  error: unknown,
  oauthErrorIssue: (err: unknown) => McpOAuthIssue | undefined,
): boolean {
  if (oauthErrorIssue(error) !== undefined || !error || typeof error !== 'object') return false;
  const record = error as {code?: unknown; name?: unknown; cause?: unknown};
  const cause = record.cause && typeof record.cause === 'object' ? (record.cause as {code?: unknown}) : undefined;
  const code = record.code ?? cause?.code;
  if (typeof code === 'string' && TRANSIENT_TRANSPORT_ERROR_CODES.has(code)) return true;
  return record.name === 'TimeoutError';
}

async function probeChallenge(endpoint: string, fetchFn: FetchLike) {
  try {
    // Initialize là bắt tay MCP thông thường. Không gửi header cấu hình hay thông tin xác thực.
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: {name: 'Cosmew', version: '1'},
        },
      }),
    });
    const challenge = response.status === 401 ? extractWWWAuthenticateParams(response) : {};
    await response.body?.cancel();
    return challenge;
  } catch {
    // Đăng nhập tường minh vẫn có thể dùng các đường dẫn metadata chuẩn khi không có challenge.
    return {};
  }
}

export async function runMcpOAuthLogin(
  host: McpLoginFlowHost,
  input: string,
  options: {signal?: AbortSignal} = {},
): Promise<void> {
  const endpoint = canonicalMcpEndpoint(input);
  if (host.logins.has(endpoint) || options.signal?.aborted) throw failed();
  const abort = new AbortController();
  const cancel = () => abort.abort();
  options.signal?.addEventListener('abort', cancel, {once: true});
  let server: Server | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const login: Login = {
    redirect: 'http://127.0.0.1/oauth/callback',
    state: randomBytes(32).toString('base64url'),
    consumed: false,
    abort,
    stage: 'metadata-unavailable',
    tokenAuthMethod: 'none',
    expiresAt: Date.now() + (host.timeoutMs ?? 120_000),
    reachedOrigin: false,
  };
  host.logins.set(endpoint, login);
  const provider = new BoundProvider(host, endpoint, host.generationOf(endpoint), login);
  try {
    const code = new Promise<string>((resolve, reject) => {
      // Gắn ngay rejection handler để việc hủy sớm không bao giờ rò rỉ unhandled rejection.
      abort.signal.addEventListener('abort', () => reject(failed()), {once: true});
      server = createServer((request, response) => {
        const finish = (status: number, message: string) => {
          response.writeHead(status, {'content-type': 'text/plain', 'cache-control': 'no-store'});
          response.end(message);
        };
        if (request.method !== 'GET' || request.headers.host !== new URL(login.redirect).host) {
          finish(400, 'Invalid OAuth callback');
          return;
        }
        const callback = new URL(request.url ?? '/', login.redirect);
        if (callback.pathname !== '/oauth/callback') {
          finish(404, 'Not found');
          return;
        }
        if (callback.origin !== new URL(login.redirect).origin) {
          finish(400, 'Invalid OAuth callback');
          return;
        }
        const supplied = callback.searchParams.get('state') ?? '';
        const a = Buffer.from(supplied);
        const b = Buffer.from(login.state);
        const duplicate = ['state', 'code', 'error', 'iss', 'resource'].some(
          key => callback.searchParams.getAll(key).length > 1,
        );
        if (Date.now() >= login.expiresAt) {
          finish(400, 'Invalid OAuth callback');
          reject(failed());
          return;
        }
        if (duplicate || login.consumed || a.length !== b.length || !timingSafeEqual(a, b)) {
          finish(400, 'Invalid OAuth callback');
          return;
        }
        login.consumed = true;
        void host
          .read(endpoint)
          .then(record => {
            const discovery = record.discovery;
            if (!discovery || abort.signal.aborted) throw failed();
            const issuer = callback.searchParams.get('iss');
            const metadata = discovery.authorizationServerMetadata as Record<string, unknown>;
            if (
              (metadata.authorization_response_iss_parameter_supported === true && !issuer) ||
              (issuer && canonicalMcpEndpoint(issuer) !== issuerOf(discovery))
            )
              throw failed();
            const resource = callback.searchParams.get('resource');
            if (resource && canonicalMcpEndpoint(resource) !== endpoint) throw failed();
            const authorizationCode = callback.searchParams.get('code');
            if (callback.searchParams.has('error') || !authorizationCode || authorizationCode.length > 8192)
              throw failed();
            finish(200, 'Authentication received. You may close this window.');
            resolve(authorizationCode);
          })
          .catch(() => {
            finish(400, 'OAuth authorization failed');
            reject(failed());
          });
      });
    });
    void code.catch(() => {});
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    const address = server!.address();
    if (!address || typeof address === 'string') throw failed();
    login.redirect = `http://127.0.0.1:${address.port}/oauth/callback`;
    if (abort.signal.aborted) throw failed();
    timer = setTimeout(cancel, Math.max(0, login.expiresAt - Date.now()));
    const endpointOrigin = new URL(endpoint).origin;
    const fetchFn: FetchLike = (request, init) => {
      const refreshToken = extractOAuthRefreshToken(init);
      const callerSignal = AbortSignal.any([
        abort.signal,
        AbortSignal.timeout(10_000),
        ...(init?.signal ? [init.signal] : []),
      ]);
      if (refreshToken === undefined) {
        let target: URL | undefined;
        try {
          target = new URL(request);
        } catch {
          /* Để fetchFor kiểm tra các URL sai định dạng. */
        }
        return host.fetchFor(endpoint, request, {...init, signal: callerSignal}).then(
          response => {
            if (target?.origin === endpointOrigin) login.reachedOrigin = true;
            // Chỉ ghi nhận mã trạng thái của POST đăng ký được quảng bá, không ghi chuỗi lỗi do provider kiểm soát.
            if (
              !response.ok &&
              login.stage === 'registration-failed' &&
              login.registrationEndpoint &&
              target?.href === login.registrationEndpoint &&
              init?.method?.toUpperCase() === 'POST'
            )
              login.registrationStatus = response.status;
            return response;
          },
          err => {
            if (
              target?.origin === endpointOrigin &&
              !login.reachedOrigin &&
              isTransientTransportError(err, e => host.oauthErrorIssue(e))
            ) {
              login.originTransportError = err;
            }
            throw err;
          },
        );
      }
      return host.singleFlightRefresh(
        endpoint,
        host.generationOf(endpoint),
        callerSignal,
        sharedSignal => host.fetchFor(endpoint, request, {...init, signal: sharedSignal}),
        refreshToken,
      );
    };
    const cancelled = new Promise<never>((_, reject) => {
      abort.signal.addEventListener('abort', () => reject(failed()), {once: true});
    });
    const discovery = await provider.discoveryState();
    if (discovery) login.reachedOrigin = true;
    const challenge = discovery ? {} : await Promise.race([probeChallenge(endpoint, fetchFn), cancelled]);
    await host.runInTokenContext(async () => {
      const result = await Promise.race([auth(provider, {serverUrl: endpoint, fetchFn, ...challenge}), cancelled]);
      if (result === 'REDIRECT') {
        const authorizationCode = await code;
        if (abort.signal.aborted) throw failed();
        login.stage = 'token-exchange-failed';
        if (
          (await Promise.race([auth(provider, {serverUrl: endpoint, authorizationCode, fetchFn}), cancelled])) !==
          'AUTHORIZED'
        )
          throw failed();
      }
    });
    host.issues.delete(endpoint);
  } catch (error) {
    if (abort.signal.aborted) throw failed();
    const oauthIssue = host.oauthErrorIssue(error);
    if (
      !login.reachedOrigin &&
      login.originTransportError &&
      (oauthIssue === undefined || oauthIssue === 'metadata-unavailable')
    ) {
      throw new Error(UNREACHABLE_SERVER_MESSAGE);
    }
    const issue = oauthIssue ?? login.stage;
    throw host.reportIssue(endpoint, issue, issue === 'registration-failed' ? login.registrationStatus : undefined);
  } finally {
    if (timer) clearTimeout(timer);
    login.verifier = undefined;
    if (host.logins.get(endpoint) === login) host.logins.delete(endpoint);
    abort.abort();
    options.signal?.removeEventListener('abort', cancel);
    server?.closeAllConnections();
    server?.close();
  }
}
