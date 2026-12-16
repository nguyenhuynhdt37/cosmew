import type {OAuthClientProvider, OAuthDiscoveryState} from '@modelcontextprotocol/sdk/client/auth.js';
import {OAuthTokensSchema, type OAuthTokens} from '@modelcontextprotocol/sdk/shared/auth.js';
import type {McpOAuthIssue} from '@cosmew/contracts';
import type {
  AuthRecord,
  McpAuthProviderOwner,
  McpRefreshHost,
  RefreshFlight,
  RefreshResponseSnapshot,
  TokenBaseline,
} from './types';

export const UNREACHABLE_SERVER_MESSAGE =
  'Could not reach the MCP server to start browser sign-in. Check your network connection or server URL and try again.';

const MAX_OAUTH_REFRESH_RESPONSE_BYTES = 256 * 1024;
const OAUTH_REFRESH_TIMEOUT_MS = 30_000;
const OAuthResponseTokensSchema = OAuthTokensSchema.omit({issuer: true});

const boundProviderOwners = new WeakMap<
  OAuthClientProvider,
  {service: McpAuthProviderOwner; endpoint: string; generation: number}
>();

export function registerBoundProviderOwner(
  provider: OAuthClientProvider,
  owner: {service: McpAuthProviderOwner; endpoint: string; generation: number},
): void {
  boundProviderOwners.set(provider, owner);
}

export const failed = () => new Error('MCP_OAUTH_FAILED');

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export function tokensMatch(a: OAuthTokens, b: OAuthTokens): boolean {
  return a.access_token === b.access_token && a.refresh_token === b.refresh_token && a.issuer === b.issuer;
}

export function baselineFromRecord(record: AuthRecord): TokenBaseline | undefined {
  if (!record.tokens) return undefined;
  return {tokens: structuredClone(record.tokens), tokenVersion: record.tokenVersion};
}

export function baselinesMatch(record: AuthRecord, baseline: TokenBaseline): boolean {
  if (!record.tokens) return false;
  if (baseline.tokenVersion !== undefined && record.tokenVersion !== baseline.tokenVersion) return false;
  return tokensMatch(record.tokens, baseline.tokens);
}

async function readBoundedRefreshResponse(response: Response): Promise<RefreshResponseSnapshot> {
  const headers = Array.from(response.headers.entries());
  if (!response.body) {
    return {status: response.status, statusText: response.statusText, headers, body: new ArrayBuffer(0)};
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_OAUTH_REFRESH_RESPONSE_BYTES) {
        await reader.cancel();
        throw failed();
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return {
    status: response.status,
    statusText: response.statusText,
    headers,
    body: toArrayBuffer(Buffer.concat(chunks)),
  };
}

async function awaitRefreshWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw failed();
  if (!signal) return await promise;
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(failed());
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** Trả về refresh token từ body POST `grant_type=refresh_token`, hoặc undefined với yêu cầu không phải làm mới. */
export function extractOAuthRefreshToken(init?: RequestInit): string | undefined {
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return undefined;
  let params: URLSearchParams | undefined;
  if (init?.body instanceof URLSearchParams) {
    params = init.body;
  } else if (typeof init?.body === 'string') {
    params = new URLSearchParams(init.body);
  }
  if (!params || params.get('grant_type') !== 'refresh_token') return undefined;
  return params.get('refresh_token') ?? '';
}

/** Cô lập mốc token gốc giữa các yêu cầu đồng thời khi nhiều caller dùng chung một BoundProvider. */
export function runWithMcpAuthContext<T>(
  authProvider: OAuthClientProvider | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const owner = authProvider ? boundProviderOwners.get(authProvider) : undefined;
  if (!owner) return fn();
  return owner.service.runInTokenContext(fn);
}

/** Gộp trùng các lượt làm mới token mạng đồng thời theo khóa server mà không ràng buộc vào abort signal của một caller đơn lẻ. */
export async function coordinateMcpRefresh(
  authProvider: OAuthClientProvider | undefined,
  callerSignal: AbortSignal | undefined,
  execute: (sharedSignal: AbortSignal) => Promise<Response>,
  submittedRefreshToken?: string,
): Promise<Response> {
  const owner = authProvider ? boundProviderOwners.get(authProvider) : undefined;
  if (!owner) {
    const sharedSignal = callerSignal
      ? AbortSignal.any([callerSignal, AbortSignal.timeout(OAUTH_REFRESH_TIMEOUT_MS)])
      : AbortSignal.timeout(OAUTH_REFRESH_TIMEOUT_MS);
    return await execute(sharedSignal);
  }
  return await owner.service.singleFlightRefresh(
    owner.endpoint,
    owner.generation,
    callerSignal,
    execute,
    submittedRefreshToken,
  );
}

/** Định danh chuẩn tắc chính xác; HTTP chỉ được hỗ trợ cho server phát triển loopback. */
export function canonicalMcpEndpoint(input: string | URL): string {
  try {
    const url = new URL(input);
    if (
      url.username ||
      url.password ||
      url.hash ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
    )
      throw failed();
    return url.href;
  } catch {
    throw failed();
  }
}

export function issuerOf(discovery: OAuthDiscoveryState): string {
  const issuer = canonicalMcpEndpoint(discovery.authorizationServerUrl);
  const metadata = discovery.authorizationServerMetadata;
  if (!metadata || canonicalMcpEndpoint(metadata.issuer) !== issuer) throw failed();
  for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint]) {
    if (endpoint) canonicalMcpEndpoint(endpoint);
  }
  return issuer;
}

export function validateDiscovery(endpoint: string, discovery: OAuthDiscoveryState): void {
  issuerOf(discovery);
  if (discovery.resourceMetadata && canonicalMcpEndpoint(discovery.resourceMetadata.resource) !== endpoint)
    throw failed();
}

export function registrationAuthMethod(discovery: OAuthDiscoveryState): string | undefined {
  const methods = discovery.authorizationServerMetadata?.token_endpoint_auth_methods_supported;
  if (!methods) return 'none';
  return ['none', 'client_secret_basic', 'client_secret_post'].find(method => methods.includes(method));
}

export function clientIssue(discovery: OAuthDiscoveryState): McpOAuthIssue | undefined {
  const metadata = discovery.authorizationServerMetadata;
  if (!metadata) return 'metadata-unavailable';
  if (
    !metadata.response_types_supported.includes('code') ||
    (metadata.grant_types_supported && !metadata.grant_types_supported.includes('authorization_code')) ||
    !registrationAuthMethod(discovery) ||
    (metadata.code_challenge_methods_supported && !metadata.code_challenge_methods_supported.includes('S256'))
  )
    return 'unsupported-flow';
  if (!metadata.registration_endpoint) return 'client-registration-required';
}

export class McpRefreshCoordinator {
  private readonly flights = new Map<string, RefreshFlight>();

  abort(endpoint: string): void {
    const flight = this.flights.get(endpoint);
    if (flight) {
      this.flights.delete(endpoint);
      flight.abort.abort();
    }
  }

  async refresh(
    host: McpRefreshHost,
    serverKey: string,
    generation: number,
    callerSignal: AbortSignal | undefined,
    execute: (sharedSignal: AbortSignal) => Promise<Response>,
    submittedRefreshToken?: string,
  ): Promise<Response> {
    host.current(serverKey, generation);
    if (callerSignal?.aborted) throw failed();
    const existing = this.flights.get(serverKey);
    let flight = existing && existing.generation === generation ? existing : undefined;
    if (!flight) {
      const abort = new AbortController();
      const sharedSignal = AbortSignal.any([abort.signal, AbortSignal.timeout(OAUTH_REFRESH_TIMEOUT_MS)]);
      const created: RefreshFlight = {
        generation,
        abort,
        promise: Promise.resolve().then(async () => {
          if (submittedRefreshToken) {
            await host.waitPending();
            const current = await host.read(serverKey).catch(() => undefined);
            const stored = current?.tokens;
            const notExpired = current?.expiresAt === undefined || current.expiresAt > Date.now() + 5_000;
            if (stored?.refresh_token && stored.refresh_token !== submittedRefreshToken && notExpired) {
              const {issuer: _issuer, ...wireStored} = stored;
              const payload: Record<string, unknown> = {...wireStored};
              if (current?.expiresAt !== undefined) {
                payload.expires_in = Math.max(1, Math.floor((current.expiresAt - Date.now()) / 1000));
              }
              return {
                status: 200,
                statusText: 'OK',
                headers: [['content-type', 'application/json']] as Array<[string, string]>,
                body: toArrayBuffer(new TextEncoder().encode(JSON.stringify(payload))),
              };
            }
          }
          const response = await execute(sharedSignal);
          const snapshot = await readBoundedRefreshResponse(response);
          if (snapshot.status >= 200 && snapshot.status < 300) {
            try {
              const parsed = OAuthResponseTokensSchema.safeParse(JSON.parse(new TextDecoder().decode(snapshot.body)));
              if (parsed.success) {
                await host
                  .update(serverKey, generation, record => {
                    const issuer = record.discovery && issuerOf(record.discovery);
                    if (!issuer) return false;
                    const nextTokens: OAuthTokens = {
                      ...(submittedRefreshToken ? {refresh_token: submittedRefreshToken} : {}),
                      ...parsed.data,
                      issuer,
                    };
                    host.registerTokenSecrets(nextTokens);
                    if (!record.tokens || !tokensMatch(record.tokens, nextTokens)) {
                      record.tokenVersion = (record.tokenVersion ?? 0) + 1;
                    }
                    record.tokens = nextTokens;
                    record.expiresAt =
                      nextTokens.expires_in === undefined ? undefined : Date.now() + nextTokens.expires_in * 1000;
                  })
                  .catch(() => {});
              }
            } catch {
              /* Để bước phân tích SDK của caller tự xử lý body JSON sai định dạng. */
            }
          }
          return snapshot;
        }),
      };
      created.promise = created.promise.finally(() => {
        if (this.flights.get(serverKey) === created) {
          this.flights.delete(serverKey);
        }
      });
      created.promise.catch(() => {});
      this.flights.set(serverKey, created);
      flight = created;
    }
    const snapshot = await awaitRefreshWithAbort(flight.promise, callerSignal);
    host.current(serverKey, generation);
    const body = [204, 205, 304].includes(snapshot.status) ? null : snapshot.body.slice(0);
    return new Response(body, {
      status: snapshot.status,
      statusText: snapshot.statusText,
      headers: snapshot.headers,
    });
  }
}
