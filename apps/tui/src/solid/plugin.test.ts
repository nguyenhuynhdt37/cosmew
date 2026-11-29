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
