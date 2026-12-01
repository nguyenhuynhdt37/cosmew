import {expect, test} from 'bun:test';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {emptySettings, type SettingsStore} from '@cosmew/contracts';
import {IntegrationRegistry, ProviderRegistry, loadHostConfig} from '@cosmew/models';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {importModelsDevProviders} from '../../scripts/import-models-dev-providers';
import {memoryVault} from '../fixtures';

const FIREWORKS = 'https://api.fireworks.ai/inference/v1';

test('snapshot importer accepts only known protocols and literal HTTPS endpoints', () => {
  const entry = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    name: ' Fixture ',
    npm: '@ai-sdk/openai-compatible',
    api: 'https://fixture.example/v1/',
    doc: 'https://fixture.example/docs',
    env: ['FIXTURE_API_KEY', 'FIXTURE_API_KEY', 'not valid'],
    models: {model: {}},
    ...overrides,
  });
  const {providers, skipped} = importModelsDevProviders({
    compatible: entry('compatible'),
    responses: entry('responses', {npm: '@ai-sdk/openai'}),
    anthropicCompat: entry('anthropicCompat', {npm: '@ai-sdk/anthropic'}),
    openai: entry('openai'),
    'chatgpt-api': entry('chatgpt-api'),
    badId: entry('alias'),
    control: entry('control', {name: 'Bad\u001b[31m'}),
    longName: entry('longName', {name: 'x'.repeat(101)}),
    unknown: entry('unknown', {npm: '@ai-sdk/unknown'}),
    missing: entry('missing', {api: undefined}),
    http: entry('http', {api: 'http://fixture.example/v1'}),
    credentials: entry('credentials', {api: 'https://name:secret@fixture.example/v1'}),
    emptyCredentials: entry('emptyCredentials', {api: 'https://@fixture.example/v1'}),
    query: entry('query', {api: 'https://fixture.example/v1?'}),
    fragment: entry('fragment', {api: 'https://fixture.example/v1#fragment'}),
    template: entry('template', {api: 'https://fixture.example/${ACCOUNT_ID}/v1'}),
  });
  expect(providers.map(({id, protocol}) => [id, protocol])).toEqual([
    ['anthropicCompat', 'anthropic'],
    ['compatible', 'chat'],
    ['responses', 'responses'],
  ]);
  expect(providers[1]).toEqual({
    id: 'compatible',
    protocol: 'chat',
    name: 'Fixture',
    baseURL: 'https://fixture.example/v1',
    doc: 'https://fixture.example/docs',
    env: ['FIXTURE_API_KEY'],
    modelCount: 1,
  });
  expect(skipped).toEqual({
    collision: 2,
    invalidId: 1,
    invalidName: 2,
    unsupportedNpm: 1,
    missingAPI: 1,
    invalidAPI: 6,
  });
});

test('integrations include imported chat, Responses and Anthropic providers and prefer user config', () => {
  const settings = emptySettings();
  const store: SettingsStore = {read: () => settings, update: change => change(settings)};
  const registry = new ProviderRegistry(store);
  const integrations = new IntegrationRegistry(registry);
  const list = integrations.list();
  expect(list.find(i => i.provider.id === 'fireworks-ai')).toMatchObject({
    provider: {baseURL: FIREWORKS, protocol: 'chat', auth: 'api-key', catalog: 'openai'},
    modelsDev: {env: ['FIREWORKS_API_KEY'], modelCount: 42},
  });
  expect(integrations.get('fireworks-ai').methods.map(method => method.id)).toEqual(['api-key', 'env']);
  expect(integrations.get('neosmith').provider).toMatchObject({
    baseURL: 'https://router.neosmith.ai/v1',
    protocol: 'responses',
  });
  expect(integrations.get('minimax').provider).toMatchObject({
    baseURL: 'https://api.minimax.io/anthropic/v1',
    protocol: 'anthropic',
    catalog: 'anthropic',
  });
  expect(integrations.get('openai').modelsDev).toBeUndefined();
  // These entries lack an API URL and use an SDK outside the allowlist in the supplied catalog.
  expect(list.some(i => i.provider.id === 'groq' || i.provider.id === 'deepinfra')).toBe(false);

  const [custom] = loadHostConfig({
    model_providers: {'fireworks-ai': {name: 'My endpoint', base_url: 'https://custom.example/v1'}},
  }).providers;
  registry.add(custom!.provider);
  const overridden = integrations.list().filter(i => i.provider.id === 'fireworks-ai');
  expect(overridden).toHaveLength(1);
  expect(overridden[0]?.provider).toMatchObject({source: 'config', baseURL: 'https://custom.example/v1'});
  expect(overridden[0]?.modelsDev).toBeUndefined();
});

test('snapshot sign-in keeps the key in the vault and discovers models only at the reviewed endpoint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-provider-snapshot-'));
  const vault = memoryVault();
  const secret = 'sk-fixture-fireworks-key';
  const requests: {url: string; method: string; authorization: string | null; redirect?: RequestRedirect}[] = [];
  const metadataRequests: {url: string; authorization: string | null; credentials?: RequestCredentials}[] = [];
  const app = startup(dir, {
    vault,
    fetch: (async (url: URL, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? 'GET',
        authorization: new Headers(init?.headers).get('authorization'),
        redirect: init?.redirect,
      });
      return Response.json({data: [{id: 'fixture-model'}]});
    }) as typeof fetch,
    modelsDevFetch: (async (url: URL, init?: RequestInit) => {
      metadataRequests.push({
        url: String(url),
        authorization: new Headers(init?.headers).get('authorization'),
        credentials: init?.credentials,
      });
      return Response.json({'fireworks-ai': {api: 'https://other.example/v1', models: {'fixture-model': {}}}});
    }) as typeof fetch,
  });
  try {
    const client = app.createFutrynClient(dir);
    const selected = client.listIntegrations().find(i => i.provider.id === 'fireworks-ai')!;
    expect(selected.modelsDev).toBeDefined();
    expect(client.listProviders().some(p => p.id === selected.provider.id)).toBe(false);
    expect(requests).toEqual([]);

    const credential = {kind: 'keyring', key: crypto.randomUUID()} as const;
    const account = await client.connectAccount({
      providerId: selected.provider.id,
      alias: 'Fireworks fixture',
      credential,
      secret,
      validate: 'non-billable',
    });
    expect(account.credential).toEqual(credential);
    expect([...vault.values]).toEqual([[credential.key, secret]]);
    expect(JSON.stringify(app.settings.read())).not.toContain(secret);
    expect(existsSync(join(dir, 'config.toml'))).toBe(false);
    expect(app.registry.get(account.providerId).baseURL).toBe(FIREWORKS);
    expect(client.listIntegrations().find(i => i.provider.id === account.providerId)?.modelsDev).toBeDefined();
    expect(client.cachedModels(account.id).map(model => model.id)).toContain('fixture-model');
    expect(requests).toEqual([
      {url: FIREWORKS + '/models', method: 'GET', authorization: `Bearer ${secret}`, redirect: 'error'},
    ]);
    expect(metadataRequests).toEqual([{url: 'https://models.dev/api.json', authorization: null, credentials: 'omit'}]);
  } finally {
    app.db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
