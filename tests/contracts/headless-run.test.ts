import {afterEach, expect, spyOn, test} from 'bun:test';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {providerSchema, ProviderBillingError, type BackgroundTask, type CommandRuntime} from '@cosmew/contracts';
import {NativeCommandRuntime} from '@cosmew/tools';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {execCli, redactJsonValue, runExec} from '../../apps/cli/src/exec';
import {memoryVault, scriptedView, type ScriptedView} from '../fixtures';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** Provider wire fixture through the existing fetch port; no socket or OS execution claim. */
async function setup(
  allow?: string[],
  assistantText = 'FINAL private-output-marker',
  runtime?: CommandRuntime | ((root: string) => CommandRuntime),
) {
  const root = mkdtempSync(join(tmpdir(), 'fyn-headless-run-'));
  let failure = false;
  let tool = 'read';
  let toolInput: Record<string, unknown> | undefined;
  const views: ScriptedView[] = [];
  const taskNotifications: string[] = [];
  const fetchFixture = (async (input, init) => {
    const request = new Request(input, init);
    if (failure) return Response.json({error: {message: 'private-provider-error'}}, {status: 401});
    if (request.method === 'GET') return Response.json({data: [{id: 'fixture-model'}]});
    const body = (await request.json()) as {stream?: boolean; messages?: {role: string; content: unknown}[]};
    const view = scriptedView('chat', body);
    const base = {id: 'fixture', object: 'chat.completion.chunk', created: 123, model: 'fixture-model'};
    const calls = view.results.length
      ? undefined
      : [
          {
            index: 0,
            id: 'c1',
            type: 'function',
            function: {
              name: tool,
              arguments: JSON.stringify(
                toolInput ?? (tool === 'read' ? {path: 'in.txt'} : {url: 'https://example.com'}),
              ),
            },
          },
        ];
    if (!body.stream)
      return Response.json({
        id: 'fixture',
        object: 'chat.completion',
        created: 123,
        model: 'fixture-model',
        choices: [{index: 0, message: {role: 'assistant', content: 'hello'}, finish_reason: 'stop'}],
      });
    views.push(view);
    const notification = body.messages?.find(
      message =>
        message.role === 'user' &&
        typeof message.content === 'string' &&
        message.content.includes('<task-notification>'),
    );
    if (notification) taskNotifications.push(String(notification.content));
    const packets = [
      {
        ...base,
        choices: [
          {
            index: 0,
            delta: calls
              ? {role: 'assistant', content: 'intermediate', tool_calls: calls}
              : {role: 'assistant', content: notification ? 'FINAL after shell completion' : assistantText},
            finish_reason: null,
          },
        ],
      },
      {
        ...base,
        choices: [{index: 0, delta: {}, finish_reason: calls ? 'tool_calls' : 'stop'}],
        usage: {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6},
      },
    ];
    return new Response(packets.map(packet => `data: ${JSON.stringify(packet)}\n\n`).join('') + 'data: [DONE]\n\n', {
      headers: {'content-type': 'text/event-stream'},
    });
  }) as typeof fetch;
  const app = startup(join(root, 'state'), {
    vault: memoryVault(),
    fetch: fetchFixture,
    ...(allow
      ? {
          permissions: {allow},
          commands: () =>
            (typeof runtime === 'function' ? runtime(root) : runtime) ?? {
              id: 'headless-command-fixture',
              label: 'headless fixture',
              availability: () => ({ok: true}),
              capabilities: () => ({
                modes: ['danger-full-access'],
                network: true,
                tty: false,
                unsandboxed: true,
                shells: ['bash'],
                tools: [],
              }),
              run: async () => ({
                kind: 'exited',
                exitCode: 0,
                signal: null,
                output: 'fixture command ran',
                omittedBytes: 0,
                durationMs: 1,
              }),
            },
        }
      : {}),
  });
  cleanup.push(async () => {
    await app.shutdownCommands();
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  });
  app.redactor.register('private-output-marker');
  app.registry.add(
    providerSchema.parse({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.invalid/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    }),
  );
  await app.accounts.add('fixture', 'fixture', {kind: 'none'});
  const client = app.createFutrynClient(root);
  await client.discoverModels();
  client.selectModel('fixture-model');
  writeFileSync(join(root, 'in.txt'), 'real file');
  return {
    app,
    root,
    fetchFixture,
    views,
    taskNotifications,
    set: (options: {failure?: boolean; tool?: string; toolInput?: Record<string, unknown>}) => {
      failure = options.failure ?? failure;
      tool = options.tool ?? tool;
      toolInput = options.toolInput;
    },
  };
}

test('exec appends opt-in JSON timings after a fake-provider tool round and teardown', async () => {
  const {root, fetchFixture} = await setup();
  const previousHome = process.env.COSMEW_HOME;
  const previousTimings = process.env.COSMEW_EXEC_TIMINGS;
  process.env.COSMEW_HOME = join(root, 'state');
  const provider = spyOn(globalThis, 'fetch').mockImplementation(fetchFixture);
  const stdout = spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = spyOn(process.stderr, 'write').mockReturnValue(true);
  const args = ['--cd', root, '--verify', 'off', 'Read in.txt'];
  const lines = () =>
    stdout.mock.calls.flatMap(([chunk]) =>
      String(chunk)
        .trim()
        .split('\n')
        .map(line => JSON.parse(line)),
    );
  try {
    delete process.env.COSMEW_EXEC_TIMINGS;
    expect(await execCli(['--json', ...args])).toBe(0);
    const normal = lines();
    expect(normal.at(-1)?.type).toBe('turn.completed');
    expect(normal.some(event => event.type === 'exec.timings')).toBe(false);

    stdout.mockClear();
    process.env.COSMEW_EXEC_TIMINGS = '1';
    expect(await execCli(['--json', ...args])).toBe(0);
    const events = lines();
    expect(events.slice(0, -1).map(event => event.type)).toEqual(normal.map(event => event.type));
    const timing = events.at(-1);
    expect(timing).toMatchObject({type: 'exec.timings', processStartMs: 0, requestCount: 2});
    expect(timing.requestStartsMs).toHaveLength(2);
    expect(timing.requestStartsMs[0]).toBe(timing.firstRequestMs);
    const ordered = [
      timing.cliParsedMs,
      timing.startupStartedMs,
      timing.applicationReadyMs,
      timing.verifyStartedMs,
      timing.verifyFinishedMs,
      timing.mcpStartedMs,
      timing.mcpSettledMs,
      timing.turnSubmittedMs,
      timing.firstRequestMs,
      timing.firstProviderByteMs,
      timing.firstOutputMs,
      timing.requestStartsMs[1],
      timing.turnFinishedMs,
      timing.shutdownFinishedMs,
    ];
    expect(ordered.every(value => typeof value === 'number' && value >= 0)).toBe(true);
    expect(ordered).toEqual([...ordered].sort((a, b) => a - b));
    expect(timing.providerWaitMs).toBeGreaterThan(0);
    expect(timing.toolMs).toBeGreaterThan(0);

    stdout.mockClear();
    expect(await execCli(args)).toBe(0);
    expect(stdout.mock.calls.map(([chunk]) => String(chunk)).join('')).toBe('FINAL private-output-marker\n');
  } finally {
    stderr.mockRestore();
    stdout.mockRestore();
    provider.mockRestore();
    if (previousHome === undefined) delete process.env.COSMEW_HOME;
    else process.env.COSMEW_HOME = previousHome;
    if (previousTimings === undefined) delete process.env.COSMEW_EXEC_TIMINGS;
    else process.env.COSMEW_EXEC_TIMINGS = previousTimings;
  }
});

const TTY_LEASE_MS = 3000;

function yieldedShell(onWait?: (finish: () => void) => void) {
  let task: BackgroundTask | undefined;
  let startedAt = 0;
  let lease: ReturnType<typeof setTimeout> | undefined;
  let waiting = false;
  const stops: string[] = [];
  let listener: Parameters<NonNullable<CommandRuntime['observeBackgroundTasks']>>[0] | undefined;
  const finish = (status: 'done' | 'failed' | 'stopped') => {
    if (task?.status !== 'running') return;
    clearTimeout(lease);
    task = {...task, status, ...(status === 'done' ? {exitCode: 0, outputTail: 'shell finished'} : {})};
    listener?.({type: 'task.finished', task});
  };
  const runtime: CommandRuntime = {
    id: 'yielded-shell-fixture',
    label: 'yielded shell fixture',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['danger-full-access'],
      network: true,
      tty: true,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    async run(request) {
      startedAt = performance.now();
      task = {
        id: 'shell-fixture',
        kind: 'shell',
        description: request.command,
        status: 'running',
        startedAt: new Date().toISOString(),
        outputTail: '',
        ...(request.tty ? {tty: true} : {}),
      };
      if (request.tty) lease = setTimeout(() => finish('failed'), TTY_LEASE_MS);
      listener?.({type: 'task.started', task, parentSessionId: request.taskSessionId});
      return {
        kind: 'running',
        sessionId: task.id,
        exitCode: null,
        signal: null,
        output: '',
        omittedBytes: 0,
        durationMs: 1,
      };
    },
    async writeStdin() {
      throw new Error('fixture model did not request input');
    },
    backgroundTasks() {
      if (!waiting && task?.status === 'running') {
        waiting = true;
        onWait?.(() => finish('done'));
      }
      return task ? [task] : [];
    },
    observeBackgroundTasks(callback) {
      listener = callback;
      return () => {
        listener = undefined;
      };
    },
    async stopBackgroundTask(id) {
      if (task?.id !== id || task.status !== 'running') return false;
      stops.push(id);
      await Promise.resolve();
      finish('stopped');
      return true;
    },
    async shutdown() {
      clearTimeout(lease);
    },
  };
  return {runtime, stops, task: () => task, elapsed: () => performance.now() - startedAt};
}

async function runWithYieldedShell(shell: ReturnType<typeof yieldedShell>, tty: boolean, signal?: AbortSignal) {
  const x = await setup(['Bash(printf:*)'], 'FINAL initial answer', shell.runtime);
  x.set({tool: 'exec_command', toolInput: {cmd: 'printf fixture', tty, yield_time_ms: 2000}});
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  try {
    const exit = await runExec(x.app, {prompt: 'Start the shell', workspace: x.root, json: true}, signal);
    const events = lines.map(line => JSON.parse(line));
    return {
      ...x,
      exit,
      events,
      text: events
        .filter(event => event.type === 'textDelta')
        .map(event => event.text)
        .join(''),
    };
  } finally {
    output.mockRestore();
  }
}

test('headless exec stops a yielded TTY before its lease with just one model turn', async () => {
  const shell = yieldedShell();
  const result = await runWithYieldedShell(shell, true);
  expect(result.exit).toBe(0);
  expect(shell.stops).toEqual(['shell-fixture']);
  expect(shell.task()).toMatchObject({status: 'stopped', tty: true});
  expect(shell.elapsed()).toBeLessThan(TTY_LEASE_MS / 2);
  expect(result.views).toHaveLength(2); // Tool call and answer in one turn.
  expect(result.taskNotifications).toEqual([]);
  expect(result.text).toBe('intermediateFINAL initial answer');
  expect(result.events.filter(event => event.type === 'turn.completed')).toHaveLength(1);
  const resumed = result.app.createFutrynClient(result.root);
  resumed.resumeSession(resumed.listSessions()[0]!.id);
  expect(resumed.queuedMessages()).toEqual([]);
});

test('headless exec waits for a yielded pipe shell and delivers its completion in a follow-up turn', async () => {
  const shell = yieldedShell(finish => {
    setTimeout(finish, 25);
  });
  const result = await runWithYieldedShell(shell, false);
  expect(result.exit).toBe(0);
  expect(shell.stops).toEqual([]);
  expect(shell.task()?.status).toBe('done');
  expect(result.views).toHaveLength(3);
  expect(result.taskNotifications).toEqual([expect.stringContaining('shell finished')]);
  expect(result.text).toEndWith('FINAL after shell completion');
  expect(result.events.filter(event => event.type === 'turn.completed')).toHaveLength(1);
});

test('headless exec reports CANCELLED when aborted while waiting for a yielded pipe shell', async () => {
  const controller = new AbortController();
  const shell = yieldedShell(() => {
    queueMicrotask(() => controller.abort());
  });
  const result = await runWithYieldedShell(shell, false, controller.signal);
  expect(result.exit).toBe(1);
  expect(shell.task()?.status).toBe('running');
  expect(result.views).toHaveLength(2);
  expect(result.events.at(-1)).toMatchObject({type: 'turn.failed', error: {code: 'CANCELLED'}});
  expect(result.events.filter(event => event.type === 'turn.completed')).toHaveLength(0);
});

test('headless runner uses real dispatcher, JSONL order and final response output (0)', async () => {
  const x = await setup();
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  try {
    expect(
      await runExec(x.app, {
        prompt: 'read',
        workspace: x.root,
        json: true,
        outputLastMessage: join(x.root, 'last.txt'),
      }),
    ).toBe(0);
  } finally {
    output.mockRestore();
  }
  const jsonl = lines.join('');
  // Compare the serialized stream with d2d3efe3, masking IDs tied to the run or temporary workspace.
  const normalized = jsonl.replace(
    /("(?:requestId|accountId|sessionId|authorizationScopeHash|identity)":)"[^"]+"/g,
    '$1"<fixture-id>"',
  );
  expect(Bun.CryptoHasher.hash('sha256', normalized, 'hex')).toBe(
    'a6dc057ee912acf9daefc51d44a41a382ee79ebe4dba5d4941b481e418f80895',
  );
  const events = jsonl
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  expect(events.map(e => e.seq)).toEqual(events.map((_, i) => i + 1));
  expect(events.every(e => e.contractVersion === '1.85')).toBe(true);
  expect(events.some(e => e.type === 'toolResult' && e.result.content.includes('real file'))).toBe(true);
  expect(events.at(-1).type).toBe('turn.completed');
  expect(readFileSync(join(x.root, 'last.txt'), 'utf8')).toBe('FINAL [REDACTED]\n');
});

test.skipIf(process.platform === 'win32')(
  'headless acceptEdits runs read-only Git and ls with no Bash allow rules',
  async () => {
    const x = await setup([], undefined, root => new NativeCommandRuntime({workspaceRoot: root, platform: 'win32'}));
    const git = (...args: string[]) =>
      Bun.spawnSync(['/usr/bin/git', ...args], {
        cwd: x.root,
        env: {PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'},
      });
    expect(git('init', '-q').exitCode).toBe(0);
    writeFileSync(join(x.root, 'tracked.txt'), 'original\n');
    expect(git('add', 'tracked.txt').exitCode).toBe(0);
    expect(
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture').exitCode,
    ).toBe(0);
    writeFileSync(join(x.root, 'tracked.txt'), 'changed tracked content\n');
    writeFileSync(join(x.root, '.gitattributes'), 'tracked.txt filter=fixture\n');
    writeFileSync(join(x.root, 'fsmonitor'), '#!/bin/sh\ntouch fsmonitor-ran\n', {mode: 0o700});
    expect(git('config', 'core.fsmonitor', './fsmonitor').exitCode).toBe(0);
    expect(git('config', 'filter.fixture.clean', 'touch filter-ran; cat').exitCode).toBe(0);
    x.set({tool: 'exec_command', toolInput: {cmd: 'git status --short; ls -a'}});
    const lines: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(value => {
      lines.push(String(value));
      return true;
    });
    let exit: number;
    try {
      exit = await runExec(x.app, {
        prompt: 'inspect',
        workspace: x.root,
        permissions: {mode: 'acceptEdits'},
        json: true,
      });
    } finally {
      output.mockRestore();
    }
    const events = lines
      .join('')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    const result = events.find(event => event.type === 'toolResult' && event.result.name === 'exec_command')?.result;
    expect(result).toMatchObject({status: 'ok', exitCode: 0});
    expect(exit).toBe(0);
    expect(result.content).toContain('?? in.txt');
    expect(result.content).toContain(' M tracked.txt');
    expect(result.content).toMatch(/^\.git$/m);
    expect(existsSync(join(x.root, 'fsmonitor-ran'))).toBe(false);
    expect(existsSync(join(x.root, 'filter-ran'))).toBe(false);
    const records = x.app.db
      .query('SELECT phase, decision, reason FROM tool_audit WHERE call_id = ?')
      .all(result.callId);
    expect(records).toContainEqual({phase: 'decided', decision: 'allow', reason: 'known-safe-command'});
    expect(records).toContainEqual({phase: 'completed', decision: null, reason: null});
  },
  15000,
);

for (const mode of ['default', 'acceptEdits', 'plan'] as const) {
  test(`headless ${mode} mode refuses network and returns the denial to the model without waiting`, async () => {
    const x = await setup();
    x.set({tool: 'web_fetch'});
    const lines: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(value => {
      lines.push(String(value));
      return true;
    });
    try {
      expect(await runExec(x.app, {prompt: 'fetch', workspace: x.root, permissions: {mode}, json: true})).toBe(0);
    } finally {
      output.mockRestore();
    }
    expect(x.views.at(-1)!.results[0]!.content).toMatch(/denied|denial|approval/i);
    const events = lines
      .join('')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(events.some(e => e.type === 'toolResult' && e.result.status === 'denied')).toBe(true);
    expect(events.some(e => e.type === 'permission.requested')).toBe(false);
  });
}

test('headless Bash allow rules cannot authorize an external cwd without a TTY', async () => {
  const x = await setup(['Bash(printf:*)']);
  x.set({tool: 'exec_command', toolInput: {cmd: 'printf fixture', workdir: '..'}});
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  try {
    const status = await runExec(x.app, {
      prompt: 'Run fixture command',
      workspace: x.root,
      json: true,
    });
    if (status !== 0) throw new Error(lines.join(''));
  } finally {
    output.mockRestore();
  }
  expect(x.views.at(-1)!.results[0]!.content).toMatch(/denied/i);
  expect(lines.join('')).not.toContain('"type":"permission.requested"');
});

test('provider errors and cancellation return exit 1 with safe terminal JSONL', async () => {
  const x = await setup();
  x.set({failure: true});
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  try {
    expect(await runExec(x.app, {prompt: 'fail', workspace: x.root, json: true})).toBe(1);
    const controller = new AbortController();
    controller.abort();
    expect(await runExec(x.app, {prompt: 'cancel', workspace: x.root, json: true}, controller.signal)).toBe(1);
  } finally {
    output.mockRestore();
  }
  expect(lines.join('')).not.toContain('private-provider-error');
  expect(
    lines
      .map(line => JSON.parse(line))
      .filter(e => e.type === 'turn.failed')
      .map(e => e.error.code),
  ).toEqual(['AUTH', 'CANCELLED']);
});

test('exec --json and redactJsonValue redact quotes, backslashes, and Bearer tokens without breaking JSONL', async () => {
  const quoteSecret = 'sec"ret\\';
  const trailingSlashSecret = 'trail-slash\\';
  const x = await setup(undefined, `Model Bearer tok"extra and ${quoteSecret} and ${trailingSlashSecret}`);
  x.app.redactor.register(quoteSecret);
  x.app.redactor.register(trailingSlashSecret);
  writeFileSync(join(x.root, 'in.txt'), `Tool Bearer tok"extra and ${quoteSecret} and ${trailingSlashSecret}`);
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  try {
    expect(await runExec(x.app, {prompt: 'read', workspace: x.root, json: true})).toBe(0);
  } finally {
    output.mockRestore();
  }
  const raw = lines.join('');
  expect(raw).not.toContain(quoteSecret);
  expect(raw).not.toContain(trailingSlashSecret);
  expect(raw).not.toContain('tok"extra');
  const events = raw
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  expect(events.length).toBeGreaterThan(0);
  const toolEvent = events.find(e => e.type === 'toolResult');
  expect(toolEvent?.result?.content).toContain('Bearer [REDACTED]"extra');
  expect(toolEvent?.result?.content).toContain('[REDACTED]');

  const redactedObj = redactJsonValue(
    {
      [`key-${quoteSecret}`]: ['Bearer tok"extra', {nested: trailingSlashSecret}],
      billing: new ProviderBillingError(`Bearer tok"extra ${quoteSecret}`),
    },
    text => x.app.redactor.text(text),
  );
  const serialized = JSON.stringify(redactedObj);
  expect(serialized).not.toContain(quoteSecret);
  expect(serialized).not.toContain(trailingSlashSecret);
  expect(serialized).not.toContain('tok"extra');
  const parsed = JSON.parse(serialized) as Record<string, unknown>;
  expect(parsed['key-[REDACTED]']).toEqual(['Bearer [REDACTED]"extra', {nested: '[REDACTED]'}]);
  expect((parsed.billing as {message: string}).message).toContain('Bearer [REDACTED]"extra [REDACTED]');
});

test('headless verification emits a typed unknown verdict and Strict returns exit 3', async () => {
  const x = await setup();
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  try {
    expect(await runExec(x.app, {prompt: 'Make it better.', workspace: x.root, json: true, verify: 'strict'})).toBe(3);
  } finally {
    output.mockRestore();
  }
  const events = lines
    .join('')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  expect(events.every(event => event.contractVersion === '1.98')).toBe(true);
  expect(events.find(event => event.type === 'verification' && event.phase === 'completed')).toMatchObject({
    verdict: {mode: 'strict', status: 'unknown', required: 1, passed: 0},
  });
  expect(events.filter(event => event.type === 'textDelta').at(-1)).toMatchObject({source: 'host-verification'});
  expect(events.at(-1).type).toBe('turn.completed');
});

test.each(['light', 'adaptive'] as const)('headless CLI rejects removed --verify %s mode with exit 64', async mode => {
  const errors: string[] = [];
  const stderr = spyOn(process.stderr, 'write').mockImplementation(value => {
    errors.push(String(value));
    return true;
  });
  try {
    expect(await execCli(['--verify', mode, 'hi'])).toBe(64);
    expect(errors.join('')).toContain("Verification modes 'light' and 'adaptive' have been removed");
  } finally {
    stderr.mockRestore();
  }
});

test('headless Strict blocks unverified browser requirement with exit 3', async () => {
  const x = await setup();
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  try {
    expect(
      await runExec(x.app, {
        prompt: 'Web page `https://example.test/shop` shows `Cart`.',
        workspace: x.root,
        json: true,
        verify: 'strict',
      }),
    ).toBe(3);
  } finally {
    output.mockRestore();
  }
  const events = lines
    .join('')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  expect(events.find(event => event.type === 'verification' && event.phase === 'completed')).toMatchObject({
    contractVersion: '1.98',
    verdict: {mode: 'strict', status: 'blocked'},
  });
});

test('concurrent runExec --account and --model stay session-scoped without mutating global defaults', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyn-headless-concurrent-'));
  const seen: Array<{url: string; model: string}> = [];
  const fetchFixture = (async (input, init) => {
    const request = new Request(input, init);
    const url = request.url;
    if (request.method === 'GET') {
      return Response.json({
        data: url.includes('provider-a') ? [{id: 'model-a'}] : [{id: 'model-b'}],
      });
    }
    const body = (await request.json()) as {stream?: boolean; model?: string};
    const model = String(body.model ?? '');
    if (!body.stream) {
      return Response.json({
        id: 'verify',
        object: 'chat.completion',
        created: 123,
        model,
        choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
      });
    }
    seen.push({url, model});
    await new Promise(resolve => setTimeout(resolve, 15));
    const packets = [
      {
        id: 'turn',
        object: 'chat.completion.chunk',
        created: 123,
        model,
        choices: [{index: 0, delta: {role: 'assistant', content: `from:${model}`}, finish_reason: null}],
      },
      {
        id: 'turn',
        object: 'chat.completion.chunk',
        created: 123,
        model,
        choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6},
      },
    ];
    return new Response(packets.map(packet => `data: ${JSON.stringify(packet)}\n\n`).join('') + 'data: [DONE]\n\n', {
      headers: {'content-type': 'text/event-stream'},
    });
  }) as typeof fetch;

  const app = startup(join(root, 'state'), {vault: memoryVault(), fetch: fetchFixture});
  cleanup.push(async () => {
    await app.shutdownCommands();
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  });
  for (const id of ['provider-a', 'provider-b']) {
    app.registry.add(
      providerSchema.parse({
        id,
        name: id,
        protocol: 'chat',
        baseURL: `https://${id}.invalid/v1`,
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
      }),
    );
  }
  const accA = await app.accounts.add('provider-a', 'acct-a', {kind: 'none'});
  const accB = await app.accounts.add('provider-b', 'acct-b', {kind: 'none'});
  const setupClient = app.createFutrynClient(root);
  setupClient.useAccount(accA.id);
  await setupClient.discoverModels();
  setupClient.selectModel('model-a');
  setupClient.useAccount(accB.id);
  await setupClient.discoverModels();
  setupClient.selectModel('model-b');
  // Pin global default back to accA / model-a before concurrent exec runs.
  setupClient.useAccount(accA.id);
  setupClient.selectModel('model-a');
  const before = app.settings.read();
  expect(before.activeAccountId).toBe(accA.id);
  expect(before.selection).toEqual({accountId: accA.id, modelId: 'model-a'});

  const outA = join(root, 'out-a.txt');
  const outB = join(root, 'out-b.txt');
  const stdout = spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    const [rcA, rcB] = await Promise.all([
      runExec(app, {
        prompt: 'Run A',
        workspace: root,
        account: 'acct-a',
        model: 'model-a',
        json: false,
        outputLastMessage: outA,
      }),
      runExec(app, {
        prompt: 'Run B',
        workspace: root,
        account: 'acct-b',
        model: 'model-b',
        json: false,
        outputLastMessage: outB,
      }),
    ]);
    expect(rcA).toBe(0);
    expect(rcB).toBe(0);
  } finally {
    stdout.mockRestore();
  }
  expect(readFileSync(outA, 'utf8').trim()).toBe('from:model-a');
  expect(readFileSync(outB, 'utf8').trim()).toBe('from:model-b');
  expect(seen).toContainEqual({url: 'https://provider-a.invalid/v1/chat/completions', model: 'model-a'});
  expect(seen).toContainEqual({url: 'https://provider-b.invalid/v1/chat/completions', model: 'model-b'});

  // Global defaults remain untouched after both concurrent runs.
  const after = app.settings.read();
  expect(after.activeAccountId).toBe(accA.id);
  expect(after.selection).toEqual({accountId: accA.id, modelId: 'model-a'});
});
