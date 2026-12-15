import {expect, test} from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createConnection} from 'node:net';
import {join} from 'node:path';
import {providerSchema, type ModelEvent} from '@cosmew/contracts';
import {connectUnixSocketClient, createUnixSocketServer, type RemoteCosmewClient} from '@cosmew/sdk';
import {
  connectOrSpawnDetachedBackend,
  daemonPaths,
  type DetachedBackendHandle,
} from '../../apps/cli/src/backend-daemon';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {interactiveLaunch} from '../../apps/cli/src/commands/launch-options';
import {memoryVault} from '../fixtures';

const MODEL = 'fixture-model';
function packet(delta: object, finishReason: string | null = null): string {
  return (
    'data: ' +
    JSON.stringify({
      id: 'fixture',
      object: 'chat.completion.chunk',
      created: 123,
      model: MODEL,
      choices: [{index: 0, delta, finish_reason: finishReason}],
    }) +
    '\n\n'
  );
}

const stop = packet({}, 'stop') + 'data: [DONE]\n\n';
const posixTest = test.skipIf(process.platform === 'win32');

async function waitFor(condition: () => boolean, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for backend test condition.');
    await Bun.sleep(15);
  }
}

async function fixture(respond: (request: Request) => Promise<Response> | Response) {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method === 'GET') return Response.json({data: [{id: MODEL}]});
      const body = (await request.clone().json()) as {stream?: boolean};
      if (!body.stream) {
        return Response.json({
          id: 'fixture-probe',
          model: MODEL,
          choices: [{index: 0, message: {role: 'assistant', content: 'Ready'}, finish_reason: 'stop'}],
        });
      }
      return respond(request);
    },
  });
  // Keep the socket under sun_path's macOS limit even when TMPDIR is long.
  const root = realpathSync(mkdtempSync('/tmp/cosmew-daemon-'));
  const state = join(root, 'state');
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  mkdirSync(workspace);
  mkdirSync(home);
  try {
    const app = startup(state, {vault: memoryVault(), offline: true});
    try {
      const provider = providerSchema.parse({
        id: 'detached-fixture',
        name: 'Detached fixture',
        protocol: 'chat',
        auth: 'none',
        catalog: 'openai',
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        models: [MODEL],
        metadataVersion: 1,
      });
      app.registry.add(provider);
      await app.accounts.add(provider.id, 'Detached', {kind: 'none'});
      const client = app.createFutrynClient(workspace);
      client.trustWorkspace();
      client.addManualModel(MODEL);
      client.selectModel(MODEL);
    } finally {
      await app.shutdownCommands();
      app.db.close();
    }
  } catch (error) {
    server.stop(true);
    rmSync(root, {recursive: true, force: true});
    throw error;
  }

  const handles = new Set<DetachedBackendHandle>();
  const options = {
    workspace,
    stateDirectory: state,
    env: {
      ...process.env,
      HOME: home,
      TMPDIR: home,
      NODE_ENV: 'test',
      COSMEW_COMMAND_BACKEND: 'native',
      COSMEW_DISABLE_DESKTOP_NOTIFICATIONS: '1',
    },
    idleTimeoutMs: 300,
    handshakeTimeoutMs: 5_000,
  };
  return {
    workspace,
    options,
    paths: daemonPaths(state, workspace, '[]'),
    async connect() {
      const handle = await connectOrSpawnDetachedBackend(options);
      handles.add(handle);
      return handle;
    },
    async cleanup() {
      server.stop(true);
      for (const handle of handles) {
        if (!handle.reattached) handle.kill('SIGTERM');
        handle.detach();
      }
      await Promise.allSettled([...handles].filter(handle => !handle.reattached).map(handle => handle.exited));
      rmSync(root, {recursive: true, force: true});
    },
  };
}

const sse = (body: string | ReadableStream) => new Response(body, {headers: {'content-type': 'text/event-stream'}});

async function consume(events: AsyncIterable<ModelEvent>) {
  const seen: ModelEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}

posixTest(
  'Unix socket is private, a concurrent TUI reattaches to the turn, and idle shutdown removes the endpoint',
  async () => {
    const finish = Promise.withResolvers<void>();
    let requests = 0;
    const f = await fixture(() => {
      requests++;
      return sse(
        new ReadableStream({
          async start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(packet({role: 'assistant', content: 'before '})));
            await finish.promise;
            controller.enqueue(encoder.encode(packet({content: 'after'}) + stop));
            controller.close();
          },
        }),
      );
    });
    try {
      const [one, two] = await Promise.all([f.connect(), f.connect()]);
      const first = one.reattached ? two : one;
      const second = one.reattached ? one : two;
      expect(first.reattached).toBe(false);
      expect(second.reattached).toBe(true);
      expect(second.pid).toBe(first.pid);
      expect(lstatSync(join(f.options.stateDirectory, 'run')).mode & 0o777).toBe(0o700);
      expect(lstatSync(f.paths.socketPath).isSocket()).toBe(true);
      expect(lstatSync(f.paths.socketPath).mode & 0o777).toBe(0o600);
      expect(lstatSync(f.paths.metadataPath).mode & 0o777).toBe(0o600);
      second.detach();

      await first.client.call('setToolsEnabled', true);
      const stream = first.client.sendMessage('reconnect test');
      for (;;) {
        const next = await stream.next();
        if (next.done) throw new Error('Turn finished before its first delta.');
        if (next.value.type === 'textDelta') break;
      }
      const id = first.client.activeStreamId();
      first.detach();
      await stream.return();
      // A running turn outlives the idle timeout even with every UI disconnected.
      await Bun.sleep(400);
      const reattached = await f.connect();
      expect(reattached.reattached).toBe(true);
      expect(reattached.pid).toBe(first.pid);
      expect(reattached.client.activeStreamId()).toBe(id);
      const replay = consume(reattached.client.attachActiveStream());
      finish.resolve();
      const events = await replay;
      expect(events.flatMap(event => (event.type === 'textDelta' ? [event.text] : [])).join('')).toBe('before after');
      expect(events.at(-1)?.type).toBe('completed');
      expect(requests).toBe(1);
      reattached.detach();
      await expect(first.exited).resolves.toMatchObject({exitCode: 0});
      expect(existsSync(f.paths.socketPath)).toBe(false);
      expect(existsSync(f.paths.metadataPath)).toBe(false);
    } finally {
      finish.resolve();
      await f.cleanup();
    }
  },
  15_000,
);

function toolCall(id: string, cmd: string) {
  return sse(
    packet({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id,
          type: 'function',
          function: {name: 'exec_command', arguments: JSON.stringify({cmd})},
        },
      ],
    }) +
      packet({}, 'tool_calls') +
      'data: [DONE]\n\n',
  );
}

async function approve(client: RemoteCosmewClient) {
  await waitFor(() => client.listPendingPermissions().length > 0);
  const request = client.listPendingPermissions()[0]!;
  await client.call('resolvePermission', request.approvalId, request.scopeHash, 'once');
}

posixTest(
  'SIGKILL preserves completed tools and marks an in-flight tool unknown before continuation',
  async () => {
    let requests = 0;
    const f = await fixture(async request => {
      const body = (await request.json()) as {messages: {role: string; content?: string}[]};
      if (
        body.messages.some(
          message => message.role === 'user' && JSON.stringify(message.content ?? '').includes('continue after crash'),
        )
      ) {
        return sse(packet({content: 'recovered'}) + stop);
      }
      requests++;
      if (requests === 1) return toolCall('completed-call', 'printf x >> completed-tool');
      if (requests === 2)
        return toolCall('unknown-call', 'printf started > live-tool; while [ -e hold ]; do sleep 0.05; done');
      throw new Error('The prior request was replayed.');
    });
    try {
      writeFileSync(join(f.workspace, 'hold'), '');
      const first = await f.connect();
      await first.client.call('setToolsEnabled', true);
      const events = consume(first.client.sendMessage('exercise durable tool recovery'));
      // Attach a rejection handler before the deliberate crash disconnects the stream.
      const disconnected = events.then(
        () => undefined,
        error => error,
      );
      await approve(first.client);
      await approve(first.client);
      await waitFor(() => existsSync(join(f.workspace, 'live-tool')));
      const id = first.client.status().activeSessionId!;
      expect(readFileSync(join(f.workspace, 'completed-tool'), 'utf8')).toBe('x');

      first.kill('SIGKILL');
      await first.exited;
      expect(await disconnected).toMatchObject({remoteCode: 'BACKEND_EXITED'});
      expect(existsSync(f.paths.socketPath)).toBe(true);
      rmSync(join(f.workspace, 'hold'));

      const recovered = await f.connect();
      expect(recovered.reattached).toBe(false);
      await recovered.client.call('resumeSession', id);
      const stored = await recovered.client.call('getSession', id);
      const turn = stored?.recovery?.turns.at(-1);
      expect(turn?.state).toBe('interrupted');
      expect(turn?.events.filter(event => event.data.type === 'tool.result')).toHaveLength(1);
      expect(stored?.recovery?.messages.find(message => message.toolCallId === 'unknown-call')?.content).toContain(
        '[unknown: interrupted execution]',
      );
      expect(recovered.client.activeStreamId()).toBeNull();
      expect(requests).toBe(2);

      const continuation = await consume(recovered.client.sendMessage('continue after crash'));
      expect(continuation.some(event => event.type === 'textDelta' && event.text.includes('recovered'))).toBe(true);
      expect(readFileSync(join(f.workspace, 'completed-tool'), 'utf8')).toBe('x');
      expect(requests).toBe(2);
    } finally {
      rmSync(join(f.workspace, 'hold'), {force: true});
      await f.cleanup();
    }
  },
  15_000,
);

posixTest('an oversized or malformed client frame closes only that socket', async () => {
  const directory = mkdtempSync('/tmp/cosmew-ndjson-');
  try {
    const path = join(directory, 'backend.sock');
    const server = await createUnixSocketServer(path, {
      maxFrameBytes: 128,
      onConnection(transport) {
        transport.onMessage(() => transport.send({type: 'shutdown-ack'}));
      },
    });
    try {
      for (const frame of ['{invalid json}\n', 'x'.repeat(129)]) {
        const socket = createConnection(path);
        const closed = new Promise(resolve => socket.once('close', resolve));
        socket.once('connect', () => socket.write(frame));
        await closed;
      }
      const client = await connectUnixSocketClient(path);
      try {
        const reply = Promise.withResolvers<unknown>();
        client.onMessage(message => reply.resolve(message));
        client.send({type: 'shutdown'});
        expect(await reply.promise).toEqual({type: 'shutdown-ack'});
      } finally {
        client.close();
      }
    } finally {
      await server.close();
    }
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('--standalone is parsed even with the legacy in-process environment switch', () => {
  expect(interactiveLaunch(['--standalone'], true, {COSMEW_BACKEND_PROCESS: '0'})?.options.standalone).toBe(true);
});
