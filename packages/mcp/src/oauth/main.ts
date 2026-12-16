import {AsyncLocalStorage} from 'node:async_hooks';
import {UnauthorizedError, type OAuthClientProvider} from '@modelcontextprotocol/sdk/client/auth.js';
import {
  OAuthClientInformationFullSchema,
  OAuthClientInformationSchema,
  OAuthTokensSchema,
  type OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type {FetchLike} from '@modelcontextprotocol/sdk/shared/transport.js';
import type {McpOAuthIssue} from '@cosmew/contracts';
import {BoundProvider} from './bound-provider';
import {runMcpOAuthLogin, type McpLoginFlowHost} from './login-flow';
import {pinnedMcpOAuthFetch, validateMcpOAuthFetchTarget, type McpOAuthLookup} from './network';
import {
  canonicalMcpEndpoint,
  clientIssue,
  failed,
  issuerOf,
  McpRefreshCoordinator,
  registerBoundProviderOwner,
  validateDiscovery,
} from './refresh-coordinator';
import type {AuthRecord, Login, McpRefreshHost, TokenContext} from './types';

export class McpOAuthError extends UnauthorizedError {
  constructor(
    readonly issue: McpOAuthIssue,
    readonly registrationStatus?: number,
  ) {
    super('MCP_OAUTH_FAILED');
  }
}

export interface McpAuthStore {
  read(endpoint: string): Promise<unknown | undefined>;
  write(endpoint: string, value: unknown): Promise<void>;
  delete(endpoint: string): Promise<void>;
}

export interface McpOAuthOptions {
  store: McpAuthStore;
  openURL(url: string): Promise<void>;
  fetch?: FetchLike;
  registerSecret?(secret: string): void;
  timeoutMs?: number;
  lookup?: McpOAuthLookup;
}

export interface McpOAuthStatus {
  status: 'needs-login' | 'authorized' | 'expired';
  scopes?: string[];
  issue?: McpOAuthIssue;
}

export interface McpLogoutResult {
  localCleared: true;
  remoteRevoked: boolean;
  remoteStatus: 'revoked' | 'unsupported' | 'failed' | 'not-needed';
}

/** Transport HTTP có thể tự làm mới token; việc mở trình duyệt đòi hỏi gọi login(). */
export class McpOAuthService {
  private readonly providers = new Map<string, BoundProvider>();
  private readonly generations = new Map<string, number>();
  private readonly logins = new Map<string, Login>();
  private readonly issues = new Map<string, McpOAuthIssue>();
  private readonly refreshCoordinator = new McpRefreshCoordinator();
  private readonly tokenContexts = new AsyncLocalStorage<TokenContext>();
  private pending: Promise<void> = Promise.resolve();
  readonly fetch: FetchLike;

  constructor(private readonly options: McpOAuthOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  runInTokenContext<T>(fn: () => Promise<T>): Promise<T> {
    return this.tokenContexts.run({hasBaseline: false}, fn);
  }

  currentTokenContext(): TokenContext | undefined {
    return this.tokenContexts.getStore();
  }

  getProvider(endpoint: string): OAuthClientProvider {
    endpoint = canonicalMcpEndpoint(endpoint);
    let provider = this.providers.get(endpoint);
    if (!provider) {
      const generation = this.generations.get(endpoint) ?? 0;
      provider = new BoundProvider(this, endpoint, generation);
      registerBoundProviderOwner(provider, {service: this, endpoint, generation});
      this.providers.set(endpoint, provider);
    }
    return provider;
  }

  singleFlightRefresh(
    serverKey: string,
    generation: number,
    callerSignal: AbortSignal | undefined,
    execute: (sharedSignal: AbortSignal) => Promise<Response>,
    submittedRefreshToken?: string,
  ): Promise<Response> {
    const refreshHost: McpRefreshHost = {
      waitPending: () => this.pending.catch(() => {}),
      current: (endpoint, gen) => this.current(endpoint, gen),
      read: endpoint => this.read(endpoint),
      update: (endpoint, gen, change) => this.update(endpoint, gen, change),
      registerTokenSecrets: tokens => this.secrets(tokens),
    };
    return this.refreshCoordinator.refresh(
      refreshHost,
      serverKey,
      generation,
      callerSignal,
      execute,
      submittedRefreshToken,
    );
  }

  async openURL(url: string, endpoint: string, signal?: AbortSignal) {
    await validateMcpOAuthFetchTarget(new URL(endpoint), new URL(url), this.options.lookup, signal);
    if (signal?.aborted) throw failed();
    return this.options.openURL(url);
  }

  private async fetchFor(endpoint: string, input: string | URL, init?: RequestInit): Promise<Response> {
    await validateMcpOAuthFetchTarget(new URL(endpoint), new URL(input), this.options.lookup, init?.signal);
    if (init?.signal?.aborted) throw failed();
    if (!this.options.fetch) return pinnedMcpOAuthFetch(new URL(endpoint), new URL(input), init, this.options.lookup);
    return this.fetch(input, {...init, redirect: 'error', credentials: 'omit'});
  }

  registerSecret(secret: string) {
    this.options.registerSecret?.(secret);
  }

  current(endpoint: string, generation: number) {
    if ((this.generations.get(endpoint) ?? 0) !== generation) throw failed();
  }

  active(endpoint: string) {
    return this.logins.get(endpoint);
  }

  async read(endpoint: string): Promise<AuthRecord> {
    const raw = await this.options.store.read(endpoint);
    if (raw === undefined) return {endpoint};
    if (!raw || typeof raw !== 'object' || (raw as AuthRecord).endpoint !== endpoint) throw failed();
    const record = raw as AuthRecord;
    if (record.discovery) validateDiscovery(endpoint, record.discovery);
    if (record.client)
      record.client =
        OAuthClientInformationFullSchema.safeParse(record.client).data ??
        OAuthClientInformationSchema.parse(record.client);
    if (record.tokens) record.tokens = OAuthTokensSchema.parse(record.tokens);
    const issuer = record.discovery && issuerOf(record.discovery);
    for (const value of [record.client, record.tokens]) {
      if (value && (!issuer || typeof value.issuer !== 'string' || canonicalMcpEndpoint(value.issuer) !== issuer))
        throw failed();
    }
    if (record.expiresAt !== undefined && (!Number.isFinite(record.expiresAt) || record.expiresAt < 0)) throw failed();
    if (
      record.bearer !== undefined &&
      (typeof record.bearer !== 'string' || !record.bearer || /[\x00-\x20\x7f]/.test(record.bearer))
    )
      throw failed();
    if (record.tokens) this.secrets(record.tokens);
    if (record.client?.client_secret) this.options.registerSecret?.(record.client.client_secret);
    if (record.bearer) this.options.registerSecret?.(record.bearer);
    return record;
  }

  private secrets(tokens: OAuthTokens) {
    this.options.registerSecret?.(tokens.access_token);
    if (tokens.refresh_token) this.options.registerSecret?.(tokens.refresh_token);
  }

  update(endpoint: string, generation: number, change: (record: AuthRecord) => boolean | void): Promise<void> {
    const operation = this.pending
      .catch(() => {})
      .then(async () => {
        this.current(endpoint, generation);
        const record = await this.read(endpoint);
        const shouldWrite = change(record);
        this.current(endpoint, generation);
        if (shouldWrite !== false) {
          await this.options.store.write(endpoint, record);
        }
      });
    this.pending = operation.catch(() => {});
    return operation;
  }

  reportIssue(endpoint: string, issue: McpOAuthIssue, registrationStatus?: number): McpOAuthError {
    this.issues.set(endpoint, issue);
    return new McpOAuthError(issue, registrationStatus);
  }

  async status(input: string): Promise<McpOAuthStatus> {
    const endpoint = canonicalMcpEndpoint(input);
    const record = await this.read(endpoint);
    if (record.bearer) return {status: 'authorized'};
    const issue =
      this.issues.get(endpoint) ?? (!record.client && record.discovery ? clientIssue(record.discovery) : undefined);
    if (!record.tokens) return {status: 'needs-login', ...(issue ? {issue} : {})};
    return {
      status: record.expiresAt !== undefined && record.expiresAt <= Date.now() ? 'expired' : 'authorized',
      ...(record.tokens.scope ? {scopes: record.tokens.scope.split(/\s+/).filter(Boolean)} : {}),
      ...(issue ? {issue} : {}),
    };
  }

  async setBearer(endpoint: string, secret: string): Promise<void> {
    endpoint = canonicalMcpEndpoint(endpoint);
    if (!secret || secret.length > 4096 || /[\x00-\x20\x7f]/.test(secret)) throw failed();
    this.options.registerSecret?.(secret);
    await this.update(endpoint, this.generations.get(endpoint) ?? 0, record => {
      record.bearer = secret;
    });
    this.issues.delete(endpoint);
  }

  async bearer(endpoint: string): Promise<string | undefined> {
    return (await this.read(canonicalMcpEndpoint(endpoint))).bearer;
  }

  async clearBearer(endpoint: string): Promise<void> {
    endpoint = canonicalMcpEndpoint(endpoint);
    await this.update(endpoint, this.generations.get(endpoint) ?? 0, record => {
      delete record.bearer;
    });
  }

  login(input: string, options: {signal?: AbortSignal} = {}): Promise<void> {
    const loginHost: McpLoginFlowHost = {
      timeoutMs: this.options.timeoutMs,
      logins: this.logins,
      issues: this.issues,
      generationOf: endpoint => this.generations.get(endpoint) ?? 0,
      fetchFor: (endpoint, req, init) => this.fetchFor(endpoint, req, init),
      runInTokenContext: fn => this.runInTokenContext(fn),
      singleFlightRefresh: (serverKey, generation, callerSignal, execute, submittedRefreshToken) =>
        this.singleFlightRefresh(serverKey, generation, callerSignal, execute, submittedRefreshToken),
      oauthErrorIssue: error => (error instanceof McpOAuthError ? error.issue : undefined),
      current: (endpoint, generation) => this.current(endpoint, generation),
      active: endpoint => this.active(endpoint),
      read: endpoint => this.read(endpoint),
      update: (endpoint, generation, change) => this.update(endpoint, generation, change),
      registerSecret: secret => this.registerSecret(secret),
      openURL: (url, endpoint, signal) => this.openURL(url, endpoint, signal),
      reportIssue: (endpoint, issue, registrationStatus) => this.reportIssue(endpoint, issue, registrationStatus),
      currentTokenContext: () => this.currentTokenContext(),
    };
    return runMcpOAuthLogin(loginHost, input, options);
  }

  async logout(input: string): Promise<McpLogoutResult> {
    const endpoint = canonicalMcpEndpoint(input);
    this.logins.get(endpoint)?.abort.abort();
    this.refreshCoordinator.abort(endpoint);
    this.issues.delete(endpoint);
    this.generations.set(endpoint, (this.generations.get(endpoint) ?? 0) + 1);
    this.providers.delete(endpoint);
    await this.pending;
    let record: AuthRecord | undefined;
    try {
      record = await this.read(endpoint);
    } catch {
      /* Xóa dữ liệu cục bộ cũng phải khôi phục được metadata bị hỏng. */
    }
    await this.options.store.delete(endpoint);
    const result = (remoteStatus: McpLogoutResult['remoteStatus']): McpLogoutResult => ({
      localCleared: true,
      remoteRevoked: remoteStatus === 'revoked',
      remoteStatus,
    });
    if (!record) return result('failed');
    if (!record.tokens) return result('not-needed');
    const metadata = record.discovery?.authorizationServerMetadata as Record<string, unknown> | undefined;
    const revocation = metadata?.revocation_endpoint;
    if (typeof revocation !== 'string') return result('unsupported');
    try {
      const url = canonicalMcpEndpoint(revocation);
      for (const [hint, token] of [
        ['refresh_token', record.tokens.refresh_token],
        ['access_token', record.tokens.access_token],
      ]) {
        if (!token) continue;
        const body = new URLSearchParams({token, token_type_hint: hint!});
        const headers = new Headers({'content-type': 'application/x-www-form-urlencoded'});
        if (record.client?.client_secret)
          headers.set(
            'authorization',
            `Basic ${Buffer.from(`${encodeURIComponent(record.client.client_id)}:${encodeURIComponent(record.client.client_secret)}`).toString('base64')}`,
          );
        else if (record.client) body.set('client_id', record.client.client_id);
        const response = await this.fetchFor(endpoint, url, {
          method: 'POST',
          headers,
          body,
          redirect: 'error',
          credentials: 'omit',
          signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel().catch(() => {});
        if (!response.ok) return result('failed');
      }
      return result('revoked');
    } catch {
      return result('failed');
    }
  }
}
