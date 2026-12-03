import {afterEach, beforeEach, expect, spyOn, test} from 'bun:test';
import {mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, readFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JsonRpcConnection, LspManager, type ServerSpec} from '@cosmew/code-intel';
import type {ServiceProcess} from '@cosmew/contracts';
import {McpHub, type McpServerSpec} from '@cosmew/mcp';
import * as childProcess from 'node:child_process';
import {createWorkspaceFingerprint, WorkspaceRoot} from '@cosmew/workspace';

let previousRuntime: string | undefined;
beforeEach(() => {
  previousRuntime = process.env.COSMEW_OPT_RUNTIME;
});
afterEach(() => {
  if (previousRuntime === undefined) delete process.env.COSMEW_OPT_RUNTIME;
  else process.env.COSMEW_OPT_RUNTIME = previousRuntime;
});

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await Bun.sleep(5);
  }
  throw new Error('Timed out waiting for fixture');
};

test('LSP caps warm servers and cancellation of queued work cannot evict an in-use child', async () => {
  process.env.COSMEW_OPT_RUNTIME = 'on';
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p04-lsp-')));
  const workspace = new WorkspaceRoot(root);
  const spec: ServerSpec = {
    id: 'fixture',
    extensions: ['.ts'],
    roots: ['project.json'],
    languageId: () => 'typescript',
    commands: () => [['fixture']],
    install: 'fixture',
  };
  const files = Array.from({length: 4}, (_, i) => {
    mkdirSync(join(root, 'p' + i));
    writeFileSync(join(root, 'p' + i, 'project.json'), '{}');
    writeFileSync(join(root, 'p' + i, 'a.ts'), 'export {};');
    return workspace.resolve('p' + i + '/a.ts');
  });
  const seen = new Set<() => void>();
  let launched = 0;
  let killed = 0;
  const launch = (): ServiceProcess => {
    launched++;
    let receive: (bytes: Uint8Array) => void = () => {};
    let exit: (code: number | null) => void = () => {};
    return {
      pid: undefined,
      write(bytes) {
        const message = JSON.parse(Buffer.from(bytes).toString().split('\r\n\r\n')[1]!);
        if (!message.id) return;
        const reply = () => {
          seen.delete(reply);
          const body = JSON.stringify({jsonrpc: '2.0', id: message.id, result: {capabilities: {}}});
          receive(Buffer.from('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body));
        };
        if (message.method === 'hold') seen.add(reply);
        else queueMicrotask(reply);
      },
      onData(listener) {
        receive = listener;
      },
      onExit(listener) {
        exit = listener;
      },
      kill() {
        killed++;
        exit(0);
      },
    };
  };
  const manager = new LspManager({workspace, launch, servers: [spec]});
  const inUse = files.slice(0, 3).map(file => manager.workspaceRequest(file, 'hold', {}));
  const cancel = new AbortController();
  try {
    await until(() => seen.size === 3);
    const pending = manager.workspaceRequest(files[3]!, 'hover', {}, cancel.signal);
    void pending.catch(() => {});
    await Bun.sleep(10);
    expect({launched, killed}).toEqual({launched: 3, killed: 0});
    cancel.abort();
    await expect(pending).rejects.toMatchObject({code: 'CANCELLED'});
    for (const reply of [...seen]) reply();
    await Promise.all(inUse);
    await manager.workspaceRequest(files[3]!, 'hover', {});
    expect({launched, killed}).toEqual({launched: 4, killed: 1});
  } finally {
    cancel.abort();
    for (const reply of [...seen]) reply();
    await Promise.allSettled(inUse);
    await manager.shutdown();
    rmSync(root, {force: true, recursive: true});
  }
  expect(killed).toBe(4);
});

test.each(['on', 'off'] as const)('MCP reconnect caps concurrent discoveries only with runtime %s', async mode => {
  process.env.COSMEW_OPT_RUNTIME = mode;
  // Resolve specs through the real hub start path. A deliberately blocked spec must hold its slot.
  const specs: McpServerSpec[] = Array.from({length: 10}, (_, index) => ({
    name: 'fixture' + index,
    transport: 'stdio',
    command: '/nonexistent/p04-fixture',
    args: [],
    env: {},
  }));
  const release = Promise.withResolvers<void>();
  const cancel = new AbortController();
  let active = 0;
  let peak = 0;
  let started = 0;
  const hub = new McpHub(specs, {
    configPath: '/fixture/mcp.json',
    redact: text => text,
    async resolveSpec(spec) {
      started++;
      peak = Math.max(peak, ++active);
      await release.promise;
      active--;
      return spec;
    },
  });
  const pending = hub.reconnect(undefined, cancel.signal);
  const expectedStarts = mode === 'on' ? 4 : specs.length;
  try {
    await until(() => started >= expectedStarts);
    expect(peak).toBe(expectedStarts);
    cancel.abort();
    release.resolve();
    await pending;
    expect(started).toBe(expectedStarts);
    expect(hub.tools()).toEqual([]);
  } finally {
    cancel.abort();
    release.resolve();
    await pending;
    await hub.close();
  }
});

test('LSP body fragments do not repeatedly copy the accumulated response', async () => {
  const previous = process.env.COSMEW_OPT_RUNTIME;
  try {
    for (const enabled of [false, true]) {
      process.env.COSMEW_OPT_RUNTIME = enabled ? 'on' : 'off';
      let receive: (data: Uint8Array) => void = () => {};
      const rpc = new JsonRpcConnection({
        pid: undefined,
        write() {},
        onData(listener) {
          receive = listener;
        },
        onExit() {},
        kill() {},
      });
      const expected = '🌱'.repeat(8000);
      const body = Buffer.from(JSON.stringify({jsonrpc: '2.0', id: 1, result: expected}));
      const frame = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
      const result = rpc.request('hover', {});
      const concat = spyOn(Buffer, 'concat');
      try {
        for (let offset = 0; offset < frame.length; offset += 31) receive(frame.subarray(offset, offset + 31));
        expect(concat).toHaveBeenCalledTimes(enabled ? 0 : Math.ceil(frame.length / 31));
      } finally {
        concat.mockRestore();
        rpc.close('test finished');
      }
      expect(await result).toBe(expected);
    }
  } finally {
    if (previous === undefined) delete process.env.COSMEW_OPT_RUNTIME;
    else process.env.COSMEW_OPT_RUNTIME = previous;
  }
});

test.skipIf(process.platform === 'win32')(
  'closing POSIX stdio MCP terminates children in its process group',
  async () => {
    process.env.COSMEW_OPT_RUNTIME = 'on';
    const root = mkdtempSync(join(tmpdir(), 'p04-mcp-group-'));
    const heartbeat = join(root, 'heartbeat');
    const childPid = join(root, 'pid');
    const source = join(root, 'server.js');
    writeFileSync(
      source,
      `
    import {spawn} from 'node:child_process';
    import {writeFileSync} from 'node:fs';
    import {createInterface} from 'node:readline';
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(
      "const {writeFileSync} = require('node:fs'); let i = 0; setInterval(() => writeFileSync(process.argv[1], String(++i)), 10);",
    )}, ${JSON.stringify(heartbeat)}], {stdio: 'ignore'});
    writeFileSync(${JSON.stringify(childPid)}, String(child.pid));
    createInterface({input: process.stdin}).on('line', line => {
      const message = JSON.parse(line);
      if (message.id === undefined) return;
      const result = message.method === 'initialize'
        ? {protocolVersion: message.params.protocolVersion, serverInfo: {name: 'fixture', version: '1'}, capabilities: {tools: {}}}
        : {tools: []};
      console.log(JSON.stringify({jsonrpc: '2.0', id: message.id, result}));
    }).on('close', () => process.exit(0));
  `,
    );
    const hub = new McpHub(
      [{name: 'fixture', transport: 'stdio', command: process.execPath, args: [source], env: {}}],
      {configPath: '/fixture/mcp.json', redact: text => text, timeoutMs: 1500},
    );
    try {
      expect((await hub.connect()).servers[0]?.state).toBe('connected');
      await until(() => existsSync(heartbeat) && readFileSync(heartbeat, 'utf8').length > 0);
      await hub.close();
      await Bun.sleep(20);
      const last = readFileSync(heartbeat, 'utf8');
      await Bun.sleep(90);
      expect(readFileSync(heartbeat, 'utf8')).toBe(last);
    } finally {
      await hub.close();
      if (existsSync(childPid)) {
        try {
          process.kill(Number(readFileSync(childPid, 'utf8')), 'SIGKILL');
        } catch {}
      }
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'concurrent same-tick fingerprints share Git while fresh boundaries still sample edits',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'p04-fingerprint-')));
    const previous = process.env.COSMEW_OPT_RUNTIME;
    const runGit = (...args: string[]) => {
      const result = Bun.spawnSync(['/usr/bin/git', ...args], {cwd: root});
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    };
    try {
      runGit('init', '-q');
      writeFileSync(join(root, 'first.txt'), 'before');
      const spawn = spyOn(childProcess, 'execFile');
      try {
        for (const enabled of [false, true]) {
          process.env.COSMEW_OPT_RUNTIME = enabled ? 'on' : 'off';
          const port = createWorkspaceFingerprint(root);
          const signal = new AbortController().signal;
          const readOracle = async () => undefined;
          spawn.mockClear();
          const [a, b] = await Promise.all([
            port.capture([], readOracle, signal),
            port.capture([], readOracle, signal),
          ]);
          expect(a).toMatchObject({coverage: 'complete', digest: b.digest});
          expect(spawn).toHaveBeenCalledTimes(enabled ? 3 : 6);

          const abort = new AbortController();
          const cancelled = port.capture([], readOracle, abort.signal);
          const peer = port.capture([], readOracle, signal);
          abort.abort();
          expect((await cancelled).coverage).toBe('unavailable');
          expect((await peer).coverage).toBe('complete');

          writeFileSync(join(root, 'first.txt'), enabled ? 'updated on' : 'updated off');
          expect((await port.capture([], readOracle, signal)).digest).not.toBe(a.digest);
        }
      } finally {
        spawn.mockRestore();
      }
    } finally {
      if (previous === undefined) delete process.env.COSMEW_OPT_RUNTIME;
      else process.env.COSMEW_OPT_RUNTIME = previous;
      rmSync(root, {recursive: true, force: true});
    }
  },
);
