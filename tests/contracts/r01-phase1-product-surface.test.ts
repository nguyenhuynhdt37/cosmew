import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {Redactor, SessionGrants} from '@cosmew/security';
import {NativeCommandRuntime, ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {WorkspaceRoot, detectProductSurface} from '@cosmew/workspace';
import {detectRuntimeErrors} from '../../packages/tools/src/exec/runtime-errors';
import {makeHarness} from '../fixtures/context-integrity';
import {sandboxConfig} from '../sandbox-config';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function workspace() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-r01-surfaces-')));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function write(root: string, path: string, content: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, content);
}

test.each([
  ['web', 'package.json', '{"dependencies":{"next":"*"},"scripts":{"dev":"next dev"}}'],
  ['api', 'requirements.txt', 'fastapi==1.0'],
  ['api', 'src/server.ts', 'Bun.serve({fetch: () => new Response("hello")});'],
  ['tui', 'Cargo.toml', '[dependencies]\nratatui = "1"'],
  ['cli', 'package.json', '{"bin":{"demo":"cli.ts"}}'],
  ['desktop', 'src-tauri/tauri.conf.json', '{}'],
  ['mobile', 'pubspec.yaml', 'dependencies:\n  flutter:\n    sdk: flutter\n'],
] as const)('detects %s from %s', async (surface, file, content) => {
  const root = workspace();
  write(root, file, content);
  expect(await detectProductSurface(root)).toMatchObject({surfaces: [surface], multiSurface: false});
});

test('collects monorepo signals and launch hints, ignoring escaped and oversized manifests', async () => {
  const root = workspace();
  const outside = workspace();
  write(root, 'apps/site/package.json', '{"dependencies":{"next":"*"},"scripts":{"dev":"next dev"}}');
  write(root, 'packages/api/package.json', '{"devDependencies":{"hono":"*"}}');
  write(root, 'packages/large/package.json', '{"dependencies":{"expo":"*"}}' + ' '.repeat(65536));
  write(outside, 'package.json', '{"dependencies":{"electron":"*"}}');
  symlinkSync(outside, join(root, 'apps', 'escape'), 'junction');
  const profile = await detectProductSurface(root);
  expect(profile).toEqual({
    surfaces: ['web', 'api'],
    multiSurface: true,
    signals: expect.arrayContaining(['apps/site:next', 'packages/api:hono']),
    launchHints: ['apps/site/package.json scripts.dev: next dev'],
  });
  expect((await detectProductSurface(root, AbortSignal.abort())).surfaces).toEqual([]);
});

test('skips denied manifests and distinguishes Solid terminal dependencies from web scripts', async () => {
  const root = workspace();
  write(
    root,
    'package.json',
    '{"dependencies":{"solid-js":"*","@opentui/solid":"*"},"scripts":{"start":"bun cli.ts"}}',
  );
  expect((await detectProductSurface(root)).surfaces).toEqual(['tui']);
  expect((await detectProductSurface(root, undefined, path => path !== 'package.json')).surfaces).toEqual([]);
  write(root, 'package.json', '{"dependencies":{"solid-js":"*"},"scripts":{"dev":"vite"}}');
  expect((await detectProductSurface(root)).surfaces).toEqual(['web']);
});

test('finds custom top-level apps in sorted order and skips generated directories and symlinks', async () => {
  const root = workspace();
  const outside = workspace();
  write(root, 'opencode/package.json', '{"bin":"cli.ts","scripts":{"start":"bun cli.ts"}}');
  write(root, 'cosmew/package.json', '{"dependencies":{"next":"*"},"scripts":{"dev":"next dev"}}');
  for (const directory of [
    '.hidden',
    'node_modules',
    'dist',
    'build',
    'out',
    'coverage',
    'target',
    'vendor',
    '__pycache__',
    'tmp',
    'temp',
    'logs',
  ]) {
    write(root, directory + '/package.json', '{"dependencies":{"hono":"*"},"scripts":{"dev":"ignored"}}');
  }
  write(outside, 'package.json', '{"dependencies":{"electron":"*"}}');
  symlinkSync(outside, join(root, 'a-external'), 'junction');
  symlinkSync(join(root, 'cosmew'), join(root, 'a-alias'), 'junction');
  expect(await detectProductSurface(root)).toEqual({
    surfaces: ['web', 'cli'],
    multiSurface: true,
    signals: ['cosmew:next', 'opencode/package.json:bin'],
    launchHints: ['cosmew/package.json scripts.dev: next dev', 'opencode/package.json scripts.start: bun cli.ts'],
  });
});

test('custom scopes share the 16-manifest cap with root and monorepo scopes', async () => {
  const root = workspace();
  for (const scope of ['', 'apps/site/', 'packages/cli/']) {
    for (const manifest of ['package.json', 'requirements.txt', 'Cargo.toml', 'go.mod', 'pubspec.yaml']) {
      write(root, scope + manifest, '');
    }
  }
  write(root, 'cosmew/package.json', '{"dependencies":{"next":"*"},"scripts":{"dev":"next dev"}}');
  write(root, 'z-over-cap/package.json', '{"dependencies":{"electron":"*"}}');
  expect(await detectProductSurface(root)).toMatchObject({
    surfaces: ['web'],
    launchHints: ['cosmew/package.json scripts.dev: next dev'],
  });
});

test('launch hints redact a secret that would otherwise be clipped at the display limit', async () => {
  const root = workspace();
  const secret = 'registered-fixture-secret-'.repeat(8);
  const redactor = new Redactor();
  redactor.register(secret);
  write(
    root,
    'cosmew/package.json',
    JSON.stringify({dependencies: {next: '*'}, scripts: {dev: `next dev --token ${secret}`}}),
  );
  const profile = await detectProductSurface(root, undefined, undefined, text => redactor.text(text));
  expect(profile.launchHints).toEqual(['cosmew/package.json scripts.dev: next dev --token [REDACTED]']);
});

function native(root: string) {
  const runtime = new NativeCommandRuntime({workspaceRoot: root});
  cleanup.push(() => runtime.shutdown());
  return runtime;
}

const probeNames = ['verify_http', 'verify_terminal'];
const done = {text: 'Done.'};
const commandFor = (file: string) =>
  process.platform === 'win32' ? `bun ${file}` : `exec '${process.execPath.replaceAll("'", "'\\''")}' ${file}`;

test.each(['off', 'strict'] as const)(
  '%s gates product hints and probe schemas without changing instructions',
  async mode => {
    let calls = 0;
    let activeRuntime!: NativeCommandRuntime;
    const make = () => {
      const h = makeHarness(workspace(), {
        tools: 'exec_command',
        verification: {mode, budget: {maxSteps: 0}},
        commandRuntime: root => (activeRuntime = native(root)),
        verificationSurface: root => async () => {
          calls++;
          return detectProductSurface(root);
        },
      });
      cleanup.push(h.close);
      write(h.workspace, 'package.json', '{"dependencies":{"hono":"*","ink":"*"}}');
      return h;
    };
    const mechanical = await make().send('Run `bun test tests/cart.test.ts`.', [done]);
    const prose = await make().send('Check that the checkout API works and that the terminal menu is usable.', [done]);
    const named = (name: string) => expect.objectContaining({function: expect.objectContaining({name})});
    const system = (turn: typeof mechanical) => turn.requests[0]?.messages.find(message => message.role === 'system');
    for (const name of probeNames) expect(mechanical.requests[0]?.tools).not.toContainEqual(named(name));
    expect(system(mechanical)).toEqual(system(prose));
    expect(JSON.stringify(mechanical.requests)).not.toContain('Detected product surfaces');
    if (mode === 'off') {
      expect(calls).toBe(0);
      for (const name of probeNames) expect(prose.requests[0]?.tools).not.toContainEqual(named(name));
      expect(JSON.stringify(prose.requests)).not.toContain('Detected product surfaces');
      expect(prose.events.some(event => event.type.startsWith('verification.'))).toBe(false);
    } else {
      expect(calls).toBe(2);
      expect(prose.requests[0]?.tools).toContainEqual(named('verify_http'));
      if (activeRuntime.capabilities().tty) expect(prose.requests[0]?.tools).toContainEqual(named('verify_terminal'));
      expect(JSON.stringify(prose.requests)).toContain(
        'Detected product surfaces (untrusted workspace manifests): api, tui',
      );
    }
  },
);

test.each([
  ['ready', 'fail'],
  ['TypeError: checkout broke', 'pass'],
] as const)('grades exit-zero output for %s as %s while preserving stdout and stderr', async (expectedText, status) => {
  const h = makeHarness(workspace(), {
    tools: 'exec_command',
    verification: {mode: 'strict', budget: {maxSteps: 0}},
    commandRuntime: native,
  });
  cleanup.push(h.close);
  write(
    h.workspace,
    'run.ts',
    'console.log("ready"); console.error("TypeError: checkout broke\\n    at run (run.ts:1:1)");',
  );
  const cmd = commandFor('run.ts');
  const turn = await h.send(`CLI command \`${cmd}\` prints \`${expectedText}\`.`, [
    {id: 'run', name: 'exec_command', input: {cmd}},
    done,
  ]);
  expect(turn.tools[0]?.verification?.probe).toMatchObject({
    kind: 'command',
    observation: {
      exitCode: 0,
      stdoutExcerpt: 'ready\n',
      stderrExcerpt: expect.stringContaining('at run'),
      runtimeErrors: ['TypeError: checkout broke'],
    },
  });
  expect(h.verification()?.criteria[0]?.status).toBe(status);
  if (status === 'fail') expect(h.verification()?.criteria[0]?.reason).toContain('stderr · TypeError');
});

test.each([
  ['Error: checkout broke\n    at checkout (app.ts:1:1)', 'Error: checkout broke'],
  [
    'Traceback (most recent call last):\n  File "app.py", line 1\nValueError: invalid order',
    'ValueError: invalid order',
  ],
  ['panic: bad checkout', 'panic: bad checkout'],
  ["thread 'main' panicked at src/main.rs:1:1", "thread 'main' panicked at src/main.rs:1:1"],
  ['sh: line 1: 412 Segmentation fault', 'sh: line 1: 412 Segmentation fault'],
  ['FATAL ERROR: Out of memory', 'FATAL ERROR: Out of memory'],
])('identifies runtime error %s in a bounded stream', (stream, line) => {
  expect(detectRuntimeErrors('', stream)).toEqual([line]);
});

test('native task log cursors survive collection and keep the last 8 KiB', async () => {
  const root = workspace();
  const runtime = native(root);
  const owner = 'r01-recent-logs';
  write(
    root,
    'logs.ts',
    `
    process.stdout.write('x'.repeat(8250) + 'ready');
    process.stdin.on('data', () => console.error('runtime stderr'));
  `,
  );
  const launch = await runtime.run({
    command: commandFor('logs.ts'),
    taskSessionId: owner,
    cwd: root,
    maxOutputBytes: 1024,
    timeoutMs: 10000,
    yieldTimeMs: process.platform === 'win32' ? 4000 : 1500,
    verificationRunMarker: crypto.randomUUID(),
    sandbox: {mode: 'danger-full-access', unsandboxed: true, network: true},
  });
  const task = runtime.verificationTask(launch.sessionId!, owner)!;
  expect(task.readLogs?.()).toHaveLength(8192);
  expect(task.readLogs?.(undefined, 5)).toBe('ready');
  const cursor = task.logCursor?.();
  expect(cursor).toBe(8255);
  const collected = await runtime.writeStdin(launch.sessionId!, 'collect\n', 500);
  expect(collected.output).toContain('runtime stderr');
  expect(task.readLogs?.(cursor, 4096)).toBe('runtime stderr\n');
  expect(task.readLogs?.(undefined, 5)).toBe('derr\n');
});

test('HTTP rejects unsafe headers and scopes approvals to masked auth and custom headers', async () => {
  const root = workspace();
  const runtime = native(root);
  runtime.verificationTask = () => ({cwd: root, processId: 123, startedAt: 1});
  const reviews: Parameters<ToolDispatcherOptions['approve']>[0][] = [];
  const secret = 'registered-fixture-secret';
  const redact = new Redactor();
  redact.register(secret);
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    commands: runtime,
    sandbox: () => sandboxConfig({enabled: false}),
    sessionId: () => 'fixture-owner',
    grants: new SessionGrants(),
    approve: async request => {
      reviews.push(request);
      return 'deny';
    },
    redact: text => redact.text(text),
  });
  const input = {
    task_id: crypto.randomUUID(),
    url: 'http://127.0.0.1:12345/',
    assertions: [{kind: 'status', equals: 200}],
  };
  const invoke = (extra: object) =>
    dispatcher.invoke(
      {id: crypto.randomUUID(), name: 'verify_http', input: {...input, ...extra}},
      undefined,
      undefined,
      undefined,
      {
        propose: async () => false,
      },
    );
  for (const args of [
    {test_auth: {kind: 'bearer', token: secret}},
    {test_auth: {kind: 'bearer', token: 'sk-fixture-vendor-shaped'}},
    {test_auth: {kind: 'cookie', cookie: 'session=ghp_fixture-vendor-shaped'}},
    {test_auth: {kind: 'header', name: 'authorization', value: 'Bearer sk-fixture-vendor-shaped'}},
    {test_auth: {kind: 'header', name: 'connection', value: 'anything'}},
    {headers: {Authorization: 'fixture'}},
    {headers: {Cookie: 'fixture'}},
    {headers: {'x-api-key': 'fixture'}},
    {headers: {'x-client': secret}},
    {headers: {Host: 'example.invalid'}},
    {headers: {'x-client': 'checkout\r\nx-injected: value'}},
    {headers: {'not a header': 'value'}},
    {headers: {'x-client': 'x'.repeat(1025)}},
    {headers: Object.fromEntries(Array.from({length: 17}, (_, i) => ['x-extra-' + i, 'value']))},
    {method: 'POST', body: '{"token":"example"}'},
  ]) {
    expect((await invoke(args)).code).toBe('INVALID_INPUT');
    expect(reviews).toHaveLength(0);
  }

  for (const [token, client] of [
    ['fixture-one-bearer', 'checkout'],
    ['fixture-two-bearer', 'checkout'],
    ['fixture-two-bearer', 'billing'],
  ]) {
    const result = await invoke({test_auth: {kind: 'bearer', token}, headers: {'x-client': client}});
    expect(result.status).toBe('denied');
    expect(JSON.stringify(reviews.at(-1))).not.toContain(token as string);
    expect(reviews.at(-1)?.review?.target).toContain('Test auth: bearer (value hidden)');
  }
  expect(new Set(reviews.map(review => review.scopeKey)).size).toBe(3);
});

test('HTTP sends loopback test credentials, masks their echoes and correlates real stderr', async () => {
  const root = workspace();
  const runtime = native(root);
  const reviews: unknown[] = [];
  const owner = crypto.randomUUID();
  const secret = 'registered-fixture-secret';
  const redact = new Redactor();
  redact.register(secret);
  const token = 'fixture-bearer-marker';
  const cookie = 'fixture-cookie-marker';
  const approve: ToolDispatcherOptions['approve'] = async request => {
    reviews.push(request);
    return 'once';
  };
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    commands: runtime,
    sandbox: () => sandboxConfig({enabled: false}),
    sessionId: () => owner,
    grants: new SessionGrants(),
    approve,
    redact: text => redact.text(text),
  });
  const invoke = (name: string, input: object) =>
    dispatcher.invoke({id: crypto.randomUUID(), name, input}, undefined, undefined, undefined, {
      propose: async () => false,
    });
  write(
    root,
    'server.ts',
    `
    const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
      const auth = req.headers.get('authorization') ?? req.headers.get('cookie') ?? req.headers.get('x-local-auth');
      if (auth !== 'Bearer ${token}' && auth !== 'session=${cookie}' && auth !== 'fixture-header-marker')
        return new Response('Unauthorized', {status: 401});
      if (new URL(req.url).pathname === '/error') {
        console.error(new Error('backend failed for ' + auth).stack);
        return new Response(auth, {status: 500});
      }
      return new Response(auth, {headers: {'x-client': req.headers.get('x-client') ?? ''}});
    }});
    console.log('PORT=' + server.port);
  `,
  );
  const launch = await invoke('exec_command', {
    cmd: commandFor('server.ts'),
    yield_time_ms: process.platform === 'win32' ? 4000 : 1500,
  });
  const port = /PORT=(\d+)/.exec(launch.content)?.[1];
  if (!port || !launch.sessionId) throw new Error('Loopback fixture failed to start: ' + launch.content);
  const url = `http://127.0.0.1:${port}`;
  const input = {task_id: launch.sessionId, url, assertions: [{kind: 'status', equals: 401}]};
  expect((await invoke('verify_http', input)).status).toBe('ok');

  for (const test_auth of [
    {kind: 'bearer', token},
    {kind: 'cookie', cookie: 'session=' + cookie},
    {kind: 'header', name: 'x-local-auth', value: 'fixture-header-marker'},
  ]) {
    const result = await invoke('verify_http', {
      ...input,
      test_auth,
      headers: {'x-client': 'checkout'},
      assertions: [
        {kind: 'status', equals: 200},
        {kind: 'header', name: 'x-client', equals: 'checkout'},
      ],
    });
    expect(result.status).toBe('ok');
    expect(result.verification?.probe).toMatchObject({observation: {authKind: test_auth.kind, status: 200}});
    for (const value of [token, cookie, 'fixture-header-marker']) expect(JSON.stringify(result)).not.toContain(value);
  }

  const failure = await invoke('verify_http', {
    ...input,
    url: url + '/error',
    test_auth: {kind: 'cookie', cookie: 'session=' + cookie},
  });
  expect(failure.code).toBe('VERIFY_ASSERTION_FAILED');
  expect(failure.verification?.probe).toMatchObject({
    observation: {status: 500, authKind: 'cookie', serverLogs: expect.stringContaining('Error: backend failed')},
  });
  expect(failure.content).toContain('Server logs (untrusted data):\n');
  expect(failure.content).toContain('at fetch');
  expect(failure.content).not.toContain('PORT=');
  const fallback = await invoke('verify_http', input);
  expect(fallback.verification?.probe).toMatchObject({
    observation: {status: 401, serverLogs: expect.stringContaining('Error: backend failed')},
  });
  for (const value of [token, cookie, 'fixture-header-marker']) {
    expect(JSON.stringify(failure)).not.toContain(value);
    expect(JSON.stringify(fallback)).not.toContain(value);
    expect(JSON.stringify(reviews)).not.toContain(value);
  }
}, 120000);
