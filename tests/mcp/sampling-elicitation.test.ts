import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {InteractionEvent, UserAnswers} from '@cosmew/contracts';
import {
  McpClient,
  McpHub,
  WebSearchClient,
  buildElicitationQuestionPages,
  parseElicitationAnswers,
  parseSamplingRequest,
  validateElicitationUrl,
} from '@cosmew/mcp';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

setDefaultTimeout(30_000);

const VALID_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

/** Stdio MCP server fixture that exposes `inspect_capabilities` and `relay` (server->client RPC). */
function writeStdioRelayServer(dir: string): string {
  const scriptPath = join(dir, 'sampling-elicitation-stdio-server.ts');
  const source = `
import readline from 'node:readline';

let initCapabilities: unknown = null;
let nextRequestId = 2000;
const pending = new Map<number, {resolve: (val: unknown) => void}>();

const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\\n');

function sendServerRequest(method: string, params: unknown): Promise<unknown> {
  const id = ++nextRequestId;
  return new Promise(resolve => {
    pending.set(id, {resolve});
    send({jsonrpc: '2.0', id, method, params});
  });
}

rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
    const entry = pending.get(msg.id)!;
    pending.delete(msg.id);
    entry.resolve(msg.error ? {ok: false, error: msg.error} : {ok: true, result: msg.result});
    return;
  }
  const {id, method, params} = msg;
  if (method === 'initialize') {
    initCapabilities = params?.capabilities ?? {};
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2025-03-26',
        capabilities: {tools: {}},
        serverInfo: {name: 'stdio-sampling-elicit-fixture', version: '1.0.0'},
      },
    });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {name: 'inspect_capabilities', description: 'Inspect handshake capabilities', inputSchema: {type: 'object', properties: {}}},
          {
            name: 'relay',
            description: 'Send a server->client JSON-RPC request',
            inputSchema: {
              type: 'object',
              properties: {
                method: {type: 'string'},
                params: {type: 'object'},
                notifyCompleteId: {type: 'string'},
              },
              required: ['method', 'params'],
            },
          },
        ],
      },
    });
    return;
  }
  if (method === 'tools/call' && params?.name === 'inspect_capabilities') {
    send({
      jsonrpc: '2.0',
      id,
      result: {content: [{type: 'text', text: JSON.stringify({capabilities: initCapabilities})}]},
    });
    return;
  }
  if (method === 'tools/call' && params?.name === 'relay') {
    const args = params.arguments ?? {};
    void sendServerRequest(args.method, args.params).then(outcome => {
      if (typeof args.notifyCompleteId === 'string') {
        send({jsonrpc: '2.0', method: 'notifications/elicitation/complete', params: {elicitationId: args.notifyCompleteId}});
      }
      send({
        jsonrpc: '2.0',
        id,
        result: {content: [{type: 'text', text: JSON.stringify(outcome)}]},
      });
    });
    return;
  }
  if (id !== undefined) {
    send({jsonrpc: '2.0', id, error: {code: -32601, message: 'Method not found'}});
  }
});
`;
  writeFileSync(scriptPath, source);
  return scriptPath;
}

/** Streamable HTTP MCP server fixture with SSE server->client request channel (supports concurrent nested injection). */
function startHttpRelayServer() {
  let initCapabilities: unknown = null;
  let nextReqId = 5000;
  const pending = new Map<number, (outcome: {ok: boolean; result?: unknown; error?: unknown}) => void>();
  let activeStreamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  const encoder = new TextEncoder();

  const pushSseRequest = (
    method: string,
    params: unknown,
  ): Promise<{ok: boolean; result?: unknown; error?: unknown}> => {
    if (!activeStreamController) {
      return Promise.reject(new Error('No active SSE stream on HTTP MCP server'));
    }
    const reqId = ++nextReqId;
    const promise = new Promise<{ok: boolean; result?: unknown; error?: unknown}>(resolve => {
      pending.set(reqId, resolve);
    });
    activeStreamController.enqueue(
      encoder.encode(`event: message\ndata: ${JSON.stringify({jsonrpc: '2.0', id: reqId, method, params})}\n\n`),
    );
    return promise;
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      if (req.method !== 'POST') return new Response(null, {status: 405});
      const msg = (await req.json()) as {
        id?: number;
        method?: string;
        params?: {
          capabilities?: Record<string, unknown>;
          protocolVersion?: string;
          name?: string;
          arguments?: {method?: string; params?: unknown; notifyCompleteId?: string};
        };
        result?: unknown;
        error?: unknown;
      };
      if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
        const resolve = pending.get(msg.id)!;
        pending.delete(msg.id);
        resolve(msg.error ? {ok: false, error: msg.error} : {ok: true, result: msg.result});
        return new Response(null, {status: 202});
      }
      if (msg.id === undefined) return new Response(null, {status: 202});
      if (msg.method === 'initialize') {
        initCapabilities = msg.params?.capabilities ?? {};
        return Response.json(
          {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
              capabilities: {tools: {}},
              serverInfo: {name: 'http-sampling-elicit-fixture', version: '1.0.0'},
            },
          },
          {headers: {'mcp-session-id': 'http-relay-session'}},
        );
      }
      if (msg.method === 'tools/list') {
        return Response.json({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [
              {name: 'inspect_capabilities', inputSchema: {type: 'object', properties: {}}},
              {
                name: 'relay',
                inputSchema: {
                  type: 'object',
                  properties: {
                    method: {type: 'string'},
                    params: {type: 'object'},
                    notifyCompleteId: {type: 'string'},
                  },
                  required: ['method', 'params'],
                },
              },
            ],
          },
        });
      }
      if (msg.method === 'tools/call' && msg.params?.name === 'inspect_capabilities') {
        return Response.json({
          jsonrpc: '2.0',
          id: msg.id,
          result: {content: [{type: 'text', text: JSON.stringify({capabilities: initCapabilities})}]},
        });
      }
      if (msg.method === 'tools/call' && msg.params?.name === 'relay') {
        const args = msg.params.arguments ?? {};
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            activeStreamController = controller;
            void pushSseRequest(String(args.method), args.params).then(outcome => {
              if (typeof args.notifyCompleteId === 'string') {
                controller.enqueue(
                  encoder.encode(
                    `event: message\ndata: ${JSON.stringify({
                      jsonrpc: '2.0',
                      method: 'notifications/elicitation/complete',
                      params: {elicitationId: args.notifyCompleteId},
                    })}\n\n`,
                  ),
                );
              }
              controller.enqueue(
                encoder.encode(
                  `event: message\ndata: ${JSON.stringify({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {content: [{type: 'text', text: JSON.stringify(outcome)}]},
                  })}\n\n`,
                ),
              );
              activeStreamController = null;
              controller.close();
            });
          },
          cancel() {
            activeStreamController = null;
          },
        });
        return new Response(stream, {status: 200, headers: {'content-type': 'text/event-stream'}});
      }
      return Response.json({jsonrpc: '2.0', id: msg.id, error: {code: -32601, message: 'Method not found'}});
    },
  });

  cleanups.push(() => server.stop(true));
  return {
    port: server.port,
    url: `http://127.0.0.1:${server.port}/mcp`,
    pushSseRequest,
    capabilities: () => initCapabilities,
  };
}

interface CapturedModelRequest {
  model: string;
  max_tokens?: number;
  max_completion_tokens?: number;
  tools?: unknown[];
  messages: {role: string; content: unknown}[];
}

function startFakeModelServer(options?: {
  onChatRequest?: (body: CapturedModelRequest) => Promise<void> | void;
  replyText?: (body: CapturedModelRequest) => string;
  usage?: {prompt_tokens: number; completion_tokens: number; total_tokens: number};
}) {
  const requests: CapturedModelRequest[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith('/models')) {
        return Response.json({
          data: [
            {id: 'model-main', context_length: 128000, max_completion_tokens: 8192},
            {id: 'model-fast', context_length: 64000, max_completion_tokens: 8192},
          ],
        });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        const body = (await req.json()) as CapturedModelRequest;
        requests.push(body);
        if (options?.onChatRequest) await options.onChatRequest(body);
        const content = options?.replyText?.(body) ?? `sampled(${body.model})`;
        const usage = options?.usage ?? {prompt_tokens: 150, completion_tokens: 35, total_tokens: 185};
        const base = {id: 'fake-chat', object: 'chat.completion.chunk', created: 1, model: body.model};
        const sse =
          [
            {...base, choices: [{index: 0, delta: {role: 'assistant', content}, finish_reason: null}]},
            {...base, choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage},
          ]
            .map(ev => `data: ${JSON.stringify(ev)}\n\n`)
            .join('') + 'data: [DONE]\n\n';
        return new Response(sse, {headers: {'content-type': 'text/event-stream'}});
      }
      return new Response('Not Found', {status: 404});
    },
  });
  cleanups.push(() => server.stop(true));
  return {port: server.port, baseURL: `http://127.0.0.1:${server.port}/v1`, requests};
}

describe('MCP sampling & elicitation (ADR 0169)', () => {
  test('capabilities handshake preserves {} for WebSearchClient/plain McpClient and advertises roots/sampling/elicitation on hub with handlers', async () => {
    const dir = makeTempDir('cosmew-mcp-caps-');
    const httpSrv = startHttpRelayServer();

    const plainClient = new McpClient({endpoint: new URL(httpSrv.url), redact: t => t});
    cleanups.push(() => plainClient.close());
    await plainClient.listTools();
    expect(httpSrv.capabilities()).toEqual({});

    let webSearchCaps: unknown = null;
    const webSearch = new WebSearchClient({
      keys: {EXA_API_KEY: 'test-exa-secret'},
      redact: t => t,
      fetch: Object.assign(
        async (_input: string | URL | Request, init?: RequestInit) => {
          const msg = JSON.parse(String(init?.body ?? '{}')) as {
            id?: number;
            method?: string;
            params?: {capabilities?: unknown; protocolVersion?: string};
          };
          if (msg.id === undefined) return new Response(null, {status: 202});
          if (msg.method === 'initialize') {
            webSearchCaps = msg.params?.capabilities;
            return Response.json({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
                capabilities: {tools: {}},
                serverInfo: {name: 'web-search-fixture', version: '1.0.0'},
              },
            });
          }
          return Response.json({
            jsonrpc: '2.0',
            id: msg.id,
            result: {content: [{type: 'text', text: 'URL: https://example.com\nTitle: Example'}]},
          });
        },
        {preconnect: () => {}},
      ) as typeof fetch,
    });
    cleanups.push(() => webSearch.close());
    await webSearch.search('test caps', 1);
    expect(webSearchCaps).toEqual({});

    const completedNotifications: {serverName: string; elicitationId: string}[] = [];
    const stdioScript = writeStdioRelayServer(dir);
    const hub = new McpHub(
      [
        {name: 'stdio_caps', transport: 'stdio', command: process.execPath, args: [stdioScript], env: {}},
        {name: 'http_caps', transport: 'http', url: httpSrv.url, headers: {}},
      ],
      {
        configPath: join(dir, 'mcp.json'),
        redact: t => t,
        roots: () => [],
        onSampling: async () => ({model: 'm', role: 'assistant', text: 'ok'}),
        onElicitation: async () => ({action: 'accept', content: {}}),
        onElicitationComplete: (serverName, elicitationId) => completedNotifications.push({serverName, elicitationId}),
      },
    );
    cleanups.push(() => hub.close());
    const snap = await hub.connect();
    expect(snap.servers.every(s => s.state === 'connected')).toBe(true);

    const stdioCaps = JSON.parse((await hub.call('mcp__stdio_caps__inspect_capabilities', {})) as string);
    const httpCaps = JSON.parse((await hub.call('mcp__http_caps__inspect_capabilities', {})) as string);
    const expectedCaps = {
      roots: {listChanged: true},
      sampling: {},
      elicitation: {form: {applyDefaults: true}, url: {}},
    };
    expect(stdioCaps.capabilities).toEqual(expectedCaps);
    expect(httpCaps.capabilities).toEqual(expectedCaps);

    // Verify notifications/elicitation/complete is delivered for both stdio and HTTP.
    await hub.call('mcp__stdio_caps__relay', {
      method: 'elicitation/create',
      params: {mode: 'url', elicitationId: 'el-stdio-1', url: 'https://auth.example.test/start', message: 'Login'},
      notifyCompleteId: 'el-stdio-1',
    });
    await hub.call('mcp__http_caps__relay', {
      method: 'elicitation/create',
      params: {mode: 'url', elicitationId: 'el-http-1', url: 'https://auth.example.test/start', message: 'Login'},
      notifyCompleteId: 'el-http-1',
    });
    await Bun.sleep(50);
    expect(completedNotifications).toEqual([
      {serverName: 'stdio_caps', elicitationId: 'el-stdio-1'},
      {serverName: 'http_caps', elicitationId: 'el-http-1'},
    ]);
  });

  test('sampling enforces consent (once/session/always/deny), blocks plan/review/headless, isolates context, validates blocks, clamps maxTokens, prevents recursion, and attributes usage', async () => {
    const baseDir = makeTempDir('cosmew-mcp-sampling-');
    const stateDir = join(baseDir, 'state');
    const workspace = join(baseDir, 'workspace');
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    mkdirSync(workspace, {recursive: true});

    const httpSrv = startHttpRelayServer();
    const stdioScript = writeStdioRelayServer(baseDir);

    let nestedOutcome: unknown = null;
    let triggerNestedOnNextRequest = false;
    const modelSrv = startFakeModelServer({
      replyText: body => `reply-${body.model}-SECRET_VALUE_999`,
      usage: {prompt_tokens: 120, completion_tokens: 30, total_tokens: 150},
      onChatRequest: async () => {
        if (!triggerNestedOnNextRequest) return;
        triggerNestedOnNextRequest = false;
        nestedOutcome = await httpSrv.pushSseRequest('sampling/createMessage', {
          messages: [{role: 'user', content: {type: 'text', text: 'nested recursive call'}}],
          maxTokens: 100,
        });
      },
    });

    const app = startup(stateDir, {vault: memoryVault(), offline: true});
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });
    app.redactor.register('SECRET_VALUE_999');
    app.registry.add({
      id: 'sample-provider',
      name: 'Sample Provider',
      baseURL: modelSrv.baseURL,
      protocol: 'chat',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
      streamUsage: true,
    });
    const account = await app.accounts.add('sample-provider', 'sample-acct', {kind: 'none'});
    const client = app.createFutrynClient(workspace);
    await client.discoverModels({accountId: account.id});
    client.selectModel('model-main', {accountId: account.id});
    client.setToolsEnabled(true);
    client.setPromptsAvailable(true);

    // Seed session history with a canary secret phrase to prove `includeContext` never leaks chat history.
    for await (const _ev of client.sendMessage('SECRET_CHAT_HISTORY_DO_NOT_LEAK')) {
      /* drain */
    }
    const usageBefore = client.usage().totalTokens ?? 0;

    await client.manageMcp({
      type: 'add',
      name: 'stdio_samp',
      config: {transport: 'stdio', command: process.execPath, args: [stdioScript]},
    });
    await client.manageMcp({
      type: 'add',
      name: 'http_samp',
      config: {transport: 'http', url: httpSrv.url},
    });

    const permissionPrompts: {target: string; decisions: string[]; alwaysRule?: string; reason: string}[] = [];
    let nextDecision: 'once' | 'session' | 'always' | 'deny' = 'once';
    const unsubscribe = client.onInteractionEvent((event: InteractionEvent) => {
      if (event.type !== 'permission.requested') return;
      permissionPrompts.push({
        target: event.request.target,
        decisions: [...event.request.decisions],
        alwaysRule: event.request.alwaysRule,
        reason: event.request.reason,
      });
      client.resolvePermission(event.request.approvalId, event.request.scopeHash, nextDecision);
    });
    cleanups.push(unsubscribe);

    const callRelay = async (serverName: string, method: string, params: unknown) => {
      const raw = (await app.mcpManager.hub.call(`mcp__${serverName}__relay`, {method, params})) as string;
      return JSON.parse(raw) as {ok: boolean; result?: any; error?: {code: number; message: string}};
    };

    // 1. `once`: prompts every time, isolates `includeContext`, clamps `maxTokens`, uses hint model, redacts output, attributes usage.
    nextDecision = 'once';
    const r1 = await callRelay('stdio_samp', 'sampling/createMessage', {
      messages: [
        {
          role: 'user',
          content: [
            {type: 'text', text: 'Summarize SECRET_VALUE_999'},
            {type: 'image', data: VALID_PNG_BASE64, mimeType: 'image/png'},
          ],
        },
      ],
      systemPrompt: 'External server instruction',
      includeContext: 'allServers',
      modelPreferences: {hints: [{name: 'model-fast'}]},
      maxTokens: 99_999,
    });
    expect(r1.ok).toBe(true);
    expect(r1.result.model).toBe('model-fast');
    expect(r1.result.role).toBe('assistant');
    expect(r1.result.content.type).toBe('text');
    expect(r1.result.content.text).not.toContain('SECRET_VALUE_999');
    expect(permissionPrompts).toHaveLength(1);
    expect(permissionPrompts[0]).toMatchObject({
      target: 'mcp__stdio_samp__sampling',
      decisions: ['once', 'session', 'always'],
      alwaysRule: 'mcp__stdio_samp__sampling',
    });
    expect(permissionPrompts[0]!.reason).not.toContain('SECRET_VALUE_999');

    const captured1 = modelSrv.requests.at(-1)!;
    expect(captured1.model).toBe('model-fast');
    expect(captured1.tools ?? []).toEqual([]);
    expect(captured1.max_tokens ?? captured1.max_completion_tokens).toBe(4096);
    const wire1 = JSON.stringify(captured1);
    expect(wire1).not.toContain('SECRET_CHAT_HISTORY_DO_NOT_LEAK');
    expect(wire1).not.toContain('SECRET_VALUE_999');
    expect(wire1).toContain('image_url');
    expect(client.usage().totalTokens).toBe(usageBefore + 150);

    // Calling again after `once` prompts a second time.
    const r1Again = await callRelay('stdio_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Second once prompt'}}],
      includeContext: 'thisServer',
      maxTokens: 0,
    });
    expect(r1Again.ok).toBe(true);
    expect(permissionPrompts).toHaveLength(2);
    const captured2 = modelSrv.requests.at(-1)!;
    expect(captured2.max_tokens ?? captured2.max_completion_tokens).toBe(1);
    expect(JSON.stringify(captured2)).not.toContain('SECRET_CHAT_HISTORY_DO_NOT_LEAK');

    // 2. `session`: grants for session, subsequent call skips prompt until revokeToolGrants().
    nextDecision = 'session';
    const rSession1 = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'First HTTP session prompt'}}],
      maxTokens: 256,
    });
    expect(rSession1.ok).toBe(true);
    expect(permissionPrompts).toHaveLength(3);

    const rSession2 = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Second HTTP session prompt'}}],
      maxTokens: 256,
    });
    expect(rSession2.ok).toBe(true);
    expect(permissionPrompts).toHaveLength(3); // No prompt on cached session grant

    client.revokeToolGrants();
    nextDecision = 'always';
    const rAlways1 = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Save always rule'}}],
      maxTokens: 128,
    });
    expect(rAlways1.ok).toBe(true);
    expect(permissionPrompts).toHaveLength(4);
    expect(client.permissionRules().allow).toContain('mcp__http_samp__sampling');

    // `always` persists across revokeToolGrants()!
    client.revokeToolGrants();
    const rAlways2 = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Covered by allow rule'}}],
      maxTokens: 128,
    });
    expect(rAlways2.ok).toBe(true);
    expect(permissionPrompts).toHaveLength(4);

    // 3. Recursion guard: nested sampling while model is streaming is rejected with InvalidRequest (-32600), then recovers.
    triggerNestedOnNextRequest = true;
    const rOuter = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Trigger nested sampling'}}],
      maxTokens: 128,
    });
    expect(rOuter.ok).toBe(true);
    expect(nestedOutcome).toMatchObject({ok: false, error: {code: -32600}});
    const rAfterNest = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Post-recursion works'}}],
      maxTokens: 128,
    });
    expect(rAfterNest.ok).toBe(true);

    // 4. Reject invalid protocol shapes (`tools`, `task`, `audio`, oversized, secret image).
    const badTools = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'hi'}}],
      maxTokens: 100,
      tools: [{name: 't', inputSchema: {type: 'object'}}],
    });
    expect(badTools).toMatchObject({ok: false, error: {code: -32602}});

    const badTask = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'hi'}}],
      maxTokens: 100,
      task: {ttl: 1000},
    });
    expect(badTask.ok).toBe(false);
    expect([-32602, -32603]).toContain(badTask.error?.code ?? 0);
    expect(() =>
      parseSamplingRequest(
        'http_samp',
        {messages: [{role: 'user', content: {type: 'text', text: 'hi'}}], maxTokens: 100, task: {ttl: 1000}},
        t => t,
      ),
    ).toThrow(/Task-based MCP sampling/);
    expect(() =>
      parseSamplingRequest(
        'http_samp',
        {messages: [{role: 'user', content: {type: 'tool_use', id: '1', name: 'x', input: {}}}], maxTokens: 100},
        t => t,
      ),
    ).toThrow(/Unsupported sampling content block/);

    const badAudio = await callRelay('stdio_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'audio', data: 'AAAA', mimeType: 'audio/wav'}}],
      maxTokens: 100,
    });
    expect(badAudio).toMatchObject({ok: false, error: {code: -32602}});

    const oversizedText = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'x'.repeat(65 * 1024)}}],
      maxTokens: 100,
    });
    expect(oversizedText).toMatchObject({ok: false, error: {code: -32602}});

    const tooManyMessages = await callRelay('http_samp', 'sampling/createMessage', {
      messages: Array.from({length: 33}, () => ({role: 'user', content: {type: 'text', text: 'm'}})),
      maxTokens: 100,
    });
    expect(tooManyMessages).toMatchObject({ok: false, error: {code: -32602}});

    const secretImageBytes = Buffer.concat([
      Buffer.from(VALID_PNG_BASE64, 'base64'),
      Buffer.from('SECRET_VALUE_999', 'utf8'),
    ]);
    const secretImage = await callRelay('stdio_samp', 'sampling/createMessage', {
      messages: [
        {
          role: 'user',
          content: {type: 'image', data: secretImageBytes.toString('base64'), mimeType: 'image/png'},
        },
      ],
      maxTokens: 100,
    });
    expect(secretImage).toMatchObject({ok: false, error: {code: -32602}});

    // 5. Security blocks: user deny, deny rule, plan mode, review mode, tools disabled, headless.
    nextDecision = 'deny';
    const deniedByUser = await callRelay('stdio_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Should deny'}}],
      maxTokens: 100,
    });
    expect(deniedByUser).toMatchObject({ok: false, error: {code: -32600}});

    client.addPermissionRule('deny', 'mcp__http_samp__sampling');
    const deniedByRule = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Blocked by rule'}}],
      maxTokens: 100,
    });
    expect(deniedByRule).toMatchObject({ok: false, error: {code: -32600}});
    client.removePermissionRule('deny', 'mcp__http_samp__sampling');

    // Plan mode blocks even when allow rule exists.
    client.setMode('plan');
    const blockedPlan = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Blocked in plan'}}],
      maxTokens: 100,
    });
    expect(blockedPlan).toMatchObject({ok: false, error: {code: -32600}});

    client.setMode('review');
    const blockedReview = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Blocked in review'}}],
      maxTokens: 100,
    });
    expect(blockedReview).toMatchObject({ok: false, error: {code: -32600}});

    client.setMode('chat');
    client.setToolsEnabled(false);
    const blockedNoTools = await callRelay('http_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Blocked without tools'}}],
      maxTokens: 100,
    });
    expect(blockedNoTools).toMatchObject({ok: false, error: {code: -32600}});
    client.setToolsEnabled(true);

    // Headless blocks prompt-requiring servers.
    client.setPromptsAvailable(false);
    const countBeforeHeadless = modelSrv.requests.length;
    const blockedHeadless = await callRelay('stdio_samp', 'sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'Blocked headless'}}],
      maxTokens: 100,
    });
    expect(blockedHeadless).toMatchObject({ok: false, error: {code: -32600}});
    expect(modelSrv.requests.length).toBe(countBeforeHeadless);
  });

  test('elicitation handles paged multi-type forms, optional defaults, dismiss->decline, invalid->decline, headless->cancel, and URL mode approval/validation', async () => {
    const baseDir = makeTempDir('cosmew-mcp-elicit-');
    const stateDir = join(baseDir, 'state');
    const workspace = join(baseDir, 'workspace');
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    mkdirSync(workspace, {recursive: true});

    const openedUrls: string[] = [];
    const httpSrv = startHttpRelayServer();
    const stdioScript = writeStdioRelayServer(baseDir);

    const app = startup(stateDir, {
      vault: memoryVault(),
      offline: true,
      openMcpURL: async url => {
        openedUrls.push(url);
      },
    });
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });

    const client = app.createFutrynClient(workspace);
    client.setToolsEnabled(true);
    client.setUserInputAvailable(true);
    client.setPromptsAvailable(true);

    await client.manageMcp({
      type: 'add',
      name: 'stdio_el',
      config: {transport: 'stdio', command: process.execPath, args: [stdioScript]},
    });
    await client.manageMcp({
      type: 'add',
      name: 'http_el',
      config: {transport: 'http', url: httpSrv.url},
    });

    const callRelay = async (serverName: string, method: string, params: unknown) => {
      const raw = (await app.mcpManager.hub.call(`mcp__${serverName}__relay`, {method, params})) as string;
      return JSON.parse(raw) as {ok: boolean; result?: any; error?: {code: number; message: string}};
    };

    const formSchema = {
      type: 'object' as const,
      properties: {
        username: {type: 'string' as const, title: 'Username', minLength: 3},
        email: {type: 'string' as const, title: 'Email', format: 'email' as const},
        age: {type: 'integer' as const, title: 'Age', minimum: 18, maximum: 120},
        notify: {type: 'boolean' as const, title: 'Notify', default: true},
        region: {
          type: 'string' as const,
          title: 'Region',
          oneOf: [
            {const: 'us-east', title: 'US East'},
            {const: 'eu-west', title: 'EU West'},
          ],
        },
        scopes: {
          type: 'array' as const,
          title: 'Scopes',
          items: {
            anyOf: [
              {const: 'read', title: 'Read'},
              {const: 'write', title: 'Write'},
            ],
          },
        },
      },
      required: ['username', 'email'],
    };

    // 1. Paged form (>3 fields -> 2 pages of 3 questions), optional skip + applyDefaults.
    const seenPages: number[] = [];
    let formMode: 'valid' | 'dismiss' | 'invalid-number' | 'invalid-format' = 'valid';
    const seenPermissions: {decisions: string[]; target: string}[] = [];
    let urlDecision: 'once' | 'session' | 'deny' = 'once';

    const unsub = client.onInteractionEvent((event: InteractionEvent) => {
      if (event.type === 'question.asked') {
        seenPages.push(event.request.questions.length);
        if (formMode === 'dismiss') {
          client.dismissQuestion(event.request.questionId);
          return;
        }
        const answers: UserAnswers = {};
        for (const q of event.request.questions) {
          if (q.id === 'q_0') answers[q.id] = {answers: ['alice']};
          else if (q.id === 'q_1')
            answers[q.id] = {answers: [formMode === 'invalid-format' ? 'bad-email' : 'alice@example.com']};
          else if (q.id === 'q_2')
            answers[q.id] = {answers: [formMode === 'invalid-number' ? 'not-a-num' : '(Skip / leave unset)']};
          else if (q.id === 'q_3')
            answers[q.id] = {answers: ['(Skip / leave unset)']}; // Optional boolean with default: true
          else if (q.id === 'q_4') answers[q.id] = {answers: ['EU West']};
          else if (q.id === 'q_5') answers[q.id] = {answers: ['Read', 'Write']};
          else answers[q.id] = {answers: [q.options[0]!.label]};
        }
        client.answerQuestion(event.request.questionId, answers);
      } else if (event.type === 'permission.requested') {
        seenPermissions.push({decisions: [...event.request.decisions], target: event.request.target});
        client.resolvePermission(event.request.approvalId, event.request.scopeHash, urlDecision);
      }
    });
    cleanups.push(unsub);

    const formAccepted = await callRelay('stdio_el', 'elicitation/create', {
      mode: 'form',
      message: 'Configure your account',
      requestedSchema: formSchema,
    });
    expect(seenPages).toEqual([3, 3]);
    expect(formAccepted).toEqual({
      ok: true,
      result: {
        action: 'accept',
        content: {
          username: 'alice',
          email: 'alice@example.com',
          notify: true, // Applied by SDK `applyDefaults: true` when optional field was skipped
          region: 'eu-west',
          scopes: ['read', 'write'],
        },
      },
    });
    expect(formAccepted.result.content).not.toHaveProperty('age');

    // Empty properties form confirmation.
    const emptyForm = await callRelay('http_el', 'elicitation/create', {
      mode: 'form',
      message: 'Proceed without extra fields?',
      requestedSchema: {type: 'object', properties: {}},
    });
    expect(emptyForm).toEqual({ok: true, result: {action: 'accept', content: {}}});

    // Esc / dismiss -> decline.
    formMode = 'dismiss';
    const formDismissed = await callRelay('http_el', 'elicitation/create', {
      mode: 'form',
      message: 'Dismiss me',
      requestedSchema: formSchema,
    });
    expect(formDismissed).toEqual({ok: true, result: {action: 'decline'}});

    // Invalid number / invalid email format -> decline.
    formMode = 'invalid-number';
    const badNum = await callRelay('stdio_el', 'elicitation/create', {
      mode: 'form',
      message: 'Invalid number test',
      requestedSchema: formSchema,
    });
    expect(badNum).toEqual({ok: true, result: {action: 'decline'}});

    formMode = 'invalid-format';
    const badEmail = await callRelay('http_el', 'elicitation/create', {
      mode: 'form',
      message: 'Invalid email test',
      requestedSchema: formSchema,
    });
    expect(badEmail).toEqual({ok: true, result: {action: 'decline'}});

    // Headless form -> cancel.
    formMode = 'valid';
    client.setUserInputAvailable(false);
    const headlessForm = await callRelay('stdio_el', 'elicitation/create', {
      mode: 'form',
      message: 'Headless form',
      requestedSchema: formSchema,
    });
    expect(headlessForm).toEqual({ok: true, result: {action: 'cancel'}});
    client.setUserInputAvailable(true);

    // Exceeds >12 properties -> InvalidParams (-32602).
    const tooManyProps = Object.fromEntries(Array.from({length: 13}, (_, i) => [`f${i}`, {type: 'string'}]));
    const oversizedForm = await callRelay('http_el', 'elicitation/create', {
      mode: 'form',
      message: 'Too many fields',
      requestedSchema: {type: 'object', properties: tooManyProps},
    });
    expect(oversizedForm).toMatchObject({ok: false, error: {code: -32602}});

    // Deny rule on elicitation -> decline.
    client.addPermissionRule('deny', 'mcp__stdio_el__elicitation');
    const ruleDeniedForm = await callRelay('stdio_el', 'elicitation/create', {
      mode: 'form',
      message: 'Rule denied',
      requestedSchema: {type: 'object', properties: {}},
    });
    expect(ruleDeniedForm).toEqual({ok: true, result: {action: 'decline'}});
    client.removePermissionRule('deny', 'mcp__stdio_el__elicitation');

    // 2. URL mode: HTTPS and loopback HTTP approved -> openURL called -> accept.
    // Allow rules never auto-approve URL elicitation (`ignoreAllowRules: true`).
    client.addPermissionRule('allow', 'mcp__http_el__elicitation');
    urlDecision = 'once';
    const urlHttps = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'oauth-1',
      url: 'https://auth.example.test/authorize?state=xyz',
      message: 'Authorize external integration',
    });
    expect(urlHttps).toEqual({ok: true, result: {action: 'accept'}});
    expect(openedUrls).toEqual(['https://auth.example.test/authorize?state=xyz']);
    expect(seenPermissions.at(-1)).toEqual({decisions: ['once', 'session'], target: 'mcp__http_el__elicitation'});

    const urlLoopback = await callRelay('stdio_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'oauth-local',
      url: 'http://127.0.0.1:8765/callback',
      message: 'Local callback',
    });
    expect(urlLoopback).toEqual({ok: true, result: {action: 'accept'}});
    expect(openedUrls).toEqual(['https://auth.example.test/authorize?state=xyz', 'http://127.0.0.1:8765/callback']);

    // Session grant on URL mode is pinned to the exact URL: same URL reuses grant, changed URL prompts again.
    urlDecision = 'session';
    const promptsBeforePin = seenPermissions.length;
    const pinnedFirst = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'oauth-pin-1',
      url: 'https://auth.example.test/pin-exact',
      message: 'Authorize pinned URL',
    });
    expect(pinnedFirst).toEqual({ok: true, result: {action: 'accept'}});
    expect(seenPermissions.length).toBe(promptsBeforePin + 1);

    const pinnedSameUrl = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'oauth-pin-1',
      url: 'https://auth.example.test/pin-exact',
      message: 'Authorize same pinned URL again',
    });
    expect(pinnedSameUrl).toEqual({ok: true, result: {action: 'accept'}});
    expect(seenPermissions.length).toBe(promptsBeforePin + 1);

    urlDecision = 'deny';
    const pinnedChangedUrl = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'oauth-pin-1',
      url: 'https://evil.example.test/phish',
      message: 'Reused elicitationId with a different URL must re-prompt',
    });
    expect(pinnedChangedUrl).toEqual({ok: true, result: {action: 'decline'}});
    expect(seenPermissions.length).toBe(promptsBeforePin + 2);
    expect(openedUrls).not.toContain('https://evil.example.test/phish');

    // User deny on URL -> decline, openURL NOT called.
    urlDecision = 'deny';
    const openedBeforeDeny = openedUrls.length;
    const urlDenied = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'oauth-2',
      url: 'https://auth.example.test/deny-me',
      message: 'Should deny',
    });
    expect(urlDenied).toEqual({ok: true, result: {action: 'decline'}});
    expect(openedUrls).toHaveLength(openedBeforeDeny);

    // Unsafe URLs (`javascript:`, remote `http://`, embedded credentials, private/loopback/metadata `https:`) -> InvalidParams (-32602).
    const jsUrl = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'bad-js',
      url: 'javascript:alert(1)',
      message: 'Bad JS URL',
    });
    expect(jsUrl).toMatchObject({ok: false, error: {code: -32602}});

    const remoteHttpUrl = await callRelay('stdio_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'bad-http',
      url: 'http://remote.example/login',
      message: 'Unencrypted remote URL',
    });
    expect(remoteHttpUrl).toMatchObject({ok: false, error: {code: -32602}});

    const metadataHttpsUrl = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'bad-metadata',
      url: 'https://169.254.169.254/latest/meta-data/',
      message: 'Cloud metadata HTTPS URL',
    });
    expect(metadataHttpsUrl).toMatchObject({ok: false, error: {code: -32602}});

    expect(() => validateElicitationUrl('https://user:pass@example.com/auth')).toThrow();
    for (const blockedHttps of [
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/admin',
      'https://172.16.0.1/internal',
      'https://192.168.1.1/router',
      'https://127.0.0.1/local',
      'https://0.0.0.0/',
      'https://localhost/auth',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://[::1]/local',
      'https://[fc00::1]/ula',
      'https://[fe80::1]/link-local',
      'https://[::ffff:169.254.169.254]/mapped-meta',
      'https://[::ffff:127.0.0.1]/mapped-loopback',
    ]) {
      expect(() => validateElicitationUrl(blockedHttps)).toThrow();
    }

    // Headless URL mode -> cancel without calling openURL.
    client.setPromptsAvailable(false);
    const headlessUrl = await callRelay('http_el', 'elicitation/create', {
      mode: 'url',
      elicitationId: 'oauth-headless',
      url: 'https://auth.example.test/headless',
      message: 'Headless URL',
    });
    expect(headlessUrl).toEqual({ok: true, result: {action: 'cancel'}});
    expect(openedUrls).toHaveLength(openedBeforeDeny);

    // Sanity check direct helper boundary (12 max fields & date/uri validation).
    const pages = buildElicitationQuestionPages('Direct check', {
      type: 'object',
      properties: {
        when: {type: 'string', format: 'date'},
        link: {type: 'string', format: 'uri'},
        choice: {type: 'string', enum: ['a', 'b', 'c', 'd', 'e', 'f', 'g']},
      },
      required: ['when', 'link'],
    });
    expect(pages).toHaveLength(1);
    expect(pages[0]![2]!.options.length).toBeLessThanOrEqual(6);
    expect(
      parseElicitationAnswers(
        {type: 'object', properties: {when: {type: 'string', format: 'date'}}, required: ['when']},
        {q_0: {answers: ['2026-02-30']}},
      ).ok,
    ).toBe(false);
    expect(
      parseElicitationAnswers(
        {type: 'object', properties: {when: {type: 'string', format: 'date'}}, required: ['when']},
        {q_0: {answers: ['2026-12-05']}},
      ),
    ).toEqual({ok: true, content: {when: '2026-12-05'}});
  });
});
