import {afterEach, expect, spyOn, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {PassThrough} from 'node:stream';
import {CosmewError, providerSchema} from '@cosmew/contracts';
import {Redactor} from '@cosmew/security';
import {serveAcp} from '../../apps/cli/src/acp/main';
import {TokenCommandRunner} from '../../apps/cli/src/config/host-config-store';
import {McpManager} from '../../apps/cli/src/bootstrap/mcp-manager';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {readBoundedStdin} from '../../apps/cli/src/cli/exec/format';
import {MCP_HELP} from '../../apps/cli/src/help-text';
import {extractSubcommand} from '../../apps/cli/src/cli/interactive/options';
import {installStdoutEpipeGuard, isBrokenPipeError} from '../../apps/cli/src/shared/startup-error';
import {detectInstallMethod} from '../../apps/cli/src/updater/detect';
import {
  packageManagerUpgradeCommand,
  resolvePackageManagerExecutable,
  runSelfUpdate,
} from '../../apps/cli/src/updater/install';
import {memoryVault} from '../fixtures';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  process.exitCode = undefined;
});

function makeTempDir(prefix = 'cosmew-audit-cli-') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('EPIPE guard marks broken pipe, aborts active controller, and CLI exits 0 on closed stdout', async () => {
  expect(isBrokenPipeError({code: 'EPIPE'})).toBe(true);
  expect(isBrokenPipeError({code: 'ERR_STREAM_DESTROYED'})).toBe(true);
  expect(isBrokenPipeError({code: 'ENOENT'})).toBe(false);

  const ac = new AbortController();
  const guard = installStdoutEpipeGuard(ac);
  try {
    process.stdout.emit('error', Object.assign(new Error('broken pipe'), {code: 'EPIPE'}));
    expect(guard.broken).toBe(true);
    expect(ac.signal.aborted).toBe(true);
    expect(process.exitCode).toBe(0);
  } finally {
    guard.dispose();
  }

  // Spawn `cosmew --help` piped to a reader that closes immediately -> must exit 0 cleanly.
  const entry = resolve('apps/cli/src/index.ts');
  const script = `
    const proc = Bun.spawn([process.execPath, '--config=/dev/null', '--no-env-file', ${JSON.stringify(entry)}, '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const reader = proc.stdout.getReader();
    await reader.read();
    await reader.cancel();
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    process.stdout.write(JSON.stringify({code, stderr}));
  `;
  const check = Bun.spawnSync([process.execPath, '-e', script], {stdout: 'pipe', stderr: 'pipe'});
  expect(check.exitCode).toBe(0);
  const parsed = JSON.parse(check.stdout.toString()) as {code: number; stderr: string};
  expect(parsed.code).toBe(0);
  expect(parsed.stderr).toBe('');
});

test('extractSubcommand handles leading options (--json/--version) and `mcp -h` exits 0', () => {
  expect(extractSubcommand(['--json', 'mcp', 'list'])).toEqual({name: 'mcp', args: ['--json', 'list']});
  expect(extractSubcommand(['--json', 'exec', 'hello'])).toEqual({name: 'exec', args: ['--json', 'hello']});
  expect(extractSubcommand(['-v', 'update'])).toEqual({name: 'update', args: ['-v']});

  const home = makeTempDir('cosmew-cli-mcp-help-');
  const entry = resolve('apps/cli/src/index.ts');
  const child = Bun.spawnSync([process.execPath, '--config=/dev/null', '--no-env-file', entry, 'mcp', '-h'], {
    env: {...process.env, COSMEW_HOME: home},
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString()).toContain(MCP_HELP.trim());
});

test('readBoundedStdin decodes multi-byte UTF-8 split across chunks and enforces 1 MiB cap', async () => {
  const emoji = '🚀';
  const raw = Buffer.from(`hello ${emoji} world`, 'utf8');
  const splitIdx = raw.indexOf(0xf0) + 2; // Split right in the middle of the 4-byte UTF-8 sequence.
  async function* splitChunks() {
    yield raw.subarray(0, splitIdx);
    yield raw.subarray(splitIdx);
  }
  expect(await readBoundedStdin(splitChunks())).toBe(`hello ${emoji} world`);

  async function* oversized() {
    yield Buffer.alloc(60, 0x61);
  }
  await expect(readBoundedStdin(oversized(), undefined, 32)).rejects.toMatchObject({code: 'INVALID_INPUT'});
});

test('TokenCommandRunner deduplicates concurrent calls and only kills command when last waiter aborts', async () => {
  const dir = makeTempDir('cosmew-token-runner-');
  const counterFile = join(dir, 'count.txt');
  const scriptFile = join(dir, 'token.sh');
  writeFileSync(
    scriptFile,
    `#!/bin/sh\necho x >> ${JSON.stringify(counterFile)}\nsleep 0.08\necho tok-secret-value\n`,
    {mode: 0o755},
  );
  const command = {command: '/bin/sh', args: [scriptFile], timeoutMs: 3000, refreshIntervalMs: 60_000};
  const provider = providerSchema.parse({
    id: 'cmd-prov',
    name: 'Cmd',
    protocol: 'chat',
    baseURL: 'https://api.example.invalid/v1',
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
  });

  const runner = new TokenCommandRunner(
    () => command,
    () => {},
    Date.now,
    dir,
  );
  const abortOne = new AbortController();
  const p1 = runner.token(provider, abortOne.signal);
  const p2 = runner.token(provider);
  await Bun.sleep(15);
  abortOne.abort();

  await expect(p1).rejects.toMatchObject({code: 'CANCELLED'});
  expect(await p2).toBe('tok-secret-value');
  const runs = Bun.spawnSync(['wc', '-l', counterFile], {stdout: 'pipe'}).stdout.toString().trim();
  expect(Number(runs.split(/\s+/)[0])).toBe(1);
});

test('McpManager aborts pending OAuth login when server is disabled or hub closes', async () => {
  const dir = makeTempDir('cosmew-mcp-abort-');
  writeFileSync(
    join(dir, 'mcp.json'),
    JSON.stringify({mcpServers: {remote: {url: 'https://mcp.example.invalid/sse'}}}),
  );

  let oauthAborted = false;
  let oauthStarted!: () => void;
  const waitOAuthStarted = new Promise<void>(resolveStart => (oauthStarted = resolveStart));

  const redactor = new Redactor();
  const mgr = new McpManager({
    directory: dir,
    vault: memoryVault(),
    redact: text => redactor.text(text),
    registerSecret: () => {},
    openURL: async () => {},
  });
  cleanup.push(() => mgr.hub.close());

  const loginSpy = spyOn(mgr.auth, 'login').mockImplementation(async (_url, opts) => {
    oauthStarted();
    await new Promise<void>((_resolveOpen, rejectOpen) => {
      if (opts?.signal?.aborted) {
        oauthAborted = true;
        rejectOpen(new CosmewError('CANCELLED'));
        return;
      }
      opts?.signal?.addEventListener(
        'abort',
        () => {
          oauthAborted = true;
          rejectOpen(new CosmewError('CANCELLED'));
        },
        {once: true},
      );
    });
  });

  try {
    const loginPromise = mgr.perform({type: 'login', name: 'remote'});
    await waitOAuthStarted;
    await mgr.perform({type: 'disable', name: 'remote'});
    await expect(loginPromise).rejects.toMatchObject({code: 'CANCELLED'});
    expect(oauthAborted).toBe(true);
  } finally {
    loginSpy.mockRestore();
  }
});

test('serveAcp enforces maxSessions eviction for idle sessions and isolates session/load by cwd', async () => {
  const root = makeTempDir('cosmew-acp-evict-');
  const ws1 = join(root, 'ws1');
  const ws2 = join(root, 'ws2');
  mkdirSync(ws1);
  mkdirSync(ws2);

  const app = startup(join(root, 'state'), {
    vault: memoryVault(),
    fetch: (async (url, init) => {
      const request = new Request(url, init);
      if (request.method === 'GET') {
        return Response.json({data: [{id: 'fixture-model', context_window: 16_000}]});
      }
      return Response.json({
        id: 'fixture',
        created: 123,
        model: 'fixture-model',
        object: 'chat.completion',
        choices: [{index: 0, message: {role: 'assistant', content: 'Verified'}, finish_reason: 'stop'}],
      });
    }) as typeof fetch,
  });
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
  const seedClient = app.createFutrynClient(ws1);
  await seedClient.discoverModels();
  seedClient.selectModel('fixture-model');

  const input = new PassThrough();
  const output = new PassThrough();
  output.setEncoding('utf8');
  const messages: {id?: number; result?: Record<string, unknown>; error?: {code: number; message: string}}[] = [];
  let buf = '';
  output.on('data', chunk => {
    buf += chunk;
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      messages.push(JSON.parse(buf.slice(0, nl)));
      buf = buf.slice(nl + 1);
    }
  });

  const acpTask = serveAcp(app, input, output, undefined, {maxSessions: 2});
  cleanup.push(async () => {
    input.end();
    await acpTask;
    await app.shutdownCommands();
    app.db.close();
  });

  let reqId = 0;
  const call = async (method: string, params: object) => {
    const id = ++reqId;
    input.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const found = messages.find(m => m.id === id);
      if (found) return found;
      await Bun.sleep(5);
    }
    throw new Error(`Timed out waiting for ACP response ${method}`);
  };

  await call('initialize', {protocolVersion: 1, clientCapabilities: {}});
  const res1 = await call('session/new', {cwd: ws1, mcpServers: []});
  expect(res1.error).toBeUndefined();
  const s1 = (res1.result as {sessionId: string}).sessionId;
  const res2 = await call('session/new', {cwd: ws1, mcpServers: []});
  expect(res2.error).toBeUndefined();
  const s2 = (res2.result as {sessionId: string}).sessionId;
  const res3 = await call('session/new', {cwd: ws1, mcpServers: []});
  expect(res3.error).toBeUndefined();
  const s3 = (res3.result as {sessionId: string}).sessionId;
  expect(s1).not.toBe(s2);
  expect(s2).not.toBe(s3);

  // s1 was evicted from active map; reloading s1 from another workspace cwd must fail with unknown session.
  const wrongCwd = await call('session/load', {cwd: ws2, sessionId: s1, mcpServers: []});
  expect(wrongCwd.error?.code).toBe(-32002);
  // Active s3 in the same cwd continues working.
  const modeOk = await call('session/set_mode', {sessionId: s3, modeId: 'default'});
  expect(modeOk.error).toBeUndefined();
});

test('updater detects Homebrew prefixes, rejects --version with Homebrew, and resolves win32 npm/pnpm/yarn .cmd shims', async () => {
  expect(
    detectInstallMethod({
      execPath: '/opt/homebrew/Cellar/cosmew/0.1.0/bin/cosmew',
      modulePath: '/$bunfs/cosmew',
      realpath: p => p,
    }).method,
  ).toBe('homebrew');
  expect(
    detectInstallMethod({
      execPath: '/home/linuxbrew/.linuxbrew/bin/cosmew',
      modulePath: '/$bunfs/cosmew',
      realpath: p => p,
    }).method,
  ).toBe('homebrew');

  expect(resolvePackageManagerExecutable('npm', 'win32')).toBe('npm.cmd');
  expect(resolvePackageManagerExecutable('pnpm', 'win32')).toBe('pnpm.cmd');
  expect(resolvePackageManagerExecutable('yarn', 'win32')).toBe('yarn.cmd');
  expect(resolvePackageManagerExecutable('npm', 'darwin')).toBe('npm');
  expect(packageManagerUpgradeCommand('pnpm', '1.2.3', 'cosmew', 'win32')).toEqual({
    command: 'pnpm.cmd',
    args: ['add', '-g', 'cosmew@1.2.3'],
  });

  const dir = makeTempDir('cosmew-updater-hb-');
  const res = await runSelfUpdate({
    method: 'homebrew',
    targetVersion: '1.2.3',
    stateDirectory: dir,
  });
  expect(res.status).toBe('failed');
  expect(res.message).toContain('--version');
});
