import {describe, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {CosmewError, providerSchema, type InteractionEvent, type PermissionPromptRequest} from '@cosmew/contracts';
import {RemoteBackendError, type BackendExitedEvent} from '@cosmew/sdk';
import {spawnBackendProcess} from '../../apps/cli/src/backend-host';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function createFakeOpenAiProvider() {
  let abortedRequests = 0;
  let totalRequests = 0;

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith('/models')) {
        return Response.json({
          data: [{id: 'remote-fixture-model', context_length: 65536, max_completion_tokens: 4096}],
        });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        totalRequests++;
        const body = (await req.json()) as {messages?: {role: string; content: unknown}[]};
        const lastUser = [...(body.messages ?? [])].reverse().find(m => m.role === 'user');
        const prompt =
          typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');

        const encoder = new TextEncoder();
        const chunkLine = (content: string) =>
          encoder.encode(`data: ${JSON.stringify({choices: [{delta: {content}}]})}\n\n`);
        const doneLine = () =>
          encoder.encode(
            `data: ${JSON.stringify({
              choices: [{delta: {}, finish_reason: 'stop'}],
              usage: {prompt_tokens: 10, completion_tokens: 20, total_tokens: 30},
            })}\n\ndata: [DONE]\n\n`,
          );

        if (prompt.includes('STREAM_SLOW_CANCEL')) {
          let cancelled = false;
          req.signal.addEventListener(
            'abort',
            () => {
              cancelled = true;
              abortedRequests++;
            },
            {once: true},
          );
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                for (let i = 0; i < 200; i++) {
                  if (cancelled || req.signal.aborted) break;
                  controller.enqueue(chunkLine(`slow-${i} `));
                  await Bun.sleep(15);
                }
                if (!cancelled && !req.signal.aborted) controller.enqueue(doneLine());
              } catch {
                // Stream closed by abort.
              } finally {
                try {
                  controller.close();
                } catch {
                  // Ignore already-closed stream.
                }
              }
            },
            cancel() {
              if (!cancelled) {
                cancelled = true;
                abortedRequests++;
              }
            },
          });
          return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
        }

        if (prompt.includes('STREAM_2000_DELTAS')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              for (let i = 0; i < 2000; i++) {
                controller.enqueue(chunkLine(`d${i}|`));
              }
              controller.enqueue(doneLine());
              controller.close();
            },
          });
          return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
        }

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < 12; i++) {
              controller.enqueue(chunkLine(`part-${i};`));
            }
            controller.enqueue(doneLine());
            controller.close();
          },
        });
        return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
      }
      return new Response('not found', {status: 404});
    },
  });

  const baseURL = `http://127.0.0.1:${server.port}/v1`;
  const provider = providerSchema.parse({
    id: 'remote-test-openai',
    name: 'Remote Test OpenAI',
    baseURL,
    protocol: 'chat',
    catalog: 'openai',
    auth: 'none',
    metadataVersion: 1,
    timeoutMs: 10_000,
    models: ['remote-fixture-model'],
  });

  return {
    provider,
    get abortedRequests() {
      return abortedRequests;
    },
    get totalRequests() {
      return totalRequests;
    },
    close() {
      server.stop(true);
    },
  };
}

function createFixtureWorkspace(provider: ReturnType<typeof createFakeOpenAiProvider>['provider']) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-backend-proc-')));
  const stateDir = join(dir, 'state');
  const workspaceDir = join(dir, 'workspace');
  const runtimeDir = join(dir, 'runtime');
  Bun.spawnSync(['mkdir', '-p', workspaceDir, runtimeDir]);

  const app = startup(stateDir, {vault: memoryVault()});
  app.registry.add(provider);
  return {
    dir,
    stateDir,
    workspaceDir,
    runtimeDir,
    async prepareAccount() {
      await app.accounts.add(provider.id, 'Remote Fixture', {kind: 'none'});
      const client = app.createFutrynClient(workspaceDir);
      client.trustWorkspace();
      await app.shutdownCommands();
      app.db.close();
    },
    env(): Record<string, string | undefined> {
      return {
        ...process.env,
        HOME: runtimeDir,
        TMPDIR: runtimeDir,
        COSMEW_HOME: stateDir,
        COSMEW_COMMAND_BACKEND: 'none',
      };
    },
    cleanup() {
      rmSync(dir, {recursive: true, force: true});
    },
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

describe('Split-process backend host & RemoteCosmewClient (real child process)', () => {
  test('status snapshot, select model, ordered streaming turn, mid-stream cancel, permission round-trip, CosmewError propagation', async () => {
    const fake = createFakeOpenAiProvider();
    const fixture = createFixtureWorkspace(fake.provider);
    await fixture.prepareAccount();

    const handle = await spawnBackendProcess({
      workspace: fixture.workspaceDir,
      env: fixture.env(),
    });
    const {client} = handle;

    try {
      // 1. Initial status snapshot & workspace
      expect(client.workspace()).toBe(fixture.workspaceDir);
      expect(client.workspaceTrusted()).toBe(true);
      expect(client.status().activeAccount?.alias).toBe('Remote Fixture');

      // 2. Discover & select model via RPC, then read updated snapshot synchronously
      const discovered = await client.discoverModels();
      expect(discovered.models.some(m => m.id === 'remote-fixture-model')).toBe(true);
      const selection = await client.call('selectModel', 'remote-fixture-model');
      expect(selection.modelId).toBe('remote-fixture-model');
      expect(client.status().selection?.modelId).toBe('remote-fixture-model');

      // 3. Streaming turn receives all deltas in exact order
      const deltas: string[] = [];
      let sawCompleted = false;
      for await (const event of client.sendMessage('hello STREAM_ORDERED')) {
        if (event.type === 'textDelta') deltas.push(event.text);
        if (event.type === 'completed') sawCompleted = true;
      }
      expect(sawCompleted).toBe(true);
      expect(deltas.join('')).toBe(Array.from({length: 12}, (_, i) => `part-${i};`).join(''));
      expect(client.activeSession()?.messages.length).toBeGreaterThanOrEqual(2);

      // 4. Cancel mid-stream: consumer breaks/aborts and backend aborts provider request
      const abortController = new AbortController();
      let partial = '';
      let receivedFragments = 0;
      let cancelError: unknown;
      try {
        for await (const event of client.sendMessage('please STREAM_SLOW_CANCEL', {signal: abortController.signal})) {
          if (event.type === 'textDelta') {
            partial += event.text;
            receivedFragments += event.text.match(/slow-\d+ /g)?.length ?? 0;
            if (receivedFragments >= 3) {
              abortController.abort();
            }
          }
        }
      } catch (error) {
        cancelError = error;
      }
      expect(receivedFragments).toBeGreaterThanOrEqual(3);
      expect(receivedFragments).toBeLessThan(100);
      expect(partial).toBe(Array.from({length: receivedFragments}, (_, index) => `slow-${index} `).join(''));
      if (cancelError) {
        expect(cancelError).toBeInstanceOf(CosmewError);
        expect((cancelError as CosmewError).code).toBe('CANCELLED');
      }
      // Give the local HTTP server a brief moment to observe the socket/request abort.
      const abortDeadline = Date.now() + 3000;
      while (fake.abortedRequests === 0 && Date.now() < abortDeadline) {
        await Bun.sleep(20);
      }
      expect(fake.abortedRequests).toBeGreaterThanOrEqual(1);

      // 5a. Permission request round-trip answered by UI reverse-RPC handler
      const seenPrompts: PermissionPromptRequest[] = [];
      client.setUiHandlers({
        onPermissionPrompt(request) {
          seenPrompts.push(request);
          return 'once';
        },
      });
      const approved = await client.requestPermission({
        capability: 'process.execute',
        action: 'Run test command',
        target: 'echo hello',
        reason: 'Verify reverse-RPC permission round-trip',
      });
      expect(approved).toBe('once');
      expect(seenPrompts).toHaveLength(1);
      expect(seenPrompts[0]!.target).toBe('echo hello');

      // 5b. Permission request round-trip answered via interaction event + RPC resolvePermission
      client.setUiHandlers({});
      const events: InteractionEvent[] = [];
      const unsubInteraction = client.onInteractionEvent(event => {
        events.push(event);
        if (event.type === 'permission.requested') {
          void client.call('resolvePermission', event.request.approvalId, event.request.scopeHash, 'deny');
        }
      });
      const denied = await client.requestPermission({
        capability: 'fs.write',
        action: 'Write file',
        target: 'secret.txt',
        reason: 'Verify event + resolvePermission round-trip',
      });
      unsubInteraction();
      expect(denied).toBe('deny');
      expect(events.some(e => e.type === 'permission.requested')).toBe(true);

      // 6. Thrown CosmewError keeps its code across IPC
      let thrown: unknown;
      try {
        await client.call('useAccount', 'non-existent-account-id');
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CosmewError);
      expect((thrown as CosmewError).code).toBe('NOT_FOUND');
    } finally {
      await handle.close();
      fake.close();
      fixture.cleanup();
    }
  }, 20_000);

  test('backend crash rejects pending calls and emits backend.exited', async () => {
    const fake = createFakeOpenAiProvider();
    const fixture = createFixtureWorkspace(fake.provider);
    await fixture.prepareAccount();

    const handle = await spawnBackendProcess({
      workspace: fixture.workspaceDir,
      env: fixture.env(),
    });
    const {client} = handle;

    try {
      const exitedEvents: BackendExitedEvent[] = [];
      client.onBackendExited(event => exitedEvents.push(event));

      // Start a permission request that stays pending until resolved (no UI handler registered).
      const pendingPermission = client.requestPermission({
        capability: 'process.execute',
        action: 'Pending before crash',
        target: 'sleep 10',
        reason: 'Wait so SIGKILL hits an in-flight RPC',
      });

      // Wait until the interaction event arrives so we know the RPC is in-flight on the backend.
      await new Promise<void>(resolveReady => {
        const unsub = client.onInteractionEvent(event => {
          if (event.type === 'permission.requested') {
            unsub();
            resolveReady();
          }
        });
      });

      // Crash the backend abruptly.
      handle.kill('SIGKILL');

      let caught: unknown;
      try {
        await pendingPermission;
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(RemoteBackendError);
      expect((caught as RemoteBackendError).remoteCode).toBe('BACKEND_EXITED');

      await handle.exited;
      expect(exitedEvents).toHaveLength(1);
      expect(exitedEvents[0]!.signalCode === 'SIGKILL' || exitedEvents[0]!.exitCode !== 0).toBe(true);
    } finally {
      await handle.close();
      fake.close();
      fixture.cleanup();
    }
  }, 15_000);

  test.skipIf(process.platform === 'win32')(
    'parent exit kills the backend child process',
    async () => {
      const fake = createFakeOpenAiProvider();
      const fixture = createFixtureWorkspace(fake.provider);
      await fixture.prepareAccount();

      const helperScript = `
      import {spawnBackendProcess} from ${JSON.stringify(resolve('apps/cli/src/backend-host.ts'))};
      const handle = await spawnBackendProcess({
        workspace: ${JSON.stringify(fixture.workspaceDir)},
        cliEntryPath: ${JSON.stringify(resolve('apps/cli/src/index.ts'))},
      });
      console.log("CHILD_PID=" + handle.pid);
      await new Promise(() => {});
    `;

      const parent = Bun.spawn([process.execPath, '-e', helperScript], {
        cwd: resolve('.'),
        env: fixture.env(),
        stdout: 'pipe',
        stderr: 'pipe',
      });

      let childPid = 0;
      try {
        const reader = parent.stdout.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const {value, done} = await reader.read();
          if (done) break;
          buf += decoder.decode(value, {stream: true});
          const match = /CHILD_PID=(\d+)/.exec(buf);
          if (match) {
            childPid = Number(match[1]);
            break;
          }
        }
        expect(childPid).toBeGreaterThan(1);
        expect(isPidAlive(childPid)).toBe(true);

        // Abruptly kill the parent process; backend child must detect parent death and exit.
        parent.kill('SIGKILL');
        await parent.exited;

        const exitDeadline = Date.now() + 5_000;
        while (isPidAlive(childPid) && Date.now() < exitDeadline) {
          await Bun.sleep(50);
        }
        expect(isPidAlive(childPid)).toBe(false);
      } finally {
        try {
          parent.kill('SIGKILL');
        } catch {
          // Already dead.
        }
        if (childPid > 1 && isPidAlive(childPid)) {
          try {
            process.kill(childPid, 'SIGKILL');
          } catch {
            // Already dead.
          }
        }
        fake.close();
        fixture.cleanup();
      }
    },
    15_000,
  );

  test('latency: 1,000 small RPC calls (p95 < 20ms) and 2,000-delta stream', async () => {
    const fake = createFakeOpenAiProvider();
    const fixture = createFixtureWorkspace(fake.provider);
    await fixture.prepareAccount();

    const handle = await spawnBackendProcess({
      workspace: fixture.workspaceDir,
      env: fixture.env(),
    });
    const {client} = handle;

    try {
      await client.discoverModels();
      await client.call('selectModel', 'remote-fixture-model');

      // Warm up 10 calls.
      for (let i = 0; i < 10; i++) await client.call('permissionMode');

      const rpcSamplesMs: number[] = [];
      for (let i = 0; i < 1000; i++) {
        const t0 = Bun.nanoseconds();
        const mode = await client.call('permissionMode');
        const elapsedMs = (Bun.nanoseconds() - t0) / 1e6;
        expect(mode).toBe('default');
        rpcSamplesMs.push(elapsedMs);
      }
      rpcSamplesMs.sort((a, b) => a - b);
      const rpcP50 = percentile(rpcSamplesMs, 50);
      const rpcP95 = percentile(rpcSamplesMs, 95);

      const streamStart = Bun.nanoseconds();
      let messages = 0;
      let fullText = '';
      for await (const event of client.sendMessage('run STREAM_2000_DELTAS')) {
        if (event.type === 'textDelta') {
          messages++;
          fullText += event.text;
        }
      }
      const streamTotalMs = (Bun.nanoseconds() - streamStart) / 1e6;

      console.info(
        `[remote-ipc-latency] 1000 RPCs: p50=${rpcP50.toFixed(3)}ms p95=${rpcP95.toFixed(3)}ms | 2000 provider deltas in ${messages} IPC messages, total=${streamTotalMs.toFixed(1)}ms`,
      );

      expect(rpcP95).toBeLessThan(20);
      expect(messages).toBeGreaterThan(0);
      expect(messages).toBeLessThan(2000);
      expect(fullText).toBe(Array.from({length: 2000}, (_, index) => `d${index}|`).join(''));
    } finally {
      await handle.close();
      fake.close();
      fixture.cleanup();
    }
  }, 30_000);
});
