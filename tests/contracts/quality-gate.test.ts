import {expect, test} from 'bun:test';
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {testEnvironment, testTiers} from '../../scripts/test';

const repoRoot = resolve(import.meta.dir, '../..');

test('routine tiers cannot inherit paid generation or native keyring opt-ins', () => {
  const inherited = {
    COSMEW_LIVE_SUBAGENTS: '1',
    COSMEW_LIVE_SUBAGENTS_STATE: '/tmp/fixture',
    COSMEW_TEST_KEYRING: '1',
    HANNES_TEST_KEYRING: '1',
  };
  for (const tier of ['all', 'native', 'pty', 'integration', 'e2e'] as const) {
    const env = testEnvironment(tier, inherited);
    expect(env.COSMEW_LIVE_SUBAGENTS).toBeUndefined();
    expect(env.COSMEW_LIVE_SUBAGENTS_STATE).toBeUndefined();
    expect(env.COSMEW_TEST_KEYRING).toBeUndefined();
    expect(env.HANNES_TEST_KEYRING).toBeUndefined();
  }
  expect(inherited.COSMEW_LIVE_SUBAGENTS).toBe('1');
  expect(inherited.COSMEW_TEST_KEYRING).toBe('1');
  expect(inherited.HANNES_TEST_KEYRING).toBe('1');
});

test('live tier requires both an explicit opt-in and disposable fixture state', () => {
  expect(() => testEnvironment('live', {})).toThrow('may bill');
  expect(() => testEnvironment('live', {COSMEW_LIVE_SUBAGENTS: '1'})).toThrow('may bill');
  expect(
    testEnvironment('live', {
      COSMEW_LIVE_SUBAGENTS: '1',
      COSMEW_LIVE_SUBAGENTS_STATE: '/tmp/fixture',
      COSMEW_TEST_KEYRING: '1',
      HANNES_TEST_KEYRING: '1',
    }),
  ).toEqual({
    COSMEW_LIVE_SUBAGENTS: '1',
    COSMEW_LIVE_SUBAGENTS_STATE: '/tmp/fixture',
  });
});

test('test tiers reference existing non-duplicate paths and cover all TUI PTY suites', () => {
  expect(testTiers.all).toEqual(['tests', 'apps', 'packages']);
  expect(testTiers.pty).toEqual([
    'tests/end-to-end/tui-ink-pty.test.ts',
    'tests/end-to-end/tui-inline-pty.test.ts',
    'tests/end-to-end/tui-modes.test.ts',
    'tests/end-to-end/tui-native-synthetic-pty.test.ts',
    'tests/end-to-end/tui-startup-failure.test.ts',
  ]);

  for (const [tier, paths] of Object.entries(testTiers)) {
    const unique = new Set(paths);
    expect(unique.size, `duplicate paths in tier ${tier}`).toBe(paths.length);
    for (const rel of paths) {
      expect(existsSync(resolve(repoRoot, rel)), `missing path ${rel} in tier ${tier}`).toBe(true);
    }
  }
});

test('root package.json wires architecture guardrails into check:arch and lint', () => {
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    license?: string;
    scripts?: Record<string, string>;
  };
  expect(pkg.license).toBe('MIT');
  expect(pkg.scripts?.['check:arch']).toBe('bun scripts/check-architecture.ts');
  expect(pkg.scripts?.lint).toContain('bun scripts/check-architecture.ts');
});
