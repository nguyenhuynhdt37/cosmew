import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {createServer, request as httpRequest, type Server} from 'node:http';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  CosmewError,
  suggestPermissionRule,
  type CommandRequest,
  type CommandRuntime,
  type HookRanEvent,
  type MemoriesPort,
  type PermissionSettingsSnapshot,
  type ProjectInstructionReader,
  type ServiceProcess,
  type SubagentExecutionPort,
} from '@cosmew/contracts';
import {LspManager, offsetAt, projectRoot, type ServerSpec} from '@cosmew/code-intel';
import {Redactor, SessionGrants} from '@cosmew/security';
import {
  DEFAULT_SANDBOX_CONFIG,
  HookExecutor,
  NativeCommandRuntime,
  SandboxProxy,
  ToolDispatcher,
  type ApprovalRequest,
} from '@cosmew/tools';
import {ProjectContextLoader, SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';
import {
  createSession,
  finishSession,
  recordOutput,
  type NativeSession,
} from '../../packages/tools/src/exec/runtime/native-session';
import {SeatbeltSandbox} from '../../packages/tools/src/exec/sandbox/seatbelt-profile';
import {replaceText} from '../../packages/tools/src/handlers/fs/file-edit';
import {parsePatch, updateFile} from '../../packages/tools/src/patch/parser';
import {ApplyPatchRuntime} from '../../packages/tools/src/runtimes/apply-patch';
import {ReadLedger} from '../../packages/tools/src/runtimes/read-ledger';

const cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function makeTempDir(prefix = 'cosmew-audit-w1-'): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

const nativeDarwin = test.skipIf(process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'));

describe('Subagent 1C security and runtime audit regressions', () => {
  test('SeatbeltSandbox guards case-insensitive state dirs, realpathSync.native home symlinks, and $HOME secrets when workspace === home', () => {
    const base = makeTempDir();
    const homeLink = join(base, 'home-link');
    const homeReal = join(base, 'home-real');
    const sshReal = join(base, 'external-ssh');
    const scratch = join(base, 'scratch');
    mkdirSync(homeReal);
    mkdirSync(sshReal);
    mkdirSync(scratch);
    symlinkSync(homeReal, homeLink);
    symlinkSync(sshReal, join(homeReal, '.ssh'));

    const sb = new SeatbeltSandbox({
      workspace: homeReal,
      home: homeLink,
      scratch,
      state: join(homeReal, '.cosmew'),
    });
    const profile = sb.profile({mode: 'workspace-write', network: false});

    // APFS case-insensitivity for state dirs and patch markers
    expect(profile).toContain('[cC][oO][sS][mM][eE][wW]');
    expect(profile).toContain('-[pP][aA][tT][cC][hH]-');

    // Both symlinked ~/.ssh and its realpathSync.native target must be denied
    expect(profile).toContain(`(subpath ${JSON.stringify(join(homeLink, '.ssh'))})`);
    expect(profile).toContain(`(subpath ${JSON.stringify(sshReal)})`);

    // workspace === home still protects direct $HOME secrets instead of exempting homeRoot
    expect(profile).toMatch(/\(regex #"\^[^"]+\/\[\^\/\]\+\$"\)/);
  });

  nativeDarwin(
    'Seatbelt real execution blocks .Cosmew (case-insensitive) and $HOME/.env when workspace === home',
    async () => {
      const home = makeTempDir();
      const state = join(home, '.cosmew');
      const ciState = join(home, '.Cosmew');
      mkdirSync(state);
      writeFileSync(join(ciState, 'secret.json'), '{"secret":"HIDDEN_STATE"}');
      writeFileSync(join(home, '.env'), 'ROOT_SECRET=HIDDEN_ENV\n');
      writeFileSync(join(home, '.env.example'), 'EXAMPLE_OK=1\n');

      const runtime = new NativeCommandRuntime({
        workspaceRoot: home,
        stateDirectory: state,
        home,
      });
      cleanup.push(() => runtime.shutdown());

      const outcome = await runtime.run({
        command:
          'cat .Cosmew/secret.json 2>&1 || true; echo "---"; cat .env 2>&1 || true; echo "---"; cat .env.example',
        cwd: home,
        timeoutMs: 10_000,
        maxOutputBytes: 16_000,
        sandbox: {mode: 'workspace-write', network: false},
      });
      expect(outcome.output).not.toContain('HIDDEN_STATE');
      expect(outcome.output).not.toContain('HIDDEN_ENV');
      expect(outcome.output).toContain('EXAMPLE_OK=1');
    },
  );

  test('command-auth labels write_stdin on an unsandboxed session as escape/NO SANDBOX/unsandboxed when sandbox is enabled', async () => {
    const root = makeTempDir();
    const approvals: ApprovalRequest[] = [];
    let sandboxEnabled = true;
    const sessionId = '00000000-0000-4000-8000-000000000101';
    const commands: CommandRuntime = {
      id: 'fake-runtime',
      label: 'fake-sandbox',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['workspace-write', 'read-only', 'danger-full-access'],
        network: true,
        tty: true,
        unsandboxed: true,
        shells: ['bash'],
        tools: [],
      }),
      run: async () => ({kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 1}),
      session: id =>
        id === sessionId
          ? {
              cwd: root,
              command: 'bash',
              tty: false,
              sandbox: {mode: 'workspace-write', network: false, unsandboxed: true},
            }
          : undefined,
      writeStdin: async () => ({
        kind: 'exited',
        exitCode: 0,
        signal: null,
        output: 'ok',
        omittedBytes: 0,
        durationMs: 1,
      }),
    };

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      commands,
      sandbox: () => ({
        ...DEFAULT_SANDBOX_CONFIG,
        enabled: sandboxEnabled,
        readOnly: false,
        autoAllowBash: false,
        allowUnsandboxed: true,
        permissionMode: 'default',
      }),
      redact: t => t,
      approve: async req => {
        approvals.push(req);
        return 'once';
      },
    });

    const escaped = await dispatcher.invoke({
      id: 'stdin-escape',
      name: 'write_stdin',
      input: {session_id: sessionId, chars: 'echo hi\n'},
    });
    expect(escaped.status).toBe('ok');
    expect(approvals.at(-1)).toMatchObject({
      commandSandbox: 'escape',
      sandbox: 'NO SANDBOX',
      unsandboxed: true,
    });

    sandboxEnabled = false;
    const disabled = await dispatcher.invoke({
      id: 'stdin-disabled',
      name: 'write_stdin',
      input: {session_id: sessionId, chars: 'echo lo\n'},
    });
    expect(disabled.status).toBe('ok');
    expect(approvals.at(-1)?.commandSandbox).toBe('disabled');
    expect(approvals.at(-1)?.sandbox).toBe('sandbox off');
    expect(approvals.at(-1)?.unsandboxed).toBeUndefined();
  });

  test('network-mcp-auth denies memory/agent tools early and revokes when grants or policies change mid-approval', async () => {
    const root = makeTempDir();
    const memoryWrites: string[] = [];
    const agentMessages: unknown[] = [];
    const grants = new SessionGrants();
    let deniedTool: string | undefined;
    let promptCalls = 0;

    const memories: MemoriesPort = {
      directory: join(root, 'memories'),
      list: () => [],
      read: () => '',
      write: entry => memoryWrites.push(entry.name),
      delete: () => {},
      context: () => '',
    };

    const subagents: SubagentExecutionPort = {
      available: () => true,
      hasChildren: () => true,
      run: async () => ({status: 'ok', content: 'ran'}),
      message: async input => {
        agentMessages.push(input);
        return {status: 'ok', content: 'sent'};
      },
    };

    let approveFn: (req: ApprovalRequest) => Promise<'once' | 'deny'> = async () => {
      promptCalls++;
      return 'once';
    };

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants,
      memories,
      subagents,
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false, permissionMode: 'default'}),
      toolPolicy: tool => (deniedTool === tool ? 'deny' : undefined),
      redact: t => t,
      approve: req => approveFn(req),
    });

    // Early deny checks never invoke approve
    deniedTool = 'memory';
    const memDenied = await dispatcher.invoke({
      id: 'mem-deny',
      name: 'memory',
      input: {action: 'write', name: 'n1', description: 'd', type: 'feedback', content: 'c'},
    });
    expect(memDenied.status).toBe('denied');
    expect(promptCalls).toBe(0);
    expect(memoryWrites).toEqual([]);

    deniedTool = 'agent';
    for (const tool of ['agent', 'agent_message']) {
      const res = await dispatcher.invoke({
        id: `deny-${tool}`,
        name: tool,
        input:
          tool === 'agent'
            ? {agent_type: 'explore', description: 'check', prompt: 'hi'}
            : {id: 'child-1', message: 'go'},
      });
      expect(res.status).toBe('denied');
      expect(promptCalls).toBe(0);
    }
    expect(agentMessages).toEqual([]);

    // Mid-approval grant revocation must block execution even if user clicked 'once'
    deniedTool = undefined;
    approveFn = async () => {
      promptCalls++;
      grants.clear('agent.state.write');
      return 'once';
    };
    const memRevoked = await dispatcher.invoke({
      id: 'mem-revoked',
      name: 'memory',
      input: {action: 'write', name: 'n2', description: 'd', type: 'feedback', content: 'c'},
    });
    expect(memRevoked).toMatchObject({status: 'denied', code: 'APPROVAL_REVOKED'});
    expect(memoryWrites).toEqual([]);

    approveFn = async () => {
      promptCalls++;
      grants.clear('agent.spawn');
      return 'once';
    };
    const msgRevoked = await dispatcher.invoke({
      id: 'msg-revoked',
      name: 'agent_message',
      input: {id: 'child-1', message: 'hello'},
    });
    expect(msgRevoked).toMatchObject({status: 'denied', code: 'APPROVAL_REVOKED'});
    expect(agentMessages).toEqual([]);
  });

  test('fs-auth directory requests suggest Read(//.../**) rules and orchestrator reports specific non-search TIMEOUT message', async () => {
    const base = makeTempDir();
    const project = join(base, 'project');
    const outsideDir = join(base, 'outside-dir');
    mkdirSync(project);
    mkdirSync(outsideDir);
    writeFileSync(join(outsideDir, 'sample.ts'), 'export const x = 1;\n');

    const approvals: ApprovalRequest[] = [];
    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(project),
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false, permissionMode: 'default'}),
      subagents: {
        available: () => true,
        run: async () => {
          throw new CosmewError('TIMEOUT');
        },
      },
      redact: t => t,
      approve: async req => {
        approvals.push(req);
        return 'once';
      },
    });

    const globRes = await dispatcher.invoke({id: 'glob-ext', name: 'glob', input: {path: outsideDir, pattern: '*.ts'}});
    expect(globRes.status).toBe('ok');
    const dirRequest = approvals.find(a => a.tool === 'glob');
    expect(dirRequest?.target).toBe(`${outsideDir}/**`);
    expect(suggestPermissionRule({tool: 'Read', target: dirRequest!.target})).toBe(`Read(/${outsideDir}/**)`);

    const timeoutRes = await dispatcher.invoke({
      id: 'agent-timeout',
      name: 'agent',
      input: {agent_type: 'explore', description: 'timeout check', prompt: 'hi'},
    });
    expect(timeoutRes).toMatchObject({
      status: 'error',
      code: 'TIMEOUT',
      content: 'Tool agent timed out.',
    });
    expect(timeoutRes.content).not.toContain('Narrow the path, glob or pattern.');
  });

  test('native-session streams split UTF-8 cleanly without U+FFFD and closes PTY terminal on finishSession', () => {
    const dir = makeTempDir();
    const observed: string[] = [];
    const session = createSession(
      {
        command: 'echo',
        cwd: dir,
        timeoutMs: 5000,
        maxOutputBytes: 4096,
        onOutput: chunk => observed.push(chunk.text),
      },
      {mode: 'read-only', network: false},
    );

    const terminalState = {closed: false, closeCalls: 0};
    session.ptyChild = {
      terminal: {
        get closed() {
          return terminalState.closed;
        },
        close() {
          terminalState.closeCalls++;
          terminalState.closed = true;
        },
      },
    } as unknown as NativeSession['ptyChild'];

    const bytes = Buffer.from('Xin chào 🚀 thế giới\n', 'utf8');
    // Cut right inside multi-byte sequences ('à' and emoji)
    for (let i = 0; i < bytes.length; i += 2) {
      recordOutput(session, 'stdout', bytes.subarray(i, i + 2));
    }
    finishSession(session);

    expect(observed.join('')).toBe('Xin chào 🚀 thế giới\n');
    expect(observed.join('')).not.toContain('\uFFFD');
    expect(session.taskTail).toBe('Xin chào 🚀 thế giới\n');
    expect(session.taskTail).not.toContain('\uFFFD');
    expect(terminalState.closeCalls).toBe(1);
    expect(terminalState.closed).toBe(true);
  });

  test('SandboxProxy supports public NAT64, rejects private NAT64, keeps Keep-Alive bounded, stops plaintext 502 after tunnel connect, and aborts closed forwards', async () => {
    const events: {host: string; allowed: boolean; reason: string}[] = [];
    let hits = 0;
    const httpOrigin: Server = createServer((_req, res) => {
      hits++;
      res.end('OK');
    });
    await new Promise<void>(resolve => httpOrigin.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise<void>(resolve => httpOrigin.close(() => resolve())));
    const originPort = (httpOrigin.address() as {port: number}).port;

    // 1. Public NAT64 allowed WITHOUT `dial`, private NAT64 rejected
    const nat64Proxy = new SandboxProxy({
      decide: async () => true,
      onEvent: ev => events.push({host: ev.host, allowed: ev.allowed, reason: ev.reason}),
      resolve: async host => (host === 'nat64-public.example' ? ['64:ff9b::0101:0101'] : ['64:ff9b::0a00:0001']),
    });
    cleanup.push(() => nat64Proxy.stop());
    const nat64Port = Number(new URL(await nat64Proxy.start()).port);

    const privCheck = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({host: '127.0.0.1', port: nat64Port, path: 'http://nat64-private.example/'}, res =>
        resolve(res.statusCode ?? 0),
      );
      req.on('error', reject);
      req.end();
    });
    expect(privCheck).toBe(403);
    expect(events).toContainEqual({host: 'nat64-private.example', allowed: false, reason: 'private-address'});

    // Call authorize for public NAT64 through CONNECT while closing immediately or letting connect fail at TCP level (never 403)
    const pubConnect = await new Promise<string>((resolve, reject) => {
      const sock = connect(nat64Port, '127.0.0.1');
      let out = '';
      sock.on('connect', () =>
        sock.write('CONNECT nat64-public.example:443 HTTP/1.1\r\nHost: nat64-public.example:443\r\n\r\n'),
      );
      sock.on('data', chunk => {
        out += chunk;
        sock.destroy();
      });
      sock.on('close', () => resolve(out));
      sock.on('error', reject);
      setTimeout(() => {
        sock.destroy();
        resolve(out);
      }, 250).unref?.();
    });
    expect(pubConnect).not.toContain('403');
    expect(events).toContainEqual({host: 'nat64-public.example', allowed: true, reason: 'allowed'});

    // 2. Keep-Alive listener dedup & aborted forward guard & post-connect tunnel error
    let abortTargetSock: import('node:net').Socket | undefined;
    const proxy = new SandboxProxy({
      decide: async target => {
        if (target.host === 'abort.test') {
          abortTargetSock?.destroy();
          await Bun.sleep(10);
        }
        return true;
      },
      resolve: async () => ['203.0.113.9'],
      dial: () => ({address: '127.0.0.1', port: originPort}),
    });
    cleanup.push(() => proxy.stop());
    const port = Number(new URL(await proxy.start()).port);

    // Send 4 Keep-Alive requests on one TCP connection: socket tracking must not leak listeners
    const kaProxy = new SandboxProxy({
      decide: async () => true,
      resolve: async () => ['203.0.113.11'],
      dial: () => ({address: '127.0.0.1', port: originPort}),
    });
    cleanup.push(() => kaProxy.stop());
    const kaPort = Number(new URL(await kaProxy.start()).port);
    const trackedSockets = (kaProxy as unknown as {sockets: Set<import('node:net').Socket>}).sockets;
    const closeCounts: number[] = [];
    const timeoutCounts: number[] = [];
    const kaResponses = await new Promise<string>((resolve, reject) => {
      const sock = connect(kaPort, '127.0.0.1');
      let buf = '';
      let count = 0;
      const sendNext = () => {
        sock.write(`GET http://ka.test/${count} HTTP/1.1\r\nHost: ka.test\r\nConnection: keep-alive\r\n\r\n`);
      };
      sock.on('connect', sendNext);
      sock.on('data', chunk => {
        buf += chunk;
        const okCount = buf.match(/OK/g)?.length ?? 0;
        if (okCount > count) {
          for (const s of trackedSockets) {
            closeCounts.push(s.listenerCount('close'));
            timeoutCounts.push(s.listenerCount('timeout'));
          }
          count = okCount;
          if (count < 4) sendNext();
          else sock.end();
        }
      });
      sock.on('close', () => resolve(buf));
      sock.on('error', reject);
    });
    expect(kaResponses.match(/OK/g)).toHaveLength(4);
    expect(timeoutCounts.length).toBeGreaterThanOrEqual(4);
    expect(new Set(timeoutCounts).size).toBe(1);
    expect(timeoutCounts[0]).toBeLessThanOrEqual(2);
    expect(new Set(closeCounts).size).toBe(1);
    await kaProxy.stop();
    expect(trackedSockets.size).toBe(0);

    // Aborted forward during async authorize must never hit upstream
    const hitsBeforeAbort = hits;
    await new Promise<void>(resolve => {
      const sock = connect(port, '127.0.0.1');
      abortTargetSock = sock;
      sock.on('connect', () => {
        sock.write('GET http://abort.test/path HTTP/1.1\r\nHost: abort.test\r\n\r\n');
      });
      sock.on('close', () => resolve());
      sock.on('error', () => resolve());
    });
    await Bun.sleep(25);
    expect(hits).toBe(hitsBeforeAbort);

    // Tunnel post-connect upstream error must NOT emit plaintext HTTP/1.1 502 after 200 Connection Established
    const net = await import('node:net');
    const rstServer = net.createServer(conn => {
      conn.write('TUNNEL_DATA');
      setTimeout(() => conn.resetAndDestroy(), 15);
    });
    await new Promise<void>(resolve => rstServer.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise<void>(resolve => rstServer.close(() => resolve())));
    const rstPort = (rstServer.address() as {port: number}).port;

    const tunnelProxy = new SandboxProxy({
      decide: async () => true,
      resolve: async () => ['203.0.113.10'],
      dial: () => ({address: '127.0.0.1', port: rstPort}),
    });
    cleanup.push(() => tunnelProxy.stop());
    const tunnelPort = Number(new URL(await tunnelProxy.start()).port);

    const tunnelOut = await new Promise<string>(resolve => {
      const sock = connect(tunnelPort, '127.0.0.1');
      let data = '';
      sock.on('connect', () => sock.write('CONNECT rst.test:443 HTTP/1.1\r\nHost: rst.test:443\r\n\r\n'));
      sock.on('data', chunk => {
        data += chunk;
      });
      sock.on('close', () => resolve(data));
      sock.on('error', () => resolve(data));
    });
    expect(tunnelOut).toContain('HTTP/1.1 200 Connection Established');
    expect(tunnelOut).toContain('TUNNEL_DATA');
    expect(tunnelOut).not.toContain('502 Bad Gateway');
  });

  test('HookExecutor compacts oversized sandbox payloads, clamps timeout, warns on invalid JSON, and stops cross-handler recursion', async () => {
    const root = makeTempDir();
    const recordedCmds: CommandRequest[] = [];
    const plainCommandRuntime: CommandRuntime = {
      id: 'plain-sandbox',
      label: 'plain-sandbox',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['workspace-write', 'read-only'],
        network: false,
        tty: false,
        shells: ['sh'],
        tools: [],
      }),
      run: async req => {
        recordedCmds.push(req);
        if (req.command.includes('BAD_JSON')) {
          return {kind: 'exited', exitCode: 0, signal: null, output: '{"broken":', omittedBytes: 0, durationMs: 1};
        }
        return {kind: 'exited', exitCode: 0, signal: null, output: 'plain on pretool', omittedBytes: 0, durationMs: 1};
      },
    };

    let settings: PermissionSettingsSnapshot = {
      rules: {allow: [], ask: [], deny: []},
      additionalDirectories: [],
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: false,
        excludedCommands: [],
        allowUnsandboxedCommands: false,
        allowedDomains: [],
      },
      hooks: [
        {scope: 'user', event: 'PostToolUse', matcher: 'Read', command: 'echo BAD_JSON', timeoutMs: 50},
        {scope: 'user', event: 'PreToolUse', matcher: 'Read', command: 'echo PLAIN', timeoutMs: 250},
      ],
      files: [],
      pendingTrust: [],
      diagnostics: [],
    };

    const executor = new HookExecutor({
      workspace: root,
      commands: plainCommandRuntime,
      getSettings: () => settings,
      getSandboxConfig: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: true, readOnly: false}),
      getPermissionMode: () => 'default',
      redact: t => t,
      mcp: {
        callTool: async () => {
          const nested = await executor.run({event: 'PostToolUse', toolName: 'read'});
          expect(nested.events[0]?.summary).toContain('Skipped recursive');
          return {text: '{}'};
        },
      },
      promptEvaluator: {
        evaluate: async () => {
          const nested = await executor.run({event: 'PostToolUse', toolName: 'read'});
          expect(nested.events[0]?.summary).toContain('Skipped recursive');
          return {ok: true};
        },
      },
    });

    const hugeBlob = 'A'.repeat(40_000);
    const postOut = await executor.run({
      event: 'PostToolUse',
      toolName: 'read',
      toolInput: {blob: hugeBlob},
      prompt: hugeBlob,
    });
    expect(recordedCmds[0]!.command.length).toBeLessThanOrEqual(32 * 1024);
    expect(recordedCmds[0]!.timeoutMs).toBeGreaterThanOrEqual(1000);
    expect(postOut.additionalContext).toBeUndefined();
    expect(postOut.events[0]?.summary).toBe('Invalid JSON output ignored');

    const preOut = await executor.run({event: 'PreToolUse', toolName: 'read'});
    expect(preOut.events[0]?.summary).toBe('Invalid JSON output ignored');

    // Cross-handler recursion: mcp_tool -> command/http, and prompt -> mcp_tool/command
    const events: HookRanEvent[] = [];
    settings = {
      ...settings,
      sandbox: {...settings.sandbox, enabled: false},
      hooks: [
        {
          scope: 'user',
          event: 'SessionStart',
          handlerType: 'mcp_tool',
          command: 'mcp:s:t',
          mcpServer: 's',
          mcpTool: 't',
          timeoutMs: 2000,
        },
        {
          scope: 'user',
          event: 'PreToolUse',
          handlerType: 'prompt',
          command: 'check',
          promptTemplate: 'ok?',
          timeoutMs: 2000,
        },
        {
          scope: 'user',
          event: 'PostToolUse',
          handlerType: 'command',
          command: 'echo should-not-run',
          timeoutMs: 2000,
        },
      ],
    };
    const r1 = await executor.run({event: 'SessionStart', source: 'startup'});
    const r2 = await executor.run({event: 'PreToolUse', toolName: 'read'});
    events.push(...r1.events, ...r2.events);
    expect(events.length).toBeGreaterThanOrEqual(2);
  });

  test('code-intel projectRoot/YAML/.git, LspManager maxRestarts + onClose slot release, positions CRLF, lsp_rename PARTIAL_APPLY ledger forget, and NativeCommandRuntime.spawnService additionalDirectories', async () => {
    const base = makeTempDir();
    const project = join(base, 'project');
    const externalPkg = join(base, 'external-pkg');
    mkdirSync(join(project, '.git'), {recursive: true});
    mkdirSync(join(externalPkg, 'src'), {recursive: true});
    writeFileSync(join(project, 'app.yaml'), 'key: val\n');
    writeFileSync(join(externalPkg, 'package.json'), '{"name":"ext"}');
    writeFileSync(join(externalPkg, 'src', 'index.ts'), 'export const v = 1;\r\n');

    // YAML root detection recognizes `.git` directory (`existsSync`)
    const yamlSpec: ServerSpec = {
      id: 'yaml',
      extensions: ['.yaml'],
      roots: ['.git', 'package.json'],
      languageId: () => 'yaml',
      commands: () => [['yaml-ls']],
      install: 'install yaml-ls',
    };
    expect(projectRoot(join(project, 'app.yaml'), project, yamlSpec)).toBe(project);

    // Additional workingRoot stops projectRoot at workingRoot instead of falling back to main workspace
    const tsSpec: ServerSpec = {
      id: 'ts',
      extensions: ['.ts'],
      roots: ['tsconfig.json', 'package.json'],
      languageId: () => 'typescript',
      commands: () => [['ts-ls']],
      install: 'install ts-ls',
    };
    const extFile = new WorkspaceRoot(project).resolve(join(externalPkg, 'src', 'index.ts'), [externalPkg]);
    expect(extFile.root).toBe(externalPkg);
    expect(projectRoot(extFile.absolute, project, tsSpec, extFile.root)).toBe(externalPkg);

    // CRLF offsetAt never lands between \r and \n
    const crlf = 'abc\r\ndef\r\n';
    expect(offsetAt(crlf, {line: 0, character: 99})).toBe(3);

    // NativeCommandRuntime.spawnService allows trusted additionalDirectories & rejects ungranted dirs
    if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
      const ungranted = join(base, 'ungranted');
      mkdirSync(ungranted);
      const runtime = new NativeCommandRuntime({
        workspaceRoot: project,
        additionalDirectories: [externalPkg],
      });
      cleanup.push(() => runtime.shutdown());
      const svc = runtime.spawnService(['/bin/echo', 'ok'], externalPkg);
      await new Promise<void>(resolve => svc.onExit(() => resolve()));
      expect(() => runtime.spawnService(['/bin/echo', 'no'], ungranted)).toThrow();
    }

    // LspManager crash budget clears entry.client at maxRestarts and onClose frees slot for 4th root
    let serverCount = 0;
    const makeFakeLspProcess = (mode: 'crash-init' | 'crash-after-init'): ServiceProcess => {
      serverCount++;
      let onDataCb: ((chunk: Uint8Array) => void) | undefined;
      let onExitCb: ((code: number | null) => void) | undefined;
      let closed = false;
      const sendMsg = (msg: object) => {
        const body = JSON.stringify(msg);
        const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
        onDataCb?.(Buffer.from(frame));
      };
      return {
        pid: 10000 + serverCount,
        write(data) {
          const raw = Buffer.from(data).toString('utf8');
          const match = raw.match(/\{"jsonrpc"[\s\S]*\}/);
          if (!match) return;
          const req = JSON.parse(match[0]) as {id?: number; method: string};
          if (req.method === 'initialize') {
            if (mode === 'crash-init') {
              queueMicrotask(() => {
                if (!closed) {
                  closed = true;
                  onExitCb?.(1);
                }
              });
              return;
            }
            sendMsg({jsonrpc: '2.0', id: req.id, result: {capabilities: {}}});
          } else if (req.method === 'shutdown') {
            sendMsg({jsonrpc: '2.0', id: req.id, result: null});
          } else if (req.method === 'exit') {
            closed = true;
            onExitCb?.(0);
          } else if (req.method === 'textDocument/hover') {
            if (mode === 'crash-after-init') {
              closed = true;
              onExitCb?.(1);
              return;
            }
            sendMsg({jsonrpc: '2.0', id: req.id, result: {contents: 'ok'}});
          }
        },
        onData: cb => {
          onDataCb = cb;
        },
        onExit: cb => {
          onExitCb = cb;
        },
        kill: () => {
          closed = true;
        },
      };
    };

    // Test slot release on onClose with 4 sub-roots
    for (const sub of ['r1', 'r2', 'r3', 'r4']) {
      mkdirSync(join(project, sub));
      writeFileSync(join(project, sub, 'package.json'), '{}');
      writeFileSync(join(project, sub, 'f.ts'), 'const x = 1;\n');
    }
    const procs = new Map<string, {triggerExit: () => void}>();
    const slotMgr = new LspManager({
      workspace: new WorkspaceRoot(project),
      available: () => true,
      servers: [tsSpec],
      launch: (_argv, cwd) => {
        let onDataCb: ((chunk: Uint8Array) => void) | undefined;
        let onExitCb: ((code: number | null) => void) | undefined;
        const send = (msg: object) => {
          const body = JSON.stringify(msg);
          onDataCb?.(Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`));
        };
        procs.set(cwd, {triggerExit: () => onExitCb?.(1)});
        return {
          pid: 20000 + procs.size,
          write(data) {
            const m = Buffer.from(data)
              .toString('utf8')
              .match(/\{"jsonrpc"[\s\S]*\}/);
            if (!m) return;
            const req = JSON.parse(m[0]) as {id?: number; method: string};
            if (req.method === 'initialize') send({jsonrpc: '2.0', id: req.id, result: {capabilities: {}}});
            else if (req.method === 'textDocument/hover') send({jsonrpc: '2.0', id: req.id, result: {contents: 'hi'}});
            else if (req.method === 'shutdown') send({jsonrpc: '2.0', id: req.id, result: null});
          },
          onData: cb => {
            onDataCb = cb;
          },
          onExit: cb => {
            onExitCb = cb;
          },
          kill: () => {},
        };
      },
    });
    cleanup.push(() => slotMgr.shutdown());
    const ws = new WorkspaceRoot(project);
    await slotMgr.request(ws.resolve('r1/f.ts'), 'textDocument/hover', uri => ({
      textDocument: {uri},
      position: {line: 0, character: 0},
    }));
    await slotMgr.request(ws.resolve('r2/f.ts'), 'textDocument/hover', uri => ({
      textDocument: {uri},
      position: {line: 0, character: 0},
    }));
    await slotMgr.request(ws.resolve('r3/f.ts'), 'textDocument/hover', uri => ({
      textDocument: {uri},
      position: {line: 0, character: 0},
    }));
    // Close r1 directly while idle: onClose must release slot immediately
    procs.get(join(project, 'r1'))!.triggerExit();
    await Bun.sleep(10);
    await slotMgr.request(ws.resolve('r4/f.ts'), 'textDocument/hover', uri => ({
      textDocument: {uri},
      position: {line: 0, character: 0},
    }));
    expect(slotMgr.status(ws.resolve('r4/f.ts')).ok).toBe(true);

    // LspManager crash budget clears entry.client at maxRestarts
    let crashStarts = 0;
    const crashMgr = new LspManager({
      workspace: new WorkspaceRoot(project),
      available: () => true,
      servers: [tsSpec],
      launch: () => {
        crashStarts++;
        return makeFakeLspProcess('crash-after-init');
      },
    });
    cleanup.push(() => crashMgr.shutdown());
    const crashFile = new WorkspaceRoot(project).resolve('r1/f.ts');
    for (let i = 0; i < 3; i++) {
      await expect(
        crashMgr.request(crashFile, 'textDocument/hover', uri => ({
          textDocument: {uri},
          position: {line: 0, character: 0},
        })),
      ).rejects.toThrow();
    }
    await expect(
      crashMgr.request(crashFile, 'textDocument/hover', uri => ({
        textDocument: {uri},
        position: {line: 0, character: 0},
      })),
    ).rejects.toThrow();
    await expect(
      crashMgr.request(crashFile, 'textDocument/hover', uri => ({
        textDocument: {uri},
        position: {line: 0, character: 0},
      })),
    ).rejects.toThrow();
    expect(crashStarts).toBe(4);
    expect(crashMgr.status(crashFile)).toMatchObject({ok: false, reason: 'crashed'});

    // lsp_rename PARTIAL_APPLY forgets files from ReadLedger
    writeFileSync(join(project, 'a.ts'), '\uFEFFexport const foo = 1;\r\n');
    writeFileSync(join(project, 'b.ts'), '\uFEFFexport const bar = foo;\r\n');
    const renameMgr = {
      available: () => true,
      status: () => ({ok: true as const, spec: tsSpec, root: project}),
      request: async (file: {absolute: string}) => {
        const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(readFileSync(file.absolute));
        return {
          result: {
            changes: {
              [pathToFileURL(join(project, 'a.ts')).href]: [
                {range: {start: {line: 0, character: 14}, end: {line: 0, character: 17}}, newText: 'baz'},
              ],
              [pathToFileURL(join(project, 'b.ts')).href]: [
                {range: {start: {line: 0, character: 20}, end: {line: 0, character: 23}}, newText: 'baz'},
              ],
            },
          },
          text,
        };
      },
      newErrors: async () => undefined,
    } as unknown as LspManager;

    const forgotten: string[] = [];
    const origForget = ReadLedger.prototype.forget;
    const forgetSpy = spyOn(ReadLedger.prototype, 'forget').mockImplementation(function (
      this: ReadLedger,
      key: string,
    ) {
      forgotten.push(key);
      return origForget.call(this, key);
    });
    try {
      const dispatcher = new ToolDispatcher({
        workspace: ws,
        grants: new SessionGrants(),
        codeIntel: renameMgr,
        checkpoints: {
          capture: () => {
            // Mutate b.ts right after pre-apply revalidation so a.ts applies and b.ts fails -> real PARTIAL_APPLY
            rmSync(join(project, 'b.ts'));
            mkdirSync(join(project, 'b.ts'));
          },
          restore: () => {
            throw new Error('unused');
          },
        },
        sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false, permissionMode: 'acceptEdits'}),
        redact: t => t,
        approve: async () => 'once',
      });
      await dispatcher.invoke({id: 'r-a', name: 'read', input: {path: 'a.ts'}});
      await dispatcher.invoke({id: 'r-b', name: 'read', input: {path: 'b.ts'}});
      const renameOutcome = await dispatcher.invoke({
        id: 'ren',
        name: 'lsp_rename',
        input: {path: 'a.ts', line: 1, character: 15, newName: 'baz'},
      });
      rmSync(join(project, 'b.ts'), {recursive: true, force: true});
      expect(renameOutcome).toMatchObject({status: 'error', code: 'PARTIAL_APPLY'});
      expect(forgotten).toEqual(expect.arrayContaining(['a.ts', 'b.ts']));
      const editAfterPartial = await dispatcher.invoke({
        id: 'edit-after',
        name: 'edit',
        input: {path: 'a.ts', old_string: 'baz', new_string: 'qux'},
      });
      expect(editAfterPartial).toMatchObject({status: 'error', code: 'READ_REQUIRED'});
    } finally {
      forgetSpy.mockRestore();
    }
  });

  test('file-edit preserves BOM and hints on line-number prefix; apply-patch/parser report path & hunk index', () => {
    const edited = replaceText('\uFEFFfirst\r\nold line\r\n', {
      old_string: 'first\nold line',
      new_string: 'first\nnew line',
    });
    expect(edited).toBe('\uFEFFfirst\r\nnew line\r\n');

    expect(() =>
      replaceText('hello\nworld\n', {
        old_string: '1\thello\n2\tworld',
        new_string: 'hi',
      }),
    ).toThrow(/line-number prefix/i);

    const root = makeTempDir();
    writeFileSync(join(root, 'target.txt'), 'alpha\nbeta\n');
    const ops = parsePatch(
      '*** Begin Patch\n*** Update File: target.txt\n@@\n-alpha\n+ALPHA\n@@\n-missing\n+NONE\n*** End Patch',
    );
    expect(() => updateFile('alpha\nbeta\n', ops[0]!.kind === 'update' ? ops[0]!.chunks : [], 'target.txt')).toThrow(
      /target\.txt, hunk #2/,
    );

    const runtime = new ApplyPatchRuntime({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      redact: t => t,
      approve: async () => 'once',
    });
    expect(() =>
      runtime.verify(parsePatch('*** Begin Patch\n*** Update File: missing.txt\n@@\n-a\n+b\n*** End Patch')),
    ).toThrow(/missing\.txt/);
    expect(() => runtime.verify(parsePatch('*** Begin Patch\n*** Add File: target.txt\n+dup\n*** End Patch'))).toThrow(
      /target\.txt/,
    );
  });

  test('Redactor and StreamRedactor ignore English "standard bearer of" while redacting real Bearer credentials across chunks', () => {
    const redactor = new Redactor();
    const prose = 'He is the standard bearer of the team and bearer to our values.';
    expect(redactor.text(prose)).toBe(prose);

    const stream = redactor.stream();
    const out =
      prose
        .split('')
        .map(ch => stream.push(ch))
        .join('') + stream.finish();
    expect(out).toBe(prose);

    const secretText = 'Header Bearer abc"tail and Authorization: Bearer real-tok-999 vs standard bearer of peace';
    const expected = redactor.text(secretText);
    expect(expected).toBe(
      'Header Bearer [REDACTED]"tail and Authorization: Bearer [REDACTED] vs standard bearer of peace',
    );
    const bytes = new TextEncoder().encode(secretText);
    for (let i = 1; i < bytes.length; i++) {
      const dec = new TextDecoder();
      const s = redactor.stream();
      const c1 = s.push(dec.decode(bytes.subarray(0, i), {stream: true}));
      const c2 = s.push(dec.decode(bytes.subarray(i)));
      expect(c1 + c2 + s.finish()).toBe(expected);
    }
  });

  test('workspace ProjectContextLoader and SkillCatalog accept NFD/NFC macOS filenames while rejecting real symlinks', async () => {
    const root = makeTempDir();
    const nfdName = 're\u0301gle.md';
    const nfdSkill = 'caf\u0065\u0301';
    mkdirSync(join(root, '.cosmew', 'rules'), {recursive: true});
    mkdirSync(join(root, '.cosmew', 'skills', nfdSkill), {recursive: true});
    writeFileSync(join(root, '.cosmew', 'rules', nfdName), 'Rule NFD content.\n');
    writeFileSync(
      join(root, '.cosmew', 'skills', nfdSkill, 'SKILL.md'),
      '---\nname: cafe-nfd\ndescription: d\n---\nBody.\n',
    );

    const outside = makeTempDir();
    writeFileSync(join(outside, 'sym.md'), 'BAD\n');
    symlinkSync(join(outside, 'sym.md'), join(root, '.cosmew', 'rules', 'symlinked.md'));
    mkdirSync(join(root, '.cosmew', 'skills', 'sym-skill'), {recursive: true});
    symlinkSync(join(outside, 'sym.md'), join(root, '.cosmew', 'skills', 'sym-skill', 'SKILL.md'));

    const ws = new WorkspaceRoot(root);
    const reader: ProjectInstructionReader = {
      read: async file => {
        const full = join(root, file);
        const content = readFileSync(full, 'utf8');
        return {
          status: 'ok',
          content,
          canonicalPath: realpathSync.native(full),
          fileBytes: Buffer.byteLength(content, 'utf8'),
          truncated: false,
        };
      },
    };
    const loader = new ProjectContextLoader(ws, reader);
    const snap = await loader.load();
    expect(snap.sources.some(s => s.path.normalize('NFC').endsWith('r\u00e9gle.md'))).toBe(true);
    expect(snap.sources.some(s => s.path.includes('symlinked.md'))).toBe(false);

    const catalog = new SkillCatalog({workspace: ws, home: makeTempDir()});
    const report = catalog.report();
    expect(report.skills.some(s => s.name === 'cafe-nfd')).toBe(true);
    expect(lstatSync(join(root, '.cosmew', 'skills', 'sym-skill', 'SKILL.md')).isSymbolicLink()).toBe(true);
    expect(report.errors.some(e => e.code === 'UNSAFE_SKILL_PATH')).toBe(true);
  });
});
