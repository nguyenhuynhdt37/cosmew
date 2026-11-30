import {expect, test} from 'bun:test';
import {taskForRequest} from '../../packages/core/src/agent/progress';

// A wrong target makes the turn inject an "Artifact progress correction" after the real edit
// succeeded, which costs a whole extra model round (measured with scripts/token-bench.ts).
test.each([
  ['Now update tests/cart.test.ts so it checks a rounded value.', ['tests/cart.test.ts']],
  ['Fix vite.config.ts and ./src/app.tsx', ['vite.config.ts', 'src/app.tsx']],
  [
    'Edit .github/workflows/ci.md and docs/adr/0139-mcp-easy-setup.md',
    ['.github/workflows/ci.md', 'docs/adr/0139-mcp-easy-setup.md'],
  ],
  ['update packages/core/src/agent/progress.ts', ['packages/core/src/agent/progress.ts']],
  ['add a section to README.md', ['README.md']],
])('artifact targets keep dotted stems and segments: %s', (request, expected) => {
  expect(taskForRequest(request).artifactTargets).toEqual(expected);
});

test('no stem fragment of a dotted file name becomes its own target', () => {
  const targets = taskForRequest('update tests/cart.test.ts and src/a.spec.tsx').artifactTargets;
  expect(targets).not.toContain('test.ts');
  expect(targets).not.toContain('spec.tsx');
});

test('a URL host or version is not a file target', () => {
  expect(taskForRequest('update the docs at https://example.com/guide.md').artifactTargets).not.toContain('guide.md');
});
