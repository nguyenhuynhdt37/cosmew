import {expect, test} from 'bun:test';
import {extractSubcommand, interactiveLaunch} from './cli/interactive/options';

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

test('removed verification flags are rejected as unknown options', async () => {
  for (const args of [['--verify', 'off'], ['--verify', 'strict'], ['--verify=strict'], ['--verify']]) {
    expect(interactiveLaunch(['tui', ...args], true, {})).toBeUndefined();
    const child = Bun.spawn([process.execPath, 'apps/cli/src/index.ts', 'tui', ...args], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    });
    const [status, diagnostic] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(JSON.parse(diagnostic)).toMatchObject({code: 'INVALID_INPUT'});
    expect(status).toBe(1);
  }
});

test('interactive command routes and contradictory permission flags are preserved', () => {
  expect(interactiveLaunch(['config'], true, {})?.options.initialCommand).toBe('/config');
  expect(interactiveLaunch(['resume', 's1'], true, {})?.options.initialCommand).toBe('/resume s1');
  expect(interactiveLaunch(['tui', 'help'], true, {})?.options.initialCommand).toBe('/help');
  expect(() => interactiveLaunch(['--dangerously-skip-permissions', '--permission-mode', 'plan'], true, {})).toThrow();
});

test('interactive launch resolves --inline, --fullscreen, --view and COSMEW_DISPLAY_MODE', () => {
  expect(interactiveLaunch(['--inline'], true, {})?.options.displayMode).toBe('inline');
  expect(interactiveLaunch(['tui', '--fullscreen'], true, {})?.options.displayMode).toBe('fullscreen');
  expect(interactiveLaunch(['tui', '--view', 'inline'], true, {})?.options.displayMode).toBe('inline');
  expect(interactiveLaunch(['--view=fullscreen'], true, {})?.options.displayMode).toBe('fullscreen');
  expect(interactiveLaunch(['tui'], true, {COSMEW_DISPLAY_MODE: 'inline'})?.options.displayMode).toBe('inline');
  expect(interactiveLaunch(['tui'], true, {COSMEW_DISPLAY_MODE: 'fullscreen'})?.options.displayMode).toBe('fullscreen');
  // Explicit CLI flag overrides environment default.
  expect(interactiveLaunch(['--fullscreen'], true, {COSMEW_DISPLAY_MODE: 'inline'})?.options.displayMode).toBe(
    'fullscreen',
  );
  // Conflicting or invalid values fall through to canonical CLI validation.
  expect(interactiveLaunch(['--inline', '--fullscreen'], true, {})).toBeUndefined();
  expect(interactiveLaunch(['--view', 'bogus'], true, {})).toBeUndefined();
  expect(interactiveLaunch(['--view'], true, {})).toBeUndefined();
  expect(interactiveLaunch(['tui'], true, {COSMEW_DISPLAY_MODE: 'bogus'})).toBeUndefined();
});

test('extractSubcommand routes web subcommand and preserves leading/trailing options', () => {
  expect(extractSubcommand(['web', '--port', '0', '--permission-mode', 'plan'])).toEqual({
    name: 'web',
    args: ['--port', '0', '--permission-mode', 'plan'],
  });
  expect(extractSubcommand(['--port', '8080', 'web', '--cd', '.'])).toEqual({
    name: 'web',
    args: ['--port', '8080', '--cd', '.'],
  });
  expect(extractSubcommand(['--', 'web'])).toBeUndefined();
});

test('canonical CLI rejects conflicting or invalid display mode flags with exit 64', async () => {
  for (const args of [['--inline', '--fullscreen'], ['--view', 'bogus'], ['--view']]) {
    const child = Bun.spawn([process.execPath, 'apps/cli/src/index.ts', 'tui', ...args], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    });
    const [status, diagnostic] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(JSON.parse(diagnostic)).toMatchObject({code: 'INVALID_INPUT'});
    expect(status).toBe(64);
  }
});
