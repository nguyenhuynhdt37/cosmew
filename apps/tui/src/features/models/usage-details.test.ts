import {expect, test} from 'bun:test';
import {account, model, provider, selection} from '../../testing/dialog-fixture';
import {buildModelPickerItems} from './picker-builder';

test('/model shows catalog context and USD rates, with no synthetic price for an unknown model', () => {
  const {items} = buildModelPickerItems({
    accounts: [account],
    providers: [provider],
    integrations: [],
    cachedModels: () => [
      {...model, pricing: {currency: 'USD', inputPerMillion: 0.5, outputPerMillion: 3}},
      {...model, id: 'unpriced', contextLimit: null},
      {...model, id: 'free', pricing: {currency: 'USD', inputPerMillion: 0, outputPerMillion: 0}},
    ],
    recentModels: [selection],
    activeSelection: selection,
    showAll: true,
  });
  expect(items.find(row => row.modelId === model.id)?.description).toContain('$0.5/$3 per 1M · 100k ctx');
  expect(items.find(row => row.modelId === 'free')?.description).toContain('Free · 100k ctx');
  expect(items.find(row => row.modelId === 'unpriced')?.description).not.toMatch(/\$|Free|ctx/);
});
