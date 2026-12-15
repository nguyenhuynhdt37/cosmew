import {
  UnauthorizedError,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  baselineFromRecord,
  baselinesMatch,
  canonicalMcpEndpoint,
  clientIssue,
  failed,
  issuerOf,
  registrationAuthMethod,
  tokensMatch,
  UNREACHABLE_SERVER_MESSAGE,
  validateDiscovery,
  type AuthRecord,
  type Login,
  type McpBoundProviderHost,
  type TokenBaseline,
} from './refresh-coordinator';

export class BoundProvider implements OAuthClientProvider {
  private epoch?: string;
  private observed = false;
  private refreshTokenSnapshot?: TokenBaseline;
  private hasTokenSnapshot = false;
  private observe(record: AuthRecord) {
    if (this.observed && this.epoch !== record._storeEpoch) throw failed();
    this.epoch = record._storeEpoch;
    this.observed = true;
    return record;
  }
  constructor(
    private readonly service: McpBoundProviderHost,
    private readonly endpoint: string,
    private readonly generation: number,
    private readonly interactive?: Login,
  ) {}
  private login() {
    return this.interactive && this.service.active(this.endpoint) === this.interactive ? this.interactive : undefined;
  }
  private check() {
    this.service.current(this.endpoint, this.generation);
    if (this.interactive && (this.login() !== this.interactive || this.interactive.abort.signal.aborted))
      throw failed();
  }
  get redirectUrl() {
    this.check();
    return this.login()?.redirect ?? 'http://127.0.0.1/oauth/callback';
  }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Cosmew',
      redirect_uris: this.redirectUrl ? [this.redirectUrl] : [],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: this.login()?.tokenAuthMethod ?? 'none',
    };
  }
  state() {
    this.check();
    const login = this.login();
    if (!login) throw new UnauthorizedError('MCP_AUTH_REQUIRED');
    return login.state;
  }
  async clientInformation() {
    this.check();
    const {client: storedClient, discovery} = this.observe(await this.service.read(this.endpoint));
    const login = this.login();
    let client = storedClient;
    if (client && login?.redirect) {
      const redirectUris =
        'redirect_uris' in client && Array.isArray(client.redirect_uris) ? client.redirect_uris.map(String) : undefined;
      const canRegister = Boolean(discovery?.authorizationServerMetadata?.registration_endpoint);
      if (redirectUris ? !redirectUris.includes(login.redirect) : canRegister) {
        client = undefined;
      }
    }
    if (discovery) {
      const issue = clientIssue(discovery);
      if (issue && (!client || issue === 'unsupported-flow')) throw this.service.reportIssue(this.endpoint, issue);
    }
    if (!client && !login) throw new UnauthorizedError('MCP_AUTH_REQUIRED');
    if (login) {
      login.stage = client ? 'authorization-failed' : 'registration-failed';
      if (!client && discovery) {
        login.tokenAuthMethod = registrationAuthMethod(discovery) ?? 'none';
        const endpoint = discovery.authorizationServerMetadata?.registration_endpoint;
        login.registrationEndpoint = endpoint ? canonicalMcpEndpoint(endpoint) : undefined;
      }
    }
    return client;
  }
  async tokens() {
    this.check();
    const record = this.observe(await this.service.read(this.endpoint));
    const baseline = baselineFromRecord(record);
    const ctx = this.service.currentTokenContext();
    if (ctx) {
      ctx.baseline = baseline;
      ctx.hasBaseline = true;
    } else {
      this.refreshTokenSnapshot = baseline;
      this.hasTokenSnapshot = true;
    }
    return record.tokens;
  }
  async discoveryState() {
    this.check();
    const {discovery, client} = this.observe(await this.service.read(this.endpoint));
    // Allow a server with repaired metadata to recover on a subsequent explicit attempt.
    return this.login() && !client && discovery && clientIssue(discovery) ? undefined : discovery;
  }
  async saveDiscoveryState(discovery: OAuthDiscoveryState) {
    this.check();
    if (!discovery.authorizationServerMetadata) {
      const login = this.login();
      if (login && !login.reachedOrigin && login.originTransportError) {
        throw new Error(UNREACHABLE_SERVER_MESSAGE);
      }
      throw this.service.reportIssue(this.endpoint, 'metadata-unavailable');
    }
    try {
      validateDiscovery(this.endpoint, discovery);
    } catch {
      throw this.service.reportIssue(this.endpoint, 'metadata-invalid');
    }
    await this.service.update(this.endpoint, this.generation, record => {
      this.check();
      this.observe(record);
      if (record.discovery && issuerOf(record.discovery) !== issuerOf(discovery) && (record.tokens || record.client))
        throw failed();
      record.discovery = discovery;
    });
  }
  async saveClientInformation(client: OAuthClientInformationMixed) {
    this.check();
    if (client.client_secret) this.service.registerSecret(client.client_secret);
    const login = this.login();
    if (login) login.stage = 'authorization-failed';
    return this.service.update(this.endpoint, this.generation, record => {
      this.check();
      this.observe(record);
      if (!record.discovery || !client.issuer || canonicalMcpEndpoint(client.issuer) !== issuerOf(record.discovery))
        throw failed();
      record.client = client;
    });
  }
  async saveTokens(tokens: OAuthTokens) {
    this.check();
    this.service.registerSecret(tokens.access_token);
    if (tokens.refresh_token) this.service.registerSecret(tokens.refresh_token);
    let savedBaseline: TokenBaseline | undefined;
    await this.service.update(this.endpoint, this.generation, record => {
      this.check();
      this.observe(record);
      if (!record.discovery || !tokens.issuer || canonicalMcpEndpoint(tokens.issuer) !== issuerOf(record.discovery))
        throw failed();
      if (record.tokens && tokensMatch(record.tokens, tokens)) {
        savedBaseline = baselineFromRecord(record);
        return false;
      }
      record.tokenVersion = (record.tokenVersion ?? 0) + 1;
      record.tokens = tokens;
      record.expiresAt = tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000;
      savedBaseline = baselineFromRecord(record);
    });
    const ctx = this.service.currentTokenContext();
    if (ctx) {
      ctx.baseline = savedBaseline;
      ctx.hasBaseline = true;
    } else if (!this.hasTokenSnapshot) {
      this.refreshTokenSnapshot = savedBaseline;
      this.hasTokenSnapshot = true;
    }
  }
  async validateResourceURL(server: string | URL, resource?: string) {
    this.check();
    if (
      canonicalMcpEndpoint(server) !== this.endpoint ||
      (resource && canonicalMcpEndpoint(resource) !== this.endpoint)
    )
      throw failed();
    return new URL(this.endpoint);
  }
  async redirectToAuthorization(url: URL) {
    this.check();
    const login = this.login();
    const record = await this.service.read(this.endpoint);
    if (!login) throw new UnauthorizedError('MCP_AUTH_REQUIRED');
    if (login.abort.signal.aborted || !record.discovery) throw failed();
    const metadata = record.discovery.authorizationServerMetadata!;
    const expected = new URL(metadata.authorization_endpoint);
    if (
      url.origin !== expected.origin ||
      url.pathname !== expected.pathname ||
      url.searchParams.get('state') !== login.state ||
      url.searchParams.get('resource') !== this.endpoint ||
      url.searchParams.get('code_challenge_method') !== 'S256'
    )
      throw failed();
    await this.service.openURL(url.href, this.endpoint, login.abort.signal);
  }
  saveCodeVerifier(verifier: string) {
    this.check();
    const login = this.login();
    if (!login || login.consumed) throw failed();
    login.verifier = verifier;
  }
  codeVerifier() {
    this.check();
    const verifier = this.login()?.verifier;
    if (!verifier) throw failed();
    return verifier;
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    const ctx = this.service.currentTokenContext();
    const hasSnapshot = ctx ? ctx.hasBaseline : this.hasTokenSnapshot;
    const snapshot = ctx ? ctx.baseline : this.refreshTokenSnapshot;
    const clearSnapshot = () => {
      if (ctx) {
        ctx.baseline = undefined;
        ctx.hasBaseline = false;
      } else {
        this.refreshTokenSnapshot = undefined;
        this.hasTokenSnapshot = false;
      }
    };
    const login = this.login();
    if (login && (scope === 'all' || scope === 'verifier')) login.verifier = undefined;
    return this.service.update(this.endpoint, this.generation, record => {
      this.observe(record);
      if (scope === 'all' || scope === 'client') delete record.client;
      if (scope === 'all') {
        delete record.tokens;
        delete record.tokenVersion;
        delete record.expiresAt;
        clearSnapshot();
      } else if (scope === 'tokens') {
        const shouldClear =
          !hasSnapshot || (snapshot !== undefined && (!record.tokens || baselinesMatch(record, snapshot)));
        if (!shouldClear) {
          clearSnapshot();
          return false;
        }
        delete record.tokens;
        delete record.tokenVersion;
        delete record.expiresAt;
        clearSnapshot();
      }
      if (scope === 'all' || scope === 'discovery') delete record.discovery;
    });
  }
}
