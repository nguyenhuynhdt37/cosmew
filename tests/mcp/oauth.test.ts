import {afterEach, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CredentialRef, CredentialVault} from '@cosmew/contracts';
import {McpClient, McpOAuthService} from '@cosmew/mcp';
import {FileMcpAuthStore} from '@cosmew/persistence';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const finish of cleanup.splice(0)) finish();
});
class Vault implements CredentialVault {
  values = new Map<string, string>();
  async get(ref: CredentialRef) {
    return ref.kind === 'keyring' ? this.values.get(ref.key) : undefined;
  }
  async set(key: string, secret: string) {
    if (/[\x00-\x20\x7f]/.test(secret)) throw new Error('Vault whitespace');
    this.values.set(key, secret);
  }
  async delete(ref: CredentialRef) {
    if (ref.kind === 'keyring') this.values.delete(ref.key);
  }
}
function fixture(
  options: {
    wrongIssuer?: boolean;
    wrongResource?: boolean;
    noRegistration?: boolean;
    noMetadata?: boolean;
    challengeOnly?: boolean;
    rejectRegistration?: number;
    tokenAuthMethod?: string;
    revoke?: number;
    strictRedirectUri?: boolean;
  } = {},
) {
  let challenge = '';
  let redirect = '';
  let origin = '';
  let tokenCalls = 0;
  let refreshCalls = 0;
  let revocations = 0;
  let registrations = 0;
  let refreshRevoked = false;
  const registeredClients = new Map<string, string[]>();
  const refreshClients = new Map<string, string>();
  const authorizations: {clientId: string | null; redirectUri: string | null}[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource') || url.pathname === '/protected-resource') {
        if (options.challengeOnly && url.pathname !== '/protected-resource') return new Response(null, {status: 404});
        return Response.json({
          resource: options.wrongResource ? `${origin}/other` : `${origin}/mcp`,
          authorization_servers: options.challengeOnly ? [`${origin}/issuer`] : [origin],
        });
      }
      if (url.pathname.startsWith('/.well-known/')) {
        if (
          options.noMetadata ||
          (options.challengeOnly && url.pathname !== '/.well-known/oauth-authorization-server/issuer')
        )
          return new Response(null, {status: 404});
        return Response.json({
          issuer: options.wrongIssuer ? `${origin}/other` : options.challengeOnly ? `${origin}/issuer` : origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          ...(options.noRegistration ? {} : {registration_endpoint: `${origin}/register`}),
          revocation_endpoint: `${origin}/revoke`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: [options.tokenAuthMethod ?? 'none'],
        });
      }
      if (url.pathname === '/register') {
        if (options.rejectRegistration)
          return Response.json(
            {error: 'invalid_client_metadata', error_description: 'PRIVATE_DETAIL'},
            {status: options.rejectRegistration},
          );
        const body = (await request.json()) as {redirect_uris: string[]; token_endpoint_auth_method: string};
        if (options.tokenAuthMethod && body.token_endpoint_auth_method !== options.tokenAuthMethod)
          return Response.json({error: 'invalid_client_metadata'}, {status: 400});
        registrations++;
        const clientId = options.strictRedirectUri ? `fixture-client-${registrations}` : 'fixture-client';
        registeredClients.set(clientId, body.redirect_uris.map(String));
        return Response.json(
          {
            ...body,
            client_id: clientId,
            ...(options.tokenAuthMethod === 'client_secret_basic' ? {client_secret: 'fixture-client-secret'} : {}),
          },
          {status: 201},
        );
      }
      if (url.pathname === '/authorize') {
        const clientId = url.searchParams.get('client_id');
        const redirectUri = url.searchParams.get('redirect_uri');
        authorizations.push({clientId, redirectUri});
        if (
          options.strictRedirectUri &&
          (!clientId || !redirectUri || !registeredClients.get(clientId)?.includes(redirectUri))
        )
          return Response.json({error: 'invalid_redirect_uri'}, {status: 400});
        challenge = url.searchParams.get('code_challenge')!;
        redirect = redirectUri!;
        const callback = new URL(redirect);
        callback.searchParams.set('state', url.searchParams.get('state')!);
        callback.searchParams.set('code', 'fixture-code');
        callback.searchParams.set('iss', options.challengeOnly ? `${origin}/issuer` : origin);
        return Response.redirect(callback.href, 302);
      }
      if (url.pathname === '/token') {
        tokenCalls++;
        const body = new URLSearchParams(await request.text());
        const clientId = body.get('client_id');
        if (
          options.tokenAuthMethod === 'client_secret_basic' &&
          request.headers.get('authorization') !== `Basic ${btoa('fixture-client:fixture-client-secret')}`
        )
          return Response.json({error: 'invalid_client'}, {status: 401});
        if (body.get('resource') !== `${origin}/mcp`) return Response.json({error: 'invalid_target'}, {status: 400});
        if (body.get('grant_type') === 'refresh_token') {
          refreshCalls++;
          const refreshToken = body.get('refresh_token');
          if (
            refreshToken !== 'fixture-refresh-secret' ||
            refreshRevoked ||
            (options.strictRedirectUri && (!clientId || refreshClients.get(refreshToken) !== clientId))
          )
            return Response.json({error: 'invalid_grant'}, {status: 400});
        } else if (
          body.get('redirect_uri') !== redirect ||
          createHash('sha256').update(body.get('code_verifier')!).digest('base64url') !== challenge ||
          (options.strictRedirectUri && (!clientId || !registeredClients.get(clientId)?.includes(redirect)))
        )
          return Response.json({error: 'invalid_grant'}, {status: 400});
        if (options.strictRedirectUri && clientId) {
          refreshRevoked = false;
          refreshClients.set('fixture-refresh-secret', clientId);
        }
        return Response.json({
          access_token:
            body.get('grant_type') === 'refresh_token' ? 'fixture-access-refreshed' : 'fixture-access-secret',
          refresh_token: 'fixture-refresh-secret',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'read write',
        });
      }
      if (url.pathname === '/mcp') {
        if (request.method !== 'POST') return new Response(null, {status: 405});
        if (request.headers.get('authorization') !== 'Bearer fixture-access-refreshed')
          return new Response(null, {
            status: 401,
            headers: {
              'www-authenticate': `Bearer resource_metadata="${origin}${options.challengeOnly ? '/protected-resource' : '/.well-known/oauth-protected-resource/mcp'}"`,
            },
          });
        const rpc = (await request.json()) as {id?: number; method: string};
        if (rpc.id === undefined) return new Response(null, {status: 202});
        const result =
          rpc.method === 'initialize'
            ? {
                protocolVersion: '2025-03-26',
                capabilities: {tools: {}},
                serverInfo: {name: 'oauth-fixture', version: '1'},
              }
            : {tools: []};
        return Response.json({jsonrpc: '2.0', id: rpc.id, result});
      }
      if (url.pathname === '/revoke') {
        revocations++;
        return new Response(null, {status: options.revoke ?? 200});
      }
      return new Response(null, {status: 404});
    },
  });
  origin = server.url.origin;
  cleanup.push(() => server.stop(true));
  return {
    endpoint: `${origin}/mcp`,
    origin,
    authorizations,
    expireRefreshTokens() {
      refreshRevoked = true;
    },
    get registrations() {
      return registrations;
    },
    get tokenCalls() {
      return tokenCalls;
    },
    get refreshCalls() {
      return refreshCalls;
    },
    get revocations() {
      return revocations;
    },
  };
}
function setup(openURL: (url: string) => Promise<void>, extra: {timeoutMs?: number} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-mcp-auth-'));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const vault = new Vault();
  const store = new FileMcpAuthStore(root, vault);
  const secrets: string[] = [];
  const service = new McpOAuthService({store, openURL, registerSecret: value => secrets.push(value), ...extra});
  return {root, vault, store, secrets, service};
}
const browser = async (url: string) => {
  const response = await fetch(url, {redirect: 'manual'});
  await fetch(response.headers.get('location')!);
};

test('fresh login follows the protected-resource metadata from the 401 challenge', async () => {
  const remote = fixture({challengeOnly: true});
  const state = setup(browser);
  await state.service.login(remote.endpoint);
  expect(await state.service.status(remote.endpoint)).toMatchObject({status: 'authorized'});
  expect(remote.tokenCalls).toBe(1);
});

for (const [options, issue, registrationStatus] of [
  [{noRegistration: true}, 'client-registration-required', undefined],
  [{noMetadata: true}, 'metadata-unavailable', undefined],
  [{rejectRegistration: 400}, 'registration-failed', 400],
  [{rejectRegistration: 403}, 'registration-failed', 403],
] as const) {
  test(`OAuth diagnoses ${issue}${registrationStatus ? ` (HTTP ${registrationStatus})` : ''} before browser sign-in`, async () => {
    const remote = fixture(options);
    let opened = false;
    const state = setup(async () => {
      opened = true;
    });
    await expect(state.service.login(remote.endpoint)).rejects.toMatchObject({
      message: 'MCP_OAUTH_FAILED',
      issue,
      registrationStatus,
    });
    expect(opened).toBe(false);
    expect(remote.tokenCalls).toBe(0);
    expect(await state.service.status(remote.endpoint)).toMatchObject({status: 'needs-login', issue});
  });
}

test('dynamic registration negotiates a supported token endpoint auth method', async () => {
  const remote = fixture({tokenAuthMethod: 'client_secret_basic'});
  const state = setup(browser);
  await state.service.login(remote.endpoint);
  expect(await state.service.status(remote.endpoint)).toMatchObject({status: 'authorized'});
  expect(state.secrets).toContain('fixture-client-secret');
  expect(remote.tokenCalls).toBe(1);
});

test('an unsupported token auth method is diagnosed before opening a browser', async () => {
  const remote = fixture({tokenAuthMethod: 'private_key_jwt'});
  let opened = false;
  const state = setup(async () => {
    opened = true;
  });
  await expect(state.service.login(remote.endpoint)).rejects.toMatchObject({issue: 'unsupported-flow'});
  expect(opened).toBe(false);
  expect(remote.tokenCalls).toBe(0);
});

test('real loopback OAuth verifies PKCE, persists only references, refreshes after restart and revokes logout', async () => {
  const remote = fixture();
  const state = setup(browser);
  expect(await state.service.status(remote.endpoint)).toEqual({status: 'needs-login'});
  await state.service.login(remote.endpoint);
  expect(await state.service.status(remote.endpoint)).toEqual({status: 'authorized', scopes: ['read', 'write']});
  const directory = join(state.root, 'mcp-auth');
  const disk = readdirSync(directory)
    .map(name => readFileSync(join(directory, name), 'utf8'))
    .join('');
  expect(disk).not.toContain('fixture-access-secret');
  expect(disk).not.toContain('fixture-refresh-secret');
  expect(disk).not.toContain('read write');
  expect(state.secrets).toContain('fixture-access-secret');
  expect(state.secrets).toContain('fixture-refresh-secret');
  const restarted = new McpOAuthService({
    store: new FileMcpAuthStore(state.root, state.vault),
    openURL: async () => {
      throw new Error('No implicit browser');
    },
  });
  const client = new McpClient({
    endpoint: new URL(remote.endpoint),
    authProvider: restarted.getProvider(remote.endpoint),
    redact: () => '[redacted]',
  });
  try {
    expect(await client.listTools()).toEqual([]);
  } finally {
    await client.close();
  }
  expect(remote.refreshCalls).toBe(1);
  expect(await restarted.logout(remote.endpoint)).toEqual({
    localCleared: true,
    remoteRevoked: true,
    remoteStatus: 'revoked',
  });
  expect(remote.revocations).toBe(2);
  expect(state.vault.values.size).toBe(0);
  expect(await restarted.status(remote.endpoint)).toEqual({status: 'needs-login'});
});

for (const fault of ['state', 'issuer', 'resource', 'denied', 'duplicate'] as const)
  test(`callback rejects ${fault} before any token exchange`, async () => {
    const remote = fixture();
    const state = setup(
      async url => {
        const response = await fetch(url, {redirect: 'manual'});
        const callback = new URL(response.headers.get('location')!);
        if (fault === 'state') callback.searchParams.set('state', 'invalid-state');
        if (fault === 'issuer') callback.searchParams.set('iss', 'https://wrong.example/');
        if (fault === 'resource') callback.searchParams.set('resource', `${remote.origin}/other`);
        if (fault === 'denied') {
          callback.searchParams.delete('code');
          callback.searchParams.set('error', 'access_denied');
          callback.searchParams.set('error_description', 'SECRET_ERROR');
        }
        if (fault === 'duplicate') callback.searchParams.append('state', callback.searchParams.get('state')!);
        expect((await fetch(callback)).status).toBe(400);
      },
      fault === 'state' || fault === 'duplicate' ? {timeoutMs: 120} : {},
    );
    await expect(state.service.login(remote.endpoint)).rejects.toThrow('MCP_OAUTH_FAILED');
    expect(remote.tokenCalls).toBe(0);
  });

test('stray callback with wrong state returns 400 without aborting the pending legitimate login', async () => {
  const remote = fixture();
  const state = setup(async url => {
    const response = await fetch(url, {redirect: 'manual'});
    const legit = new URL(response.headers.get('location')!);
    const stray = new URL(legit.href);
    stray.searchParams.set('state', 'wrong-state-from-stray-tab');
    expect((await fetch(stray)).status).toBe(400);
    const dup = new URL(legit.href);
    dup.searchParams.append('state', legit.searchParams.get('state')!);
    expect((await fetch(dup)).status).toBe(400);
    expect((await fetch(legit)).status).toBe(200);
  });
  await state.service.login(remote.endpoint);
  expect(await state.service.status(remote.endpoint)).toMatchObject({status: 'authorized'});
  expect(remote.tokenCalls).toBe(1);
});

for (const fault of ['wrongIssuer', 'wrongResource'] as const)
  test(`discovery rejects ${fault} before browser or token exchange`, async () => {
    const remote = fixture({[fault]: true});
    let opened = false;
    const state = setup(async () => {
      opened = true;
    });
    await expect(state.service.login(remote.endpoint)).rejects.toThrow('MCP_OAUTH_FAILED');
    expect(opened).toBe(false);
    expect(remote.tokenCalls).toBe(0);
  });

test('cancel and timeout close callback listeners and prevent late exchange', async () => {
  const remote = fixture();
  const abort = new AbortController();
  let callback = '';
  const state = setup(async url => {
    callback = (await fetch(url, {redirect: 'manual'})).headers.get('location')!;
    abort.abort();
  });
  await expect(state.service.login(remote.endpoint, {signal: abort.signal})).rejects.toThrow('MCP_OAUTH_FAILED');
  await expect(fetch(callback)).rejects.toThrow();
  expect(remote.tokenCalls).toBe(0);
  const timed = setup(async () => {}, {timeoutMs: 10});
  await expect(timed.service.login(remote.endpoint)).rejects.toThrow('MCP_OAUTH_FAILED');
});

test('logout reports failed revocation while clearing credentials and fencing old providers', async () => {
  const remote = fixture({revoke: 500});
  const state = setup(browser);
  await state.service.login(remote.endpoint);
  const provider = state.service.getProvider(remote.endpoint);
  const tokens = await provider.tokens();
  expect(await state.service.logout(remote.endpoint)).toEqual({
    localCleared: true,
    remoteRevoked: false,
    remoteStatus: 'failed',
  });
  await expect(provider.saveTokens(tokens!)).rejects.toThrow('MCP_OAUTH_FAILED');
  expect(await state.service.status(remote.endpoint)).toEqual({status: 'needs-login'});
});

test('static bearer credentials are endpoint-bound and clearable', async () => {
  const state = setup(browser);
  await state.service.setBearer('https://example.com/mcp', 'fixture-bearer-secret');
  expect(await state.service.bearer('https://example.com/other')).toBeUndefined();
  expect(await state.service.bearer('https://example.com/mcp')).toBe('fixture-bearer-secret');
  await state.service.clearBearer('https://example.com/mcp');
  expect(await state.service.bearer('https://example.com/mcp')).toBeUndefined();
});

test('auth store refuses symlink directories and symlink records', async () => {
  const state = setup(browser);
  const outside = mkdtempSync(join(tmpdir(), 'cosmew-mcp-outside-'));
  cleanup.push(() => rmSync(outside, {recursive: true, force: true}));
  symlinkSync(outside, join(state.root, 'mcp-auth'));
  await expect(state.store.write('https://example.com/mcp', {})).rejects.toThrow();
  expect(readdirSync(outside)).toEqual([]);
  rmSync(join(state.root, 'mcp-auth'));
  mkdirSync(join(state.root, 'mcp-auth'));
  await state.service.setBearer('https://example.com/mcp', 'fixture-secret');
  const path = join(
    state.root,
    'mcp-auth',
    readdirSync(join(state.root, 'mcp-auth')).find(name => name.endsWith('.json'))!,
  );
  rmSync(path);
  symlinkSync(join(outside, 'target'), path);
  await expect(state.store.read('https://example.com/mcp')).rejects.toThrow();
  await expect(state.store.write('https://example.com/mcp', {})).rejects.toThrow();
  expect(readdirSync(outside)).toEqual([]);
});

test('ambient transport never opens browser or registers a new OAuth client', async () => {
  const remote = fixture();
  let opened = 0;
  const state = setup(async () => {
    opened++;
  });
  const client = new McpClient({
    endpoint: new URL(remote.endpoint),
    authProvider: state.service.getProvider(remote.endpoint),
    redact: () => '[redacted]',
  });
  try {
    await expect(client.listTools()).rejects.toThrow();
  } finally {
    await client.close();
  }
  expect(opened).toBe(0);
  expect(remote.tokenCalls).toBe(0);
});

test('logout cancels pending login and rejects its late callback', async () => {
  const remote = fixture();
  let ready!: () => void;
  const opened = new Promise<void>(resolve => {
    ready = resolve;
  });
  let callback = '';
  const state = setup(async url => {
    callback = (await fetch(url, {redirect: 'manual'})).headers.get('location')!;
    ready();
  });
  const login = state.service.login(remote.endpoint);
  const outcome = login.then(
    () => undefined,
    error => error as Error,
  );
  await opened;
  expect((await state.service.logout(remote.endpoint)).localCleared).toBe(true);
  expect((await outcome)?.message).toBe('MCP_OAUTH_FAILED');
  await expect(fetch(callback)).rejects.toThrow();
  expect(remote.tokenCalls).toBe(0);
  expect(await state.service.status(remote.endpoint)).toEqual({status: 'needs-login'});
});

test('unsupported revocation is explicit and corrupted auth can still be cleared', async () => {
  const remote = fixture();
  const state = setup(browser);
  await state.service.login(remote.endpoint);
  const record = (await state.store.read(remote.endpoint)) as {
    discovery: {authorizationServerMetadata: Record<string, unknown>};
  };
  delete record.discovery.authorizationServerMetadata.revocation_endpoint;
  await state.store.write(remote.endpoint, record);
  expect(await state.service.logout(remote.endpoint)).toEqual({
    localCleared: true,
    remoteRevoked: false,
    remoteStatus: 'unsupported',
  });
  await state.store.write(remote.endpoint, {
    ...((await state.store.read(remote.endpoint)) as object),
    endpoint: remote.endpoint,
    tokens: {access_token: 'malformed-secret'},
  });
  expect(await state.service.logout(remote.endpoint)).toEqual({
    localCleared: true,
    remoteRevoked: false,
    remoteStatus: 'failed',
  });
  expect(state.vault.values.size).toBe(0);
});

test('HTTP OAuth scopes configured headers to MCP origin while preserving generated Basic client authentication', async () => {
  const endpoint = 'https://good.example/mcp';
  const issuer = 'https://auth.example/';
  const configured = 'configured-secret-value';
  let crossOrigin = 0;
  let sawBasic = false;
  const state = setup(async () => {
    throw new Error('No browser');
  });
  const provider = state.service.getProvider(endpoint);
  await provider.saveDiscoveryState!({
    authorizationServerUrl: issuer,
    resourceMetadata: {resource: endpoint},
    authorizationServerMetadata: {
      issuer,
      authorization_endpoint: `${issuer}authorize`,
      token_endpoint: `${issuer}token`,
      response_types_supported: ['code'],
      token_endpoint_auth_methods_supported: ['client_secret_basic'],
    },
  });
  await provider.saveClientInformation!({client_id: 'fixture-client', client_secret: 'oauth-client-secret', issuer});
  await provider.saveTokens({
    access_token: 'expired-access-token',
    refresh_token: 'fixture-refresh-secret',
    token_type: 'Bearer',
    issuer,
  });
  const fetchFixture: typeof fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers);
      if (url.origin !== 'https://good.example') {
        crossOrigin++;
        expect([...headers.values()].join(' ')).not.toContain(configured);
        expect(headers.has('x-api-key')).toBe(false);
        expect(headers.has('cookie')).toBe(false);
        if (url.pathname === '/token') {
          sawBasic =
            headers.get('authorization') ===
            `Basic ${Buffer.from('fixture-client:oauth-client-secret').toString('base64')}`;
          return Response.json({
            access_token: 'fixture-access-refreshed',
            refresh_token: 'fixture-refresh-secret',
            token_type: 'Bearer',
          });
        }
        return new Response(null, {status: 404});
      }
      expect(headers.get('x-api-key')).toBe(configured);
      if (headers.get('authorization') !== 'Bearer fixture-access-refreshed')
        return new Response(null, {
          status: 401,
          headers: {'www-authenticate': 'Bearer resource_metadata="https://metadata.example/resource"'},
        });
      const rpc = JSON.parse(String(init?.body)) as {id?: number; method: string};
      if (rpc.id === undefined) return new Response(null, {status: 202});
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result:
          rpc.method === 'initialize'
            ? {protocolVersion: '2025-03-26', capabilities: {tools: {}}, serverInfo: {name: 'fixture', version: '1'}}
            : {tools: []},
      });
    },
    {preconnect: fetch.preconnect},
  );
  const client = new McpClient({
    endpoint: new URL(endpoint),
    headers: {Authorization: `Bearer ${configured}`, 'X-API-Key': configured, Cookie: `session=${configured}`},
    authProvider: provider,
    fetch: fetchFixture,
    oauthLookup: async () => [{address: '93.184.216.34', family: 4}],
    redact: value => value,
  });
  try {
    expect(await client.listTools()).toEqual([]);
  } finally {
    await client.close();
  }
  expect(crossOrigin).toBeGreaterThan(0);
  expect(sawBasic).toBe(true);
});

for (const target of [
  'http://169.254.169.254/',
  'https://169.254.169.254/',
  'http://127.0.0.1/',
  'https://127.0.0.1/',
  'https://private.example/',
])
  test(`OAuth discovery denies unsafe target before fetch: ${target}`, async () => {
    const endpoint = 'https://good.example/mcp';
    const calls: string[] = [];
    const state = setup(async () => {
      throw new Error('No browser');
    });
    const service = new McpOAuthService({
      store: state.store,
      openURL: async () => {
        throw new Error('No browser');
      },
      lookup: async hostname => [{address: hostname === 'private.example' ? '10.0.0.1' : '93.184.216.34', family: 4}],
      fetch: async input => {
        const url = new URL(input);
        calls.push(url.href);
        if (url.hostname !== 'good.example') throw new Error('UNSAFE_TARGET_FETCHED');
        return Response.json({resource: endpoint, authorization_servers: [target]});
      },
    });
    await expect(service.login(endpoint)).rejects.toThrow('MCP_OAUTH_FAILED');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(url => new URL(url).hostname === 'good.example')).toBe(true);
  });

test('HTTP401 resource_metadata private target is denied before fetch', async () => {
  const calls: string[] = [];
  const endpoint = 'https://good.example/mcp';
  const state = setup(async () => {});
  const fetchFixture: typeof fetch = Object.assign(
    async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push(url.href);
      if (url.origin !== 'https://good.example') throw new Error('UNSAFE_TARGET_FETCHED');
      return new Response(null, {
        status: 401,
        headers: {'www-authenticate': 'Bearer resource_metadata="https://169.254.169.254/metadata"'},
      });
    },
    {preconnect: fetch.preconnect},
  );
  const client = new McpClient({
    endpoint: new URL(endpoint),
    authProvider: state.service.getProvider(endpoint),
    fetch: fetchFixture,
    oauthLookup: async () => [{address: '93.184.216.34', family: 4}],
    redact: value => value,
  });
  try {
    await expect(client.listTools()).rejects.toThrow();
  } finally {
    await client.close();
  }
  expect(calls.every(url => new URL(url).origin === 'https://good.example')).toBe(true);
});

test('HTTP401 cross-origin resource discovery never receives configured credential headers', async () => {
  const endpoint = 'https://good.example/mcp';
  const secret = 'configured-private-api-key';
  const foreign: string[] = [];
  const state = setup(async () => {});
  const fetchFixture: typeof fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers);
      if (url.origin === 'https://good.example')
        return new Response(null, {
          status: 401,
          headers: {'www-authenticate': 'Bearer resource_metadata="https://metadata.example/resource"'},
        });
      foreign.push(url.href);
      expect([...headers.values()].join(' ')).not.toContain(secret);
      expect(headers.has('authorization')).toBe(false);
      expect(headers.has('x-api-key')).toBe(false);
      if (url.origin === 'https://metadata.example')
        return Response.json({resource: endpoint, authorization_servers: ['https://auth.example/']});
      return Response.json({
        issuer: 'https://auth.example/',
        authorization_endpoint: 'https://auth.example/authorize',
        token_endpoint: 'https://auth.example/token',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      });
    },
    {preconnect: fetch.preconnect},
  );
  const client = new McpClient({
    endpoint: new URL(endpoint),
    headers: {Authorization: `Bearer ${secret}`, 'X-API-Key': secret},
    authProvider: state.service.getProvider(endpoint),
    fetch: fetchFixture,
    oauthLookup: async () => [{address: '93.184.216.34', family: 4}],
    redact: value => value,
  });
  try {
    await expect(client.listTools()).rejects.toThrow();
  } finally {
    await client.close();
  }
  expect(foreign).toContain('https://metadata.example/resource');
  expect(foreign.some(url => new URL(url).hostname === 'auth.example')).toBe(true);
});

test('persistent logout epoch fences refresh in another store and service instance', async () => {
  const remote = fixture();
  const state = setup(browser);
  await state.service.login(remote.endpoint);
  const secondStore = new FileMcpAuthStore(state.root, state.vault);
  const second = new McpOAuthService({store: secondStore, openURL: browser});
  const provider = second.getProvider(remote.endpoint);
  const tokens = await provider.tokens();
  const stale = await secondStore.read(remote.endpoint);
  await state.service.logout(remote.endpoint);
  await expect(provider.saveTokens(tokens!)).rejects.toThrow('MCP_OAUTH_FAILED');
  await expect(secondStore.write(remote.endpoint, stale)).rejects.toThrow();
  expect(await second.status(remote.endpoint)).toEqual({status: 'needs-login'});
  expect(state.vault.values.size).toBe(0);
});

test('cross-instance logout waits for vault write lock then clears the published record', async () => {
  const state = setup(browser);
  const endpoint = 'https://good.example/mcp';
  await state.service.setBearer(endpoint, 'initial-secret');
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => {
    entered = resolve;
  });
  let resume!: () => void;
  const released = new Promise<void>(resolve => {
    resume = resolve;
  });
  const originalSet = state.vault.set.bind(state.vault);
  state.vault.set = async (key, value) => {
    entered();
    await released;
    await originalSet(key, value);
  };
  const second = new McpOAuthService({store: new FileMcpAuthStore(state.root, state.vault), openURL: browser});
  const saving = second.setBearer(endpoint, 'replacement-secret');
  await waiting;
  const logout = state.service.logout(endpoint);
  resume();
  await saving;
  expect((await logout).localCleared).toBe(true);
  expect(await second.bearer(endpoint)).toBeUndefined();
  expect(state.vault.values.size).toBe(0);
});

test('pinned OAuth wire options retain public hostname and reuse only the validated DNS answer', async () => {
  const {pinnedMcpOAuthFetch} = await import('../../packages/mcp/src/oauth/network');
  const {EventEmitter} = await import('node:events');
  const root = new URL('https://good.example/mcp');
  const target = new URL('https://auth.example/token');
  let dnsCalls = 0;
  let wireCalls = 0;
  const wire = ((
    url: URL,
    options: {
      agent: boolean;
      servername: string;
      signal: AbortSignal;
      lookup(hostname: string, options: {all: boolean}, callback: (...args: unknown[]) => void): void;
    },
    response: (stream: unknown) => void,
  ) => {
    wireCalls++;
    expect(url.hostname).toBe('auth.example');
    expect(options.agent).toBe(false);
    expect(options.servername).toBe('auth.example');
    options.lookup('auth.example', {all: true}, (error, addresses) => {
      expect(error).toBeNull();
      expect(addresses).toEqual([{address: '93.184.216.34', family: 4}]);
    });
    options.lookup('auth.example', {all: false}, (error, address, family) => {
      expect(error).toBeNull();
      expect(address).toBe('93.184.216.34');
      expect(family).toBe(4);
    });
    const request = Object.assign(new EventEmitter(), {
      end(body: string) {
        expect(body).toBe('grant_type=refresh_token');
        const stream = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: {'content-type': 'application/json'},
        });
        response(stream);
        stream.emit('data', Buffer.from('{"ok":true}'));
        stream.emit('end');
      },
    });
    return request;
  }) as unknown as typeof import('node:https').request;
  const pending = pinnedMcpOAuthFetch(
    root,
    target,
    {method: 'POST', body: new URLSearchParams({grant_type: 'refresh_token'})},
    async () => {
      dnsCalls++;
      return [{address: dnsCalls === 1 ? '93.184.216.34' : '169.254.169.254', family: 4}];
    },
    wire,
  );
  for (let turn = 0; turn < 12 && !wireCalls; turn++) await Promise.resolve();
  expect(wireCalls).toBe(1);
  const response = await pending;
  expect(await response.json()).toEqual({ok: true});
  expect(dnsCalls).toBe(1);
  expect(wireCalls).toBe(1);
});

test('SIGKILL releases a writer kernel lock before another process logout', async () => {
  const state = setup(browser);
  const endpoint = 'https://good.example/mcp';
  const processFixture = Bun.spawn(
    [process.execPath, '--config=/dev/null', '--no-env-file', 'tests/fixtures/mcp-auth-lock.ts', state.root],
    {cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe'},
  );
  try {
    const reader = processFixture.stdout.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('vault-write-locked');
    processFixture.kill('SIGKILL');
    await processFixture.exited;
    await reader.cancel();
    await state.store.delete(endpoint);
    expect(await state.service.status(endpoint)).toEqual({status: 'needs-login'});
  } finally {
    processFixture.kill('SIGKILL');
    await processFixture.exited;
  }
});

test('aborting a pending DNS lookup settles without invoking the OAuth wire factory', async () => {
  const {pinnedMcpOAuthFetch} = await import('../../packages/mcp/src/oauth/network');
  const abort = new AbortController();
  let entered!: () => void;
  const lookupStarted = new Promise<void>(resolve => {
    entered = resolve;
  });
  let wireCalls = 0;
  const wire = (() => {
    wireCalls++;
    throw new Error('Unexpected wire request');
  }) as unknown as typeof import('node:https').request;
  const pending = pinnedMcpOAuthFetch(
    new URL('https://good.example/mcp'),
    new URL('https://auth.example/token'),
    {signal: abort.signal},
    async () => {
      entered();
      return new Promise(() => {});
    },
    wire,
  );
  await lookupStarted;
  abort.abort();
  await expect(pending).rejects.toThrow('MCP_OAUTH_NETWORK_DENIED');
  expect(wireCalls).toBe(0);
});

test('re-login after dynamic registration registers a new client for the new ephemeral callback port', async () => {
  const remote = fixture({strictRedirectUri: true});
  const state = setup(async url => {
    const response = await fetch(url, {redirect: 'manual'});
    expect(response.status).toBe(302);
    await fetch(response.headers.get('location')!);
  });
  await state.service.login(remote.endpoint);
  expect(remote.registrations).toBe(1);
  expect(await state.service.status(remote.endpoint)).toMatchObject({status: 'authorized'});

  remote.expireRefreshTokens();
  await state.service.login(remote.endpoint);

  expect(remote.registrations).toBe(2);
  expect(remote.authorizations).toHaveLength(2);
  expect(remote.authorizations[0]!.redirectUri).not.toBe(remote.authorizations[1]!.redirectUri);
  expect(remote.authorizations[0]!.clientId).not.toBe(remote.authorizations[1]!.clientId);
  expect(await state.service.status(remote.endpoint)).toMatchObject({status: 'authorized'});

  const client = new McpClient({
    endpoint: new URL(remote.endpoint),
    authProvider: state.service.getProvider(remote.endpoint),
    redact: () => '[redacted]',
  });
  try {
    expect(await client.listTools()).toEqual([]);
  } finally {
    await client.close();
  }
  expect(remote.registrations).toBe(2);
  expect(remote.refreshCalls).toBe(2);
});

test('validateMcpOAuthFetchTarget prefers direct public IPv4 on dual-stack DNS64 and allows public NAT64', async () => {
  const {validateMcpOAuthFetchTarget} = await import('../../packages/mcp/src/oauth/network');
  const root = new URL('https://13f.ai/api/mcp');
  const dualStack = await validateMcpOAuthFetchTarget(root, root, async () => [
    {address: '64:ff9b::d8c6:4f01', family: 6},
    {address: '216.198.79.1', family: 4},
  ]);
  expect(dualStack).toEqual({address: '216.198.79.1', family: 4});

  const pureNat64Hex = await validateMcpOAuthFetchTarget(root, root, async () => [
    {address: '64:ff9b::d8c6:4f01', family: 6},
  ]);
  expect(pureNat64Hex).toEqual({address: '64:ff9b::d8c6:4f01', family: 6});

  const pureNat64Dotted = await validateMcpOAuthFetchTarget(root, root, async () => [
    {address: '64:ff9b::216.198.79.1', family: 6},
  ]);
  expect(pureNat64Dotted).toEqual({address: '64:ff9b::216.198.79.1', family: 6});
});

for (const [label, targetUrl, resolved] of [
  ['NAT64 loopback', 'https://good.example/mcp', [{address: '64:ff9b::7f00:1', family: 6}]],
  ['NAT64 RFC1918', 'https://good.example/mcp', [{address: '64:ff9b::a00:1', family: 6}]],
  ['NAT64 link-local', 'https://good.example/mcp', [{address: '64:ff9b::a9fe:a9fe', family: 6}]],
  ['NAT64 CGNAT', 'https://good.example/mcp', [{address: '64:ff9b::6440:1', family: 6}]],
  ['NAT64 benchmark', 'https://good.example/mcp', [{address: '64:ff9b::c612:1', family: 6}]],
  ['NAT64 6to4 relay', 'https://good.example/mcp', [{address: '64:ff9b::c058:6301', family: 6}]],
  ['local-use NAT64 64:ff9b:1::/48', 'https://good.example/mcp', [{address: '64:ff9b:1::d8c6:4f01', family: 6}]],
  [
    'mixed NAT64-private and public DNS',
    'https://good.example/mcp',
    [
      {address: '64:ff9b::7f00:1', family: 6},
      {address: '216.198.79.1', family: 4},
    ],
  ],
  ['literal NAT64 IPv6 URL', 'https://[64:ff9b::d8c6:4f01]/mcp', []],
] as const) {
  test(`validateMcpOAuthFetchTarget rejects ${label}`, async () => {
    const {validateMcpOAuthFetchTarget} = await import('../../packages/mcp/src/oauth/network');
    const target = new URL(targetUrl);
    await expect(validateMcpOAuthFetchTarget(target, target, async () => [...resolved])).rejects.toThrow(
      'MCP_OAUTH_NETWORK_DENIED',
    );
  });
}

for (const code of ['ENOTFOUND', 'ECONNREFUSED'] as const) {
  test(`login surfaces transient ${code} network error instead of metadata-unavailable`, async () => {
    const state = setup(async () => {});
    const endpoint = 'https://unreachable.example/mcp';
    const service = new McpOAuthService({
      store: state.store,
      openURL: async () => {},
      lookup: async () => {
        const error = Object.assign(new Error(`Socket failure: ${code}`), {code});
        throw error;
      },
    });
    await expect(service.login(endpoint)).rejects.toThrow('Could not reach the MCP server');
    expect(await service.status(endpoint)).toEqual({status: 'needs-login'});
  });
}

test('pinnedMcpOAuthFetch falls back from refused IPv6 to validated IPv4 with a single DNS lookup', async () => {
  const {pinnedMcpOAuthFetch} = await import('../../packages/mcp/src/oauth/network');
  const {EventEmitter} = await import('node:events');
  const root = new URL('https://mcp.sentry.dev/mcp');
  const target = new URL('https://mcp.sentry.dev/oauth/register');
  let dnsCalls = 0;
  const attempted: string[] = [];

  const wire = ((
    _url: URL,
    options: {
      servername?: string;
      lookup?: (
        hostname: string,
        opts: {all?: boolean},
        cb: (error: Error | null, address: string | {address: string; family: number}[], family?: number) => void,
      ) => void;
    },
    response: (
      stream: InstanceType<typeof EventEmitter> & {statusCode?: number; headers: Record<string, string>},
    ) => void,
  ) => {
    expect(options.servername).toBe('mcp.sentry.dev');
    let selected = '';
    options.lookup?.('mcp.sentry.dev', {}, (_err, addr) => {
      selected = String(addr);
    });
    attempted.push(selected);
    const request = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        if (err) request.emit('error', err);
      },
      end() {
        if (selected.includes(':')) {
          queueMicrotask(() => request.emit('error', Object.assign(new Error('refused'), {code: 'ECONNREFUSED'})));
          return;
        }
        const stream = Object.assign(new EventEmitter(), {
          statusCode: 201,
          headers: {'content-type': 'application/json'},
        });
        response(stream);
        stream.emit('data', Buffer.from('{"client_id":"ok"}'));
        stream.emit('end');
      },
    });
    return request;
  }) as unknown as typeof import('node:https').request;

  const res = await pinnedMcpOAuthFetch(
    root,
    target,
    {method: 'POST', body: '{}'},
    async () => {
      dnsCalls += 1;
      return [
        {address: '2606:4700::6812:1e59', family: 6},
        {address: '2606:4700::6812:1f59', family: 6},
        {address: '104.18.31.89', family: 4},
        {address: '104.18.30.89', family: 4},
      ];
    },
    wire,
  );
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({client_id: 'ok'});
  expect(dnsCalls).toBe(1);
  // Interleaving tries the first IPv6, then immediately falls back to the first validated IPv4.
  expect(attempted).toEqual(['2606:4700::6812:1e59', '104.18.31.89']);
});

test('pinnedMcpOAuthFetch never retries a second address after receiving HTTP response headers', async () => {
  const {pinnedMcpOAuthFetch} = await import('../../packages/mcp/src/oauth/network');
  const {EventEmitter} = await import('node:events');
  const root = new URL('https://mcp.sentry.dev/mcp');
  const attempted: string[] = [];

  const wire = ((
    _url: URL,
    options: {
      lookup?: (
        hostname: string,
        opts: {all?: boolean},
        cb: (error: Error | null, address: string | {address: string; family: number}[], family?: number) => void,
      ) => void;
    },
    response: (
      stream: InstanceType<typeof EventEmitter> & {statusCode?: number; headers: Record<string, string>},
    ) => void,
  ) => {
    let selected = '';
    options.lookup?.('mcp.sentry.dev', {}, (_err, addr) => {
      selected = String(addr);
    });
    attempted.push(selected);
    const request = Object.assign(new EventEmitter(), {
      destroy() {},
      end() {
        const stream = Object.assign(new EventEmitter(), {
          statusCode: 302,
          headers: {location: 'https://evil.example/'},
        });
        response(stream);
        stream.emit('end');
      },
    });
    return request;
  }) as unknown as typeof import('node:https').request;

  await expect(
    pinnedMcpOAuthFetch(
      root,
      root,
      {method: 'POST'},
      async () => [
        {address: '2606:4700::6812:1e59', family: 6},
        {address: '104.18.31.89', family: 4},
      ],
      wire,
    ),
  ).rejects.toThrow('MCP_OAUTH_REDIRECT_DENIED');
  expect(attempted).toEqual(['2606:4700::6812:1e59']);
});

test('pinnedMcpOAuthFetch keeps connected POST alive past connect slice and never retries a second IP after connect', async () => {
  const {pinnedMcpOAuthFetch} = await import('../../packages/mcp/src/oauth/network');
  const {EventEmitter} = await import('node:events');
  const root = new URL('https://auth.example/mcp');
  const target = new URL('https://auth.example/token');

  // 1. Slow server after secureConnect (> connectTimeoutMs ~50ms with 600 validated IPs) is NOT aborted or retried.
  const manyAddresses = Array.from({length: 600}, (_, index) => ({
    address: `93.184.${Math.floor(index / 250) + 1}.${(index % 250) + 1}`,
    family: 4,
  }));
  const slowAttempted: string[] = [];
  const slowWire = ((
    _url: URL,
    options: {
      lookup?: (
        hostname: string,
        opts: {all?: boolean},
        cb: (error: Error | null, address: string | {address: string; family: number}[], family?: number) => void,
      ) => void;
    },
    response: (
      stream: InstanceType<typeof EventEmitter> & {statusCode?: number; headers: Record<string, string>},
    ) => void,
  ) => {
    let selected = '';
    options.lookup?.('auth.example', {}, (_err, addr) => {
      selected = String(addr);
    });
    slowAttempted.push(selected);
    const socket = Object.assign(new EventEmitter(), {connecting: true});
    const request = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        if (err) request.emit('error', err);
      },
      end() {
        queueMicrotask(() => {
          request.emit('socket', socket);
          socket.connecting = false;
          socket.emit('secureConnect');
        });
        setTimeout(() => {
          const stream = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers: {'content-type': 'application/json'},
          });
          response(stream);
          stream.emit('data', Buffer.from('{"access_token":"slow-ok"}'));
          stream.emit('end');
        }, 150);
      },
    });
    return request;
  }) as unknown as typeof import('node:https').request;

  const slowRes = await pinnedMcpOAuthFetch(
    root,
    target,
    {method: 'POST', body: 'grant_type=authorization_code'},
    async () => manyAddresses,
    slowWire,
  );
  expect(slowRes.status).toBe(200);
  expect(await slowRes.json()).toEqual({access_token: 'slow-ok'});
  expect(slowAttempted).toEqual(['93.184.1.1']);

  // 2. Post-connect ECONNRESET on POST must NOT fall back to IP #2 (prevents duplicate non-idempotent POST).
  const resetAttempted: string[] = [];
  const resetWire = ((
    _url: URL,
    options: {
      lookup?: (
        hostname: string,
        opts: {all?: boolean},
        cb: (error: Error | null, address: string | {address: string; family: number}[], family?: number) => void,
      ) => void;
    },
  ) => {
    let selected = '';
    options.lookup?.('auth.example', {}, (_err, addr) => {
      selected = String(addr);
    });
    resetAttempted.push(selected);
    const socket = Object.assign(new EventEmitter(), {connecting: true});
    const request = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        if (err) request.emit('error', err);
      },
      end() {
        queueMicrotask(() => {
          request.emit('socket', socket);
          socket.connecting = false;
          socket.emit('secureConnect');
          request.emit('error', Object.assign(new Error('post-connect reset'), {code: 'ECONNRESET'}));
        });
      },
    });
    return request;
  }) as unknown as typeof import('node:https').request;

  await expect(
    pinnedMcpOAuthFetch(
      root,
      target,
      {method: 'POST', body: 'grant_type=authorization_code'},
      async () => [
        {address: '2606:4700::6812:1e59', family: 6},
        {address: '104.18.31.89', family: 4},
      ],
      resetWire,
    ),
  ).rejects.toThrow('post-connect reset');
  expect(resetAttempted).toEqual(['2606:4700::6812:1e59']);
});

test('pinnedMcpOAuthFetch rejects 3xx redirect immediately at response headers without reading body', async () => {
  const {pinnedMcpOAuthFetch} = await import('../../packages/mcp/src/oauth/network');
  const {EventEmitter} = await import('node:events');
  const root = new URL('https://auth.example/mcp');
  const attempted: string[] = [];
  let destroyedWith: Error | undefined;
  let dataListenersAfterHeaders = -1;
  let endListenersAfterHeaders = -1;

  const wire = ((
    _url: URL,
    options: {
      lookup?: (
        hostname: string,
        opts: {all?: boolean},
        cb: (error: Error | null, address: string | {address: string; family: number}[], family?: number) => void,
      ) => void;
    },
    response: (
      stream: InstanceType<typeof EventEmitter> & {statusCode?: number; headers: Record<string, string>},
    ) => void,
  ) => {
    let selected = '';
    options.lookup?.('auth.example', {}, (_err, addr) => {
      selected = String(addr);
    });
    attempted.push(selected);
    const request = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        destroyedWith = err;
      },
      end() {
        const stream = Object.assign(new EventEmitter(), {
          statusCode: 307,
          headers: {location: 'https://evil.example/steal'},
        });
        response(stream);
        dataListenersAfterHeaders = stream.listenerCount('data');
        endListenersAfterHeaders = stream.listenerCount('end');
        // Never emit data or end: the request must already have settled on headers alone.
      },
    });
    return request;
  }) as unknown as typeof import('node:https').request;

  await expect(
    pinnedMcpOAuthFetch(
      root,
      root,
      {method: 'POST'},
      async () => [
        {address: '2606:4700::6812:1e59', family: 6},
        {address: '104.18.31.89', family: 4},
      ],
      wire,
    ),
  ).rejects.toThrow('MCP_OAUTH_REDIRECT_DENIED');
  expect(attempted).toEqual(['2606:4700::6812:1e59']);
  expect(destroyedWith?.message).toBe('MCP_OAUTH_REDIRECT_DENIED');
  expect(dataListenersAfterHeaders).toBe(0);
  expect(endListenersAfterHeaders).toBe(0);
});

test('localhost loopback targets include ::1 fallback for IPv6-only local OAuth servers', async () => {
  const {validateMcpOAuthFetchTargets} = await import('../../packages/mcp/src/oauth/network-addresses');
  const {pinnedMcpOAuthFetch} = await import('../../packages/mcp/src/oauth/network');
  const {EventEmitter} = await import('node:events');
  const root = new URL('http://localhost:4123/mcp');
  const target = new URL('http://localhost:4123/token');

  expect(await validateMcpOAuthFetchTargets(root, target)).toEqual([
    {address: '127.0.0.1', family: 4},
    {address: '::1', family: 6},
  ]);

  const attempted: string[] = [];
  const wire = ((
    _url: URL,
    options: {
      lookup?: (
        hostname: string,
        opts: {all?: boolean},
        cb: (error: Error | null, address: string | {address: string; family: number}[], family?: number) => void,
      ) => void;
    },
    response: (
      stream: InstanceType<typeof EventEmitter> & {statusCode?: number; headers: Record<string, string>},
    ) => void,
  ) => {
    let selected = '';
    options.lookup?.('localhost', {}, (_err, addr) => {
      selected = String(addr);
    });
    attempted.push(selected);
    const request = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        if (err) request.emit('error', err);
      },
      end() {
        if (selected === '127.0.0.1') {
          queueMicrotask(() => request.emit('error', Object.assign(new Error('refused'), {code: 'ECONNREFUSED'})));
          return;
        }
        const stream = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: {'content-type': 'application/json'},
        });
        response(stream);
        stream.emit('data', Buffer.from('{"loopback":"ipv6"}'));
        stream.emit('end');
      },
    });
    return request;
  }) as unknown as typeof import('node:https').request;

  const res = await pinnedMcpOAuthFetch(root, target, {method: 'GET'}, undefined, wire);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({loopback: 'ipv6'});
  expect(attempted).toEqual(['127.0.0.1', '::1']);
});
