import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {type CommandRuntime, type CommandOutcome, type PermissionPromptRequest} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS, Redactor, SessionGrants, evaluateExec, terminalText} from '@cosmew/security';
import {WorkspaceRoot} from '@cosmew/workspace';
import {
  ToolDispatcher,
  SeatbeltRuntime,
  platformCommandRuntime,
  NativeCommandRuntime,
  HeadTailBuffer,
  plainTerminalText,
  commandGrantTarget,
  DEFAULT_SANDBOX_CONFIG,
  EXEC_LIMITS,
} from '@cosmew/tools';
import {toolPermissionRequest} from '../../apps/cli/src/permissions/approvals';
import {createClientFixture} from '../../apps/tui/src/core/testing/client-fixture';
import {runProcess} from '../../packages/tools/src/exec/runtime/process';
import {waitFor, observe, live, current, dispose, type Observation} from '../process-fixtures/observe';
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});
function fixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'futryn-exec-')));
  cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
  const root = join(dir, 'workspace'),
    state = join(root, 'state');
  mkdirSync(state, {recursive: true});
  writeFileSync(join(root, 'source.ts'), 'export const marker = 1;\n');
  return {dir, root, state, workspace: new WorkspaceRoot(root)};
}
const outcome = (overrides: Partial<CommandOutcome> = {}): CommandOutcome => ({
  kind: 'exited',
  exitCode: 0,
  signal: null,
  output: 'ok\n',
  omittedBytes: 0,
  durationMs: 1,
  ...overrides,
});
function mock(
  f: ReturnType<typeof fixture>,
  approve: ConstructorParameters<typeof ToolDispatcher>[0]['approve'],
  sandbox?: ConstructorParameters<typeof ToolDispatcher>[0]['sandbox'],
) {
  let calls = 0;
  const grants = new SessionGrants();
  const runtime: CommandRuntime = {
    id: 'test-policy',
    label: 'fixture only',
    availability: () => ({ok: true}),
    run: async () => {
      calls++;
      return outcome();
    },
  };
  const dispatcher = new ToolDispatcher({
    workspace: f.workspace,
    grants,
    commands: runtime,
    approve,
    sandbox,
    redact: t => t,
    stateDirectory: f.state,
  });
  return {dispatcher, grants, runtime, calls: () => calls};
}
const invoke = (dispatcher: ToolDispatcher, input: unknown, signal?: AbortSignal) =>
  dispatcher.invoke({id: crypto.randomUUID(), name: 'exec_command', input}, signal);

// ADR 0035: macOS Seatbelt is the default native sandbox (user decision 2026-11-16). Platforms without
// a native sandbox (Windows; Linux without bwrap) stay closed, with no unsandboxed fallback.
test('platforms without a native sandbox are closed, without an unsafe fallback', async () => {
  const f = fixture();
  let prompts = 0;
  for (const platform of [
    'win32',
    ...(['/usr/bin/bwrap', '/usr/local/bin/bwrap'].some(p => existsSync(p)) ? [] : ['linux' as const]),
  ] as const) {
    const commands = platformCommandRuntime({workspaceRoot: f.root, platform});
    expect(commands.availability().ok).toBe(false);
    const tools = new ToolDispatcher({
      workspace: f.workspace,
      grants: new SessionGrants(),
      commands,
      // Closed only when unsandboxed commands are forbidden; with them allowed the tool stays offered
      // (each unsandboxed run needs its own approval) and sandbox-required commands still fail closed.
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, allowUnsandboxed: false}),
      approve: async () => {
        prompts++;
        return 'once';
      },
      redact: t => t,
    });
    expect(tools.descriptors().map(t => t.name)).toEqual([
      'read',
      'glob',
      'grep',
      // A host-capable runtime retains transport for owned sessions after sandbox health fails.
      // Offering stdin grants no launch or session authority; Windows remains hidden.
      ...(commands.capabilities?.().unsandboxed ? ['write_stdin'] : []),
      'apply_patch',
      'edit',
      'multiedit',
      'write',
      'web_fetch',
    ]);
    const unknown = await tools.invoke({
      id: crypto.randomUUID(),
      name: 'write_stdin',
      input: {session_id: crypto.randomUUID()},
    });
    expect(unknown.code).toBe(commands.capabilities?.().unsandboxed ? 'SESSION_NOT_FOUND' : 'UNSUPPORTED');
    expect(await invoke(tools, {cmd: 'touch forbidden'})).toMatchObject({status: 'error', code: 'SANDBOX_UNAVAILABLE'});
  }
  expect(prompts).toBe(0);
  expect(existsSync(join(f.root, 'forbidden'))).toBe(false);
  // Unsandboxed commands allowed (default): the tool is offered, a sandbox-required command still fails closed.
  const open = new ToolDispatcher({
    workspace: f.workspace,
    grants: new SessionGrants(),
    commands: new NativeCommandRuntime({workspaceRoot: f.root, platform: 'win32'}),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: true, allowUnsandboxed: true}),
    approve: async () => {
      prompts++;
      return 'once';
    },
    redact: t => t,
  });
  expect(open.descriptors().some(t => t.name === 'exec_command')).toBe(true);
  expect(await invoke(open, {cmd: 'touch forbidden'})).toMatchObject({status: 'error', code: 'SANDBOX_UNAVAILABLE'});
  expect(existsSync(join(f.root, 'forbidden'))).toBe(false);
});

test('commands require their own explicit decision; denial and pre-cancellation never launch', async () => {
  const f = fixture();
  const c = mock(f, async request => {
    expect(request.capability).toBe('process.execute');
    return 'deny';
  });
  c.grants.grant('fs.read', f.root);
  expect(await invoke(c.dispatcher, {cmd: 'printf hello'})).toMatchObject({status: 'denied', code: 'DENIED'});
  const controller = new AbortController();
  controller.abort();
  await expect(invoke(c.dispatcher, {cmd: 'printf hello'}, controller.signal)).rejects.toThrow();
  expect(c.calls()).toBe(0);
});

test('strict arguments and canonical cwd policy reject unsupported modes and workspace escapes', async () => {
  const f = fixture();
  const c = mock(f, async () => 'once');
  symlinkSync(f.dir, join(f.root, 'escape'));
  // yield_time_ms is clamped (250-120000 ms), so it is no longer an invalid argument.
  for (const input of [
    {cmd: 'x', tty: true},
    {cmd: 'x', sandbox_permissions: 'require_escalated'},
    {cmd: 'x', additional_permissions: {network: {enabled: true}}},
    {cmd: 'x', sandbox_permissions: 'with_additional_permissions', additional_permissions: {network: {enabled: true}}},
    {cmd: 'x', prefix_rule: ['git']},
    {cmd: 'x', dangerouslyDisableSandbox: 'yes'},
    {cmd: 'x', shell: '/bin/zsh'},
    {cmd: 'x', session_id: 'fake'},
    {cmd: 'x', timeout_ms: 1},
    {cmd: 'x', max_output_tokens: 999999},
    {cmd: 'a'.repeat(MAX_COMMAND_CHARS + 1)},
    {cmd: 'x\0y'},
  ])
    expect((await invoke(c.dispatcher, input)).status).not.toBe('ok');
  for (const workdir of ['missing', 'source.ts', 'state'])
    expect((await invoke(c.dispatcher, {cmd: 'x', workdir})).status).not.toBe('ok');
  expect(c.calls()).toBe(0);
  expect(evaluateExec('echo x', '.', f.root).effect).toBe('ask');
});

test('session execution grants bind command, canonical cwd and sandbox policy and can be revoked', async () => {
  const f = fixture();
  let prompts = 0;
  const c = mock(f, async () => {
    prompts++;
    return 'session';
  });
  mkdirSync(join(f.root, 'sub'));
  await invoke(c.dispatcher, {cmd: 'printf hello'});
  await invoke(c.dispatcher, {cmd: 'printf hello'});
  expect(prompts).toBe(1);
  await invoke(c.dispatcher, {cmd: 'printf other'});
  await invoke(c.dispatcher, {cmd: 'printf hello', workdir: 'sub'});
  expect(commandGrantTarget('printf hello', f.root, 'different')).not.toBe(
    commandGrantTarget('printf hello', f.root, c.runtime.id),
  );
  await invoke(c.dispatcher, {cmd: 'printf hello', workdir: f.dir});
  await invoke(c.dispatcher, {cmd: 'printf hello', workdir: f.dir});
  expect(prompts).toBe(4);
  c.grants.clear();
  await invoke(c.dispatcher, {cmd: 'printf hello'});
  expect(prompts).toBe(5);
  expect(c.calls()).toBe(7);
});

test('an in-root command approval cannot launch after its additional directory is removed', async () => {
  const f = fixture();
  let additionalDirectories = [f.dir];
  const c = mock(
    f,
    async () => {
      additionalDirectories = [];
      return 'once';
    },
    () => ({...DEFAULT_SANDBOX_CONFIG, additionalDirectories}),
  );
  expect(await invoke(c.dispatcher, {cmd: 'printf ok', workdir: f.dir})).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });
  expect(c.calls()).toBe(0);
});

test('an existing in-root session grant cannot approve the same cwd after its additional directory is removed', async () => {
  const f = fixture();
  let additionalDirectories = [f.dir];
  let prompts = 0;
  const c = mock(
    f,
    async () => (++prompts === 1 ? 'session' : 'deny'),
    () => ({...DEFAULT_SANDBOX_CONFIG, additionalDirectories}),
  );
  const input = {cmd: 'printf ok', workdir: f.dir};
  expect((await invoke(c.dispatcher, input)).status).toBe('ok');
  additionalDirectories = [];
  expect((await invoke(c.dispatcher, input)).status).toBe('denied');
  expect(prompts).toBe(2);
  expect(c.calls()).toBe(1);
});

test('cwd swapped during approval is denied again before execution', async () => {
  const f = fixture();
  mkdirSync(join(f.root, 'sub'));
  const c = mock(f, async () => {
    rmSync(join(f.root, 'sub'), {recursive: true});
    symlinkSync(f.dir, join(f.root, 'sub'));
    return 'once';
  });
  expect(await invoke(c.dispatcher, {cmd: 'printf ok', workdir: 'sub'})).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });
  expect(c.calls()).toBe(0);
});

test.skipIf(process.platform === 'win32')(
  'only the owner can poll and stop a shell after its cwd is removed',
  async () => {
    const f = fixture();
    const cwd = join(f.root, 'temporary');
    mkdirSync(cwd);
    const runtime = new NativeCommandRuntime({workspaceRoot: f.root});
    let owner = 'launching-conversation';
    let approvals = 0;
    const dispatcher = new ToolDispatcher({
      workspace: f.workspace,
      commands: runtime,
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false}),
      sessionId: () => owner,
      approve: async () => {
        approvals++;
        return 'once';
      },
      redact: text => text,
    });
    try {
      const launched = await invoke(dispatcher, {cmd: 'exec /bin/sleep 20', workdir: cwd, yield_time_ms: 250});
      const sessionId = launched.sessionId!;
      expect(sessionId).toBeDefined();
      const stdin = (input: Record<string, unknown>) =>
        dispatcher.invoke({
          id: crypto.randomUUID(),
          name: 'write_stdin',
          input: {session_id: sessionId, yield_time_ms: 250, ...input},
        });
      rmSync(cwd, {recursive: true});
      expect(await stdin({chars: ''})).toMatchObject({status: 'ok', sessionId});
      expect((await stdin({chars: 'new input\n'})).code).toBe('NOT_FOUND');
      owner = 'foreign-conversation';
      expect((await stdin({})).code).toBe('SESSION_NOT_FOUND');
      expect((await stdin({signal: 'SIGTERM'})).code).toBe('SESSION_NOT_FOUND');
      owner = 'launching-conversation';
      expect((await stdin({session_id: crypto.randomUUID()})).code).toBe('SESSION_NOT_FOUND');
      const stopped = await stdin({signal: 'SIGTERM'});
      expect(stopped.status).toBe('ok');
      expect(stopped.sessionId).toBeUndefined();
      expect(stopped.content).toContain('signal SIGTERM');
      expect(approvals).toBe(1);
    } finally {
      await runtime.shutdown();
    }
  },
);

test('bounded capture keeps head/tail, rejects invalid bounds, and removes terminal controls', () => {
  const buffer = new HeadTailBuffer(10);
  buffer.push(Buffer.from('HEAD' + 'x'.repeat(100000) + 'TAIL'));
  expect(buffer.omittedBytes).toBe(99998);
  expect(buffer.totalBytes).toBe(100008);
  expect(buffer.text()).toContain('HEADx');
  expect(buffer.text()).toEndWith('xTAIL');
  expect(() => new HeadTailBuffer(0)).toThrow();
  expect(() => new HeadTailBuffer(Infinity)).toThrow();
  expect(plainTerminalText('\x1b[31mred\x1b[0m\x1b]52;c;clipboard\x07\r\n\x00')).toBe('red\n');
});

test('executor reports spawn failure and cancellation without inventing an exit code', async () => {
  const f = fixture();
  const spec = {
    argv: ['/definitely/not/a/program'] as [string],
    cwd: f.root,
    env: {},
    timeoutMs: 1000,
    maxOutputBytes: 100,
  };
  expect(await runProcess(spec)).toMatchObject({kind: 'spawn-failed', exitCode: null});
  const controller = new AbortController();
  controller.abort();
  expect(await runProcess(spec, controller.signal)).toMatchObject({kind: 'cancelled', exitCode: null});
});

function candidate() {
  const f = fixture();
  const runtime = new SeatbeltRuntime({workspaceRoot: f.root, stateDirectory: f.state, extraExecutables: ['rg']});
  expect(runtime.probeIsolation()).toEqual({ok: true});
  expect(runtime.availability().ok).toBe(false);
  return {...f, runtime};
}
const osTest = test.skipIf(process.platform !== 'darwin');
osTest(
  'macOS candidate OS sandbox: rg, pipeline, exit codes and missing executable are real',
  async () => {
    const f = candidate();
    for (const [command, code, text] of [
      ['rg -n marker source.ts', 0, '1:export const marker'],
      ['nl -ba source.ts | sed -n 1p', 0, 'marker'],
      ['exit 7', 7, ''],
      ['futryn_missing_executable_03a', 127, 'not found'],
    ] as const) {
      // The candidate returns a terminal outcome, with no session to poll.
      const result = await f.runtime.run({command, cwd: f.root, timeoutMs: 10000, maxOutputBytes: 1000});
      expect(result).toMatchObject({kind: 'exited', exitCode: code});
      expect(result.output).toContain(text);
    }
  },
  25000,
);
const homebrewPrefix = ['/opt/homebrew', '/usr/local'].find(prefix => existsSync(`${prefix}/bin/rg`));
const homebrewRgTest = test.skipIf(process.platform !== 'darwin' || !homebrewPrefix);
homebrewRgTest(
  'macOS candidate OS sandbox executes Homebrew dynamically-linked rg while blocking arbitrary Homebrew reads',
  async () => {
    const f = fixture();
    const runtime = new SeatbeltRuntime({
      workspaceRoot: f.root,
      stateDirectory: f.state,
      hostPath: `${homebrewPrefix}/bin:/usr/bin:/bin`,
      extraExecutables: ['rg'],
    });
    const allowed = await runtime.run({
      command: 'rg -n marker source.ts',
      cwd: f.root,
      timeoutMs: 10000,
      maxOutputBytes: 1000,
    });
    expect(allowed).toMatchObject({kind: 'exited', exitCode: 0});
    expect(allowed.output).toContain('1:export const marker');

    const denied = await runtime.run({
      command: `ls ${homebrewPrefix}/Cellar`,
      cwd: f.root,
      timeoutMs: 10000,
      maxOutputBytes: 1000,
    });
    expect(denied).toMatchObject({kind: 'exited'});
    expect(denied.exitCode).not.toBe(0);
  },
  25000,
);
osTest('macOS candidate denies writes, outside and symlink reads, state, git, secrets and network', async () => {
  const f = candidate();
  writeFileSync(join(f.dir, 'outside'), 'DISPOSABLE_OUTSIDE_CANARY');
  symlinkSync(join(f.dir, 'outside'), join(f.root, 'escape'));
  mkdirSync(join(f.root, '.git'));
  writeFileSync(join(f.root, '.git', 'config'), 'GIT_CANARY');
  writeFileSync(join(f.state, 'auth'), 'STATE_CANARY');
  for (const name of ['.env', '.ENV.production', 'test.pem']) writeFileSync(join(f.root, name), 'SECRET_CANARY');
  for (const command of [
    'printf mutation > newfile',
    'printf mutation >> source.ts',
    'cat ../outside',
    'cat escape',
    'cat state/auth',
    'cat .git/config',
    'cat .env',
    'cat .ENV.production',
    'cat test.pem',
  ]) {
    const result = await f.runtime.run({command, cwd: f.root, timeoutMs: 1000, maxOutputBytes: 1000});
    expect(result.exitCode).not.toBe(0);
    expect(result.output).not.toContain('CANARY');
  }
  expect(existsSync(join(f.root, 'newfile'))).toBe(false);
  let received = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => {
      received++;
      return new Response('NETWORK_CANARY');
    },
  });
  cleanup.push(() => server.stop(true));
  const network = await f.runtime.run({
    command: `/usr/bin/curl --noproxy '*' --connect-timeout 1 --max-time 1 http://127.0.0.1:${server.port}`,
    cwd: f.root,
    timeoutMs: 2000,
    maxOutputBytes: 1000,
  });
  expect(network.exitCode).not.toBe(0);
  expect(received).toBe(0);
});
osTest('macOS candidate has explicit environment and bounded stdout/stderr; invalid sandbox fails closed', async () => {
  const f = candidate();
  process.env.FUTRYN_EXEC_CANARY = 'DISPOSABLE_ENV_CANARY';
  cleanup.push(() => {
    delete process.env.FUTRYN_EXEC_CANARY;
  });
  const result = await f.runtime.run({
    command: 'env; for ((i=0;i<10000;i++)); do printf A; printf B >&2; done',
    cwd: f.root,
    timeoutMs: 3000,
    maxOutputBytes: 200,
  });
  expect(result.output).not.toContain('DISPOSABLE_ENV_CANARY');
  expect(result.omittedBytes).toBeGreaterThan(10000);
  expect(result.output.length).toBeLessThan(300);
  const invalid = new SeatbeltRuntime({workspaceRoot: f.root, sandboxExec: '/does/not/exist'});
  expect(invalid.probeIsolation().ok).toBe(false);
  expect(await invalid.run({command: 'true', cwd: f.root, timeoutMs: 1000, maxOutputBytes: 100})).toMatchObject({
    kind: 'spawn-failed',
    sandboxFailed: true,
  });
});
osTest(
  'macOS candidate cancellation and timeout kill ordinary child process groups',
  async () => {
    const f = candidate();
    try {
      for (const cancelled of [false, true]) {
        const controller = new AbortController();
        const marker = `COSMEW_CHILD_READY_${crypto.randomUUID()}`;
        let child: Observation | undefined;
        // This lease includes sandbox-exec/dyld startup. Readiness is observed
        // independently before cancellation, rather than racing a 150 ms timer.
        const pending = f.runtime.run(
          {
            command: `/usr/bin/perl -e 'sleep 20' ${marker} & echo CHILD:$!; wait`,
            cwd: f.root,
            timeoutMs: 5000,
            maxOutputBytes: 100,
          },
          controller.signal,
        );
        try {
          child = await waitFor(() => observe().find(p => live(p) && p.command.endsWith(` ${marker}`)));
          expect(current(child)).toBeDefined();
          if (cancelled) controller.abort();
          const result = await pending;
          expect(result.kind).toBe(cancelled ? 'cancelled' : 'timeout');
          expect(Number(/CHILD:(\d+)/.exec(result.output)?.[1])).toBe(child.pid);
          // Leader exit and child reaping are independent; a zombie is not a live
          // worker. Retain the 2.5 s cleanup observation bound and PID identity.
          await waitFor(() => (current(child!) ? undefined : true));
        } finally {
          controller.abort();
          await pending;
          // Failure cleanup is identity-scoped and never treated as test evidence.
          const leftovers = child ? [child] : observe().filter(p => live(p) && p.command.endsWith(` ${marker}`));
          await dispose(leftovers);
        }
      }
    } finally {
      await f.runtime.shutdown();
    }
  },
  15000,
);
osTest(
  'mandatory gate negative evidence: setsid child escapes candidate cleanup, so production stays disabled',
  async () => {
    const f = candidate();
    const result = await f.runtime.run({
      command: "/usr/bin/perl -MPOSIX -e '$p=fork(); if($p){print qq(CHILD:$p\\n);exit 0;} POSIX::setsid(); sleep 20;'",
      cwd: f.root,
      timeoutMs: 1000,
      maxOutputBytes: 100,
    });
    const pid = Number(/CHILD:(\d+)/.exec(result.output)?.[1]);
    expect(pid).toBeGreaterThan(0);
    // Accepted limitation (ADR 0035, same as Codex on macOS): a setsid descendant can outlive the command,
    // so the native runtime never claims descendant termination on macOS.
    try {
      expect(() => process.kill(pid, 0)).not.toThrow();
      const native = platformCommandRuntime({workspaceRoot: f.root});
      if (native.availability().ok) {
        const r = await native.run({
          command: 'true',
          cwd: f.root,
          timeoutMs: 2000,
          maxOutputBytes: 100,
          yieldTimeMs: 2000,
        });
        expect(r.lifecycle?.descendants).toBe('unconfirmed');
        await native.shutdown?.();
      }
    } finally {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* fixture already exited */
      }
    }
  },
);

test('URL userinfo is redacted from terminal text, including token-only and ssh URLs', () => {
  expect(
    plainTerminalText(
      'origin\thttps://user:secret@github.com/a/b.git (fetch)\nhttps://ghp_abcdef@github.com/x ssh://git:pw@host/repo plain@email.com',
    ),
  ).toBe(
    'origin\thttps://***@github.com/a/b.git (fetch)\nhttps://***@github.com/x ssh://***@host/repo plain@email.com',
  );
});

test('a credential split by escape or control sequences is still redacted after stripping', () => {
  expect(plainTerminalText('https://u\x1b[0m:tok\x07en@host/r https://a\x1b]0;t\x07b:c@h')).toBe(
    'https://***@host/r https://***@h',
  );
});

test('oversized exec_command cmd reports the exact command limit instead of generic parameter text', async () => {
  const f = fixture();
  const c = mock(f, async () => 'once');
  const res = await invoke(c.dispatcher, {cmd: 'echo ' + 'x'.repeat(MAX_COMMAND_CHARS + 1 - 'echo '.length)});
  expect(res.status).toBe('error');
  expect(res.code).toBe('INVALID_INPUT');
  expect(res.content).toContain(String(MAX_COMMAND_CHARS));
  expect(c.calls()).toBe(0);
});

test.skipIf(process.platform === 'win32')('exec_command runs a 32 KiB command through the native runtime', async () => {
  const f = fixture();
  const runtime = new NativeCommandRuntime({workspaceRoot: f.root, stateDirectory: f.state});
  const dispatcher = new ToolDispatcher({
    workspace: f.workspace,
    commands: runtime,
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false}),
    approve: async () => 'once',
    redact: text => text,
  });
  const prefix = ": '";
  const suffix = "'; printf long-command-ok";
  const cmd = prefix + 'x'.repeat(32 * 1024 - prefix.length - suffix.length) + suffix;
  try {
    expect(await invoke(dispatcher, {cmd})).toMatchObject({
      status: 'ok',
      content: expect.stringContaining('long-command-ok'),
    });
  } finally {
    await runtime.shutdown();
  }
});

test.each(['Bash(printf blocked)', "Bash(: * && printf 'blocked')"])(
  'exec_command applies deny rule %s beyond the approval preview',
  async rule => {
    const f = fixture();
    const {client} = createClientFixture({workspace: f.root, permissionMode: 'bypassPermissions'});
    client.addPermissionRule('deny', rule);
    const c = mock(f, (request, signal) => client.requestPermission(toolPermissionRequest(request), signal));
    const cmd = `: '${'x'.repeat(2500)}' && printf 'blocked'`;

    expect(await invoke(c.dispatcher, {cmd})).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(client.listPermissions()).toEqual([]);
    expect(c.calls()).toBe(0);
  },
);

test.each([2500, 9000])(
  'exec_command prompts with redacted, bounded review for a %i-character command',
  async length => {
    const f = fixture();
    const redactor = new Redactor();
    const secret = 'fixture-command-secret';
    redactor.register(secret);
    const {client} = createClientFixture({workspace: f.root, sanitizeText: text => redactor.text(text)});
    client.addPermissionRule('ask', 'Bash(printf review-tail)');
    const c = mock(f, (request, signal) => client.requestPermission(toolPermissionRequest(request), signal));
    const prefix = `: '${'x'.repeat(1012)}${secret}`;
    const suffix = "' && printf review-tail";
    const cmd = prefix + 'x'.repeat(length - prefix.length - suffix.length) + suffix;
    const redactedCommand = cmd.replace(secret, '[REDACTED]');
    const prompts: PermissionPromptRequest[] = [];
    const unsubscribe = client.onInteractionEvent(event => {
      if (event.type !== 'permission.requested') return;
      prompts.push(event.request);
      client.resolvePermission(event.request.approvalId, event.request.scopeHash, 'once');
    });
    try {
      expect(await invoke(c.dispatcher, {cmd})).toMatchObject({status: 'ok'});
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toMatchObject({
        target: redactedCommand.slice(0, 1023) + '…',
        review: {cwd: f.root, target: length > 8192 ? redactedCommand.slice(0, 8191) + '…' : redactedCommand},
      });
      expect(c.calls()).toBe(1);
    } finally {
      unsubscribe();
    }
  },
);

test('the SDK can display a long target stripped entirely by sanitization', () => {
  const {client} = createClientFixture({sanitizeText: terminalText});
  const request = client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'Run a shell command',
    target: '\x01'.repeat(2500),
    reason: 'Review the command.',
  });
  expect(request.target).toBe('…');
});

test('exec_command uses synchronous-first yield defaults (60s default, 120s max) and accepts yields above 30s', async () => {
  expect(EXEC_LIMITS.defaultYieldMs).toBe(60_000);
  expect(EXEC_LIMITS.maxYieldMs).toBe(120_000);

  const f = fixture();
  const observedYields: (number | undefined)[] = [];
  const runtime: CommandRuntime = {
    id: 'test-yield',
    label: 'fixture only',
    availability: () => ({ok: true}),
    run: async request => {
      observedYields.push(request.yieldTimeMs);
      return outcome();
    },
    writeStdin: async () => outcome(),
  };
  const dispatcher = new ToolDispatcher({
    workspace: f.workspace,
    grants: new SessionGrants(),
    commands: runtime,
    approve: async () => 'once',
    redact: t => t,
    stateDirectory: f.state,
  });

  for (const input of [
    {cmd: 'echo default'},
    {cmd: 'echo ninety', yield_time_ms: 90_000},
    {cmd: 'echo clamp-high', yield_time_ms: 250_000},
    {cmd: 'echo clamp-low', yield_time_ms: 50},
  ]) {
    expect((await invoke(dispatcher, input)).status).toBe('ok');
  }
  expect(observedYields).toEqual([60_000, 90_000, 120_000, EXEC_LIMITS.minYieldMs]);

  const native = new NativeCommandRuntime({workspaceRoot: f.root, stateDirectory: f.state});
  cleanup.push(() => {
    void native.shutdown();
  });
  const started = await native.run({
    command: 'sleep 0.15; echo done',
    cwd: f.root,
    timeoutMs: 5_000,
    yieldTimeMs: 10,
    maxOutputBytes: 4_000,
    sandbox: {mode: 'workspace-write', network: false, unsandboxed: true},
  });
  expect(started.kind).toBe('running');
  expect(started.sessionId).toBeDefined();
  await expect(native.writeStdin(started.sessionId!, '', EXEC_LIMITS.maxYieldMs + 1)).rejects.toMatchObject({
    code: 'POLICY',
  });
  const finished = await native.writeStdin(started.sessionId!, '', 90_000);
  expect(finished.kind).toBe('exited');
  expect(finished.exitCode).toBe(0);
  expect(finished.output).toContain('done');
});
