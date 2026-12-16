import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {providerSchema, type BackgroundTask, type CommandRuntime} from '@cosmew/contracts';
import {REMOTE_IPC_PROTOCOL_VERSION} from '@cosmew/sdk';
import {connectOrSpawnDetachedBackend, daemonPaths} from '../../apps/cli/src/backend/daemon';
import {
  CHILD_SHUTDOWN_TIMEOUT_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  spawnBackendProcess,
} from '../../apps/cli/src/backend/main';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {execCli} from '../../apps/cli/src/exec/cli';
import {runExec} from '../../apps/cli/src/exec/main';
import {extractSubcommand} from '../../apps/cli/src/commands/launch-options';
import {DEFAULT_NPM_REGISTRY} from '../../apps/cli/src/updater/check';
import {compareSemver, detectInstallMethod, hostReleaseAssetName} from '../../apps/cli/src/updater/detect';
import {
  buildCommandSpawnInvocation,
  defaultRunCommand,
  packageManagerUpgradeCommand,
  replaceStandaloneBinary,
  runSelfUpdate,
} from '../../apps/cli/src/updater/install';
import {memoryVault, scriptedView} from '../fixtures';

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function sseChat(
  text: string,
  options: {
    model?: string;
    calls?: Array<{id: string; name: string; args: Record<string, unknown>}>;
    usage?: {prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number};
  } = {},
): Response {
  const model = options.model ?? 'primary-model';
  const base = {id: 'chat-fixture', object: 'chat.completion.chunk', created: 123, model};
  const delta = options.calls?.length
    ? {
        role: 'assistant',
        content: text || null,
        tool_calls: options.calls.map((call, index) => ({
          index,
          id: call.id,
          type: 'function',
          function: {name: call.name, arguments: JSON.stringify(call.args)},
        })),
      }
    : {role: 'assistant', content: text};
  const packets = [
    {...base, choices: [{index: 0, delta, finish_reason: null}]},
    {
      ...base,
      choices: [{index: 0, delta: {}, finish_reason: options.calls?.length ? 'tool_calls' : 'stop'}],
      usage: options.usage ?? {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15},
    },
  ];
  return new Response(packets.map(p => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: {'content-type': 'text/event-stream'},
  });
}

describe('Phase 4C — Backend host graceful shutdown & daemon stale-socket reclaim', () => {
  test('backend host shutdown timeout budgets allow slow graceful cleanup before parent kills child', async () => {
    expect(CHILD_SHUTDOWN_TIMEOUT_MS).toBeGreaterThanOrEqual(2_500);
    expect(DEFAULT_CLOSE_TIMEOUT_MS).toBeGreaterThan(CHILD_SHUTDOWN_TIMEOUT_MS);

    const dir = makeTempDir('cosmew-graceful-close-');
    const proof = join(dir, 'flushed.txt');
    const entry = join(dir, 'slow-shutdown-backend.ts');
    writeFileSync(
      entry,
      `import {writeFileSync} from 'node:fs';
      process.on('message', message => {
        if (message.type === 'hello') {
          process.send({
            type: 'hello-ack',
            protocolVersion: ${REMOTE_IPC_PROTOCOL_VERSION},
            revision: 0,
            state: {},
          });
        } else if (message.type === 'shutdown') {
          setTimeout(() => {
            writeFileSync(${JSON.stringify(proof)}, 'flushed-cleanly');
            process.send({type: 'shutdown-ack'});
            setTimeout(() => process.exit(0), 20);
          }, 600);
        }
      });
      setInterval(() => {}, 1000);
      `,
    );

    const backend = await spawnBackendProcess({workspace: dir, cliEntryPath: entry});
    try {
      await backend.close();
      const exited = await backend.exited;
      expect(exited.exitCode).toBe(0);
      expect(readFileSync(proof, 'utf8')).toBe('flushed-cleanly');
    } finally {
      backend.kill('SIGKILL');
    }
  }, 10_000);

  test.skipIf(process.platform === 'win32')(
    'connectOrSpawnDetachedBackend reclaims dead 0700 and 0755 sockets immediately instead of deadlocking',
    async () => {
      for (const staleMode of [0o700, 0o755] as const) {
        const root = realpathSync(mkdtempSync('/tmp/cosmew-p4-reclaim-'));
        cleanups.push(() => rmSync(root, {recursive: true, force: true}));
        const state = join(root, 'state');
        const workspace = join(root, 'workspace');
        const home = join(root, 'home');
        mkdirSync(workspace, {recursive: true});
        mkdirSync(home, {recursive: true});

        const app = startup(state, {vault: memoryVault(), offline: true});
        try {
          app.createFutrynClient(workspace).trustWorkspace();
        } finally {
          await app.shutdownCommands();
          app.db.close();
        }

        const paths = daemonPaths(state, workspace, '[]');
        mkdirSync(join(state, 'run'), {recursive: true, mode: 0o700});
        chmodSync(join(state, 'run'), 0o700);

        // Simulate a prior daemon crashing after `listen()` and before `chmodSync(0o600)` + `writeDaemonMetadata()`.
        const bindScript = `
          import {chmodSync} from 'node:fs';
          import {createServer} from 'node:net';
          const server = createServer();
          server.listen(${JSON.stringify(paths.socketPath)}, () => {
            chmodSync(${JSON.stringify(paths.socketPath)}, ${staleMode});
            console.log('BOUND');
          });
          setInterval(() => {}, 1000);
        `;
        const crashedDaemon = Bun.spawn([process.execPath, '-e', bindScript], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const reader = crashedDaemon.stdout.getReader();
        let out = '';
        while (!out.includes('BOUND')) {
          const {value, done} = await reader.read();
          if (done) break;
          out += new TextDecoder().decode(value);
        }
        reader.releaseLock();
        crashedDaemon.kill('SIGKILL');
        await crashedDaemon.exited;

        expect(lstatSync(paths.socketPath).isSocket()).toBe(true);
        expect(lstatSync(paths.socketPath).mode & 0o777).toBe(staleMode);
        expect(existsSync(paths.metadataPath)).toBe(false);

        const startedAt = Date.now();
        const handle = await connectOrSpawnDetachedBackend({
          workspace,
          stateDirectory: state,
          env: {
            ...process.env,
            HOME: home,
            TMPDIR: home,
            NODE_ENV: 'test',
            COSMEW_COMMAND_BACKEND: 'none',
            COSMEW_DISABLE_DESKTOP_NOTIFICATIONS: '1',
          },
          idleTimeoutMs: 300,
          handshakeTimeoutMs: 5_000,
        });
        try {
          expect(Date.now() - startedAt).toBeLessThan(4_500);
          expect(handle.reattached).toBe(false);
          expect(lstatSync(paths.socketPath).mode & 0o777).toBe(0o600);
          expect(existsSync(paths.metadataPath)).toBe(true);
        } finally {
          handle.kill('SIGTERM');
          handle.detach();
          await handle.exited;
        }
      }
    },
    20_000,
  );

  test.skipIf(process.platform === 'win32')(
    'connectOrSpawnDetachedBackend refuses a live non-0600 socket without unlinking it',
    async () => {
      const root = realpathSync(mkdtempSync('/tmp/cosmew-p4-live-badmode-'));
      cleanups.push(() => rmSync(root, {recursive: true, force: true}));
      const state = join(root, 'state');
      const workspace = join(root, 'workspace');
      mkdirSync(workspace, {recursive: true});
      mkdirSync(join(state, 'run'), {recursive: true, mode: 0o700});
      chmodSync(join(state, 'run'), 0o700);
      chmodSync(state, 0o700);

      const paths = daemonPaths(state, workspace, '[]');
      const liveServer = createServer();
      await new Promise<void>((resolveListen, rejectListen) => {
        liveServer.once('error', rejectListen);
        liveServer.listen(paths.socketPath, () => resolveListen());
      });
      chmodSync(paths.socketPath, 0o666);
      try {
        await expect(
          connectOrSpawnDetachedBackend({
            workspace,
            stateDirectory: state,
            handshakeTimeoutMs: 1_000,
          }),
        ).rejects.toThrow(/mode 0600/i);
        expect(existsSync(paths.socketPath)).toBe(true);
      } finally {
        await new Promise<void>(resolveClose => liveServer.close(() => resolveClose()));
      }
    },
  );
});

describe('Phase 4C — CLI interactive-options (-p before web) & in-process displayMode', () => {
  test('extractSubcommand supports short -p flag before web without misparsing its port value', () => {
    expect(extractSubcommand(['-p', '8080', 'web'])).toEqual({
      name: 'web',
      args: ['-p', '8080'],
    });
    expect(extractSubcommand(['-p8080', 'web', '--cd', '.'])).toEqual({
      name: 'web',
      args: ['-p8080', '--cd', '.'],
    });
    expect(extractSubcommand(['web', '-p', '8080'])).toEqual({
      name: 'web',
      args: ['-p', '8080'],
    });
    expect(extractSubcommand(['-p', 'web'])).toBeUndefined();
    expect(extractSubcommand(['-p'])).toBeUndefined();
  });

  test('in-process TUI branches in main.ts all forward displayMode to runTuiWithBackgroundMcp', () => {
    const mainSource = readFileSync(resolve('apps/cli/src/main.ts'), 'utf8');
    const calls = [...mainSource.matchAll(/await runTuiWithBackgroundMcp\([\s\S]*?\}\);/g)].map(m => m[0]);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      expect(call).toContain('displayMode: display.mode');
    }
  });
});

describe('Phase 4C — cosmew exec hardening (schema validation, cumulative budgets, exit 4, fallback)', () => {
  test('exec --json-schema rejects non-regular files (/dev/zero, FIFO, directory), oversized files, and reports specific errors before HELP', async () => {
    const dir = makeTempDir('cosmew-p4-schema-');
    const oversized = join(dir, 'huge.json');
    writeFileSync(oversized, '{"type":"string","description":"' + 'a'.repeat(260 * 1024) + '"}');

    const runCli = async (args: string[]) => {
      let stderrText = '';
      const spy = spyOn(process.stderr, 'write').mockImplementation(chunk => {
        stderrText += String(chunk);
        return true;
      });
      try {
        const code = await execCli(args);
        return {code, stderrText};
      } finally {
        spy.mockRestore();
      }
    };

    const big = await runCli(['--json-schema', `@${oversized}`, 'hi']);
    expect(big.code).toBe(64);
    expect(big.stderrText).toMatch(/^Error: Invalid --json-schema:.*size limit/);
    expect(big.stderrText).toContain('cosmew exec');

    const directoryRes = await runCli(['--json-schema', `@${dir}`, 'hi']);
    expect(directoryRes.code).toBe(64);
    expect(directoryRes.stderrText).toMatch(/^Error: Invalid --json-schema:.*regular file/);

    const externalRef = await runCli(['--json-schema', '{"$ref":"https://evil.example/schema.json"}', 'hi']);
    expect(externalRef.code).toBe(64);
    expect(externalRef.stderrText).toMatch(/^Error: Invalid --json-schema:/);

    if (process.platform !== 'win32') {
      const devZero = await runCli(['--json-schema', '@/dev/zero', 'hi']);
      expect(devZero.code).toBe(64);
      expect(devZero.stderrText).toMatch(/^Error: Invalid --json-schema:.*regular file/);

      const fifoPath = join(dir, 'schema.fifo');
      const mkfifo = Bun.spawnSync(['mkfifo', fifoPath]);
      if (mkfifo.exitCode === 0) {
        const startedAt = Date.now();
        const fifoRes = await runCli(['--json-schema', `@${fifoPath}`, 'hi']);
        expect(Date.now() - startedAt).toBeLessThan(2_000);
        expect(fifoRes.code).toBe(64);
        expect(fifoRes.stderrText).toMatch(/^Error: Invalid --json-schema:.*regular file/);
      }
    }
  });

  test('exec returns exit 4 on budget_steps exhaustion and accumulates --max-turns across schema repair turns', async () => {
    const dir = makeTempDir('cosmew-p4-budget-steps-');
    writeFileSync(join(dir, 'sample.txt'), 'hello');

    // Case 1: single turn hits budget_steps (maxTurns=1, model makes a tool call -> round 1 withdraws tools)
    const state1 = join(dir, 'state-1');
    let calls1 = 0;
    const app1 = startup(state1, {
      vault: memoryVault(),
      fetch: (async (input, init) => {
        const req = new Request(input, init);
        if (req.method === 'GET') return Response.json({data: [{id: 'primary-model'}]});
        const body = (await req.json()) as {stream?: boolean; messages?: Array<{role: string; content: unknown}>};
        if (!body.stream) {
          return Response.json({
            id: 'verify',
            object: 'chat.completion',
            created: 123,
            model: 'primary-model',
            choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
          });
        }
        calls1++;
        const view = scriptedView('chat', body);
        if (view.results.length === 0) {
          return sseChat('', {calls: [{id: 'call-1', name: 'read', args: {path: 'sample.txt'}}]});
        }
        return sseChat('Partial answer after hitting step budget.');
      }) as typeof fetch,
    });
    cleanups.push(async () => {
      await app1.shutdownCommands();
      app1.db.close();
    });
    app1.registry.add(
      providerSchema.parse({
        id: 'primary-gw',
        name: 'Primary GW',
        protocol: 'chat',
        baseURL: 'https://primary.invalid/v1',
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
        models: ['primary-model'],
      }),
    );
    await app1.accounts.add('primary-gw', 'acct-primary', {kind: 'none'});
    const setupClient1 = app1.createFutrynClient(dir);
    await setupClient1.discoverModels();
    setupClient1.selectModel('primary-model');

    const jsonLines: string[] = [];
    const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(chunk => {
      jsonLines.push(String(chunk));
      return true;
    });
    const stderrSpy = spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const code1 = await runExec(app1, {
        prompt: 'Read sample.txt and finish',
        workspace: dir,
        json: true,
        maxTurns: 1,
      });
      expect(code1).toBe(4);
      const events = jsonLines
        .join('')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(events.at(-1)).toMatchObject({type: 'turn.failed', error: {code: 'BUDGET'}});
      expect(calls1).toBe(2);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }

    // Case 2: cumulative --max-turns=1 stops before --json-schema repair turn (no second model call)
    const state2 = join(dir, 'state-2');
    let calls2 = 0;
    const app2 = startup(state2, {
      vault: memoryVault(),
      fetch: (async (input, init) => {
        const req = new Request(input, init);
        if (req.method === 'GET') return Response.json({data: [{id: 'primary-model'}]});
        const body = (await req.json()) as {stream?: boolean};
        if (!body.stream) {
          return Response.json({
            id: 'verify',
            object: 'chat.completion',
            created: 123,
            model: 'primary-model',
            choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
          });
        }
        calls2++;
        return sseChat(calls2 === 1 ? 'not-json-at-all' : '{"ok":true}');
      }) as typeof fetch,
    });
    cleanups.push(async () => {
      await app2.shutdownCommands();
      app2.db.close();
    });
    app2.registry.add(
      providerSchema.parse({
        id: 'primary-gw',
        name: 'Primary GW',
        protocol: 'chat',
        baseURL: 'https://primary.invalid/v1',
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
        models: ['primary-model'],
      }),
    );
    await app2.accounts.add('primary-gw', 'acct-primary', {kind: 'none'});
    const setupClient2 = app2.createFutrynClient(dir);
    await setupClient2.discoverModels();
    setupClient2.selectModel('primary-model');

    const schema = JSON.stringify({
      type: 'object',
      properties: {ok: {type: 'boolean'}},
      required: ['ok'],
      additionalProperties: false,
    });
    const outSpy2 = spyOn(process.stdout, 'write').mockReturnValue(true);
    const errSpy2 = spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const exhausted = await runExec(app2, {
        prompt: 'Return JSON',
        workspace: dir,
        json: false,
        jsonSchema: schema,
        maxTurns: 1,
      });
      expect(exhausted).toBe(4);
      expect(calls2).toBe(1);

      calls2 = 0;
      const repaired = await runExec(app2, {
        prompt: 'Return JSON',
        workspace: dir,
        json: false,
        jsonSchema: schema,
        maxTurns: 2,
      });
      expect(repaired).toBe(0);
      expect(calls2).toBe(2);
    } finally {
      outSpy2.mockRestore();
      errSpy2.mockRestore();
    }
  });

  test('exec accumulates --max-turns across drainBackgroundTasks and stops when budget is exhausted', async () => {
    const dir = makeTempDir('cosmew-p4-bg-budget-');
    let task: BackgroundTask | undefined;
    let listener: Parameters<NonNullable<CommandRuntime['observeBackgroundTasks']>>[0] | undefined;
    const stops: string[] = [];
    const runtime: CommandRuntime = {
      id: 'bg-budget-fixture',
      label: 'bg budget fixture',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['danger-full-access'],
        network: true,
        tty: false,
        unsandboxed: true,
        shells: ['bash'],
        tools: [],
      }),
      async run(request) {
        task = {
          id: 'bg-shell-1',
          kind: 'shell',
          description: request.command,
          status: 'running',
          startedAt: new Date().toISOString(),
          outputTail: '',
        };
        listener?.({type: 'task.started', task, parentSessionId: request.taskSessionId});
        setTimeout(() => {
          if (task?.status !== 'running') return;
          task = {...task, status: 'done', exitCode: 0, outputTail: 'bg completed'};
          listener?.({type: 'task.finished', task});
        }, 20);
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
        throw new Error('unexpected');
      },
      backgroundTasks: () => (task ? [task] : []),
      observeBackgroundTasks(cb) {
        listener = cb;
        return () => {
          listener = undefined;
        };
      },
      async stopBackgroundTask(id) {
        if (task?.id !== id || task.status !== 'running') return false;
        stops.push(id);
        task = {...task, status: 'stopped'};
        return true;
      },
      async shutdown() {},
    };

    let modelCalls = 0;
    const app = startup(join(dir, 'state'), {
      vault: memoryVault(),
      permissions: {allow: ['Bash(printf:*)']},
      commands: () => runtime,
      fetch: (async (input, init) => {
        const req = new Request(input, init);
        if (req.method === 'GET') return Response.json({data: [{id: 'primary-model'}]});
        const body = (await req.json()) as {stream?: boolean; messages?: Array<{role: string; content: unknown}>};
        if (!body.stream) {
          return Response.json({
            id: 'verify',
            object: 'chat.completion',
            created: 123,
            model: 'primary-model',
            choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
          });
        }
        modelCalls++;
        const view = scriptedView('chat', body);
        if (view.results.length === 0) {
          return sseChat('', {
            calls: [{id: 'bg-1', name: 'exec_command', args: {cmd: 'printf hi', yield_time_ms: 1000}}],
          });
        }
        return sseChat('Started background shell');
      }) as typeof fetch,
    });
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });
    app.registry.add(
      providerSchema.parse({
        id: 'primary-gw',
        name: 'Primary GW',
        protocol: 'chat',
        baseURL: 'https://primary.invalid/v1',
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
        models: ['primary-model'],
      }),
    );
    await app.accounts.add('primary-gw', 'acct-primary', {kind: 'none'});
    const setupClient = app.createFutrynClient(dir);
    await setupClient.discoverModels();
    setupClient.selectModel('primary-model');

    const stdoutSpy = spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderrSpy = spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      // Turn 1 uses 2 steps (tool call + answer). Budget maxTurns=2 leaves 0 steps for the background follow-up.
      const code = await runExec(app, {
        prompt: 'Run background shell',
        workspace: dir,
        json: false,
        maxTurns: 2,
      });
      expect(code).toBe(4);
      expect(modelCalls).toBe(2);
      expect(stops).toEqual(['bg-shell-1']);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  test('exec accumulates --max-budget-usd across multi-turn schema repair and returns exit 4 when cost cap is spent', async () => {
    const dir = makeTempDir('cosmew-p4-budget-cost-');
    let streamCalls = 0;
    const app = startup(join(dir, 'state'), {
      vault: memoryVault(),
      fetch: (async (input, init) => {
        const req = new Request(input, init);
        if (req.method === 'GET') return Response.json({data: [{id: 'priced-model'}]});
        const body = (await req.json()) as {stream?: boolean};
        if (!body.stream) {
          return Response.json({
            id: 'verify',
            object: 'chat.completion',
            created: 123,
            model: 'priced-model',
            choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
          });
        }
        streamCalls++;
        return sseChat(streamCalls === 1 ? 'not-json' : '{"ok":true}', {
          model: 'priced-model',
          usage: {prompt_tokens: 25_000, completion_tokens: 25_000, total_tokens: 50_000},
        });
      }) as typeof fetch,
    });
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });
    app.registry.add(
      providerSchema.parse({
        id: 'priced-gw',
        name: 'Priced GW',
        protocol: 'chat',
        baseURL: 'https://priced.invalid/v1',
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
        models: ['priced-model'],
      }),
    );
    const pricedAccount = await app.accounts.add('priced-gw', 'acct-priced', {kind: 'none'});
    const setupClient = app.createFutrynClient(dir);
    await setupClient.discoverModels();
    app.settings.update(settings => {
      const entry = settings.catalogs.find(c => c.accountId === pricedAccount.id);
      for (const model of entry?.models ?? []) {
        if (model.id === 'priced-model') {
          model.outputLimit = 500;
          model.pricing = {
            inputPerMillion: 1,
            outputPerMillion: 1,
            currency: 'USD',
          };
        }
      }
    });
    setupClient.selectModel('priced-model');

    const schema = JSON.stringify({
      type: 'object',
      properties: {ok: {type: 'boolean'}},
      required: ['ok'],
      additionalProperties: false,
    });
    const stdoutSpy = spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderrSpy = spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      // Turn 1 spends $0.05 >= $0.05 cap; repair turn must NOT execute and exit code must be 4.
      const codeExhausted = await runExec(app, {
        prompt: 'Return JSON',
        workspace: dir,
        json: false,
        jsonSchema: schema,
        maxBudgetUsd: 0.05,
      });
      expect(codeExhausted).toBe(4);
      expect(streamCalls).toBe(1);

      // Turn 1 spends $0.05 leaving $0.002 < Turn 2 pre-flight cost; remaining budget is forwarded and stops Turn 2 with exit 4.
      streamCalls = 0;
      const codeRemainingTooSmall = await runExec(app, {
        prompt: 'Return JSON',
        workspace: dir,
        json: false,
        jsonSchema: schema,
        maxBudgetUsd: 0.052,
      });
      expect(codeRemainingTooSmall).toBe(4);
      expect(streamCalls).toBe(1);

      // Sufficient budget ($0.20) lets both Turn 1 and the repair turn complete cleanly (exit 0).
      streamCalls = 0;
      const codeSufficient = await runExec(app, {
        prompt: 'Return JSON',
        workspace: dir,
        json: false,
        jsonSchema: schema,
        maxBudgetUsd: 0.2,
      });
      expect(codeSufficient).toBe(0);
      expect(streamCalls).toBe(2);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  test('exec --fallback-model supports provider:model, preserves original RATE_LIMIT/TRANSPORT when unavailable, and works in --goal mode', async () => {
    const dir = makeTempDir('cosmew-p4-fallback-');
    let failMode: 'rate-limit' | 'transport' = 'rate-limit';
    const seen: Array<{url: string; model: string}> = [];

    const app = startup(join(dir, 'state'), {
      vault: memoryVault(),
      fetch: (async (input, init) => {
        const req = new Request(input, init);
        const url = req.url;
        if (req.method === 'GET') {
          return Response.json({
            data: url.includes('primary.invalid') ? [{id: 'primary-model'}] : [{id: 'backup-model'}],
          });
        }
        const body = (await req.json()) as {stream?: boolean; model?: string; messages?: Array<{content?: unknown}>};
        const model = String(body.model ?? '');
        if (!body.stream) {
          const contentText = JSON.stringify(body.messages ?? []);
          if (contentText.includes('Objective:') || contentText.includes('Evaluate')) {
            return Response.json({
              id: 'eval',
              object: 'chat.completion',
              created: 123,
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({decision: 'done', summary: 'Completed on backup model.', nextFocus: ''}),
                  },
                  finish_reason: 'stop',
                },
              ],
            });
          }
          return Response.json({
            id: 'verify',
            object: 'chat.completion',
            created: 123,
            model,
            choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
          });
        }
        seen.push({url, model});
        if (url.includes('primary.invalid')) {
          if (failMode === 'transport') throw new TypeError('simulated network failure');
          return new Response(JSON.stringify({error: {message: 'rate limited'}}), {
            status: 429,
            headers: {'content-type': 'application/json', 'retry-after': '0'},
          });
        }
        return sseChat(`served-by=${model}`, {model});
      }) as typeof fetch,
    });
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });

    for (const [id, model] of [
      ['primary-gw', 'primary-model'],
      ['backup-gw', 'backup-model'],
    ] as const) {
      app.registry.add(
        providerSchema.parse({
          id,
          name: id,
          protocol: 'chat',
          baseURL: `https://${id.replace('-gw', '')}.invalid/v1`,
          auth: 'none',
          catalog: 'openai',
          metadataVersion: 1,
          models: [model],
          requestMaxRetries: 0,
          streamMaxRetries: 0,
        }),
      );
    }
    const primaryAccount = await app.accounts.add('primary-gw', 'acct-primary', {kind: 'none'});
    const backupAccount = await app.accounts.add('backup-gw', 'acct-backup', {kind: 'none'});
    const setupClient = app.createFutrynClient(dir);
    setupClient.useAccount(backupAccount.id);
    await setupClient.discoverModels();
    setupClient.selectModel('backup-model');
    setupClient.useAccount(primaryAccount.id);
    await setupClient.discoverModels();
    setupClient.selectModel('primary-model');

    const stdoutLines: string[] = [];
    const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(chunk => {
      stdoutLines.push(String(chunk));
      return true;
    });
    const stderrSpy = spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      // 1. Cross-provider provider:model fallback on RATE_LIMIT without mutating global selection
      const outCross = join(dir, 'cross.txt');
      failMode = 'rate-limit';
      const rcCross = await runExec(app, {
        prompt: 'Hello fallback',
        workspace: dir,
        json: false,
        account: 'acct-primary',
        model: 'primary-model',
        fallbackModel: 'backup-gw:backup-model',
        outputLastMessage: outCross,
      });
      expect(rcCross).toBe(0);
      expect(readFileSync(outCross, 'utf8').trim()).toBe('served-by=backup-model');
      expect(app.settings.read().selection).toEqual({accountId: primaryAccount.id, modelId: 'primary-model'});

      // 2. Unavailable fallback preserves original RATE_LIMIT (never overwritten with NOT_FOUND)
      stdoutLines.length = 0;
      const rcMissingRateLimit = await runExec(app, {
        prompt: 'Missing fallback test',
        workspace: dir,
        json: true,
        account: 'acct-primary',
        model: 'primary-model',
        fallbackModel: 'unknown-provider:no-such-model',
      });
      expect(rcMissingRateLimit).toBe(1);
      const rlEvents = stdoutLines
        .join('')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(rlEvents.at(-1)).toMatchObject({type: 'turn.failed', error: {code: 'RATE_LIMIT'}});

      // 3. Unavailable fallback preserves original TRANSPORT
      stdoutLines.length = 0;
      failMode = 'transport';
      const rcMissingTransport = await runExec(app, {
        prompt: 'Transport fallback test',
        workspace: dir,
        json: true,
        account: 'acct-primary',
        model: 'primary-model',
        fallbackModel: 'unknown-provider:no-such-model',
      });
      expect(rcMissingTransport).toBe(1);
      const trEvents = stdoutLines
        .join('')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(trEvents.at(-1)).toMatchObject({type: 'turn.failed', error: {code: 'TRANSPORT'}});

      // 4. --goal mode switches to fallback provider:model on RATE_LIMIT and completes cleanly
      failMode = 'rate-limit';
      const outGoal = join(dir, 'goal.txt');
      const rcGoal = await runExec(app, {
        goal: 'Finish task using fallback when rate limited',
        workspace: dir,
        json: false,
        account: 'acct-primary',
        model: 'primary-model',
        fallbackModel: 'backup-gw:backup-model',
        maxTurns: 2,
        outputLastMessage: outGoal,
      });
      expect(rcGoal).toBe(0);
      expect(readFileSync(outGoal, 'utf8').trim()).toContain('Completed on backup model.');
      expect(seen.some(entry => entry.url.includes('backup.invalid') && entry.model === 'backup-model')).toBe(true);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });
});

describe('Phase 4C — Self-update detection, custom registry, win32 spawn, and safe redirects', () => {
  test('detectInstallMethod classifies Homebrew-prefix npm global as npm, source checkout as source, and compares numeric prereleases accurately', () => {
    const id = (p: string) => p;
    // Apple Silicon Homebrew Node (`npm install -g cosmew`) must be detected as npm, not homebrew.
    expect(
      detectInstallMethod({
        execPath: '/opt/homebrew/lib/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
        wrapperPath: '/opt/homebrew/lib/node_modules/cosmew/bin/cosmew.cjs',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('npm');
    expect(
      detectInstallMethod({
        execPath: '/opt/homebrew/lib/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('npm');
    expect(
      detectInstallMethod({
        execPath: '/opt/homebrew/Cellar/cosmew/0.5.0/bin/cosmew',
        modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('homebrew');

    // Source checkouts launched via ~/.bun/bin/bun or /opt/homebrew/bin/bun must be detected as source.
    expect(
      detectInstallMethod({
        execPath: '/Users/dev/.bun/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('source');
    expect(
      detectInstallMethod({
        execPath: '/opt/homebrew/bin/bun',
        modulePath: '/Users/dev/codes/cosmew/apps/cli/src/updater/detect.ts',
        realpath: id,
      }).method,
    ).toBe('source');

    // Numeric prerelease equality and ordering.
    expect(compareSemver('1.0.0-alpha.01', '1.0.0-alpha.1')).toBe(0);
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.01')).toBe(0);
    expect(compareSemver('1.0.0-alpha.01.a', '1.0.0-alpha.1.b')).toBe(-1);
    expect(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10')).toBe(-1);
  });

  test('runSelfUpdate forwards env to detectInstallMethod and passes --registry for custom registries', async () => {
    expect(packageManagerUpgradeCommand('npm', '0.5.0', 'cosmew', 'darwin', DEFAULT_NPM_REGISTRY)).toEqual({
      command: 'npm',
      args: ['install', '-g', 'cosmew@0.5.0'],
    });
    expect(packageManagerUpgradeCommand('npm', '0.5.0', 'cosmew', 'darwin', 'https://npm.corp.example/')).toEqual({
      command: 'npm',
      args: ['install', '-g', '--registry=https://npm.corp.example', 'cosmew@0.5.0'],
    });
    expect(packageManagerUpgradeCommand('bun', '0.5.0', 'cosmew', 'darwin', 'https://npm.corp.example')).toEqual({
      command: 'bun',
      args: ['add', '-g', '--registry=https://npm.corp.example', 'cosmew@0.5.0'],
    });
    expect(packageManagerUpgradeCommand('pnpm', '0.5.0', 'cosmew', 'darwin', 'https://npm.corp.example')).toEqual({
      command: 'pnpm',
      args: ['add', '-g', '--registry=https://npm.corp.example', 'cosmew@0.5.0'],
    });
    expect(packageManagerUpgradeCommand('yarn', '0.5.0', 'cosmew', 'darwin', 'https://npm.corp.example')).toEqual({
      command: 'yarn',
      args: ['global', 'add', '--registry=https://npm.corp.example', 'cosmew@0.5.0'],
    });
    expect(packageManagerUpgradeCommand('homebrew', '0.5.0', 'cosmew', 'darwin', 'https://npm.corp.example')).toEqual({
      command: 'brew',
      args: ['upgrade', 'cosmew'],
    });

    const dir = makeTempDir('cosmew-p4-env-reg-');
    const invoked: Array<{command: string; args: string[]}> = [];
    const result = await runSelfUpdate({
      currentVersion: '0.4.0',
      targetVersion: '0.5.0',
      stateDirectory: dir,
      execPath: '/opt/homebrew/lib/node_modules/cosmew-darwin-arm64/bin/cosmew-darwin-arm64',
      modulePath: '/$bunfs/root/apps/cli/src/updater/detect.ts',
      env: {COSMEW_WRAPPER_PATH: '/opt/homebrew/lib/node_modules/cosmew/bin/cosmew.cjs'},
      registry: 'https://npm.corp.example/',
      platform: 'darwin',
      retireBackends: false,
      runner: async req => {
        invoked.push({command: req.command, args: req.args});
        return {exitCode: 0, stdout: 'ok', stderr: ''};
      },
    });
    expect(result.status).toBe('updated');
    expect(result.installMethod).toBe('npm');
    expect(invoked).toEqual([
      {command: 'npm', args: ['install', '-g', '--registry=https://npm.corp.example', 'cosmew@0.5.0']},
    ]);
  });

  test('win32 .cmd spawn uses validated ComSpec /d /s /c invocation without shell: true and rejects metacharacters', async () => {
    expect(
      buildCommandSpawnInvocation({
        command: 'npm.cmd',
        args: ['install', '-g', '--registry=https://npm.corp.example', 'cosmew@0.5.0'],
        platform: 'win32',
        env: {ComSpec: 'C:\\Windows\\System32\\cmd.exe'},
      }),
    ).toEqual({
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', 'npm.cmd', 'install', '-g', '--registry=https://npm.corp.example', 'cosmew@0.5.0'],
    });
    expect(
      buildCommandSpawnInvocation({
        command: 'bun',
        args: ['add', '-g', 'cosmew@0.5.0'],
        platform: 'win32',
      }),
    ).toEqual({
      command: 'bun',
      args: ['add', '-g', 'cosmew@0.5.0'],
    });
    expect(() =>
      buildCommandSpawnInvocation({
        command: 'npm.cmd',
        args: ['install', '-g', 'cosmew@0.5.0&calc.exe'],
        platform: 'win32',
      }),
    ).toThrow(/unsafe argument/i);

    const calls: Array<{cmd: string; args: readonly string[]; opts: unknown}> = [];
    const fakeSpawn = ((cmd: string, args: readonly string[], opts: unknown) => {
      calls.push({cmd, args, opts});
      const child = Object.assign(new EventEmitter(), {
        stdout: Object.assign(new EventEmitter(), {setEncoding() {}}),
        stderr: Object.assign(new EventEmitter(), {setEncoding() {}}),
        kill() {},
      });
      queueMicrotask(() => child.emit('close', 0));
      return child;
    }) as unknown as typeof import('node:child_process').spawn;

    const outcome = await defaultRunCommand(
      {
        command: 'pnpm.cmd',
        args: ['add', '-g', 'cosmew@0.5.0'],
        timeoutMs: 5_000,
        platform: 'win32',
        env: {ComSpec: 'cmd.exe'},
      },
      fakeSpawn,
    );
    expect(outcome.exitCode).toBe(0);
    expect(calls).toEqual([
      {
        cmd: 'cmd.exe',
        args: ['/d', '/s', '/c', 'pnpm.cmd', 'add', '-g', 'cosmew@0.5.0'],
        opts: {stdio: ['ignore', 'pipe', 'pipe'], shell: false},
      },
    ]);
  });

  test('replaceStandaloneBinary bounds SHA256SUMS.txt to 256 KiB and enforces manual safe redirects without HTTPS downgrade', async () => {
    const dir = makeTempDir('cosmew-p4-standalone-');
    const exePath = join(dir, 'cosmew');
    writeFileSync(exePath, 'old-bin', 'utf8');
    const asset = hostReleaseAssetName('darwin', 'arm64')!;
    const goodBytes = Buffer.from('#!/bin/sh\necho cosmew 0.5.0\n', 'utf8');
    const goodSha = createHash('sha256').update(goodBytes).digest('hex');

    // 1. Oversized SHA256SUMS.txt (> 256 KiB) is rejected via readBoundedBytes
    await expect(
      replaceStandaloneBinary({
        targetVersion: '0.5.0',
        execPath: exePath,
        platform: 'darwin',
        arch: 'arm64',
        releaseBaseUrl: 'https://releases.example.com/download',
        fetcher: async (_url, init) => {
          expect(init?.redirect).toBe('manual');
          return new Response('x'.repeat(260 * 1024), {status: 200});
        },
      }),
    ).rejects.toThrow(/SHA256SUMS\.txt exceeds maximum allowed size/i);

    // 2. HTTPS -> HTTP redirect downgrade on SHA256SUMS.txt is refused
    await expect(
      replaceStandaloneBinary({
        targetVersion: '0.5.0',
        execPath: exePath,
        platform: 'darwin',
        arch: 'arm64',
        releaseBaseUrl: 'https://releases.example.com/download',
        fetcher: async () =>
          new Response(null, {
            status: 302,
            headers: {location: 'http://cdn.example.com/SHA256SUMS.txt'},
          }),
      }),
    ).rejects.toThrow(/downgrade/i);

    // 3. HTTPS -> HTTP redirect downgrade on binary download is refused
    await expect(
      replaceStandaloneBinary({
        targetVersion: '0.5.0',
        execPath: exePath,
        platform: 'darwin',
        arch: 'arm64',
        releaseBaseUrl: 'https://releases.example.com/download',
        fetcher: async input => {
          const url = String(input);
          if (url.endsWith('/SHA256SUMS.txt')) {
            return new Response(`${goodSha}  ${asset}\n`, {status: 200});
          }
          return new Response(null, {
            status: 302,
            headers: {location: 'http://127.0.0.1:8080/binary'},
          });
        },
      }),
    ).rejects.toThrow(/downgrade/i);

    // 4. Exceeding 5 redirect hops is refused
    let hopCount = 0;
    await expect(
      replaceStandaloneBinary({
        targetVersion: '0.5.0',
        execPath: exePath,
        platform: 'darwin',
        arch: 'arm64',
        releaseBaseUrl: 'https://releases.example.com/download',
        fetcher: async () => {
          hopCount++;
          return new Response(null, {
            status: 302,
            headers: {location: `https://releases.example.com/hop/${hopCount}`},
          });
        },
      }),
    ).rejects.toThrow(/Too many redirects/i);

    // 5. Valid HTTPS -> HTTPS redirect succeeds for both SHA256SUMS.txt and binary
    const visited: string[] = [];
    const replaced = await replaceStandaloneBinary({
      targetVersion: '0.5.0',
      execPath: exePath,
      platform: 'darwin',
      arch: 'arm64',
      releaseBaseUrl: 'https://releases.example.com/download',
      fetcher: async (input, init) => {
        expect(init?.redirect).toBe('manual');
        const url = String(input);
        visited.push(url);
        if (url === 'https://releases.example.com/download/v0.5.0/SHA256SUMS.txt') {
          return new Response(null, {
            status: 302,
            headers: {location: 'https://objects.example.com/v0.5.0/SHA256SUMS.txt'},
          });
        }
        if (url === 'https://objects.example.com/v0.5.0/SHA256SUMS.txt') {
          return new Response(`${goodSha}  ${asset}\n`, {status: 200});
        }
        if (url === `https://releases.example.com/download/v0.5.0/${asset}`) {
          return new Response(null, {
            status: 302,
            headers: {location: `https://objects.example.com/v0.5.0/${asset}`},
          });
        }
        if (url === `https://objects.example.com/v0.5.0/${asset}`) {
          return new Response(goodBytes, {status: 200});
        }
        return new Response('not found', {status: 404});
      },
    });
    expect(replaced).toEqual({assetName: asset, sha256: goodSha});
    expect(readFileSync(exePath)).toEqual(goodBytes);
    expect(visited).toHaveLength(4);
  });
});
