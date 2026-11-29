import {expect, test} from 'bun:test';
import {transformSolidJsx, solidSourceFilter} from './plugin';

test('Solid compiler covers all TUI TSX and excludes other apps', async () => {
  expect(solidSourceFilter.test('/repo/apps/tui/src/solid/ui/text.tsx')).toBe(true);
  expect(solidSourceFilter.test('/repo/apps/tui/src/view.tsx')).toBe(true);
  expect(solidSourceFilter.test('/repo/apps/tui/src/solid/plugin.ts')).toBe(false);
  expect(solidSourceFilter.test('/repo/apps/cli/src/view.tsx')).toBe(false);
  const output = await transformSolidJsx('const View = () => <text>Hello</text>', '/repo/apps/tui/src/solid/view.tsx');
  expect(output).toContain('@opentui/solid');
  expect(output).toContain('createElement');
  expect(output).not.toContain('jsxDEV');
});

test('Solid imports resolve to the client module, with shared reactive identity', async () => {
  const solid = await import('solid-js');
  const browser = (await import('solid-js/dist/' + 'solid.js')) as typeof solid;
  expect(solid.createSignal).toBe(browser.createSignal);
  const seen: number[] = [];
  solid.createRoot(dispose => {
    const [value, setValue] = solid.createSignal(0);
    solid.createComputed(() => seen.push(value()));
    setValue(1);
    dispose();
  });
  expect(seen).toEqual([0, 1]);
  const store = await import('solid-js/store');
  const browserStore = (await import('solid-js/store/dist/' + 'store.js')) as typeof store;
  expect(store.createStore).toBe(browserStore.createStore);
});
