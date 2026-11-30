import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {type CredentialVault} from '@cosmew/contracts';
import {resolveMcpValues} from '@cosmew/mcp';
import {FileMcpSettings} from '@cosmew/persistence';
import {Redactor} from '@cosmew/security';
import {McpManager} from '../../apps/cli/src/bootstrap/mcp-manager';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const secret = 'fixture-credential-alpha-99';
const replacement = 'fixture-credential-beta-77';

function fixture(options: {failAt?: number; beforeSet?: () => void; fetch?: typeof fetch} = {}) {
  const directory = mkdtempSync(join(process.env.HOME!, 'mcp-secrets-'));
  const configPath = join(directory, 'mcp.json');
  cleanup.push(() => rmSync(directory, {force: true, recursive: true}));
  const registered = new Redactor();
  const records = new Map<string, string>();
  let writes = 0;
  const vault: CredentialVault = {
    get: async ref => (ref.kind === 'keyring' ? records.get(ref.key) : undefined),
    set: async (key, value) => {
      records.set(key, value);
      options.beforeSet?.();
      if (++writes === options.failAt) throw new Error('keyring fixture denied write');
    },
    delete: async ref => {
      if (ref.kind === 'keyring') records.delete(ref.key);
    },
  };
  const manager = new McpManager({
    directory,
    vault,
    fetch: options.fetch,
    redact: text => registered.text(text),
    registerSecret: value => registered.register(value),
    openURL: async () => {
      throw new Error('Unexpected browser call');
    },
  });
  cleanup.push(() => manager.hub.close());
  return {directory, configPath, records, manager, registered};
}

test('stores detected env secrets in vault, preserves env on edit, and deletes replaced and removed secrets', async () => {
  const f = fixture();
  const added = await f.manager.perform({
    type: 'add',
    name: 'docs',
    config: {
      transport: 'stdio',
      command: 'node',
      args: ['original.js'],
      enabled: false,
      env: {API_KEY: secret, MODE: 'dev'},
    },
  });
  const initial = readFileSync(f.configPath, 'utf8');
  expect(initial).not.toContain(secret);
  const reference = JSON.parse(initial).mcpServers.docs.env.API_KEY;
  expect(reference).toMatch(/^cosmew-keyring:[a-f\d-]{36}$/);
  expect(f.records.size).toBe(1);
  expect(added.snapshot.servers[0]?.env).toEqual([
    {key: 'API_KEY', kind: 'keyring'},
    {key: 'MODE', kind: 'plain', value: 'dev'},
  ]);
  const edited = await f.manager.perform({
    type: 'edit',
    name: 'docs',
    config: {transport: 'stdio', command: 'node', args: ['updated.js']},
  });
  expect(edited.snapshot.servers[0]?.env).toEqual(added.snapshot.servers[0]?.env);
  expect(JSON.parse(readFileSync(f.configPath, 'utf8')).mcpServers.docs.env).toEqual({API_KEY: reference, MODE: 'dev'});
  expect(f.records.size).toBe(1);
  const replaced = await f.manager.perform({
    type: 'set-env',
    name: 'docs',
    env: {API_KEY: '', MODE: null},
    secrets: {API_KEY: replacement},
  });
  expect(replaced.snapshot.servers[0]?.env).toEqual([{key: 'API_KEY', kind: 'keyring'}]);
  const editedConfig = readFileSync(f.configPath, 'utf8');
  expect(editedConfig).not.toContain(reference);
  expect(editedConfig).not.toContain(replacement);
  expect(f.records.size).toBe(1);
  await f.manager.perform({type: 'remove', name: 'docs'});
  expect(f.records.size).toBe(0);
  expect(JSON.parse(readFileSync(f.configPath, 'utf8')).mcpServers).toEqual({});
});

test('remove reports remote data retention only for a remote server', async () => {
  const f = fixture();
  await f.manager.perform({
    type: 'add',
    name: 'local',
    config: {transport: 'stdio', command: 'node', enabled: false},
  });
  await f.manager.perform({
    type: 'add',
    name: 'remote',
    config: {transport: 'http', url: 'https://example.test/mcp', enabled: false},
  });

  const local = await f.manager.perform({type: 'remove', name: 'local'});
  expect(local.message).toBe('Server removed.');
  expect(local.snapshot.servers.map(server => server.name)).toEqual(['remote']);

  const remote = await f.manager.perform({type: 'remove', name: 'remote'});
  expect(remote.message).toBe('Server removed. Data kept by the remote service was not deleted.');
  expect(remote.snapshot.servers).toEqual([]);
});

test('import scan and parse mask detected credentials and add consumes the staged value', async () => {
  const f = fixture();
  const sourceHome = mkdtempSync(join(process.env.HOME!, 'mcp-import-secret-'));
  const oldHome = process.env.HOME;
  cleanup.push(() => {
    process.env.HOME = oldHome;
    rmSync(sourceHome, {recursive: true, force: true});
  });
  process.env.HOME = sourceHome;
  const source = {
    mcpServers: {external: {command: 'bun', args: ['mcp.ts'], enabled: false, env: {API_KEY: secret, ALIAS: secret}}},
  };
  writeFileSync(join(sourceHome, '.claude.json'), JSON.stringify(source));
  const scanned = await f.manager.perform({type: 'import-scan'});
  const candidate = scanned.importSources?.find(item => item.id === 'claude-code')?.candidates[0];
  expect(candidate).toMatchObject({name: 'external', secretKeys: ['API_KEY', 'ALIAS'], alreadyConfigured: false});
  expect(JSON.stringify(scanned)).not.toContain(secret);
  expect(existsSync(f.configPath)).toBe(false);
  expect(f.records.size).toBe(0);
  const config = candidate!.config;
  if (config.transport !== 'stdio') throw new Error('Unexpected MCP transport');
  await expect(
    f.manager.perform({
      type: 'add',
      name: candidate!.name,
      config: {...config, command: 'different'},
    }),
  ).rejects.toThrow('MCP preview expired or changed');
  await f.manager.perform({type: 'add', name: candidate!.name, config});
  expect(readFileSync(f.configPath, 'utf8')).not.toContain(secret);
  expect(readFileSync(f.configPath, 'utf8')).not.toContain('cosmew-import:');
  expect(f.records.size).toBe(2);
  const parsed = await f.manager.perform({
    type: 'parse',
    text: JSON.stringify({
      mcpServers: {
        pasted: {url: 'https://example.test/mcp', enabled: false, headers: {Authorization: `Bearer ${replacement}`}},
      },
    }),
  });
  expect(JSON.stringify(parsed)).not.toContain(replacement);
  expect(f.records.size).toBe(2);
  const pasted = parsed.candidates![0]!;
  await f.manager.perform({type: 'add', name: pasted.name, config: pasted.config});
  expect(readFileSync(f.configPath, 'utf8')).not.toContain(replacement);
  expect(f.records.size).toBe(3);
});

test('secure-env migrates legacy secrets and preserves plain config and host references', async () => {
  const f = fixture();
  const ref = '${MCP_TEST_TOKEN}';
  const fallbackSecret = 'sk-fixture-only-fallback';
  writeFileSync(
    f.configPath,
    JSON.stringify({
      mcpServers: {
        docs: {
          url: 'https://example.test/mcp',
          enabled: false,
          headers: {
            Authorization: `Bearer ${secret}`,
            'X-Mode': 'development',
            'X-Token': ref,
            'X-Fallback': '${MCP_FALLBACK_TOKEN:-' + fallbackSecret + '}',
          },
        },
      },
    }),
  );
  const before = await f.manager.snapshot();
  expect(JSON.stringify(before)).not.toContain(fallbackSecret);
  expect(before.servers[0]?.headers).toEqual([
    {key: 'Authorization', kind: 'plain'},
    {key: 'X-Mode', kind: 'plain', value: 'development'},
    {key: 'X-Token', kind: 'host-env', value: ref},
    {key: 'X-Fallback', kind: 'host-env', value: '${MCP_FALLBACK_TOKEN}'},
  ]);
  const secured = await f.manager.perform({type: 'secure-env', name: 'docs'});
  expect(JSON.stringify(secured)).not.toContain(secret);
  const contents = readFileSync(f.configPath, 'utf8');
  expect(contents).not.toContain(secret);
  expect(contents).not.toContain(fallbackSecret);
  const saved = JSON.parse(contents).mcpServers.docs.headers;
  expect(saved.Authorization).toStartWith('cosmew-keyring:');
  expect(saved['X-Token']).toBe(ref);
  await f.manager.perform({type: 'set-headers', name: 'docs', headers: {Authorization: null}});
  expect(f.records.size).toBe(1);
});

test('vault failure refuses the save and cleans attempted writes, while a host reference can be stored', async () => {
  const f = fixture({failAt: 2});
  await expect(
    f.manager.perform({
      type: 'add',
      name: 'docs',
      config: {transport: 'stdio', command: 'node', enabled: false, env: {API_KEY: secret, TOKEN: replacement}},
    }),
  ).rejects.toMatchObject({code: 'STORAGE', message: expect.stringContaining('${VAR}')});
  expect(existsSync(f.configPath)).toBe(false);
  expect(f.records.size).toBe(0);
  await f.manager.perform({
    type: 'add',
    name: 'docs',
    config: {
      transport: 'stdio',
      command: 'node',
      enabled: false,
      env: {API_KEY: '${HOST_MCP_KEY}'},
    },
  });
  expect(readFileSync(f.configPath, 'utf8')).toContain('${HOST_MCP_KEY}');
  expect(f.records.size).toBe(0);
  const before = readFileSync(f.configPath, 'utf8');
  await expect(
    f.manager.perform({
      type: 'set-env',
      name: 'docs',
      env: {MODE: 'dev'},
      secrets: {UNDECLARED: replacement},
    }),
  ).rejects.toMatchObject({code: 'INVALID_INPUT'});
  expect(readFileSync(f.configPath, 'utf8')).toBe(before);
});

test('compare-and-swap failure keeps the competing write and rolls back newly staged vault records', async () => {
  const f = fixture({
    beforeSet: () => {
      const store = new FileMcpSettings(f.directory);
      const {revision} = store.read();
      store.update(revision, doc => {
        doc.mcpServers.competing = {command: 'node', enabled: false};
      });
    },
  });
  await expect(
    f.manager.perform({
      type: 'add',
      name: 'docs',
      config: {transport: 'stdio', command: 'node', enabled: false, env: {API_KEY: secret}},
    }),
  ).rejects.toMatchObject({code: 'STORAGE'});
  expect(Object.keys(JSON.parse(readFileSync(f.configPath, 'utf8')).mcpServers)).toEqual(['competing']);
  expect(f.records.size).toBe(0);
});

test('resolves vault values and host references, including defaults, and registers all resolved credentials', async () => {
  const redactor = new Redactor();
  const vaultId = '019abfe2-b490-44c1-83bd-a1decaee6521';
  const resolved = await resolveMcpValues(
    {
      API_KEY: 'cosmew-keyring:' + vaultId,
      Authorization: 'Bearer ${TOKEN}',
      FALLBACK: '${ABSENT:-fallback-fixture}',
      ORDINARY: '${PLAIN}',
    },
    {TOKEN: replacement, PLAIN: 'resolved-fixture'},
    async (key, id) => (key === 'API_KEY' && id === vaultId ? {value: secret, expand: false} : undefined),
    value => redactor.register(value),
  );
  expect(resolved).toEqual({
    API_KEY: secret,
    Authorization: `Bearer ${replacement}`,
    FALLBACK: 'fallback-fixture',
    ORDINARY: 'resolved-fixture',
  });
  for (const value of [secret, replacement, 'fallback-fixture', 'resolved-fixture'])
    expect(redactor.text(value)).toBe('[REDACTED]');
  await expect(
    resolveMcpValues(
      {API_KEY: '${ABSENT}'},
      {},
      async () => undefined,
      () => {},
    ),
  ).rejects.toThrow('Missing value for API_KEY');
});

test('missing vault and host references fail before spawning stdio', async () => {
  const f = fixture();
  const marker = join(f.directory, 'spawned');
  const args = ['-e', `require("fs").writeFileSync(${JSON.stringify(marker)}, "spawned")`];
  const result = await f.manager.perform({
    type: 'add',
    name: 'docs',
    config: {transport: 'stdio', command: process.execPath, args, env: {API_KEY: '${COSMEW_MCP_FIXTURE_ABSENT}'}},
  });
  expect(result.snapshot.servers[0]).toMatchObject({connection: 'failed', diagnostic: 'Missing value for API_KEY'});
  expect(existsSync(marker)).toBe(false);
  writeFileSync(
    f.configPath,
    JSON.stringify({
      mcpServers: {
        vault: {
          command: process.execPath,
          args,
          env: {SECRET: 'cosmew-keyring:019abfe2-b490-44c1-83bd-a1decaee6521'},
        },
      },
    }),
  );
  expect((await f.manager.connect()).servers[0]).toMatchObject({state: 'failed', error: 'Missing value for SECRET'});
  expect(existsSync(marker)).toBe(false);
});

test('seals literal secrets embedded in host-reference defaults and resolves them at connect time', async () => {
  const header = 'Bearer ${COSMEW_MCP_FIXTURE_ABSENT:-' + secret + '}';
  const observed: (string | null)[] = [];
  const f = fixture({
    fetch: (async (_input, init) => {
      observed.push(new Headers(init?.headers).get('authorization'));
      return new Response(null, {status: 400});
    }) as typeof fetch,
  });
  const result = await f.manager.perform({
    type: 'add',
    name: 'remote',
    config: {transport: 'http', url: 'http://example.invalid/mcp', headers: {Authorization: header}},
  });
  expect(observed).toEqual([`Bearer ${secret}`]);
  expect(readFileSync(f.configPath, 'utf8')).not.toContain(secret);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(f.registered.text(secret)).toBe('[REDACTED]');
});

test('secret-name detection keeps PATH-like names plain and catches credential names', async () => {
  const {mcpValueLooksSecret} = await import('@cosmew/mcp');
  for (const key of ['PATH', 'AUTHOR', 'OAUTH_CALLBACK_PORT', 'NODE_PATH', 'LOG_LEVEL'])
    expect(mcpValueLooksSecret(key, '/usr/bin')).toBe(false);
  for (const key of ['GITHUB_PAT', 'PAT', 'AUTH', 'X_AUTH_TOKEN', 'Authorization', 'API_KEY', 'DB_PASSWORD'])
    expect(mcpValueLooksSecret(key, 'value')).toBe(true);
});

test('a deliberately empty setting is kept and starts; an empty credential still needs a value', async () => {
  const {mcpValueNeedsInput, parseMcpSnippet} = await import('@cosmew/mcp');
  expect(mcpValueNeedsInput('', 'NODE_REPL_INSTRUCTIONS_USE_CASE_BROWSER')).toBe(false);
  expect(mcpValueNeedsInput('', 'GITHUB_TOKEN')).toBe(true);
  expect(mcpValueNeedsInput('Bearer ', 'X_HEADER')).toBe(true);
  expect(mcpValueNeedsInput('<YOUR_KEY>', 'LOG_LEVEL')).toBe(true);
  const env = await resolveMcpValues(
    {MODE: '', LEVEL: 'debug'},
    {},
    async () => undefined,
    () => {},
  );
  expect(env).toEqual({MODE: '', LEVEL: 'debug'});
  await expect(
    resolveMcpValues(
      {API_KEY: ''},
      {},
      async () => undefined,
      () => {},
    ),
  ).rejects.toThrow('API_KEY');
  const [candidate] = parseMcpSnippet(
    '{"mcpServers":{"repl":{"command":"node","env":{"MODE":"","API_KEY":""}}}}',
  ).candidates;
  expect(candidate?.needsValue).toEqual(['API_KEY']);
});
