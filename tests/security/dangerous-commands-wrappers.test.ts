import {beforeAll, describe, expect, test} from 'bun:test';
import {classifyCommand, dangerousCommandMatch} from '@cosmew/security';
import {unwrapPlainWrapper} from '../../packages/security/src/commands/dangerous-commands';
import {ensureShellParser, shellParsers} from '../../packages/tools/src/exec/shell/shell-parse';

beforeAll(async () => {
  expect(await ensureShellParser()).toBe(true);
});

const classify = (script: string) => classifyCommand(script, 'bash', shellParsers);

describe('unwrapPlainWrapper characterization', () => {
  test('non-wrapper commands and Object.prototype property names return undefined', () => {
    expect(unwrapPlainWrapper([])).toBeUndefined();
    expect(unwrapPlainWrapper(['ls', '-la'])).toBeUndefined();
    expect(unwrapPlainWrapper(['/bin/echo', 'hi'])).toBeUndefined();
    expect(unwrapPlainWrapper(['toString', 'ls'])).toBeUndefined();
    expect(unwrapPlainWrapper(['constructor', 'ls'])).toBeUndefined();
    expect(unwrapPlainWrapper(['__proto__', 'ls'])).toBeUndefined();
  });

  test('sudo unwraps -u, -g and --, and fails closed on unknown flags or missing operands', () => {
    expect(unwrapPlainWrapper(['sudo', 'ls', '-la'])).toEqual(['ls', '-la']);
    expect(unwrapPlainWrapper(['/usr/bin/sudo', '-u', 'root', '-g', 'wheel', 'rm', '-rf', '/'])).toEqual([
      'rm',
      '-rf',
      '/',
    ]);
    expect(unwrapPlainWrapper(['sudo', '-u', 'root', '--', 'rm', '-rf', '/'])).toEqual(['rm', '-rf', '/']);
    expect(unwrapPlainWrapper(['sudo', '--', '-dash-cmd', 'arg'])).toEqual(['-dash-cmd', 'arg']);

    // Fail-closed cases: unknown flag (-E, -n, -nu), missing option value, or missing inner command
    expect(unwrapPlainWrapper(['sudo', '-u', 'root', '-E', '--', 'rm', '-rf', '/'])).toBeNull();
    expect(unwrapPlainWrapper(['sudo', '-E', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['sudo', '-u'])).toBeNull();
    expect(unwrapPlainWrapper(['sudo', '-u', ''])).toBeNull();
    expect(unwrapPlainWrapper(['sudo', '-g'])).toBeNull();
    expect(unwrapPlainWrapper(['sudo', '-u', 'root'])).toBeNull();
    expect(unwrapPlainWrapper(['sudo', '--'])).toBeNull();
    expect(unwrapPlainWrapper(['sudo'])).toBeNull();
  });

  test('nohup, exec and command unwrap simple commands, handle command -v/-V, and reject unknown flags', () => {
    expect(unwrapPlainWrapper(['nohup', 'bun', 'test'])).toEqual(['bun', 'test']);
    expect(unwrapPlainWrapper(['nohup', '--', 'bun', 'test'])).toEqual(['bun', 'test']);
    expect(unwrapPlainWrapper(['exec', 'rm', '-f', 'tmp'])).toEqual(['rm', '-f', 'tmp']);
    expect(unwrapPlainWrapper(['exec', '--', 'rm', '-f', 'tmp'])).toEqual(['rm', '-f', 'tmp']);
    expect(unwrapPlainWrapper(['command', 'ls', '-1'])).toEqual(['ls', '-1']);
    expect(unwrapPlainWrapper(['command', '--', 'ls', '-1'])).toEqual(['ls', '-1']);

    // `command -v` / `command -V` are lookup queries, not executions (empty unwrapped command)
    expect(unwrapPlainWrapper(['command', '-v', 'rm'])).toEqual([]);
    expect(unwrapPlainWrapper(['command', '-V', 'rm'])).toEqual([]);

    // Fail-closed cases
    expect(unwrapPlainWrapper(['nohup', '-v', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['exec', '-a', 'fake', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['command', '-p', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['command', '--', '-v', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['nohup', '--', '-bad'])).toBeNull();
    expect(unwrapPlainWrapper(['nohup'])).toBeNull();
    expect(unwrapPlainWrapper(['exec', '--'])).toBeNull();
    expect(unwrapPlainWrapper(['command'])).toBeNull();
  });

  test('env unwraps -i, --ignore-environment, -u, --unset=, VAR=VAL and --, failing closed otherwise', () => {
    expect(unwrapPlainWrapper(['env', 'ls'])).toEqual(['ls']);
    expect(unwrapPlainWrapper(['/usr/bin/env', '-i', 'FOO=1', '_BAR=two', '--', 'rm', '-rf', '/tmp/x'])).toEqual([
      'rm',
      '-rf',
      '/tmp/x',
    ]);
    expect(
      unwrapPlainWrapper(['env', '--ignore-environment', '--unset=HOME', '-u', 'PATH', 'A=1', 'node', 'app.js']),
    ).toEqual(['node', 'app.js']);
    expect(unwrapPlainWrapper(['env', '--', '-weird-bin', 'arg'])).toEqual(['-weird-bin', 'arg']);

    // Fail-closed cases
    expect(unwrapPlainWrapper(['env'])).toBeNull();
    expect(unwrapPlainWrapper(['env', 'FOO=1'])).toBeNull();
    expect(unwrapPlainWrapper(['env', '-i', 'FOO=1', '--'])).toBeNull();
    expect(unwrapPlainWrapper(['env', '-u'])).toBeNull();
    expect(unwrapPlainWrapper(['env', '-u', ''])).toBeNull();
    expect(unwrapPlainWrapper(['env', '-S', 'rm -rf /'])).toBeNull();
    expect(unwrapPlainWrapper(['env', '--chdir=/tmp', 'ls'])).toBeNull();
  });

  test('nice unwraps bare and -n <signed-int>, failing closed on other flags or missing commands', () => {
    expect(unwrapPlainWrapper(['nice', 'ls', '-l'])).toEqual(['ls', '-l']);
    expect(unwrapPlainWrapper(['nice', '-n', '10', 'rm', '-f', 'a'])).toEqual(['rm', '-f', 'a']);
    expect(unwrapPlainWrapper(['nice', '-n', '-5', 'ls'])).toEqual(['ls']);
    expect(unwrapPlainWrapper(['nice', '-n', '+0', 'ls'])).toEqual(['ls']);

    // Fail-closed cases
    expect(unwrapPlainWrapper(['nice'])).toBeNull();
    expect(unwrapPlainWrapper(['nice', '-n'])).toBeNull();
    expect(unwrapPlainWrapper(['nice', '-n', '10'])).toBeNull();
    expect(unwrapPlainWrapper(['nice', '-n', 'abc', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['nice', '-10', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['nice', '--', 'ls'])).toBeNull();
  });

  test('timeout unwraps allowlisted options and duration, failing closed on bad options or durations', () => {
    expect(unwrapPlainWrapper(['timeout', '10', 'ls'])).toEqual(['ls']);
    expect(unwrapPlainWrapper(['timeout', '-k', '5', '10', 'rm', '-rf', '/tmp/x'])).toEqual(['rm', '-rf', '/tmp/x']);
    expect(
      unwrapPlainWrapper([
        '/usr/bin/timeout',
        '--foreground',
        '--preserve-status',
        '-s',
        'KILL',
        '--kill-after',
        '2s',
        '--signal',
        'TERM',
        '1.5m',
        'bun',
        'test',
      ]),
    ).toEqual(['bun', 'test']);
    expect(unwrapPlainWrapper(['timeout', '--', '30s', 'echo', 'ok'])).toEqual(['echo', 'ok']);
    expect(unwrapPlainWrapper(['timeout', '2h', 'ls'])).toEqual(['ls']);
    expect(unwrapPlainWrapper(['timeout', '1d', 'ls'])).toEqual(['ls']);

    // Fail-closed cases
    expect(unwrapPlainWrapper(['timeout'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '10'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '-k', '5', '10'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '-k'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '-s', '', '10', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '--kill-after=5', '10', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '--unknown', '10', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '10x', 'ls'])).toBeNull();
    expect(unwrapPlainWrapper(['timeout', '--', '-5', 'ls'])).toBeNull();
  });
});

describe('nested wrapper classification and dangerous-command integration', () => {
  test('nested allowlisted wrappers inspect through to the inner command', () => {
    expect(classify('sudo -u root -- env -i FOO=1 -- nice -n 10 timeout -k 5 10 rm -rf /tmp/x')).toMatchObject({
      dangerous: 'forced-rm',
    });
    expect(classify('nohup exec command -- env -u PATH nice -n 5 ls -la')).toMatchObject({
      commands: [['nohup', 'exec', 'command', '--', 'env', '-u', 'PATH', 'nice', '-n', '5', 'ls', '-la']],
      dangerous: null,
    });
    expect(classify('command -v rm')).toMatchObject({
      commands: [['command', '-v', 'rm']],
      dangerous: null,
    });
  });

  test('ambiguous or disallowed wrapper flags fail closed in classifyCommand and dangerousCommandMatch', () => {
    for (const script of [
      'sudo -u root -E -- ls',
      'env -S "rm -rf /"',
      'nice -10 ls',
      'nice -- ls',
      'timeout --kill-after=5 10 ls',
      'timeout -k 5 10',
      'exec -a fake ls',
    ]) {
      expect({script, ...classify(script)}).toMatchObject({
        script,
        commands: null,
        dangerous: 'other',
      });
    }

    expect(dangerousCommandMatch(['sudo', '-u', 'root', '-E', '--', 'ls'], shellParsers)).toBe('other');
    expect(dangerousCommandMatch(['env', '-i', 'FOO=1', '--'], shellParsers)).toBe('other');
  });
});
