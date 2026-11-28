import {expect, test} from 'bun:test';
import {transformSolidJsx, solidSourceFilter} from './plugin';

test('Solid compiler is scoped to its source directory', async () => {
  expect(solidSourceFilter.test('/repo/apps/tui/src/solid/ui/text.tsx')).toBe(true);
  expect(solidSourceFilter.test('/repo/apps/tui/src/ink/app.tsx')).toBe(false);
  expect(solidSourceFilter.test('/repo/apps/tui/src/solid/plugin.ts')).toBe(false);
  const output = await transformSolidJsx('const View = () => <text>Hello</text>', '/repo/apps/tui/src/solid/view.tsx');
  expect(output).toContain('@opentui/solid');
  expect(output).toContain('createElement');
  expect(output).not.toContain('jsxDEV');
});
