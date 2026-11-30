import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {type Account, type Provider} from '@cosmew/contracts';
import {SqliteSettings} from '@cosmew/persistence';
import {ConfiguredNetworkPolicy} from '@cosmew/security';
import {ModelCatalog, ProviderTransport} from '@cosmew/models';
import {memoryVault} from '../fixtures';

/** Provider `/models` reported base rates only (xAI style); models.dev knows the cache rate. */
function catalogWithProviderPricing(inputPerMillion: number) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE settings(id INTEGER PRIMARY KEY, data TEXT)');
  const store = new SqliteSettings(db);
  const provider: Provider = {
    id: 'xai',
    name: 'xAI Fixture',
    protocol: 'chat',
    baseURL: 'http://127.0.0.1:19999/v1',
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
    timeoutMs: 5000,
  };
  const vault = memoryVault();
  const key = crypto.randomUUID();
  vault.values.set(key, 'fixture-secret');
  const account: Account = {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: 'xai',
    credential: {kind: 'keyring', key},
    status: 'valid',
    validatedAt: new Date().toISOString(),
  };
  store.update(s => {
    s.providers.push(provider);
    s.accounts.push(account);
  });
  const transport = new ProviderTransport(provider, account, vault, new ConfiguredNetworkPolicy(), fetch);
  const catalog = new ModelCatalog(store, transport);
  catalog.manual('grok-4.7');
  store.update(s => {
    for (const entry of s.catalogs)
      for (const model of entry.models)
        if (model.id === 'grok-4.7') model.pricing = {inputPerMillion, outputPerMillion: 6, currency: 'USD'};
  });
  catalog.enrichModelsDev({
    xai: {models: {'grok-4.7': {cost: {input: 2, output: 6, cache_read: 0.5}}}},
  });
  const pricing = catalog.cached().find(model => model.id === 'grok-4.7')?.pricing;
  db.close();
  return pricing;
}

test('models.dev cache rates fill the gaps in provider-reported pricing on the same price list', () => {
  expect(catalogWithProviderPricing(2)).toEqual({
    inputPerMillion: 2,
    outputPerMillion: 6,
    cacheReadPerMillion: 0.5,
    currency: 'USD',
  });
});

test('a different base input rate keeps the provider pricing untouched', () => {
  expect(catalogWithProviderPricing(3)).toEqual({inputPerMillion: 3, outputPerMillion: 6, currency: 'USD'});
});
