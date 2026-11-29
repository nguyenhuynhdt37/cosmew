import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {providerSchema} from '@cosmew/contracts';
import {parseSlashCommand, SLASH_COMMANDS} from '@cosmew/sdk';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

// Provider sign-in dialogs (provider list, API key/env/no-auth, OAuth, custom endpoint, logout) are covered by the
// Solid dialog tests in apps/tui/src/solid/features/picker/dialogs.test.tsx and the host tests; this file keeps the
// SDK-level connection and permission-binding invariants.
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-connect-'));
  const app = startup(dir, {vault: memoryVault()});
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  cleanups.push(() => app.db.close());
  return {client: app.createFutrynClient(dir)};
}

test('permission approvals bind the full target, expire, reject forged scopes and never enable tools', async () => {
  const {client} = setup();
  const prefix = '/workspace/' + 'a'.repeat(150);
  const first = client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'Write',
    target: prefix + '/first',
    reason: 'Fixture',
  });
  client.resolvePermission(first.approvalId, first.scopeHash, 'session');
  const second = client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'Write',
    target: prefix + '/second',
    reason: 'Fixture',
  });
  expect(second.scopeHash).not.toBe(first.scopeHash);
  expect(second.status).toBe('pending');
  expect(() => client.resolvePermission(second.approvalId, first.scopeHash, 'once')).toThrow();
  const expired = client.enqueuePermissionRequest({
    capability: 'network.connect',
    action: 'Connect',
    target: 'https://example.com',
    reason: 'Fixture',
    ttlMs: -1,
  });
  expect(() => client.resolvePermission(expired.approvalId, expired.scopeHash, 'once')).toThrow();
  expect(client.listPermissions()).toHaveLength(3); // No production demo requests.
  expect(client.capabilities().generalToolsExecution).toBe('implemented');
  expect(client.capabilities().hooks).toBe('implemented');
  expect(client.capabilities().delegatedSubagents).toBe('implemented');
  client.clearSessionView();
  const nextSession = client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'Write',
    target: prefix + '/first',
    reason: 'New session',
  });
  expect(nextSession.status).toBe('pending');
});

test('every public sign-in command is canonical metadata and /switch is removed', () => {
  for (const command of ['/login', '/connect', '/logout', '/model', '/models'])
    expect(SLASH_COMMANDS.some(c => c.command === command || c.aliases?.includes(command))).toBe(true);
  for (const removed of ['/switch', '/account']) {
    expect(SLASH_COMMANDS.some(c => c.command === removed || c.aliases?.includes(removed))).toBe(false);
    expect(parseSlashCommand(removed).error).toContain('Unknown slash command');
  }
});

test('custom provider round-trips to user config.toml preserving comments, writes no secrets, and appears in /model', async () => {
  const secret = 'sk-e2e-custom-secret-99887766';
  const requests: string[] = [];
  const baseURL = 'https://gateway.example.test/v1';
  const fetchModels = (async (input, init) => {
    const url = new URL(String(input));
    requests.push(`${init?.method} ${url.pathname}`);
    expect(`${url.origin}${url.pathname}`).toBe(`${baseURL}/models`);
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${secret}`);
    return Response.json({
      data: [
        {id: 'custom-alpha', name: 'Custom Alpha', context_length: 128000, max_completion_tokens: 16384},
        {id: 'custom-beta', name: 'Custom Beta'},
        {id: secret},
      ],
    });
  }) as typeof fetch;

  const dir = mkdtempSync(join(tmpdir(), 'cosmew-custom-e2e-'));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));

  const configPath = join(dir, 'config.toml');
  const existingToml = `# User custom notes\n[agents]\nmax_threads = 4\n`;
  writeFileSync(configPath, existingToml, {mode: 0o600});

  const savedSecrets = new Map<string, string>();
  const app = startup(dir, {
    fetch: fetchModels,
    vault: {
      get: async ref => (ref.kind === 'keyring' ? savedSecrets.get(ref.key) : undefined),
      set: async (key, value) => {
        savedSecrets.set(key, value);
      },
      delete: async ref => {
        if (ref.kind === 'keyring') savedSecrets.delete(ref.key);
      },
    },
  });
  cleanups.push(() => app.db.close());
  const client = app.createFutrynClient(dir);

  // 1) Non-billable GET {base}/models lookup
  const fetched = await client.fetchCustomModels({baseURL, protocol: 'chat', apiKey: secret});
  expect(fetched.map(m => m.id)).toEqual(['custom-alpha', 'custom-beta']);
  expect(requests).toEqual(['GET /v1/models']);

  // 2) Persist custom provider to ~/.cosmew/config.toml
  const customProvider = providerSchema.parse({
    id: 'my-gateway',
    name: 'My Gateway',
    protocol: 'chat',
    baseURL,
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
    timeoutMs: 60000,
    source: 'config',
    models: ['custom-alpha', 'custom-beta'],
  });
  client.addProvider(customProvider);

  // 3) Connect account saving API key only in the keyring (never config.toml)
  const acc = await client.connectAccount({
    providerId: 'my-gateway',
    alias: 'my-gateway',
    credential: {kind: 'keyring', key: crypto.randomUUID()},
    secret,
    manualModelId: 'custom-alpha',
    validate: false,
  });

  // Verify config.toml preserves unrelated comments/tables, has 0600 permissions, and contains NO secret
  const written = readFileSync(configPath, 'utf8');
  expect(written).toContain('# User custom notes');
  expect(written).toContain('max_threads = 4');
  expect(written).toContain('[model_providers.my-gateway]');
  expect(written).toContain('name = "My Gateway"');
  expect(written).toContain(`base_url = "${baseURL}"`);
  expect(written).toContain('wire_api = "chat"');
  expect(written).not.toContain(secret);
  if (process.platform !== 'win32') {
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
  }
  expect([...savedSecrets.values()]).toEqual([secret]);

  // Verify immediate visibility in /model data sources
  expect(client.listProviders().some(p => p.id === 'my-gateway')).toBe(true);
  expect(client.cachedModels(acc.id).map(m => m.id)).toEqual(['custom-alpha', 'custom-beta']);

  await expect(
    client.fetchCustomModels({baseURL: 'https://other.example.test/v1', protocol: 'chat', accountId: acc.id}),
  ).rejects.toMatchObject({code: 'POLICY'});
  expect(() =>
    client.updateProvider('my-gateway', {...customProvider, baseURL: 'https://other.example.test/v1'}),
  ).toThrow(expect.objectContaining({code: 'POLICY'}));
  expect(readFileSync(configPath, 'utf8')).toBe(written);
  expect(requests).toEqual(['GET /v1/models']);

  // 4) Edit custom provider in place
  client.updateProvider('my-gateway', {
    ...customProvider,
    name: 'My Gateway v2',
    protocol: 'responses',
  });
  const afterEdit = readFileSync(configPath, 'utf8');
  expect(afterEdit).toContain('# User custom notes');
  expect(afterEdit).toContain('max_threads = 4');
  expect(afterEdit).toContain('name = "My Gateway v2"');
  expect(afterEdit).toContain('wire_api = "responses"');
  expect(afterEdit).not.toContain(secret);
  expect(client.cachedModels(acc.id).map(m => m.id)).toEqual(['custom-alpha', 'custom-beta']);

  // 5) Remove custom provider cleans up account, keyring credential, and config.toml table
  await client.removeCustomProvider('my-gateway');
  expect(savedSecrets.size).toBe(0);
  expect(client.listProviders().some(p => p.id === 'my-gateway')).toBe(false);
  const afterRemove = readFileSync(configPath, 'utf8');
  expect(afterRemove).toContain('# User custom notes');
  expect(afterRemove).toContain('max_threads = 4');
  expect(afterRemove).not.toContain('[model_providers.my-gateway]');
});

test('cancelling sign-in after the vault write removes the staged key without a generation request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-cancel-connect-'));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  const vault = memoryVault();
  const key = {kind: 'keyring', key: crypto.randomUUID()} as const;
  const secret = 'sk-fixture-cancel-connect';
  const {promise: checking, resolve: checkStarted} = Promise.withResolvers<void>();
  const fetchModels = (async (url, init) => {
    expect(String(url)).toBe('https://gateway.example.test/v1/models');
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${secret}`);
    checkStarted();
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {once: true});
    });
  }) as typeof fetch;
  const app = startup(dir, {fetch: fetchModels, vault});
  cleanups.push(() => app.db.close());
  const client = app.createFutrynClient(dir);
  client.addProvider(
    providerSchema.parse({
      id: 'gateway',
      name: 'Gateway',
      baseURL: 'https://gateway.example.test/v1',
      protocol: 'chat',
      catalog: 'openai',
      auth: 'api-key',
      source: 'config',
      metadataVersion: 1,
    }),
  );
  const controller = new AbortController();
  const result = client.connectAccount(
    {
      providerId: 'gateway',
      alias: 'Gateway',
      credential: key,
      secret,
      validate: 'non-billable',
    },
    controller.signal,
  );
  await checking;
  expect(await vault.get(key)).toBe(secret);
  controller.abort();
  await expect(result).rejects.toMatchObject({code: 'CANCELLED'});
  expect(await vault.get(key)).toBeUndefined();
  expect(client.listAccounts()).toEqual([]);
});
