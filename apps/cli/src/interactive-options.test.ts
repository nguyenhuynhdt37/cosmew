import {expect, test} from 'bun:test';
import {interactiveLaunch} from './interactive-options';

test('split-process launch normalizes permission aliases without loading backend composition', () => {
  const launch = interactiveLaunch(
    ['tui', '--permission-mode', 'plan', '--allowed-tools', 'Read(src/**)', '--disallowed-tools', 'Bash(rm:*)'],
    true,
    {},
  );
  expect(launch?.options.permissionArgs).toEqual([
    '--permission-mode',
    'plan',
    '--allowedTools',
    'Read(src/**)',
    '--disallowedTools',
    'Bash(rm:*)',
  ]);
  expect(launch?.bypassWarning).toBe(false);
});

test('bypass warning, account/model, continue and resume preserve canonical launch semantics', () => {
  const launch = interactiveLaunch(
    ['--dangerously-skip-permissions', '--account', 'a', '--model', 'm', '-c'],
    true,
    {},
  );
  expect(launch).toEqual({
    options: {
      permissionArgs: ['--permission-mode', 'bypassPermissions'],
      account: 'a',
      model: 'm',
      continueLatest: true,
      initialCommand: undefined,
    },
    bypassWarning: true,
  });
  expect(interactiveLaunch(['tui', '--resume', 'session1', '-c'], true, {})?.options).toMatchObject({
    initialCommand: '/resume session1',
    continueLatest: false,
  });
});

test('non-TTY, in-process and administration commands keep canonical CLI handling', () => {
  for (const args of [
    ['exec', 'hi'],
    ['model', 'doctor'],
    ['login', 'https://example.com'],
    ['login', '--provider', 'openai'],
    ['status'],
    ['--help'],
    ['--version'],
    ['tui', '--unknown'],
  ])
    expect(interactiveLaunch(args, true, {})).toBeUndefined();
  expect(interactiveLaunch(['tui'], false, {})).toBeUndefined();
  expect(interactiveLaunch(['tui'], true, {COSMEW_BACKEND_PROCESS: '0'})).toBeUndefined();
  expect(interactiveLaunch(['tui', '--backend-process'], true, {COSMEW_BACKEND_PROCESS: '0'})).toBeDefined();
});

test.each(['off', 'light', 'strict', 'adaptive'])('interactive launch accepts --verify %s', mode => {
  expect(interactiveLaunch(['--verify', mode], true, {})?.options).toMatchObject({verify: mode});
  expect(interactiveLaunch(['tui', `--verify=${mode}`], true, {})?.options).toMatchObject({verify: mode});
});

test('invalid or missing --verify values fall through to the canonical CLI', () => {
  for (const args of [['--verify', 'invalid'], ['--verify='], ['--verify']]) {
    expect(interactiveLaunch(['tui', ...args], true, {})).toBeUndefined();
  }
});

test.each(['--verify=invalid', '--verify'])('canonical CLI rejects %s with exit 64', async arg => {
  const child = Bun.spawn([process.execPath, 'apps/cli/src/index.ts', 'tui', arg], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const [status, diagnostic] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(JSON.parse(diagnostic)).toMatchObject({code: 'INVALID_INPUT'});
  expect(status).toBe(64);
});

test('interactive command routes and contradictory permission flags are preserved', () => {
  expect(interactiveLaunch(['config'], true, {})?.options.initialCommand).toBe('/config');
  expect(interactiveLaunch(['resume', 's1'], true, {})?.options.initialCommand).toBe('/resume s1');
  expect(interactiveLaunch(['tui', 'help'], true, {})?.options.initialCommand).toBe('/help');
  expect(() => interactiveLaunch(['--dangerously-skip-permissions', '--permission-mode', 'plan'], true, {})).toThrow();
});
