import {afterEach, expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {providerSchema, type CommandRuntime} from '@cosmew/contracts';
import {serveAcp} from '../../apps/cli/src/acp/main';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {parseWebCliArgs, webCli} from '../../apps/cli/src/web-companion/cli';
import {
  startWebCompanionServer,
  type WebCompanionHandle,
  type WebPermissionMode,
} from '../../apps/cli/src/web-companion/server/main';
import {memoryVault} from '../fixtures';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function fixtureRoot(prefix = 'cosmew-web-acp-') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function initGitRepo(cwd: string) {
  const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'};
  execFileSync('git', ['init', '-b', 'main'], {cwd, env, stdio: 'ignore'});
  execFileSync('git', ['config', 'user.email', 'test@cosmew.local'], {cwd, env, stdio: 'ignore'});
  execFileSync('git', ['config', 'user.name', 'Cosmew Test'], {cwd, env, stdio: 'ignore'});
  writeFileSync(join(cwd, 'README.md'), 'initial line\n');
  execFileSync('git', ['add', 'README.md'], {cwd, env, stdio: 'ignore'});
  execFileSync('git', ['commit', '-m', 'init'], {cwd, env, stdio: 'ignore'});
}

async function createFixtureApp(options?: {git?: boolean; defaultMode?: string; deny?: string[]}) {
  const root = fixtureRoot();
  const cwd = join(root, 'workspace');
  const stateDir = join(root, 'state');
  mkdirSync(cwd);
  mkdirSync(stateDir, {mode: 0o700});
  if (options?.git) initGitRepo(cwd);
  if (options?.defaultMode || options?.deny) {
    writeFileSync(
      join(stateDir, 'settings.json'),
      JSON.stringify({
        permissions: {
          ...(options.defaultMode ? {defaultMode: options.defaultMode} : {}),
          ...(options.deny ? {deny: options.deny} : {}),
        },
      }),
    );
  }

  let tool: {name: string; input: object} | undefined;
  let hang = false;
  let streamChunks: string[] = ['Hello ', 'sk-live-', 'secret987654321 and companion-registered-secret!'];
  let streamCalls = 0;
  let executedCommands = 0;

  const stubCommandRuntime: CommandRuntime = {
    id: 'test-stub',
    label: 'Test Stub',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['read-only', 'workspace-write', 'danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    run: async () => {
      executedCommands++;
      return {kind: 'exited', exitCode: 0, signal: null, output: 'ran', omittedBytes: 0, durationMs: 1};
    },
  };

  const models = [{id: 'fixture-model', context_window: 32000}];
  const wire = {id: 'fixture', created: 123, model: 'fixture-model'};

  const app = startup(stateDir, {
    vault: memoryVault(),
    offline: true,
    commands: () => stubCommandRuntime,
    fetch: (async (url, init) => {
      const request = new Request(url, init);
      if (request.method === 'GET') return Response.json({data: models});
      const body = (await request.json()) as {stream?: boolean; messages?: {role: string}[]};
      if (!body.stream) {
        return Response.json({
          ...wire,
          object: 'chat.completion',
          choices: [{index: 0, message: {role: 'assistant', content: 'Verified'}, finish_reason: 'stop'}],
        });
      }
      streamCalls++;
      const call = tool
        ? [
            {
              index: 0,
              id: 'call-' + streamCalls,
              type: 'function',
              function: {name: tool.name, arguments: JSON.stringify(tool.input)},
            },
          ]
        : undefined;
      if (call) tool = undefined;
      const packet = (delta: object, reason: string | null) =>
        'data: ' +
        JSON.stringify({
          ...wire,
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta, finish_reason: reason}],
        }) +
        '\n\n';

      if (hang) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(packet({content: 'Hanging '}, null)));
            init?.signal?.addEventListener(
              'abort',
              () => {
                try {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                } catch {}
              },
              {once: true},
            );
          },
        });
        return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
      }

      if (call) {
        const payload = packet({tool_calls: call}, null) + packet({}, 'tool_calls') + 'data: [DONE]\n\n';
        return new Response(payload, {headers: {'content-type': 'text/event-stream'}});
      }

      const payload =
        streamChunks.map(chunk => packet({content: chunk}, null)).join('') + packet({}, 'stop') + 'data: [DONE]\n\n';
      return new Response(payload, {headers: {'content-type': 'text/event-stream'}});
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
  const setupClient = app.createFutrynClient(cwd);
  await setupClient.discoverModels();
  setupClient.selectModel('fixture-model');
  app.redactor.register('companion-registered-secret');

  cleanup.push(async () => {
    await app.shutdownCommands();
    app.db.close();
  });

  return {
    app,
    root,
    cwd,
    stateDir,
    get streamCalls() {
      return streamCalls;
    },
    get executedCommands() {
      return executedCommands;
    },
    setTool(next?: {name: string; input: object}) {
      tool = next;
    },
    setHang(next: boolean) {
      hang = next;
    },
    setChunks(next: string[]) {
      streamChunks = next;
    },
  };
}

function rawHttpRequest(port: number, rawRequest: string): Promise<{status: number; headers: string; body: string}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection(port, '127.0.0.1', () => {
      socket.write(rawRequest);
    });
    let data = '';
    socket.on('data', chunk => {
      data += chunk.toString('utf8');
    });
    socket.on('error', rejectPromise);
    socket.on('end', () => {
      const split = data.indexOf('\r\n\r\n');
      const headerBlock = split >= 0 ? data.slice(0, split) : data;
      const body = split >= 0 ? data.slice(split + 4) : '';
      const statusLine = headerBlock.split('\r\n', 1)[0] ?? '';
      const status = Number(statusLine.split(' ')[1] ?? 0);
      resolvePromise({status, headers: headerBlock, body});
    });
  });
}

type SseEvent = {event: string; data: unknown};

async function openSse(handle: WebCompanionHandle) {
  const controller = new AbortController();
  const res = await fetch(`${handle.origin}/api/events`, {
    headers: {
      Authorization: `Bearer ${handle.token}`,
      Accept: 'text/event-stream',
    },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const events: SseEvent[] = [];
  let closed = false;
  const reader = res.body!.getReader();
  const decoder = new TextDecoder('utf-8');
  const pump = (async () => {
    let buffer = '';
    let eventName = 'message';
    let dataLines: string[] = [];
    const flush = () => {
      if (!dataLines.length) {
        eventName = 'message';
        return;
      }
      const raw = dataLines.join('\n');
      const current = eventName;
      eventName = 'message';
      dataLines = [];
      try {
        events.push({event: current, data: JSON.parse(raw)});
      } catch {
        events.push({event: current, data: raw});
      }
    };
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, {stream: true});
        for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
          let line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line === '') flush();
          else if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
      }
    } catch {
      // Closed on abort or server shutdown.
    } finally {
      closed = true;
    }
  })();

  let cursor = 0;
  const waitFor = async (predicate: (evt: SseEvent) => boolean, timeoutMs = 4000): Promise<SseEvent> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const idx = events.findIndex((evt, i) => i >= cursor && predicate(evt));
      if (idx >= 0) {
        cursor = idx + 1;
        return events[idx]!;
      }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for SSE event. Received: ' + JSON.stringify(events));
      }
      await Bun.sleep(10);
    }
  };

  const close = async () => {
    controller.abort();
    await pump;
  };
  cleanup.push(close);

  return {
    res,
    events,
    waitFor,
    close,
    get closed() {
      return closed;
    },
    pump,
  };
}

function assertSecurityHeaders(headers: Headers) {
  const csp = headers.get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("form-action 'none'");
  expect(headers.get('x-content-type-options')).toBe('nosniff');
  expect(headers.get('x-frame-options')).toBe('DENY');
  expect(headers.get('referrer-policy')).toBe('no-referrer');
  expect(headers.get('cache-control')).toBe('no-store');
  expect(headers.get('access-control-allow-origin')).toBeNull();
}

function startServer(
  app: Awaited<ReturnType<typeof createFixtureApp>>['app'],
  workspace: string,
  extra?: {permissionMode?: WebPermissionMode; port?: number; heartbeatMs?: number},
) {
  app.createFutrynClient(workspace).trustWorkspace();
  const handle = startWebCompanionServer(app, {workspace, ...extra});
  cleanup.push(() => handle.close());
  return handle;
}

test('webCli rejects non-loopback host flags, bypassPermissions, invalid ports, and invalid --cd with exit 64', async () => {
  const dir = fixtureRoot('cosmew-web-cli-');
  expect(parseWebCliArgs(['--help'])).toEqual({ok: true, help: true});
  expect(await webCli(['--help'])).toBe(0);
  expect(await webCli(['--host', '0.0.0.0'])).toBe(64);
  expect(await webCli(['--hostname=0.0.0.0'])).toBe(64);
  expect(await webCli(['--bind', '0.0.0.0'])).toBe(64);
  expect(await webCli(['--permission-mode', 'bypassPermissions'])).toBe(64);
  expect(await webCli(['--dangerously-skip-permissions'])).toBe(64);
  expect(await webCli(['--port', '70000'])).toBe(64);
  expect(await webCli(['--port', '-5'])).toBe(64);
  expect(await webCli(['--port', 'abc'])).toBe(64);
  expect(await webCli(['--cd', join(dir, 'does-not-exist')])).toBe(64);

  const valid = parseWebCliArgs(['--port', '4321', '--cd', dir, '--permission-mode', 'plan']);
  expect(valid).toEqual({ok: true, help: false, port: 4321, workspace: dir, permissionMode: 'plan'});
});

test('Web Companion enforces Bearer auth, DNS rebinding Host check, Origin/CSRF check, 413 limit, security headers, and zero-CDN HTML', async () => {
  const fixture = await createFixtureApp();
  const handle = startServer(fixture.app, fixture.cwd);

  // 1. GET / returns zero-CDN HTML without embedding the bearer token and with strict security headers.
  const rootRes = await fetch(`${handle.origin}/`);
  expect(rootRes.status).toBe(200);
  assertSecurityHeaders(rootRes.headers);
  const html = await rootRes.text();
  expect(html).not.toContain(handle.token);
  expect(html).not.toMatch(/https?:\/\//i);
  expect(html).not.toMatch(/<script\s+src=/i);
  expect(html).not.toMatch(/<link[^>]+rel=["']stylesheet["']/i);
  expect(html).not.toMatch(/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/);
  expect(html).toContain('window.location.hash');
  expect(html).toContain('replaceState');
  expect(html).toContain("Authorization', 'Bearer '");

  // 2. Missing, wrong, or query-string bearer tokens return 401 Unauthorized.
  for (const path of ['/api/status', '/api/sessions', '/api/diff', `/api/events?token=${handle.token}`]) {
    const missing = await fetch(`${handle.origin}${path}`);
    expect(missing.status).toBe(401);
    expect(missing.headers.get('www-authenticate')).toContain('Bearer');
    assertSecurityHeaders(missing.headers);

    const wrong = await fetch(`${handle.origin}${path}`, {
      headers: {Authorization: 'Bearer ' + '0'.repeat(64)},
    });
    expect(wrong.status).toBe(401);
    assertSecurityHeaders(wrong.headers);
  }

  // 3. DNS Rebinding: forged Host header is rejected with 403 on both GET / and /api/*.
  const forgedRoot = await rawHttpRequest(
    handle.port,
    `GET / HTTP/1.1\r\nHost: evil.example.com:${handle.port}\r\nConnection: close\r\n\r\n`,
  );
  expect(forgedRoot.status).toBe(403);
  expect(forgedRoot.headers.toLowerCase()).toContain('x-frame-options: deny');
  expect(forgedRoot.headers.toLowerCase()).toContain('cache-control: no-store');

  const forgedApi = await rawHttpRequest(
    handle.port,
    `GET /api/status HTTP/1.1\r\nHost: attacker.local:${handle.port}\r\nAuthorization: Bearer ${handle.token}\r\nConnection: close\r\n\r\n`,
  );
  expect(forgedApi.status).toBe(403);

  // 4. CSRF: cross-origin Origin or Sec-Fetch-Site: cross-site returns 403; non-JSON POST returns 415.
  const badOrigin = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${handle.token}`,
      Origin: 'https://evil.example.com',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({text: 'hi'}),
  });
  expect(badOrigin.status).toBe(403);
  assertSecurityHeaders(badOrigin.headers);

  const nullOrigin = await fetch(`${handle.origin}/api/status`, {
    headers: {
      Authorization: `Bearer ${handle.token}`,
      Origin: 'null',
    },
  });
  expect(nullOrigin.status).toBe(403);

  const crossSite = await fetch(`${handle.origin}/api/status`, {
    headers: {
      Authorization: `Bearer ${handle.token}`,
      'Sec-Fetch-Site': 'cross-site',
    },
  });
  expect(crossSite.status).toBe(403);

  const wrongContentType = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${handle.token}`,
      'Content-Type': 'text/plain',
    },
    body: 'hello',
  });
  expect(wrongContentType.status).toBe(415);

  // 5. Payload larger than 256 KiB returns 413 Payload Too Large.
  const oversized = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${handle.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({text: 'a'.repeat(270 * 1024)}),
  });
  expect(oversized.status).toBe(413);
  assertSecurityHeaders(oversized.headers);

  // 6. Empty prompt returns 400.
  const emptyPrompt = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${handle.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({text: '   '}),
  });
  expect(emptyPrompt.status).toBe(400);
});

test('Web Companion streams redacted SSE prompt output, exposes status/sessions/diff, handles cancel, and downgrades bypass settings', async () => {
  const fixture = await createFixtureApp({git: true, defaultMode: 'bypassPermissions'});
  writeFileSync(join(fixture.cwd, 'README.md'), 'initial line\nadded secret sk-diff-secret123456\n');
  const handle = startServer(fixture.app, fixture.cwd);
  const auth = {Authorization: `Bearer ${handle.token}`};

  // Status never starts in bypassPermissions even if settings requested it.
  const statusRes = await fetch(`${handle.origin}/api/status`, {headers: auth});
  expect(statusRes.status).toBe(200);
  assertSecurityHeaders(statusRes.headers);
  const status = (await statusRes.json()) as Record<string, unknown>;
  expect(status.workspace).toBe(fixture.cwd);
  expect(status.permissionMode).toBe('default');
  expect(status.model).toBe('fixture-model');
  expect(status.provider).toBe('fixture');
  expect(status.sandboxEnabled).toBe(false);
  expect(status.busy).toBe(false);
  expect(Array.isArray(status.pendingPermissions)).toBe(true);

  // Diff endpoint redacts secrets.
  const diffRes = await fetch(`${handle.origin}/api/diff`, {headers: auth});
  expect(diffRes.status).toBe(200);
  const diffRaw = await diffRes.text();
  expect(diffRaw).not.toContain('sk-diff-secret123456');
  expect(diffRaw).toContain('[REDACTED]');
  const diffJson = JSON.parse(diffRaw) as {state: string; files: {path: string}[]};
  expect(diffJson.state).toBe('ready');
  expect(diffJson.files.some(f => f.path === 'README.md')).toBe(true);

  // Connect SSE with Authorization header and verify realtime streaming + split-chunk secret redaction.
  const sse = await openSse(handle);
  const initialStatus = await sse.waitFor(evt => evt.event === 'status');
  expect((initialStatus.data as {busy: boolean}).busy).toBe(false);

  const promptRes = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Say hello with secrets'}),
  });
  expect(promptRes.status).toBe(202);
  const promptAccepted = (await promptRes.json()) as {accepted: boolean; sessionId: string};
  expect(promptAccepted.accepted).toBe(true);

  const turnEnd = await sse.waitFor(evt => evt.event === 'turnEnd');
  expect((turnEnd.data as {stopReason: string}).stopReason).toBe('end_turn');
  const streamedText = sse.events
    .filter(evt => evt.event === 'textDelta')
    .map(evt => (evt.data as {text: string}).text)
    .join('');
  expect(streamedText).toContain('Hello ');
  expect(streamedText).toContain('[REDACTED]');
  expect(streamedText).not.toContain('sk-live-secret987654321');
  expect(streamedText).not.toContain('companion-registered-secret');
  expect(streamedText).not.toContain(handle.token);

  // Sessions list & redacted messages endpoint.
  const sessionsRes = await fetch(`${handle.origin}/api/sessions`, {headers: auth});
  expect(sessionsRes.status).toBe(200);
  const sessionsData = (await sessionsRes.json()) as {activeSessionId: string; sessions: {id: string}[]};
  expect(sessionsData.activeSessionId).toBe(promptAccepted.sessionId);
  expect(sessionsData.sessions.some(s => s.id === promptAccepted.sessionId)).toBe(true);

  const msgsRes = await fetch(`${handle.origin}/api/sessions/${promptAccepted.sessionId}/messages`, {headers: auth});
  expect(msgsRes.status).toBe(200);
  const msgsRaw = await msgsRes.text();
  expect(msgsRaw).not.toContain('sk-live-secret987654321');
  expect(msgsRaw).not.toContain('companion-registered-secret');
  expect(msgsRaw).toContain('[REDACTED]');

  // New session + open session switch.
  const newSessionRes = await fetch(`${handle.origin}/api/sessions`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'new'}),
  });
  expect(newSessionRes.status).toBe(201);
  const created = (await newSessionRes.json()) as {sessionId: string};
  expect(created.sessionId).not.toBe(promptAccepted.sessionId);

  const reopenRes = await fetch(`${handle.origin}/api/sessions`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'open', sessionId: promptAccepted.sessionId}),
  });
  expect(reopenRes.status).toBe(200);

  // Busy conflict (409) & cancel turn.
  fixture.setHang(true);
  const hangStart = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Hang forever'}),
  });
  expect(hangStart.status).toBe(202);
  await sse.waitFor(evt => evt.event === 'textDelta' && (evt.data as {text: string}).text.includes('Hanging'));

  const conflictRes = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Second concurrent prompt'}),
  });
  expect(conflictRes.status).toBe(409);

  const cancelRes = await fetch(`${handle.origin}/api/cancel`, {method: 'POST', headers: auth});
  expect(cancelRes.status).toBe(200);
  expect(await cancelRes.json()).toEqual({cancelled: true});
  const cancelledEnd = await sse.waitFor(evt => evt.event === 'turnEnd');
  expect((cancelledEnd.data as {stopReason: string}).stopReason).toBe('cancelled');
});

test('Web Companion permission round-trip enforces deny/once through ToolDispatcher and shuts down cleanly without hanging port', async () => {
  const fixture = await createFixtureApp();
  const handle = startServer(fixture.app, fixture.cwd);
  const auth = {Authorization: `Bearer ${handle.token}`};
  const targetFile = join(fixture.cwd, 'companion-written.txt');
  const sse = await openSse(handle);
  await sse.waitFor(evt => evt.event === 'status');

  // Turn 1: deny permission -> file must NOT be written; "always" must be refused with 400.
  fixture.setTool({name: 'write', input: {path: 'companion-written.txt', content: 'approved content\n'}});
  const firstPrompt = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Write companion-written.txt'}),
  });
  expect(firstPrompt.status).toBe(202);

  const firstAsk = await sse.waitFor(evt => evt.event === 'permissionRequest');
  const firstReq = firstAsk.data as {approvalId: string; target: string; decisions: string[]};
  expect(firstReq.target).toContain('companion-written.txt');
  expect(firstReq.decisions).not.toContain('always');

  const alwaysAttempt = await fetch(`${handle.origin}/api/permissions/${firstReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'always'}),
  });
  expect(alwaysAttempt.status).toBe(400);

  const denyRes = await fetch(`${handle.origin}/api/permissions/${firstReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'deny'}),
  });
  expect(denyRes.status).toBe(200);
  await sse.waitFor(evt => evt.event === 'permissionResolved');
  await sse.waitFor(evt => evt.event === 'turnEnd');
  expect(fixture.executedCommands).toBe(0);
  expect(existsSync(targetFile)).toBe(false);

  // Already-resolved permission cannot be resolved again (404).
  const staleRes = await fetch(`${handle.origin}/api/permissions/${firstReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'once'}),
  });
  expect(staleRes.status).toBe(404);

  // Turn 2: approve once -> file is written through ToolDispatcher.
  fixture.setTool({name: 'write', input: {path: 'companion-written.txt', content: 'approved content\n'}});
  const secondPrompt = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Write companion-written.txt now'}),
  });
  expect(secondPrompt.status).toBe(202);

  const secondAsk = await sse.waitFor(evt => evt.event === 'permissionRequest');
  const secondReq = secondAsk.data as {approvalId: string};
  const allowRes = await fetch(`${handle.origin}/api/permissions/${secondReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'once'}),
  });
  expect(allowRes.status).toBe(200);
  await sse.waitFor(evt => evt.event === 'permissionResolved');
  const toolEnd = await sse.waitFor(evt => evt.event === 'toolEnd');
  expect((toolEnd.data as {status: string}).status).toBe('ok');
  await sse.waitFor(evt => evt.event === 'turnEnd');
  expect(readFileSync(targetFile, 'utf8')).toBe('approved content\n');

  // Turn 3: NO SANDBOX (dangerouslyDisableSandbox) exposes commandSandbox="escape" and never allows "always".
  fixture.setTool({
    name: 'exec_command',
    input: {
      cmd: 'echo no-sandbox-check',
      dangerouslyDisableSandbox: true,
      justification: 'verify escape refusal',
    },
  });
  const escapePrompt = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Run unsandboxed command'}),
  });
  expect(escapePrompt.status).toBe(202);

  const escapeAsk = await sse.waitFor(evt => evt.event === 'permissionRequest');
  const escapeReq = escapeAsk.data as {
    approvalId: string;
    commandSandbox?: string;
    decisions: string[];
  };
  expect(escapeReq.commandSandbox).toBe('escape');
  expect(escapeReq.decisions).not.toContain('always');

  const escapeAlways = await fetch(`${handle.origin}/api/permissions/${escapeReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'always'}),
  });
  expect(escapeAlways.status).toBe(400);

  const denyEscape = await fetch(`${handle.origin}/api/permissions/${escapeReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'deny'}),
  });
  expect(denyEscape.status).toBe(200);
  await sse.waitFor(evt => evt.event === 'permissionResolved');
  await sse.waitFor(evt => evt.event === 'turnEnd');
  expect(fixture.executedCommands).toBe(0);

  // Verify a once-only ApprovalRequest refuses "session" escalation with 403 Forbidden.
  const restrictedClient = fixture.app.createFutrynClient(fixture.cwd);
  const restrictedHandle = startWebCompanionServer(fixture.app, {workspace: fixture.cwd, client: restrictedClient});
  cleanup.push(() => restrictedHandle.close());
  const onceOnlyReq = restrictedClient.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'Run restricted command',
    target: 'restricted-op',
    riskLevel: 'high',
    reason: 'Once-only test approval',
    commandSandbox: 'escape',
    decisions: ['once'],
  });
  const escalateSession = await fetch(`${restrictedHandle.origin}/api/permissions/${onceOnlyReq.approvalId}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${restrictedHandle.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({decision: 'session'}),
  });
  expect(escalateSession.status).toBe(403);
  const denyOnceOnly = await fetch(`${restrictedHandle.origin}/api/permissions/${onceOnlyReq.approvalId}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${restrictedHandle.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({decision: 'deny'}),
  });
  expect(denyOnceOnly.status).toBe(200);
  await restrictedHandle.close();

  // Graceful shutdown closes active SSE connections and releases the TCP port immediately.
  const boundPort = handle.port;
  await handle.close();
  await handle.closed;
  await sse.pump;
  expect(sse.closed).toBe(true);

  const rebound = startServer(fixture.app, fixture.cwd, {port: boundPort});
  expect(rebound.port).toBe(boundPort);
});

type RpcMessage = {
  jsonrpc: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: {code: number; message: string};
};

test('ACP polish exposes /status, /model, /diff read-only commands and completes initialize -> new -> prompt -> cancel lifecycle', async () => {
  const fixture = await createFixtureApp({git: true});
  writeFileSync(join(fixture.cwd, 'README.md'), 'initial line\nmodified with sk-acp-diff-secret999\n');

  const input = new PassThrough();
  const output = new PassThrough();
  output.setEncoding('utf8');
  const messages: RpcMessage[] = [];
  const rawChunks: string[] = [];
  let pending = '';
  output.on('data', chunk => {
    rawChunks.push(chunk);
    pending += chunk;
    for (let nl = pending.indexOf('\n'); nl !== -1; nl = pending.indexOf('\n')) {
      messages.push(JSON.parse(pending.slice(0, nl)));
      pending = pending.slice(nl + 1);
    }
  });

  const work = serveAcp(fixture.app, input, output);
  cleanup.push(async () => {
    input.end();
    await work;
  });

  let nextId = 0;
  let cursor = 0;
  const send = (payload: object) => input.write(JSON.stringify({jsonrpc: '2.0', ...payload}) + '\n');
  const call = (method: string, params: object = {}) => {
    const id = ++nextId;
    send({id, method, params});
    return id;
  };
  const take = async (predicate: (msg: RpcMessage) => boolean) => {
    const deadline = Date.now() + 3000;
    for (;;) {
      const idx = messages.findIndex((msg, i) => i >= cursor && predicate(msg));
      if (idx >= 0) {
        cursor = idx + 1;
        return messages[idx]!;
      }
      if (Date.now() >= deadline) throw new Error('Missing ACP message: ' + JSON.stringify(messages));
      await Bun.sleep(5);
    }
  };
  const response = (id: number) => take(m => m.id === id);
  const updateOf = (msg: RpcMessage, kind: string) =>
    msg.method === 'session/update' && (msg.params?.update as {sessionUpdate?: string})?.sessionUpdate === kind;

  const init = await response(call('initialize', {protocolVersion: 1, clientCapabilities: {session: {notices: {}}}}));
  expect(init.result?.protocolVersion).toBe(1);

  // Open a session and approve workspace consent so /diff is allowed.
  const openRes = await response(call('session/new', {cwd: fixture.cwd, mcpServers: []}));
  const sessionId = openRes.result!.sessionId as string;
  const consentReq = await take(m => m.method === 'session/request_permission');
  send({id: consentReq.id, result: {outcome: {outcome: 'selected', optionId: 'allow_session'}}});

  // Verify available_commands_update advertises /help, /status, /model, /diff, /usage, /context, /compact.
  const commandsUpdate = messages.find(m => updateOf(m, 'available_commands_update'));
  expect(commandsUpdate).toBeDefined();
  const advertised = (commandsUpdate!.params?.update as {availableCommands: {name: string; input?: unknown}[]})
    .availableCommands;
  expect(advertised.map(c => c.name)).toEqual(['help', 'status', 'model', 'diff', 'usage', 'context', 'compact']);
  expect(advertised.find(c => c.name === 'model')?.input).toBeUndefined();
  expect(advertised.find(c => c.name === 'compact')?.input).toBeDefined();

  const runCommand = async (text: string) => {
    const startIndex = messages.length;
    const reqId = call('session/prompt', {sessionId, prompt: [{type: 'text', text}]});
    const res = await response(reqId);
    expect(res.result).toEqual({stopReason: 'end_turn'});
    return messages
      .slice(startIndex)
      .filter(m => updateOf(m, 'agent_message_chunk'))
      .map(m => (m.params?.update as {content?: {text?: string}}).content?.text ?? '')
      .join('');
  };

  // Read-only slash commands must not call the LLM provider.
  const callsBefore = fixture.streamCalls;

  const helpOut = await runCommand('/help');
  expect(helpOut).toContain('/status');
  expect(helpOut).toContain('/model');
  expect(helpOut).toContain('/diff');

  const statusOut = await runCommand('/status');
  expect(statusOut).toContain(sessionId);
  expect(statusOut).toContain(fixture.cwd);
  expect(statusOut).toContain('fixture-model');
  expect(statusOut).toContain('Permission mode: default');
  expect(statusOut).toContain('Sandbox: disabled');

  const modelOut = await runCommand('/model');
  expect(modelOut).toContain('Model: fixture-model');
  expect(modelOut).toContain('Provider: Fixture (fixture)');

  const modelArgOut = await runCommand('/model some-other-model');
  expect(modelArgOut).toContain('Model: fixture-model');
  expect(modelArgOut).toContain('read-only');

  const diffOut = await runCommand('/diff');
  expect(diffOut).toContain('README.md');
  expect(diffOut).toContain('[REDACTED]');
  expect(diffOut).not.toContain('sk-acp-diff-secret999');
  expect(rawChunks.join('')).not.toContain('sk-acp-diff-secret999');

  expect(fixture.streamCalls).toBe(callsBefore);

  // Verify normal prompt followed by session/cancel on a hanging stream.
  fixture.setChunks(['ACP reply ok']);
  const replyRes = await response(call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Ping'}]}));
  expect(replyRes.result).toEqual({stopReason: 'end_turn'});

  fixture.setHang(true);
  const hangingId = call('session/prompt', {sessionId, prompt: [{type: 'text', text: 'Hang now'}]});
  await take(m => updateOf(m, 'agent_message_chunk'));
  send({method: 'session/cancel', params: {sessionId}});
  const cancelledRes = await response(hangingId);
  expect(cancelledRes.result).toEqual({stopReason: 'cancelled'});

  // In a chat-only session (folder consent denied), /diff reports unavailable without leaking workspace contents.
  const chatOnlyOpen = await response(call('session/new', {cwd: fixture.cwd, mcpServers: []}));
  const chatOnlyId = chatOnlyOpen.result!.sessionId as string;
  const chatOnlyConsent = await take(m => m.method === 'session/request_permission');
  send({id: chatOnlyConsent.id, result: {outcome: {outcome: 'selected', optionId: 'reject_once'}}});
  const chatOnlyStart = messages.length;
  const chatOnlyDiffRes = await response(
    call('session/prompt', {sessionId: chatOnlyId, prompt: [{type: 'text', text: '/diff'}]}),
  );
  expect(chatOnlyDiffRes.result).toEqual({stopReason: 'end_turn'});
  const chatOnlyDiffOut = messages
    .slice(chatOnlyStart)
    .filter(m => updateOf(m, 'agent_message_chunk'))
    .map(m => (m.params?.update as {content?: {text?: string}}).content?.text ?? '')
    .join('');
  expect(chatOnlyDiffOut).toContain('chat-only');
  expect(chatOnlyDiffOut).not.toContain('README.md');
});
