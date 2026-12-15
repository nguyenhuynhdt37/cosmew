import {afterEach, expect, spyOn, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {providerSchema, type CommandRuntime, type ModelEvent} from '@cosmew/contracts';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {
  WEB_SESSION_COOKIE_NAME,
  startWebCompanionServer,
  type WebCompanionHandle,
  type WebPermissionMode,
} from '../../apps/cli/src/web-companion/server/main';
import {renderWebCompanionHtml} from '../../apps/cli/src/web-companion/ui/main';
import {memoryVault} from '../fixtures';

// Valid 1x1 transparent PNG (67 bytes) for real media-boundary attachment testing.
const VALID_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function fixtureRoot(prefix = 'cosmew-phase4-web-') {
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

async function createFixtureApp(options?: {git?: boolean; trusted?: boolean}) {
  const root = fixtureRoot();
  const cwd = join(root, 'workspace');
  const stateDir = join(root, 'state');
  mkdirSync(cwd);
  mkdirSync(stateDir, {mode: 0o700});
  if (options?.git) initGitRepo(cwd);

  let tool: {name: string; input: object} | undefined;
  let hang = false;
  let streamChunks: string[] = ['Hello ', 'from ', 'Cosmew!'];
  let streamCalls = 0;
  const offeredTools: number[] = [];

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
    run: async () => ({kind: 'exited', exitCode: 0, signal: null, output: 'ok', omittedBytes: 0, durationMs: 1}),
  };

  const models = [
    {id: 'fixture-model', context_window: 32000},
    {id: 'fixture-model-2', context_window: 64000},
  ];
  const wire = {id: 'fixture', created: 123, model: 'fixture-model'};

  const app = startup(stateDir, {
    vault: memoryVault(),
    offline: true,
    commands: () => stubCommandRuntime,
    fetch: (async (url, init) => {
      const request = new Request(url, init);
      if (request.method === 'GET') return Response.json({data: models});
      const body = (await request.json()) as {stream?: boolean; tools?: unknown[]};
      if (!body.stream) {
        return Response.json({
          ...wire,
          object: 'chat.completion',
          choices: [{index: 0, message: {role: 'assistant', content: 'Compacted summary'}, finish_reason: 'stop'}],
        });
      }
      streamCalls++;
      offeredTools.push(body.tools?.length ?? 0);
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
            controller.enqueue(encoder.encode(packet({content: 'Waiting...'}, null)));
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
      reasoning: {
        supported: true,
        efforts: ['low', 'medium', 'high'],
      },
    }),
  );
  await app.accounts.add('fixture', 'fixture', {kind: 'none'});
  const setupClient = app.createFutrynClient(cwd);
  await setupClient.discoverModels();
  setupClient.selectModel('fixture-model');
  if (options?.trusted !== false) setupClient.trustWorkspace();

  cleanup.push(async () => {
    await app.shutdownCommands();
    app.db.close();
  });

  return {
    app,
    offeredTools,
    root,
    cwd,
    get streamCalls() {
      return streamCalls;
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

type SseEvent = {id?: string; event: string; data: unknown};

async function openSse(handle: WebCompanionHandle, opts?: {headers?: Record<string, string>; useBearer?: boolean}) {
  const controller = new AbortController();
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    ...(opts?.useBearer === false ? {} : {Authorization: `Bearer ${handle.token}`}),
    ...(opts?.headers ?? {}),
  };
  const res = await fetch(`${handle.origin}/api/events`, {
    headers,
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const events: SseEvent[] = [];
  let closed = false;
  const reader = res.body!.getReader();
  const decoder = new TextDecoder('utf-8');
  const pump = (async () => {
    let buffer = '';
    let eventId: string | undefined;
    let eventName = 'message';
    let dataLines: string[] = [];
    const flush = () => {
      if (!dataLines.length) {
        eventName = 'message';
        eventId = undefined;
        return;
      }
      const raw = dataLines.join('\n');
      const current = eventName;
      const id = eventId;
      eventName = 'message';
      eventId = undefined;
      dataLines = [];
      try {
        events.push({id, event: current, data: JSON.parse(raw)});
      } catch {
        events.push({id, event: current, data: raw});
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
          else if (line.startsWith('id:')) eventId = line.slice(3).trim();
          else if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
      }
    } catch {
      // Closed on abort or shutdown.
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

function startServer(
  app: Awaited<ReturnType<typeof createFixtureApp>>['app'],
  workspace: string,
  extra?: {
    permissionMode?: WebPermissionMode;
    port?: number;
    heartbeatMs?: number;
    client?: ReturnType<typeof app.createFutrynClient>;
  },
) {
  const handle = startWebCompanionServer(app, {workspace, ...extra});
  cleanup.push(() => handle.close());
  return handle;
}

test('untrusted web workspace starts chat-only and prompts gain tools only after authenticated consent', async () => {
  const fixture = await createFixtureApp({trusted: false});
  const client = fixture.app.createFutrynClient(fixture.cwd);
  let route!: (req: Request) => Response | Promise<Response>;
  const bind = spyOn(Bun, 'serve').mockImplementation(options => {
    route = options.fetch! as typeof route;
    return {port: 43123, stop: async () => {}} as ReturnType<typeof Bun.serve>;
  });
  const handle = (() => {
    try {
      return startServer(fixture.app, fixture.cwd, {client});
    } finally {
      bind.mockRestore();
    }
  })();
  const headers = {Authorization: `Bearer ${handle.token}`, 'Content-Type': 'application/json'};
  const post = (path: string, body: object, requestHeaders: Record<string, string> = headers) =>
    route(
      new Request(handle.origin + path, {
        method: 'POST',
        headers: {Host: `127.0.0.1:${handle.port}`, ...requestHeaders},
        body: JSON.stringify(body),
      }),
    );
  const waitForIdle = async () => {
    for (let i = 0; i < 100 && client.isSending(); i++) await Bun.sleep(5);
    expect(client.isSending()).toBe(false);
  };
  const page = await route(new Request(handle.origin, {headers: {Host: `127.0.0.1:${handle.port}`}}));
  const html = await page.text();
  expect(html).toContain('Trust this folder');
  const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)?.[1];
  expect(script).toBeDefined();
  expect(() => new Function(script!)).not.toThrow();
  expect(client.toolsEnabled()).toBe(false);
  expect((await post('/api/prompt', {text: 'Chat only'})).status).toBe(202);
  await waitForIdle();
  expect(fixture.offeredTools[0]).toBe(0);

  const exchange = await post('/api/auth/session', {});
  const Cookie = exchange.headers.get('set-cookie')!.split(';')[0]!;
  const cookieHeaders = {Cookie, 'Content-Type': 'application/json'};
  expect((await post('/api/trust', {decision: 'allow_always'}, {'Content-Type': 'application/json'})).status).toBe(401);
  expect(
    (await post('/api/trust', {decision: 'allow_always'}, {...cookieHeaders, 'Sec-Fetch-Site': 'same-site'})).status,
  ).toBe(403);
  expect(client.toolsEnabled()).toBe(false);

  expect((await post('/api/trust', {decision: 'allow_session'}, cookieHeaders)).status).toBe(200);
  expect(client.toolsEnabled()).toBe(true);
  expect(client.workspaceTrusted()).toBe(false);
  expect((await post('/api/prompt', {text: 'Use workspace tools'})).status).toBe(202);
  await waitForIdle();
  expect(fixture.offeredTools[1]).toBeGreaterThan(0);
  expect((await post('/api/trust', {decision: 'allow_always'}, cookieHeaders)).status).toBe(200);
  expect(fixture.app.createFutrynClient(fixture.cwd).workspaceTrusted()).toBe(true);
  await handle.close();
  expect(client.toolsEnabled()).toBe(false);
});

test('busy web bind throws without mutating the client or leaving listeners attached', async () => {
  const fixture = await createFixtureApp();
  const client = fixture.app.createFutrynClient(fixture.cwd);
  client.setPermissionMode('acceptEdits');
  const occupied = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: () => new Response()});
  cleanup.push(() => occupied.stop(true));
  const subscribe = spyOn(client, 'onInteractionEvent');
  try {
    expect(() =>
      startWebCompanionServer(fixture.app, {
        workspace: fixture.cwd,
        port: occupied.port!,
        client,
        permissionMode: 'plan',
      }),
    ).toThrow();
    expect(client.permissionMode()).toBe('acceptEdits');
    expect(client.toolsEnabled()).toBe(false);
    expect(client.userInputReady()).toBe(false);
    expect(subscribe).not.toHaveBeenCalled();
  } finally {
    subscribe.mockRestore();
  }
});

test('failed web listener startup leaves client state and subscriptions intact', async () => {
  const fixture = await createFixtureApp();
  const client = fixture.app.createFutrynClient(fixture.cwd);
  client.setPermissionMode('acceptEdits');
  const error = Object.assign(new Error('Address already in use'), {code: 'EADDRINUSE'});
  const bind = spyOn(Bun, 'serve').mockImplementation(() => {
    throw error;
  });
  const subscribe = spyOn(client, 'onInteractionEvent');
  try {
    expect(() =>
      startWebCompanionServer(fixture.app, {
        workspace: fixture.cwd,
        port: 43123,
        client,
        permissionMode: 'plan',
      }),
    ).toThrow(error);
    expect(client.permissionMode()).toBe('acceptEdits');
    expect(client.toolsEnabled()).toBe(false);
    expect(client.userInputReady()).toBe(false);
    expect(subscribe).not.toHaveBeenCalled();
  } finally {
    subscribe.mockRestore();
    bind.mockRestore();
  }
});

test('Dynamic CSP nonces eliminate unsafe-inline, HTML enforces zero-innerHTML/zero-CDN/IME guard, and embedded JS parses cleanly', async () => {
  const fixture = await createFixtureApp();
  const handleA = startServer(fixture.app, fixture.cwd);
  const handleB = startServer(fixture.app, fixture.cwd);

  const resA = await fetch(`${handleA.origin}/`);
  const resB = await fetch(`${handleB.origin}/`);
  expect(resA.status).toBe(200);
  expect(resB.status).toBe(200);

  const cspA = resA.headers.get('content-security-policy') ?? '';
  const cspB = resB.headers.get('content-security-policy') ?? '';
  expect(cspA).not.toContain('unsafe-inline');
  expect(cspB).not.toContain('unsafe-inline');

  const scriptNonceA = /script-src 'nonce-([A-Za-z0-9+/=-]+)'/.exec(cspA)?.[1];
  const styleNonceA = /style-src 'nonce-([A-Za-z0-9+/=-]+)'/.exec(cspA)?.[1];
  const scriptNonceB = /script-src 'nonce-([A-Za-z0-9+/=-]+)'/.exec(cspB)?.[1];
  const styleNonceB = /style-src 'nonce-([A-Za-z0-9+/=-]+)'/.exec(cspB)?.[1];

  expect(scriptNonceA).toBeTruthy();
  expect(styleNonceA).toBeTruthy();
  expect(scriptNonceA!.length).toBeGreaterThanOrEqual(20);
  expect(styleNonceA!.length).toBeGreaterThanOrEqual(20);
  expect(scriptNonceA).not.toBe(scriptNonceB);
  expect(styleNonceA).not.toBe(styleNonceB);

  const html = await resA.text();
  expect(html).toContain(`<style nonce="${styleNonceA}">`);
  expect(html).toContain(`<script nonce="${scriptNonceA}">`);
  expect(html).not.toContain(handleA.token);
  expect(html).not.toMatch(/https?:\/\//i);
  expect(html).not.toMatch(/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/);
  expect(html).not.toMatch(/\sstyle="/i);

  // Embedded UI script must parse with zero SyntaxError.
  const scriptMatch = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html);
  expect(scriptMatch).toBeTruthy();
  expect(() => new Function(scriptMatch![1]!)).not.toThrow();

  // Verify IME guard, binary diff, exponential backoff, multi-round timeline, DOM markdown & mobile nav.
  expect(html).toContain('e.isComposing || e.keyCode === 229');
  expect(html).toContain('Binary file changed');
  expect(html).toContain('Math.pow(2, state.reconnectAttempt)');
  expect(html).toContain('md-code-block');
  expect(html).toContain('mobile-nav');
  const mobileMediaMatch = /@media\s*\(max-width:\s*820px\)\s*\{[\s\S]*?<\/style>/.exec(html);
  expect(mobileMediaMatch).toBeTruthy();
  expect(mobileMediaMatch![0]).toContain('mobile-active');
  expect(mobileMediaMatch![0]).not.toContain('max-height: 220px');

  // Direct render helper rejects unsafe nonce characters.
  const injected = renderWebCompanionHtml({scriptNonce: '" onload="alert(1)'});
  expect(injected).not.toContain('onload=');
});

test('POST /api/auth/session exchanges Bearer for HttpOnly SameSite=Strict cookie (F5 flow) and logout revokes it', async () => {
  const fixture = await createFixtureApp();
  const handle = startServer(fixture.app, fixture.cwd);

  // Without Bearer token, exchange fails with 401.
  const unauthExchange = await fetch(`${handle.origin}/api/auth/session`, {method: 'POST'});
  expect(unauthExchange.status).toBe(401);

  // Exchange Bearer for session cookie.
  const exchange = await fetch(`${handle.origin}/api/auth/session`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${handle.token}`, 'Content-Type': 'application/json'},
    body: '{}',
  });
  expect(exchange.status).toBe(200);
  const setCookie = exchange.headers.get('set-cookie') ?? '';
  expect(setCookie).toContain(`${WEB_SESSION_COOKIE_NAME}=`);
  expect(setCookie).toContain('HttpOnly');
  expect(setCookie).toContain('SameSite=Strict');
  expect(setCookie).toContain('Path=/');

  const cookiePair = setCookie.split(';', 1)[0]!;

  // F5 flow: cookie alone (without Authorization header) authenticates API and SSE.
  const statusByCookie = await fetch(`${handle.origin}/api/status`, {
    headers: {Cookie: cookiePair},
  });
  expect(statusByCookie.status).toBe(200);

  const sseByCookie = await openSse(handle, {useBearer: false, headers: {Cookie: cookiePair}});
  const initStatus = await sseByCookie.waitFor(evt => evt.event === 'status');
  expect((initStatus.data as {workspace: string}).workspace).toBe(fixture.cwd);
  await sseByCookie.close();

  // Defense-in-depth CSRF guards on cookie auth: reject cross-port same-site and foreign Origin.
  const sameSiteReject = await fetch(`${handle.origin}/api/status`, {
    headers: {Cookie: cookiePair, 'Sec-Fetch-Site': 'same-site'},
  });
  expect(sameSiteReject.status).toBe(403);

  const badOriginCookie = await fetch(`${handle.origin}/api/sessions`, {
    method: 'POST',
    headers: {Cookie: cookiePair, Origin: 'http://localhost:9999', 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'new'}),
  });
  expect(badOriginCookie.status).toBe(403);

  // Same-origin cookie mutation succeeds.
  const okCookiePost = await fetch(`${handle.origin}/api/sessions`, {
    method: 'POST',
    headers: {
      Cookie: cookiePair,
      Origin: handle.origin,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({action: 'new'}),
  });
  expect(okCookiePost.status).toBe(201);

  // Logout clears and revokes the cookie immediately.
  const logout = await fetch(`${handle.origin}/api/auth/logout`, {
    method: 'POST',
    headers: {Cookie: cookiePair, 'Content-Type': 'application/json'},
    body: '{}',
  });
  expect(logout.status).toBe(200);
  expect(logout.headers.get('set-cookie') ?? '').toContain('Max-Age=0');

  const afterLogout = await fetch(`${handle.origin}/api/status`, {
    headers: {Cookie: cookiePair},
  });
  expect(afterLogout.status).toBe(401);
});

test('TOCTOU concurrent prompt & session requests are serialized without orphan turns and blocked while closing', async () => {
  const fixture = await createFixtureApp();
  fixture.setHang(true);
  const handle = startServer(fixture.app, fixture.cwd);
  const auth = {Authorization: `Bearer ${handle.token}`, 'Content-Type': 'application/json'};

  // Create delayed streaming bodies so both requests pass the initial check before completing readBoundedJsonBody.
  const delayedBody = (payload: object, delayMs: number) =>
    new ReadableStream<Uint8Array>({
      async start(controller) {
        const bytes = new TextEncoder().encode(JSON.stringify(payload));
        controller.enqueue(bytes.slice(0, 5));
        await Bun.sleep(delayMs);
        controller.enqueue(bytes.slice(5));
        controller.close();
      },
    });

  const [r1, r2, r3] = await Promise.all([
    fetch(`${handle.origin}/api/prompt`, {method: 'POST', headers: auth, body: delayedBody({text: 'Prompt 1'}, 30)}),
    fetch(`${handle.origin}/api/prompt`, {method: 'POST', headers: auth, body: delayedBody({text: 'Prompt 2'}, 35)}),
    fetch(`${handle.origin}/api/sessions`, {
      method: 'POST',
      headers: auth,
      body: delayedBody({action: 'new'}, 45),
    }),
  ]);

  const statuses = [r1.status, r2.status];
  expect(statuses.sort()).toEqual([202, 409]);
  expect(r3.status).toBe(409);

  // Cancel hanging turn cleanly.
  const cancelRes = await fetch(`${handle.origin}/api/cancel`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${handle.token}`},
  });
  expect(cancelRes.status).toBe(200);

  // Starting a turn while server is closing must never launch a new model call.
  const callsBeforeClose = fixture.streamCalls;
  const closeBody = delayedBody({text: 'Should not run while closing'}, 80);
  const inFlightPrompt = fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: auth,
    body: closeBody,
  }).catch(() => null);
  await Bun.sleep(15);
  await handle.close();
  const resAfterClose = await inFlightPrompt;
  if (resAfterClose) {
    expect([503, 409]).toContain(resAfterClose.status);
  }
  expect(fixture.streamCalls).toBe(callsBeforeClose);
});

test('SSE Last-Event-ID replays missed events from ring buffer, aborted connections do not leak slots, and backpressure drops slow clients', async () => {
  const fixture = await createFixtureApp();
  fixture.setChunks(['Chunk1 ', 'Chunk2 ', 'Chunk3']);
  const handle = startServer(fixture.app, fixture.cwd);
  const auth = {Authorization: `Bearer ${handle.token}`};

  // 1. Capture an initial event id, disconnect, run a full turn with 0 connected SSE clients, then replay via Last-Event-ID.
  const firstSse = await openSse(handle);
  const initEvt = await firstSse.waitFor(evt => evt.event === 'status');
  expect(initEvt.id).toBeTruthy();
  const lastSeenId = Number(initEvt.id);
  expect(Number.isInteger(lastSeenId)).toBe(true);
  await firstSse.close();

  const promptRes = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Replay me', clientMessageId: 'cid-replay-1'}),
  });
  expect(promptRes.status).toBe(202);

  // Wait for turn to finish while no SSE client is connected.
  for (let i = 0; i < 80; i++) {
    const st = (await (await fetch(`${handle.origin}/api/status`, {headers: auth})).json()) as {busy: boolean};
    if (!st.busy) break;
    await Bun.sleep(25);
  }

  const replaySse = await openSse(handle, {headers: {'Last-Event-ID': String(lastSeenId)}});
  const replayedTurnEnd = await replaySse.waitFor(evt => evt.event === 'turnEnd');
  expect((replayedTurnEnd.data as {stopReason: string}).stopReason).toBe('end_turn');
  const replayedUser = replaySse.events.find(e => e.event === 'userMessage');
  expect(replayedUser).toBeDefined();
  expect((replayedUser!.data as {text: string; clientMessageId: string}).clientMessageId).toBe('cid-replay-1');
  const replayedText = replaySse.events
    .filter(e => e.event === 'textDelta')
    .map(e => (e.data as {text: string}).text)
    .join('');
  expect(replayedText).toContain('Chunk1 Chunk2 Chunk3');
  for (const evt of replaySse.events) {
    expect(evt.id).toBeTruthy();
    expect(Number(evt.id)).toBeGreaterThan(lastSeenId);
  }
  await replaySse.close();

  // 2. Repeatedly aborting SSE connections must never exhaust the 16-connection cap.
  for (let i = 0; i < 20; i++) {
    const ac = new AbortController();
    const res = await fetch(`${handle.origin}/api/events`, {
      headers: {...auth, Accept: 'text/event-stream'},
      signal: ac.signal,
    });
    expect(res.status).toBe(200);
    ac.abort();
    await res.body?.cancel().catch(() => {});
  }
  const verifySlot = await openSse(handle);
  await verifySlot.waitFor(evt => evt.event === 'status');
  await verifySlot.close();

  // 3. Backpressure: a paused slow client receiving >80 queued frames should not stall healthy clients.
  const slowSocket = createConnection(handle.port, '127.0.0.1', () => {
    slowSocket.write(
      `GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:${handle.port}\r\nAuthorization: Bearer ${handle.token}\r\nAccept: text/event-stream\r\n\r\n`,
    );
  });
  cleanup.push(() => {
    slowSocket.destroy();
  });
  await new Promise<void>(resolveReady => slowSocket.once('data', () => resolveReady()));
  slowSocket.pause();

  const healthySse = await openSse(handle);
  await healthySse.waitFor(evt => evt.event === 'status');

  // Burst many large chunks to exercise SSE streaming under a paused peer.
  fixture.setChunks(Array.from({length: 90}, (_, idx) => `chunk-${idx}-` + 'x'.repeat(256) + ' '));
  const burstRes = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Burst stream'}),
  });
  expect(burstRes.status).toBe(202);
  const burstEnd = await healthySse.waitFor(evt => evt.event === 'turnEnd', 6000);
  expect((burstEnd.data as {stopReason: string}).stopReason).toBe('end_turn');
  await healthySse.close();
});

test('responseDiscarded broadcasts cleanly, permission expiry emits permissionExpired, serializePermission preserves empty decisions, cancel validates Content-Length/chunked, and session messages include tools + 512 KiB bound', async () => {
  const fixture = await createFixtureApp();
  const client = fixture.app.createFutrynClient(fixture.cwd);
  const handle = startServer(fixture.app, fixture.cwd, {client});
  const auth = {Authorization: `Bearer ${handle.token}`};
  const sse = await openSse(handle);
  await sse.waitFor(evt => evt.event === 'status');

  // 1. responseDiscarded event broadcast (using a synthetic retry sequence on client.sendMessage).
  const originalSend = client.sendMessage.bind(client);
  let interceptDiscard = true;
  (client as {sendMessage: typeof client.sendMessage}).sendMessage = async function* (
    content: string,
    opts?: Parameters<typeof client.sendMessage>[1],
  ): AsyncIterable<ModelEvent> {
    if (!interceptDiscard) {
      yield* originalSend(content, opts);
      return;
    }
    interceptDiscard = false;
    yield {type: 'textDelta', text: 'First bad attempt'};
    yield {type: 'responseDiscarded', reason: 'retry', attempt: 1, maxRetries: 2};
    yield {type: 'textDelta', text: 'Clean retry answer'};
    yield {
      type: 'completed',
      finishReason: 'stop',
      usage: {inputTokens: 10, outputTokens: 5, costUSD: 0},
    };
  };

  const discardPrompt = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Trigger discard'}),
  });
  expect(discardPrompt.status).toBe(202);
  const discardedEvt = await sse.waitFor(evt => evt.event === 'responseDiscarded');
  expect((discardedEvt.data as {reason: string; attempt: number}).reason).toBe('retry');
  expect((discardedEvt.data as {attempt: number}).attempt).toBe(1);
  await sse.waitFor(evt => evt.event === 'turnEnd');

  // Restore real sendMessage.
  (client as {sendMessage: typeof client.sendMessage}).sendMessage = originalSend;

  // 2. Permission expiration emits permissionExpired and returns 404 on late resolution.
  const expiringReq = client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'Write expiring file',
    target: 'expiring.txt',
    reason: 'Short TTL test',
    ttlMs: 120,
    decisions: ['once'],
  });
  const expiredEvt = await sse.waitFor(
    evt =>
      evt.event === 'permissionExpired' && (evt.data as {approvalId: string}).approvalId === expiringReq.approvalId,
    2500,
  );
  expect((expiredEvt.data as {approvalId: string}).approvalId).toBe(expiringReq.approvalId);

  const lateResolve = await fetch(`${handle.origin}/api/permissions/${expiringReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'once'}),
  });
  expect(lateResolve.status).toBe(404);

  // 3. serializePermission must NOT fabricate ['once'] when only 'always' was offered.
  const alwaysOnlyReq = client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'Read restricted',
    target: 'secret.env',
    reason: 'Always-only test',
    alwaysRule: 'Read(secret.env)',
    decisions: ['always'],
  });
  const askAlwaysOnly = await sse.waitFor(
    evt =>
      evt.event === 'permissionRequest' && (evt.data as {approvalId: string}).approvalId === alwaysOnlyReq.approvalId,
  );
  expect((askAlwaysOnly.data as {decisions: string[]}).decisions).toEqual([]);
  const denyAlwaysOnly = await fetch(`${handle.origin}/api/permissions/${alwaysOnlyReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'deny'}),
  });
  expect(denyAlwaysOnly.status).toBe(200);
  await sse.waitFor(evt => evt.event === 'permissionResolved');

  // 4. handlePostCancel validates negative/NaN Content-Length (400) and chunked bodies (415 / 200).
  const negLen = await rawHttpRequest(
    handle.port,
    `POST /api/cancel HTTP/1.1\r\nHost: 127.0.0.1:${handle.port}\r\nAuthorization: Bearer ${handle.token}\r\nContent-Length: -5\r\nConnection: close\r\n\r\n`,
  );
  expect(negLen.status).toBe(400);

  const nanLen = await rawHttpRequest(
    handle.port,
    `POST /api/cancel HTTP/1.1\r\nHost: 127.0.0.1:${handle.port}\r\nAuthorization: Bearer ${handle.token}\r\nContent-Length: nope\r\nConnection: close\r\n\r\n`,
  );
  expect(nanLen.status).toBe(400);

  const chunkedBadType = await rawHttpRequest(
    handle.port,
    `POST /api/cancel HTTP/1.1\r\nHost: 127.0.0.1:${handle.port}\r\nAuthorization: Bearer ${handle.token}\r\nTransfer-Encoding: chunked\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n2\r\nhi\r\n0\r\n\r\n`,
  );
  expect(chunkedBadType.status).toBe(415);

  const chunkedOk = await rawHttpRequest(
    handle.port,
    `POST /api/cancel HTTP/1.1\r\nHost: 127.0.0.1:${handle.port}\r\nAuthorization: Bearer ${handle.token}\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n2\r\n{}\r\n0\r\n\r\n`,
  );
  expect(chunkedOk.status).toBe(200);

  // 5. Session messages include toolCalls & toolResults after a real tool turn.
  fixture.setTool({name: 'write', input: {path: 'history-check.txt', content: 'saved tool output\n'}});
  const toolPrompt = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: 'Write history-check.txt'}),
  });
  expect(toolPrompt.status).toBe(202);
  const accepted = (await toolPrompt.json()) as {sessionId: string};

  const askWrite = await sse.waitFor(evt => evt.event === 'permissionRequest');
  const writeReq = askWrite.data as {approvalId: string};
  const allowWrite = await fetch(`${handle.origin}/api/permissions/${writeReq.approvalId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({decision: 'once'}),
  });
  expect(allowWrite.status).toBe(200);
  await sse.waitFor(evt => evt.event === 'turnEnd');

  const historyRes = await fetch(`${handle.origin}/api/sessions/${accepted.sessionId}/messages`, {headers: auth});
  expect(historyRes.status).toBe(200);
  const historyJson = (await historyRes.json()) as {
    messages: {role: string; toolCalls?: {name: string}[]; toolResults?: {name: string; content: string}[]}[];
  };
  const assistantWithTool = historyJson.messages.find(m => m.role === 'assistant' && m.toolCalls?.length);
  expect(assistantWithTool).toBeDefined();
  expect(assistantWithTool!.toolCalls![0]!.name).toBe('write');
  expect(assistantWithTool!.toolResults?.length).toBeGreaterThan(0);

  // 6. Session messages enforce 512 KiB cap with truncated: true.
  const hugeSessionId = accepted.sessionId;
  const originalGetSession = client.getSession.bind(client);
  (client as {getSession: typeof client.getSession}).getSession = (id: string) => {
    const rec = originalGetSession(id);
    if (!rec || id !== hugeSessionId) return rec;
    return {
      ...rec,
      messages: Array.from({length: 30}, (_, idx) => ({
        role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `msg-${idx}-` + 'A'.repeat(32 * 1024),
        state: 'committed' as const,
        revision: idx + 1,
      })),
    };
  };
  const boundedRes = await fetch(`${handle.origin}/api/sessions/${hugeSessionId}/messages`, {headers: auth});
  expect(boundedRes.status).toBe(200);
  const boundedRaw = await boundedRes.text();
  expect(Buffer.byteLength(boundedRaw, 'utf8')).toBeLessThanOrEqual(520 * 1024);
  const boundedJson = JSON.parse(boundedRaw) as {truncated?: boolean; messages: unknown[]};
  expect(boundedJson.truncated).toBe(true);
  expect(boundedJson.messages.length).toBeGreaterThan(0);
  expect(boundedJson.messages.length).toBeLessThan(30);
});

test('Question dialog (request_user_input), Plan Approval (exit_plan_mode), and Background Tasks endpoints round-trip cleanly', async () => {
  const fixture = await createFixtureApp();
  const client = fixture.app.createFutrynClient(fixture.cwd);
  const handle = startServer(fixture.app, fixture.cwd, {client});
  const auth = {Authorization: `Bearer ${handle.token}`};
  const sse = await openSse(handle);
  await sse.waitFor(evt => evt.event === 'status');

  expect(client.userInputReady()).toBe(true);

  // Ensure an active session exists.
  const newSes = await fetch(`${handle.origin}/api/sessions`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'new'}),
  });
  expect(newSes.status).toBe(201);

  // 1. Question Dialog: answer round-trip.
  const askPromise = client.askUser([
    {
      id: 'runtime',
      header: 'Runtime',
      question: 'Which runtime should we target?',
      options: [
        {label: 'Bun', description: 'Fast TypeScript runtime'},
        {label: 'Node', description: 'LTS Node.js'},
      ],
    },
  ]);
  const qEvt = await sse.waitFor(evt => evt.event === 'questionRequest');
  const qReq = qEvt.data as {questionId: string; questions: {id: string}[]};
  expect(qReq.questionId).toBeTruthy();

  const answerRes = await fetch(`${handle.origin}/api/questions/${qReq.questionId}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'answer', answers: {runtime: {answers: ['Bun']}}}),
  });
  expect(answerRes.status).toBe(200);
  expect(await askPromise).toEqual({kind: 'answered', answers: {runtime: {answers: ['Bun']}}});
  await sse.waitFor(evt => evt.event === 'questionResolved');

  // 2. Question Dialog: dismiss round-trip.
  const dismissPromise = client.askUser([
    {
      id: 'confirm',
      header: 'Confirm',
      question: 'Proceed?',
      options: [{label: 'Yes', description: 'Continue'}],
    },
  ]);
  const qEvt2 = await sse.waitFor(evt => evt.event === 'questionRequest');
  const qId2 = (qEvt2.data as {questionId: string}).questionId;
  const dismissRes = await fetch(`${handle.origin}/api/questions/${qId2}`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'dismiss'}),
  });
  expect(dismissRes.status).toBe(200);
  expect(await dismissPromise).toEqual({kind: 'dismissed'});

  // 3. Plan Approval: feedback -> approve (acceptEdits) -> cancel.
  const toPlan = await fetch(`${handle.origin}/api/mode`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({mode: 'plan'}),
  });
  expect(toPlan.status).toBe(200);

  const proposal1 = client.proposePlan('# Implementation Plan\n\n- Step 1\n- Step 2', undefined, 'Phase 4A');
  const planEvt1 = await sse.waitFor(evt => evt.event === 'planApproval');
  const p1 = planEvt1.data as {id: string; plan: string};
  expect(p1.plan).toContain('Implementation Plan');

  const getPlan = await fetch(`${handle.origin}/api/plan`, {headers: auth});
  expect(getPlan.status).toBe(200);
  const planBody = (await getPlan.json()) as {pendingApproval: {id: string} | null};
  expect(planBody.pendingApproval?.id).toBe(p1.id);

  const fbRes = await fetch(`${handle.origin}/api/plan/approval`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'feedback', feedback: 'Add tests first', proposalId: p1.id}),
  });
  expect(fbRes.status).toBe(200);
  expect(await proposal1).toEqual({kind: 'feedback', feedback: 'Add tests first'});

  const proposal2 = client.proposePlan('# Revised Plan\n\n1. Write tests\n2. Implement', undefined, 'Phase 4A v2');
  const planEvt2 = await sse.waitFor(evt => evt.event === 'planApproval');
  const p2 = planEvt2.data as {id: string};

  const approveRes = await fetch(`${handle.origin}/api/plan/approval`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'approve', mode: 'acceptEdits', proposalId: p2.id}),
  });
  expect(approveRes.status).toBe(200);
  const approveData = (await approveRes.json()) as {status: {permissionMode: string}};
  expect(approveData.status.permissionMode).toBe('acceptEdits');
  expect(await proposal2).toEqual({kind: 'approved', mode: 'acceptEdits'});

  // Cancel plan approval rejects the pending promise cleanly.
  await fetch(`${handle.origin}/api/mode`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({mode: 'plan'}),
  });
  const proposal3Outcome = client.proposePlan('# Draft to cancel').then(
    value => ({ok: true as const, value}),
    error => ({ok: false as const, error}),
  );
  await sse.waitFor(evt => evt.event === 'planApproval');
  const cancelPlanRes = await fetch(`${handle.origin}/api/plan/approval`, {
    method: 'POST',
    headers: {...auth, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'cancel'}),
  });
  expect(cancelPlanRes.status).toBe(200);
  const cancelledPlanResult = await proposal3Outcome;
  expect(cancelledPlanResult.ok).toBe(false);
  expect(client.pendingPlanApproval()).toBeNull();

  // 4. Background tasks endpoint returns structured tasks & subagents snapshot.
  const tasksRes = await fetch(`${handle.origin}/api/tasks`, {headers: auth});
  expect(tasksRes.status).toBe(200);
  const tasksJson = (await tasksRes.json()) as {backgroundTasks: unknown[]; subagents: unknown[]};
  expect(Array.isArray(tasksJson.backgroundTasks)).toBe(true);
  expect(Array.isArray(tasksJson.subagents)).toBe(true);
});

test('Control plane APIs support mode switch (refusing bypassPermissions), model/effort config, compact, session rename/delete, image attachments, and diff base selection', async () => {
  const fixture = await createFixtureApp({git: true});
  writeFileSync(join(fixture.cwd, 'README.md'), 'initial line\nupdated line\n');
  const handle = startServer(fixture.app, fixture.cwd);
  const auth = {Authorization: `Bearer ${handle.token}`};
  const jsonHeaders = {...auth, 'Content-Type': 'application/json'};

  // 1. Mode switching refuses bypassPermissions with 403 and accepts default/acceptEdits/plan.
  const bypassAttempt = await fetch(`${handle.origin}/api/mode`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({mode: 'bypassPermissions'}),
  });
  expect(bypassAttempt.status).toBe(403);

  for (const mode of ['acceptEdits', 'plan', 'default'] as const) {
    const res = await fetch(`${handle.origin}/api/mode`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({mode}),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {permissionMode: string};
    expect(body.permissionMode).toBe(mode);
  }

  // 2. Models listing & switching model + reasoningEffort.
  const modelsRes = await fetch(`${handle.origin}/api/models`, {headers: auth});
  expect(modelsRes.status).toBe(200);
  const modelsJson = (await modelsRes.json()) as {
    activeModelId: string;
    models: {id: string; reasoningEfforts: string[]}[];
  };
  expect(modelsJson.activeModelId).toBe('fixture-model');
  expect(modelsJson.models.map(m => m.id)).toContain('fixture-model-2');

  const switchModel = await fetch(`${handle.origin}/api/model`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({modelId: 'fixture-model-2', reasoningEffort: 'high'}),
  });
  expect(switchModel.status).toBe(200);
  const switched = (await switchModel.json()) as {status: {model: string; reasoningEffort: string}};
  expect(switched.status.model).toBe('fixture-model-2');
  expect(switched.status.reasoningEffort).toBe('high');

  // 3. Create 2 sessions, rename active & inactive, run compact, and delete idle session.
  const s1Res = await fetch(`${handle.origin}/api/sessions`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({action: 'new'}),
  });
  expect(s1Res.status).toBe(201);
  const {sessionId: s1Id} = (await s1Res.json()) as {sessionId: string};

  const s2Res = await fetch(`${handle.origin}/api/sessions`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({action: 'new'}),
  });
  expect(s2Res.status).toBe(201);
  const {sessionId: s2Id} = (await s2Res.json()) as {sessionId: string};

  // Rename active session (s2) and inactive session (s1).
  const renameS2 = await fetch(`${handle.origin}/api/sessions/${s2Id}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({title: 'Renamed Active Session'}),
  });
  expect(renameS2.status).toBe(200);
  expect(((await renameS2.json()) as {title: string}).title).toBe('Renamed Active Session');

  const renameS1 = await fetch(`${handle.origin}/api/sessions/${s1Id}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({title: 'Renamed Inactive Session'}),
  });
  expect(renameS1.status).toBe(200);

  const listAfterRename = (await (await fetch(`${handle.origin}/api/sessions`, {headers: auth})).json()) as {
    sessions: {id: string; title: string}[];
  };
  expect(listAfterRename.sessions.find(s => s.id === s2Id)?.title).toBe('Renamed Active Session');
  expect(listAfterRename.sessions.find(s => s.id === s1Id)?.title).toBe('Renamed Inactive Session');

  // Compact active session when idle.
  const compactRes = await fetch(`${handle.origin}/api/compact`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({focus: 'keep api summary'}),
  });
  expect(compactRes.status).toBe(200);
  const compactJson = (await compactRes.json()) as {outcome: {compacted: boolean}};
  expect(typeof compactJson.outcome.compacted).toBe('boolean');

  // Delete inactive session s1.
  const deleteS1 = await fetch(`${handle.origin}/api/sessions/${s1Id}`, {
    method: 'DELETE',
    headers: auth,
  });
  expect(deleteS1.status).toBe(200);

  const fetchDeleted = await fetch(`${handle.origin}/api/sessions/${s1Id}/messages`, {headers: auth});
  expect(fetchDeleted.status).toBe(404);

  // 4. Image attachments: reject path, reject invalid bytes, accept valid PNG, and delete attachment.
  const pathAttempt = await fetch(`${handle.origin}/api/attachments`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({mediaType: 'image/png', path: '/etc/passwd'}),
  });
  expect(pathAttempt.status).toBe(400);

  const badImage = await fetch(`${handle.origin}/api/attachments`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({mediaType: 'image/png', data: Buffer.from('not-a-png').toString('base64')}),
  });
  expect(badImage.status).toBe(400);

  const goodImage = await fetch(`${handle.origin}/api/attachments`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({mediaType: 'image/png', data: VALID_PNG_BASE64}),
  });
  expect(goodImage.status).toBe(201);
  const attached = (await goodImage.json()) as {
    attachment: {id: string; mediaType: string};
    attachments: {id: string}[];
  };
  expect(attached.attachment.mediaType).toBe('image/png');
  expect(attached.attachments.length).toBe(1);

  const removeImg = await fetch(`${handle.origin}/api/attachments/${attached.attachment.id}`, {
    method: 'DELETE',
    headers: auth,
  });
  expect(removeImg.status).toBe(200);
  expect(((await removeImg.json()) as {attachments: unknown[]}).attachments).toEqual([]);

  // Delete active session while a turn is running must fail with 409 (and model/compact/rename too).
  fixture.setHang(true);
  const hangPrompt = await fetch(`${handle.origin}/api/prompt`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({text: 'Hold session busy'}),
  });
  expect(hangPrompt.status).toBe(202);
  const delBusy = await fetch(`${handle.origin}/api/sessions/${s2Id}`, {method: 'DELETE', headers: auth});
  expect(delBusy.status).toBe(409);
  const renameBusy = await fetch(`${handle.origin}/api/sessions/${s2Id}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({title: 'Should fail while busy'}),
  });
  expect(renameBusy.status).toBe(409);
  const modelBusy = await fetch(`${handle.origin}/api/model`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({modelId: 'fixture-model'}),
  });
  expect(modelBusy.status).toBe(409);
  const compactBusy = await fetch(`${handle.origin}/api/compact`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  });
  expect(compactBusy.status).toBe(409);
  await fetch(`${handle.origin}/api/cancel`, {method: 'POST', headers: auth});
  fixture.setHang(false);
  for (let i = 0; i < 60; i++) {
    const st = (await (await fetch(`${handle.origin}/api/status`, {headers: auth})).json()) as {busy: boolean};
    if (!st.busy) break;
    await Bun.sleep(20);
  }

  // 5. Diff base selection supports uncommitted/session/branch and rejects unknown base.
  for (const base of ['uncommitted', 'session', 'branch']) {
    const diffRes = await fetch(`${handle.origin}/api/diff?base=${base}`, {headers: auth});
    expect(diffRes.status).toBe(200);
  }
  const badBase = await fetch(`${handle.origin}/api/diff?base=invalid`, {headers: auth});
  expect(badBase.status).toBe(400);
});
