import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CONTRACT_VERSION,
  WEB_SEARCH_PROVIDERS,
  credentialRefSchema,
  emptyWebSearchStatus,
  type CredentialRef,
  type CredentialVault,
  type WebSearchProviderPreference,
} from '@cosmew/contracts';
import {WebSearchClient, selectSearchProvider} from '@cosmew/mcp';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  decodeWireValue,
  encodeWireValue,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteStateSnapshot,
} from '@cosmew/sdk';
import {Redactor, SecureVault, fileKeyEncryptedEntryOpener} from '@cosmew/security';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {FileAppearanceStore} from '../../apps/cli/src/config/user-settings';
import {WebSearchService, webSearchVaultKey} from '../../apps/cli/src/providers/web-search-service';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class MemoryVault implements CredentialVault {
  readonly store = new Map<string, string>();
  async get(ref: CredentialRef): Promise<string | undefined> {
    return ref.kind === 'keyring' ? this.store.get(ref.key) : undefined;
  }
  async set(key: string, secret: string): Promise<void> {
    this.store.set(key, secret);
  }
  async delete(ref: CredentialRef): Promise<void> {
    if (ref.kind === 'keyring') this.store.delete(ref.key);
  }
}

function asFetch(fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>): typeof fetch {
  return fn as unknown as typeof fetch;
}

function createInMemoryBridge(transformReply?: (msg: RemoteBackendMessage) => RemoteBackendMessage) {
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  return {
    hostTransport: {
      send: (message: RemoteBackendMessage) => {
        const out = transformReply ? transformReply(message) : message;
        replies.forEach(listener => listener(out));
      },
      onMessage(listener: (message: RemoteClientMessage) => void) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
    },
    clientTransport: {
      send: (message: RemoteClientMessage) => requests.forEach(listener => listener(message)),
      onMessage(listener: (message: RemoteBackendMessage) => void) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onExit: () => () => {},
      close: () => replies.clear(),
    },
  };
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, {recursive: true, force: true});
  }
});

describe('Contract 1.117 — Web Search configuration, SecureVault storage & Remote IPC', () => {
  test('CONTRACT_VERSION is 1.117 and selectSearchProvider respects explicit preference over env priority', () => {
    expect(CONTRACT_VERSION).toBe('1.117');
    const keys = {EXA_API_KEY: 'exa-secret', TAVILY_API_KEY: 'tvly-secret'};
    expect(selectSearchProvider(keys, 'auto')).toBe('exa');
    expect(selectSearchProvider(keys, 'tavily')).toBe('tavily');
    expect(selectSearchProvider({}, 'firecrawl')).toBe('firecrawl');
    expect(selectSearchProvider({}, 'auto')).toBe('exa');
  });

  test('WebSearchService stores keys only in SecureVault, redacts secrets, enforces Vault > Env precedence, and hot-reloads', async () => {
    const stateDir = makeTempDir('cosmew-web-search-');
    const preferences = new FileAppearanceStore({stateDirectory: stateDir});
    const vault = new MemoryVault();
    const redactor = new Redactor();

    const seenHeaders: Array<{url: string; auth: string | null}> = [];
    const fakeFetch = asFetch(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seenHeaders.push({url, auth: headers.get('authorization')});
      return new Response(
        JSON.stringify({
          results: [{url: 'https://cosmew.itup.io.vn', title: 'Cosmew', content: 'Result snippet'}],
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );
    });

    const service = new WebSearchService({
      vault,
      redactor,
      preferences,
      env: {TAVILY_API_KEY: 'tvly-env-key-123456'},
      fetch: fakeFetch,
    });
    await service.ensureHydrated();

    // Ban đầu dùng Tavily từ biến môi trường (auto -> tavily khi chưa có Exa key).
    expect(service.status().activeProvider).toBe('tavily');
    expect(service.status().activeKeySource).toBe('env');
    expect(service.endpoint).toBe('https://api.tavily.com/search');

    // Lưu key mới vào SecureVault -> ưu tiên Vault > Env và không ghi key vào settings.json.
    const vaultSecret = 'tvly-vault-super-secret-999999';
    const updated = await service.update({
      preference: 'tavily',
      setKey: {provider: 'tavily', apiKey: vaultSecret},
    });
    expect(updated.activeProvider).toBe('tavily');
    expect(updated.activeKeySource).toBe('vault');
    expect(vault.store.get(webSearchVaultKey('tavily'))).toBe(vaultSecret);
    expect(JSON.stringify(updated)).not.toContain(vaultSecret);
    expect(JSON.stringify(updated)).not.toContain('tvly-env-key-123456');

    const rawSettings = readFileSync(join(stateDir, 'settings.json'), 'utf8');
    expect(rawSettings).toContain('"provider": "tavily"');
    expect(rawSettings).not.toContain(vaultSecret);
    expect(redactor.text(`leak ${vaultSecret}`)).not.toContain(vaultSecret);

    // Chạy test() và search() xác nhận gửi đúng Bearer key từ vault.
    const testResult = await service.test('tavily');
    expect(testResult.ok).toBe(true);
    expect(testResult.keySource).toBe('vault');
    expect(testResult.resultCount).toBe(1);
    expect(seenHeaders.at(-1)).toEqual({
      url: 'https://api.tavily.com/search',
      auth: `Bearer ${vaultSecret}`,
    });

    // Xóa key khỏi vault -> tự quay về dùng key từ env và giữ nguyên hoạt động.
    const cleared = await service.update({clearKey: 'tavily'});
    expect(cleared.activeKeySource).toBe('env');
    expect(vault.store.has(webSearchVaultKey('tavily'))).toBe(false);

    await service.search('hello', 1);
    expect(seenHeaders.at(-1)?.auth).toBe('Bearer tvly-env-key-123456');

    // Khởi tạo lại service từ đĩa & vault -> khôi phục đúng preference và vault key.
    await service.update({setKey: {provider: 'tavily', apiKey: vaultSecret}, preference: 'tavily'});
    const reloaded = new WebSearchService({
      vault,
      redactor: new Redactor(),
      preferences: new FileAppearanceStore({stateDirectory: stateDir}),
      env: {},
      fetch: fakeFetch,
    });
    await reloaded.ensureHydrated();
    expect(reloaded.status().preference).toBe('tavily');
    expect(reloaded.status().activeKeySource).toBe('vault');
    await service.close();
    await reloaded.close();
  });

  test('WebSearchService persists, hydrates, and clears API keys through real SecureVault with valid UUID keyring keys', async () => {
    const seenKeys = new Set<string>();
    for (const provider of WEB_SEARCH_PROVIDERS) {
      const vaultKey = webSearchVaultKey(provider);
      expect(() => credentialRefSchema.parse({kind: 'keyring', key: vaultKey})).not.toThrow();
      expect(webSearchVaultKey(provider)).toBe(vaultKey);
      expect(seenKeys.has(vaultKey)).toBe(false);
      seenKeys.add(vaultKey);
    }

    const stateDir = makeTempDir('cosmew-web-search-real-vault-');
    const preferences = new FileAppearanceStore({stateDirectory: stateDir});
    const redactor = new Redactor();
    const vault = new SecureVault(redactor, {}, fileKeyEncryptedEntryOpener(stateDir));

    const seenUrls: string[] = [];
    const fakeFetch = asFetch(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.startsWith('https://api.tavily.com/search')) {
        return new Response(
          JSON.stringify({results: [{url: 'https://cosmew.itup.io.vn', title: 'Cosmew', content: 'Verified'}]}),
          {status: 200, headers: {'content-type': 'application/json'}},
        );
      }
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET') {
        return new Response(JSON.stringify({jsonrpc: '2.0', error: {code: -32000, message: 'Method not allowed.'}}), {
          status: 405,
          headers: {'content-type': 'application/json'},
        });
      }
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2025-11-25',
              capabilities: {tools: {}},
              serverInfo: {name: 'exa-test', version: '1.0.0'},
            },
          }),
          {status: 200, headers: {'content-type': 'application/json'}},
        );
      }
      if (body.method === 'notifications/initialized') {
        return new Response(null, {status: 202});
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [
              {
                type: 'text',
                text: 'Title: Cosmew CLI\nURL: https://github.com/nguyenhuynhdt37/cosmew\nHighlights:\nVerified via real SecureVault.',
              },
            ],
          },
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );
    });

    const service = new WebSearchService({
      vault,
      redactor,
      preferences,
      env: {},
      fetch: fakeFetch,
    });
    await service.ensureHydrated();
    expect(service.status().notice).toBeUndefined();
    expect(service.status().activeKeySource).toBe('none');

    const exaKey = 'exa_sk_test_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const saved = await service.update({
      preference: 'exa',
      setKey: {provider: 'exa', apiKey: exaKey},
    });
    expect(saved.notice).toBeUndefined();
    expect(saved.activeProvider).toBe('exa');
    expect(saved.activeKeySource).toBe('vault');
    expect(JSON.stringify(saved)).not.toContain(exaKey);
    expect(await vault.get({kind: 'keyring', key: webSearchVaultKey('exa')})).toBe(exaKey);

    const probe = await service.test('exa');
    expect(probe.ok).toBe(true);
    expect(probe.keySource).toBe('vault');
    expect(probe.resultCount).toBe(1);
    expect(seenUrls.some(url => url.includes(`exaApiKey=${encodeURIComponent(exaKey)}`))).toBe(true);

    // Khởi tạo lại hoàn toàn từ đĩa với SecureVault mới để đảm bảo hydrateFromVault đọc đúng khóa mã hóa.
    const reloadedRedactor = new Redactor();
    const reloadedVault = new SecureVault(reloadedRedactor, {}, fileKeyEncryptedEntryOpener(stateDir));
    const reloaded = new WebSearchService({
      vault: reloadedVault,
      redactor: reloadedRedactor,
      preferences: new FileAppearanceStore({stateDirectory: stateDir}),
      env: {},
      fetch: fakeFetch,
    });
    await reloaded.ensureHydrated();
    expect(reloaded.status().notice).toBeUndefined();
    expect(reloaded.status().activeProvider).toBe('exa');
    expect(reloaded.status().activeKeySource).toBe('vault');

    const cleared = await reloaded.update({clearKey: 'exa'});
    expect(cleared.activeKeySource).toBe('none');
    expect(await reloadedVault.get({kind: 'keyring', key: webSearchVaultKey('exa')})).toBeUndefined();

    await service.close();
    await reloaded.close();
  });

  test('WebSearchClient and WebSearchService classify HTTP 401/403 as AUTH and HTTP 429 as RATE_LIMIT', async () => {
    const stateDir = makeTempDir('cosmew-web-search-err-');
    const preferences = new FileAppearanceStore({stateDirectory: stateDir});
    const vault = new MemoryVault();
    const redactor = new Redactor();

    let responseStatus = 401;
    const fakeFetch = asFetch(
      async () =>
        new Response(JSON.stringify({error: 'rejected'}), {
          status: responseStatus,
          headers: {'content-type': 'application/json'},
        }),
    );

    const client = new WebSearchClient({
      keys: {TAVILY_API_KEY: 'tvly-bad-key'},
      preferredProvider: 'tavily',
      redact: text => redactor.text(text),
      fetch: fakeFetch,
    });
    await expect(client.search('test', 1)).rejects.toMatchObject({code: 'AUTH'});

    responseStatus = 429;
    await expect(client.search('test', 1)).rejects.toMatchObject({code: 'RATE_LIMIT'});

    const service = new WebSearchService({
      vault,
      redactor,
      preferences,
      env: {TAVILY_API_KEY: 'tvly-bad-key'},
      fetch: fakeFetch,
    });
    const rateLimited = await service.test('tavily');
    expect(rateLimited.ok).toBe(false);
    expect(rateLimited.message).toMatch(/rate limit|quota/i);
    expect(rateLimited.message).not.toContain('tvly-bad-key');

    responseStatus = 401;
    const authFailed = await service.test('tavily');
    expect(authFailed.ok).toBe(false);
    expect(authFailed.message).toMatch(/401|authentication/i);
    expect(authFailed.message).not.toContain('tvly-bad-key');

    await client.close();
    await service.close();
  });

  test('RemoteCosmewClient exposes webSearchStatus snapshot, updateWebSearch/testWebSearch RPC, and legacy snapshot fallback', async () => {
    const stateDir = makeTempDir('cosmew-web-search-ipc-state-');
    const workspace = makeTempDir('cosmew-web-search-ipc-ws-');
    const vault = new MemoryVault();
    const fakeFetch = asFetch(
      async () =>
        new Response(JSON.stringify({results: [{url: 'https://example.com', title: 'Example', content: 'Snippet'}]}), {
          status: 200,
          headers: {'content-type': 'application/json'},
        }),
    );

    const app = startup(stateDir, {vault, fetch: fakeFetch, offline: true});
    const hostClient = app.createFutrynClient(workspace, {}, {deferWorkspaceDiscovery: true});
    const bridge = createInMemoryBridge();
    const host = new CosmewIpcHost(hostClient, bridge.hostTransport);
    const remote = await RemoteCosmewClient.connect(bridge.clientTransport);

    try {
      expect(remote.webSearchStatus().preference).toBe('auto');

      const updated = await remote.updateWebSearch({
        preference: 'tavily' satisfies WebSearchProviderPreference,
        setKey: {provider: 'tavily', apiKey: 'tvly-remote-secret-8888'},
      });
      expect(updated.preference).toBe('tavily');
      expect(updated.activeProvider).toBe('tavily');
      expect(updated.activeKeySource).toBe('vault');
      expect(remote.webSearchStatus().activeProvider).toBe('tavily');
      expect(JSON.stringify(remote.webSearchStatus())).not.toContain('tvly-remote-secret-8888');

      const probe = await remote.testWebSearch('tavily');
      expect(probe.ok).toBe(true);
      expect(probe.provider).toBe('tavily');
      expect(probe.keySource).toBe('vault');

      // Kiểm tra tương thích ngược: snapshot cũ không có trường webSearchStatus vẫn khởi tạo an toàn.
      const legacyBridge = createInMemoryBridge(msg => {
        if (msg.type !== 'hello-ack') return msg;
        const decoded = {...(decodeWireValue(msg.state) as Partial<RemoteStateSnapshot>)};
        delete decoded.webSearchStatus;
        return {...msg, state: encodeWireValue(decoded)};
      });
      const legacyHost = new CosmewIpcHost(hostClient, legacyBridge.hostTransport);
      const legacyRemote = await RemoteCosmewClient.connect(legacyBridge.clientTransport);
      try {
        expect(legacyRemote.webSearchStatus()).toEqual(emptyWebSearchStatus());
      } finally {
        legacyRemote.detach();
        await legacyHost.dispose();
      }
    } finally {
      remote.detach();
      await host.dispose();
      await app.shutdownCommands();
      app.db.close();
    }
  });
});
