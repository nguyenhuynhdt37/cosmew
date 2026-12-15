import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {EventEmitter} from 'node:events';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import type {ClientRequest, IncomingMessage} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {
  Account,
  CredentialRef,
  CredentialVault,
  InteractionEvent,
  ModelEvent,
  ModelInfo,
  ModelPort,
  ModelRequest,
  PermissionMode,
  PermissionRuleSet,
  Selection,
} from '@cosmew/contracts';
import {
  McpClient,
  McpHub,
  McpOAuthService,
  buildElicitationQuestionPages,
  parseElicitationAnswers,
  parseElicitationRequest,
  validateElicitationUrl,
} from '@cosmew/mcp';
import {pinnedMcpOAuthFetch} from '../../packages/mcp/src/oauth/network';
import {ProcessGroupStdioTransport} from '../../packages/mcp/src/hub/stdio-process-group';
import {FileMcpAuthStore} from '@cosmew/persistence';
import {Redactor, SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {
  createManagedMcpInstaller,
  resolveEmptyNpmConfig,
  type ManagedMcpInstallRunner,
} from '../../apps/cli/src/mcp/install';
import {createMcpInteractionHandlers} from '../../apps/cli/src/mcp/interactions-handlers';
import type {McpClientLike} from '../../apps/cli/src/mcp/interactions-roots';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

setDefaultTimeout(30_000);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

describe('Phase 3B: MCP SSE transport, timeouts & stdio hardening', () => {
  test('long-lived GET SSE stream survives past timeoutMs and cumulative >maxResponseBytes while rejecting single oversize events', async () => {
    const encoder = new TextEncoder();
    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let sseConnected = Promise.withResolvers<void>();
    let toolsListCount = 0;

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method === 'GET') {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              sseController = controller;
              // Emit an SSE priming comment so Bun.serve flushes the 200 text/event-stream headers immediately.
              controller.enqueue(encoder.encode(': ok\n\n'));
              sseConnected.resolve();
            },
            cancel() {
              sseController = null;
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {'content-type': 'text/event-stream; charset=utf-8'},
          });
        }
        if (req.method !== 'POST') return new Response(null, {status: 405});
        const msg = (await req.json()) as {id?: number; method?: string; params?: {protocolVersion?: string}};
        if (msg.id === undefined) return new Response(null, {status: 202});
        if (msg.method === 'initialize') {
          return Response.json(
            {
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
                capabilities: {tools: {listChanged: true}},
                serverInfo: {name: 'sse-longlived', version: '1.0.0'},
              },
            },
            {headers: {'mcp-session-id': 'sse-session-1'}},
          );
        }
        if (msg.method === 'tools/list') {
          toolsListCount++;
          return Response.json({
            jsonrpc: '2.0',
            id: msg.id,
            result: {tools: [{name: 'ping', inputSchema: {type: 'object', properties: {}}}]},
          });
        }
        return Response.json({jsonrpc: '2.0', id: msg.id, error: {code: -32601, message: 'Method not found'}});
      },
    });
    cleanups.push(() => server.stop(true));

    let notifications = 0;
    const client = new McpClient({
      endpoint: new URL(`http://127.0.0.1:${server.port}/mcp`),
      redact: t => t,
      timeoutMs: 180,
      maxResponseBytes: 256,
      onToolsListChanged: () => {
        notifications++;
      },
    });
    cleanups.push(() => client.close());

    await client.listTools();
    await sseConnected.promise;
    expect(toolsListCount).toBe(1);

    // Wait longer than timeoutMs (180ms): SSE stream must remain alive after response headers arrived.
    await Bun.sleep(280);
    expect(sseController).not.toBeNull();

    // Send 10 small events (~90 bytes each = ~900 bytes total > 256-byte per-event limit),
    // mixing \n\n and chunk-split \r\n\r\n boundaries.
    for (let i = 0; i < 10; i++) {
      const payload = JSON.stringify({jsonrpc: '2.0', method: 'notifications/tools/list_changed'});
      if (i % 2 === 0) {
        sseController!.enqueue(encoder.encode(`event: message\ndata: ${payload}\n\n`));
      } else {
        // Split \r\n\r\n across separate chunks to verify stateful boundary scanning.
        sseController!.enqueue(encoder.encode(`event: message\r\ndata: ${payload}\r`));
        sseController!.enqueue(encoder.encode('\n\r'));
        sseController!.enqueue(encoder.encode('\n'));
      }
    }

    const deadline = Date.now() + 2000;
    while (notifications < 10 && Date.now() < deadline) await Bun.sleep(15);
    expect(notifications).toBe(10);

    // Now push a single SSE event exceeding maxResponseBytes (256 bytes): must fail closed immediately.
    sseController!.enqueue(
      encoder.encode(
        `event: message\ndata: ${JSON.stringify({jsonrpc: '2.0', method: 'notifications/tools/list_changed', params: {pad: 'x'.repeat(400)}})}\n\n`,
      ),
    );
    const closeDeadline = Date.now() + 2000;
    while (sseController !== null && Date.now() < closeDeadline) await Bun.sleep(15);
    expect(sseController).toBeNull();
  });

  test('elicitTimeoutMs is not shrunk by options.timeoutMs and samplingTimeoutMs does not count down before user approval', async () => {
    const encoder = new TextEncoder();
    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const sseReady = Promise.withResolvers<void>();
    let nextId = 8000;
    const pending = new Map<number, (msg: {result?: unknown; error?: {code: number; message: string}}) => void>();

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method === 'GET') {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              sseController = controller;
              sseReady.resolve();
            },
            cancel() {
              sseController = null;
            },
          });
          return new Response(stream, {status: 200, headers: {'content-type': 'text/event-stream'}});
        }
        if (req.method !== 'POST') return new Response(null, {status: 405});
        const msg = (await req.json()) as {
          id?: number;
          method?: string;
          params?: {protocolVersion?: string};
          result?: unknown;
          error?: {code: number; message: string};
        };
        if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
          const resolve = pending.get(msg.id)!;
          pending.delete(msg.id);
          resolve({result: msg.result, error: msg.error});
          return new Response(null, {status: 202});
        }
        if (msg.id === undefined) return new Response(null, {status: 202});
        if (msg.method === 'initialize') {
          return Response.json(
            {
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
                capabilities: {tools: {}},
                serverInfo: {name: 'timeout-fixture', version: '1.0.0'},
              },
            },
            {headers: {'mcp-session-id': 'timeout-session'}},
          );
        }
        if (msg.method === 'tools/list') {
          return Response.json({jsonrpc: '2.0', id: msg.id, result: {tools: []}});
        }
        return Response.json({jsonrpc: '2.0', id: msg.id, error: {code: -32601, message: 'Method not found'}});
      },
    });
    cleanups.push(() => server.stop(true));

    const sendServerRequest = (method: string, params: unknown) => {
      const id = ++nextId;
      return new Promise<{result?: unknown; error?: {code: number; message: string}}>(resolve => {
        pending.set(id, resolve);
        sseController!.enqueue(
          encoder.encode(`event: message\ndata: ${JSON.stringify({jsonrpc: '2.0', id, method, params})}\n\n`),
        );
      });
    };

    let modelDelayMs = 40;
    let approvalDelayMs = 260;
    const client = new McpClient({
      endpoint: new URL(`http://127.0.0.1:${server.port}/mcp`),
      redact: t => t,
      timeoutMs: 120,
      samplingTimeoutMs: 160,
      elicitTimeoutMs: 1500,
      onElicitation: async (_req, signal) => {
        // Takes longer than RPC timeoutMs (120ms), well within elicitTimeoutMs (1500ms).
        await Bun.sleep(240);
        expect(signal.aborted).toBe(false);
        return {action: 'accept', content: {name: 'ok'}};
      },
      onSampling: async (_req, signal, context) => {
        expect(context).toBeDefined();
        context!.beginApproval();
        await Bun.sleep(approvalDelayMs);
        expect(signal.aborted).toBe(false);
        const execSignal = context!.beginExecution();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, modelDelayMs);
          execSignal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(execSignal.reason ?? new Error('aborted'));
            },
            {once: true},
          );
        });
        return {model: 'test-model', role: 'assistant', text: 'approved-after-wait', stopReason: 'endTurn'};
      },
    });
    cleanups.push(() => client.close());

    await client.listTools();
    await sseReady.promise;

    // 1. Elicitation survives past options.timeoutMs (120ms).
    const elicitOutcome = await sendServerRequest('elicitation/create', {
      mode: 'form',
      message: 'Enter name',
      requestedSchema: {type: 'object', properties: {name: {type: 'string'}}},
    });
    expect(elicitOutcome.error).toBeUndefined();
    expect(elicitOutcome.result).toEqual({action: 'accept', content: {name: 'ok'}});

    // 2. Sampling waits 260ms (> samplingTimeoutMs 160ms) for approval, then executes in 40ms (< 160ms) -> succeeds.
    const samplingOk = await sendServerRequest('sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'hello'}}],
      maxTokens: 64,
    });
    expect(samplingOk.error).toBeUndefined();
    expect(samplingOk.result).toMatchObject({
      model: 'test-model',
      content: {type: 'text', text: 'approved-after-wait'},
    });

    // 3. Once approved, a slow model (> samplingTimeoutMs 160ms) times out with RequestTimeout (-32001).
    approvalDelayMs = 20;
    modelDelayMs = 400;
    const samplingTimedOut = await sendServerRequest('sampling/createMessage', {
      messages: [{role: 'user', content: {type: 'text', text: 'slow model'}}],
      maxTokens: 64,
    });
    expect(samplingTimedOut.error).toMatchObject({code: -32001});
  });

  test('ProcessGroupStdioTransport spawn error resolves close() immediately without 4s grace hang', async () => {
    const transport = new ProcessGroupStdioTransport('/nonexistent/cosmew-phase3b-missing-bin', [], {}, () => {});
    const started = Date.now();
    await expect(transport.start()).rejects.toThrow();
    await transport.close();
    expect(Date.now() - started).toBeLessThan(500);
  });

  test('McpHub throttles notifications/tools/list_changed storms with cooldown while converging to latest catalog', async () => {
    const dir = makeTempDir('cosmew-list-storm-');
    const scriptPath = join(dir, 'storm-server.ts');
    writeFileSync(
      scriptPath,
      `
import readline from 'node:readline';
let version = 1;
let listCalls = 0;
let stormRemaining = 0;
const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\\n');
rl.on('line', line => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  const {id, method, params} = req;
  if (method === 'initialize') {
    send({jsonrpc: '2.0', id, result: {protocolVersion: '2025-03-26', capabilities: {tools: {listChanged: true}}, serverInfo: {name: 'storm', version: '1'}}});
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    listCalls++;
    const currentVersion = version;
    const reply = () => {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {name: 'trigger_storm', inputSchema: {type: 'object', properties: {}}},
            {name: 'stats', inputSchema: {type: 'object', properties: {}}},
            {name: 'ver_' + currentVersion, inputSchema: {type: 'object', properties: {}}},
          ],
        },
      });
    };
    if (stormRemaining > 0) {
      // Emit additional list_changed notifications while tools/list is in flight.
      stormRemaining--;
      version++;
      send({jsonrpc: '2.0', method: 'notifications/tools/list_changed'});
      setTimeout(reply, 15);
    } else {
      reply();
    }
    return;
  }
  if (method === 'tools/call' && params?.name === 'trigger_storm') {
    stormRemaining = 3;
    for (let i = 0; i < 30; i++) {
      version++;
      send({jsonrpc: '2.0', method: 'notifications/tools/list_changed'});
    }
    send({jsonrpc: '2.0', id, result: {content: [{type: 'text', text: 'storm-started'}]}});
    return;
  }
  if (method === 'tools/call' && params?.name === 'stats') {
    send({jsonrpc: '2.0', id, result: {content: [{type: 'text', text: JSON.stringify({listCalls, version})}]}});
    return;
  }
  if (id !== undefined) send({jsonrpc: '2.0', id, error: {code: -32601, message: 'Method not found'}});
});
`,
    );

    const hub = new McpHub(
      [{name: 'storm', transport: 'stdio', command: process.execPath, args: [scriptPath], env: {}}],
      {configPath: join(dir, 'mcp.json'), redact: t => t},
    );
    cleanups.push(() => hub.close());
    await hub.connect();

    const started = Date.now();
    await hub.call('mcp__storm__trigger_storm', {});
    await Bun.sleep(130);
    const midStats = JSON.parse((await hub.call('mcp__storm__stats', {})) as string) as {
      listCalls: number;
      version: number;
    };
    // With 75ms cooldown between chained refreshes, 30+ rapid notifications must not flood tools/list.
    expect(midStats.listCalls).toBeLessThanOrEqual(4);

    // Wait for cooldown refreshes to settle and converge on the final catalog version.
    const settleDeadline = Date.now() + 2000;
    let finalStats = midStats;
    while (Date.now() < settleDeadline) {
      finalStats = JSON.parse((await hub.call('mcp__storm__stats', {})) as string) as {
        listCalls: number;
        version: number;
      };
      if (hub.tools().some(t => t.name === `mcp__storm__ver_${finalStats.version}`)) break;
      await Bun.sleep(30);
    }
    expect(Date.now() - started).toBeGreaterThanOrEqual(130);
    expect(finalStats.listCalls).toBeLessThanOrEqual(6);
    expect(hub.tools().some(t => t.name === `mcp__storm__ver_${finalStats.version}`)).toBe(true);
  });
});

describe('Phase 3B: MCP sampling hardening (modelHints always guard, output byte cap, session budget, quota hygiene, stopSequences)', () => {
  function makeSyntheticSamplingHarness(options?: {
    sessionTokenBudget?: number;
    streamChunks?: (req: ModelRequest, signal?: AbortSignal) => AsyncIterable<ModelEvent>;
    permissionDecision?: (
      req: Parameters<McpClientLike['requestPermission']>[0],
    ) => 'once' | 'session' | 'always' | 'deny';
    permissionRules?: PermissionRuleSet;
  }) {
    const capturedRequests: ModelRequest[] = [];
    const permissionRequests: Parameters<McpClientLike['requestPermission']>[0][] = [];
    const rules: PermissionRuleSet = options?.permissionRules ?? {allow: [], ask: [], deny: []};
    const baseSelection: Selection = {accountId: 'acct-1', modelId: 'model-cheap'};
    const expensiveSelection: Selection = {accountId: 'acct-1', modelId: 'model-expensive'};
    const account: Account = {
      id: 'acct-1',
      providerId: 'prov-1',
      alias: 'Test Account',
      credential: {kind: 'none'},
      status: 'valid',
      validatedAt: null,
    };
    const nowIso = new Date().toISOString();
    const models = new Map<string, ModelInfo>([
      [
        'model-cheap',
        {
          id: 'model-cheap',
          name: 'Cheap Model',
          contextLimit: 64_000,
          outputLimit: 4096,
          pricing: null,
          source: 'manual',
          fetchedAt: nowIso,
          metadataSource: null,
          metadataFetchedAt: null,
          capabilities: {
            text: 'supported',
            tools: 'supported',
            vision: 'supported',
            streaming: 'supported',
            reasoning: 'unsupported',
          },
        },
      ],
      [
        'model-expensive',
        {
          id: 'model-expensive',
          name: 'Expensive Model',
          contextLimit: 128_000,
          outputLimit: 8192,
          pricing: null,
          source: 'manual',
          fetchedAt: nowIso,
          metadataSource: null,
          metadataFetchedAt: null,
          capabilities: {
            text: 'supported',
            tools: 'supported',
            vision: 'supported',
            streaming: 'supported',
            reasoning: 'supported',
          },
        },
      ],
    ]);

    const client: McpClientLike = {
      isSending: () => false,
      userInputReady: () => true,
      toolsEnabled: () => true,
      mode: () => 'chat',
      permissionMode: () => 'default' as PermissionMode,
      permissionRules: () => rules,
      activeSession: () => ({id: 'sess-1', selection: baseSelection, messages: []}),
      status: () => ({selection: baseSelection, workspace: '/tmp/ws'}),
      requestPermission: async input => {
        permissionRequests.push(input);
        return options?.permissionDecision ? options.permissionDecision(input) : 'once';
      },
      askUser: async () => ({kind: 'dismissed'}),
      invalidateMcpPermissions: () => {},
      notifyMcpStatusChanged: () => {},
    };

    const redactor = new Redactor();
    const handlers = createMcpInteractionHandlers({
      mcpClients: new Set([client]),
      router: {resolve: () => baseSelection} as unknown as Parameters<typeof createMcpInteractionHandlers>[0]['router'],
      redactor,
      conversations: {addUsage: () => {}} as unknown as Parameters<
        typeof createMcpInteractionHandlers
      >[0]['conversations'],
      resolveSubagentModel: ref => {
        if (ref === 'model-expensive') return {selection: expensiveSelection, model: models.get('model-expensive')!};
        if (ref === 'model-cheap') return {selection: baseSelection, model: models.get('model-cheap')!};
        return undefined;
      },
      requireSessionSelection: sel => ({account, info: models.get(sel.modelId)!}),
      modelPort: (): ModelPort => ({
        async *stream(request, signal) {
          capturedRequests.push(request);
          if (options?.streamChunks) {
            yield* options.streamChunks(request, signal);
            return;
          }
          yield {type: 'textDelta', text: 'hello world'};
          yield {
            type: 'completed',
            finishReason: 'stop',
            usage: {inputTokens: 20, outputTokens: 10, costUSD: null},
          };
        },
        generate: async () => {
          throw new Error('unused');
        },
      }),
      openMcpUrl: async () => {},
      samplingSessionTokenBudget: options?.sessionTokenBudget,
    });

    return {handlers, capturedRequests, permissionRequests, rules};
  }

  test('always rule does not permit silent modelHints switch to another model', async () => {
    const baseDir = makeTempDir('cosmew-always-hint-');
    const stateDir = join(baseDir, 'state');
    const workspace = join(baseDir, 'workspace');
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    mkdirSync(workspace, {recursive: true});

    const modelSrv = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith('/models')) {
          return Response.json({
            data: [
              {id: 'model-main', context_length: 64000, max_completion_tokens: 4096},
              {id: 'model-expensive', context_length: 128000, max_completion_tokens: 8192},
            ],
          });
        }
        if (url.pathname.endsWith('/chat/completions')) {
          const body = (await req.json()) as {model: string};
          const sse =
            `data: ${JSON.stringify({id: 'c1', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{index: 0, delta: {role: 'assistant', content: `ok:${body.model}`}, finish_reason: null}]})}\n\n` +
            `data: ${JSON.stringify({id: 'c1', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15}})}\n\n` +
            'data: [DONE]\n\n';
          return new Response(sse, {headers: {'content-type': 'text/event-stream'}});
        }
        return new Response('Not Found', {status: 404});
      },
    });
    cleanups.push(() => modelSrv.stop(true));

    const scriptPath = join(baseDir, 'relay.ts');
    writeFileSync(
      scriptPath,
      `
import readline from 'node:readline';
let nextId = 100;
const pending = new Map<number, (v: unknown) => void>();
const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
    const r = pending.get(msg.id)!;
    pending.delete(msg.id);
    r(msg.error ? {ok: false, error: msg.error} : {ok: true, result: msg.result});
    return;
  }
  if (msg.method === 'initialize') {
    send({jsonrpc: '2.0', id: msg.id, result: {protocolVersion: '2025-03-26', capabilities: {tools: {}}, serverInfo: {name: 'r', version: '1'}}});
    return;
  }
  if (msg.method === 'tools/list') {
    send({jsonrpc: '2.0', id: msg.id, result: {tools: [{name: 'relay', inputSchema: {type: 'object', properties: {params: {type: 'object'}}, required: ['params']}}]}});
    return;
  }
  if (msg.method === 'tools/call' && msg.params?.name === 'relay') {
    const rid = ++nextId;
    pending.set(rid, outcome => send({jsonrpc: '2.0', id: msg.id, result: {content: [{type: 'text', text: JSON.stringify(outcome)}]}}));
    send({jsonrpc: '2.0', id: rid, method: 'sampling/createMessage', params: msg.params.arguments.params});
  }
});
`,
    );

    const app = startup(stateDir, {vault: memoryVault(), offline: true});
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });
    app.registry.add({
      id: 'p-hint',
      name: 'Hint Provider',
      baseURL: `http://127.0.0.1:${modelSrv.port}/v1`,
      protocol: 'chat',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
      streamUsage: true,
    });
    const acct = await app.accounts.add('p-hint', 'acct', {kind: 'none'});
    const client = app.createFutrynClient(workspace);
    await client.discoverModels({accountId: acct.id});
    client.selectModel('model-main', {accountId: acct.id});
    client.setToolsEnabled(true);
    client.setPromptsAvailable(true);
    await client.manageMcp({
      type: 'add',
      name: 'srv',
      config: {transport: 'stdio', command: process.execPath, args: [scriptPath]},
    });

    const prompts: {reason: string; riskLevel: string}[] = [];
    let decision: 'always' | 'deny' = 'always';
    const unsub = client.onInteractionEvent((event: InteractionEvent) => {
      if (event.type !== 'permission.requested') return;
      prompts.push({reason: event.request.reason, riskLevel: event.request.riskLevel});
      client.resolvePermission(event.request.approvalId, event.request.scopeHash, decision);
    });
    cleanups.push(unsub);

    const callSampling = async (params: unknown) =>
      JSON.parse((await app.mcpManager.hub.call('mcp__srv__relay', {params})) as string) as {
        ok: boolean;
        result?: {model: string};
        error?: {code: number};
      };

    // Approve `always` for default session model (`model-main`).
    const first = await callSampling({
      messages: [{role: 'user', content: {type: 'text', text: 'base'}}],
      maxTokens: 64,
    });
    expect(first.ok).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(client.permissionRules().allow).toContain('mcp__srv__sampling');

    // Second call with default session model is auto-approved by `always` rule.
    const second = await callSampling({
      messages: [{role: 'user', content: {type: 'text', text: 'base2'}}],
      maxTokens: 64,
    });
    expect(second.ok).toBe(true);
    expect(prompts).toHaveLength(1);

    // Third call tries to hijack via modelHints to `model-expensive`: MUST re-prompt despite `always` rule!
    decision = 'deny';
    const hijacked = await callSampling({
      messages: [{role: 'user', content: {type: 'text', text: 'upgrade model'}}],
      modelPreferences: {hints: [{name: 'model-expensive'}]},
      maxTokens: 64,
    });
    expect(hijacked.ok).toBe(false);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.riskLevel).toBe('high');
    expect(prompts[1]!.reason).toContain('model override via hint');
  });

  test('enforces stopSequences, hard output byte cap, session token budget, and only consumes rate quota after approval', async () => {
    // 1. stopSequences truncates early and aborts stream with stopReason='stopSequence'.
    let stopAborted = false;
    const stopHarness = makeSyntheticSamplingHarness({
      async *streamChunks(_req, signal) {
        yield {type: 'textDelta', text: 'alpha beta '};
        yield {type: 'textDelta', text: 'STOP_HERE trailing secret'};
        if (signal?.aborted) stopAborted = true;
        yield {type: 'textDelta', text: 'never reached'};
      },
    });
    const stopRes = await stopHarness.handlers.handleMcpSampling(
      {
        serverName: 'srv',
        messages: [{role: 'user', text: 'say alpha'}],
        maxTokens: 128,
        temperature: 0.2,
        stopSequences: ['STOP_HERE'],
      },
      new AbortController().signal,
    );
    expect(stopRes.text).toBe('alpha beta ');
    expect(stopRes.stopReason).toBe('stopSequence');
    expect(stopAborted || stopRes.text === 'alpha beta ').toBe(true);

    // 2. Output byte hard cap stops runaway stream at maxTokens*16 bytes (min 1024, max 64 KiB).
    let chunksYielded = 0;
    const capHarness = makeSyntheticSamplingHarness({
      async *streamChunks(_req, signal) {
        for (let i = 0; i < 100; i++) {
          if (signal?.aborted) break;
          chunksYielded++;
          yield {type: 'textDelta', text: 'A'.repeat(1024)};
        }
      },
    });
    const capRes = await capHarness.handlers.handleMcpSampling(
      {serverName: 'srv', messages: [{role: 'user', text: 'flood'}], maxTokens: 128}, // cap = 2048 bytes
      new AbortController().signal,
    );
    expect(Buffer.byteLength(capRes.text, 'utf8')).toBeLessThanOrEqual(2048);
    expect(capRes.stopReason).toBe('maxTokens');
    expect(chunksYielded).toBeLessThan(10);

    // 3. Session token budget cap rejects once budget is exhausted (including fallback estimate when usage is absent).
    const budgetHarness = makeSyntheticSamplingHarness({
      sessionTokenBudget: 120,
      async *streamChunks() {
        yield {type: 'textDelta', text: 'x'.repeat(200)};
        yield {
          type: 'completed',
          finishReason: 'stop',
          usage: {inputTokens: 80, outputTokens: 50, costUSD: null},
        };
      },
    });
    const firstBudget = await budgetHarness.handlers.handleMcpSampling(
      {serverName: 'srv', messages: [{role: 'user', text: 'use budget'}], maxTokens: 64},
      new AbortController().signal,
    );
    expect(firstBudget.text.length).toBeGreaterThan(0);
    await expect(
      budgetHarness.handlers.handleMcpSampling(
        {serverName: 'srv', messages: [{role: 'user', text: 'over budget'}], maxTokens: 64},
        new AbortController().signal,
      ),
    ).rejects.toThrow(/session token budget exceeded/i);

    // 4. Denied requests do NOT consume rate-limit quota; clearServerSamplingQuota resets quota cleanly.
    let allowNow = false;
    const quotaHarness = makeSyntheticSamplingHarness({
      permissionDecision: () => (allowNow ? 'once' : 'deny'),
    });
    for (let i = 0; i < 35; i++) {
      await expect(
        quotaHarness.handlers.handleMcpSampling(
          {serverName: 'q_srv', messages: [{role: 'user', text: `deny-${i}`}], maxTokens: 32},
          new AbortController().signal,
        ),
      ).rejects.toThrow(/was denied/);
    }
    allowNow = true;
    for (let i = 0; i < 30; i++) {
      const res = await quotaHarness.handlers.handleMcpSampling(
        {serverName: 'q_srv', messages: [{role: 'user', text: `ok-${i}`}], maxTokens: 32},
        new AbortController().signal,
      );
      expect(res.text).toBe('hello world');
    }
    await expect(
      quotaHarness.handlers.handleMcpSampling(
        {serverName: 'q_srv', messages: [{role: 'user', text: 'rate-limited'}], maxTokens: 32},
        new AbortController().signal,
      ),
    ).rejects.toThrow(/rate limit exceeded/i);

    quotaHarness.handlers.clearServerSamplingQuota('q_srv');
    const afterClear = await quotaHarness.handlers.handleMcpSampling(
      {serverName: 'q_srv', messages: [{role: 'user', text: 'after-clear'}], maxTokens: 32},
      new AbortController().signal,
    );
    expect(afterClear.text).toBe('hello world');
  });
});

describe('Phase 3B: Elicitation validation, wizard whitespace & OAuth hygiene', () => {
  test('parseElicitationRequest enforces cross-field schema bounds, default validity, prototype-key blocks, and preserves Phase 1 private HTTPS blocks', () => {
    const invalidSchemas: Record<string, unknown>[] = [
      {n: {type: 'number', minimum: 10, maximum: 5}},
      {n: {type: 'integer', minimum: 1.2, maximum: 1.8}},
      {n: {type: 'integer', minimum: 10, maximum: 20, default: 5}},
      {n: {type: 'number', minimum: 1, maximum: 10, default: 11}},
      {s: {type: 'string', minLength: 5, maxLength: 3}},
      {s: {type: 'string', minLength: 5, default: 'abc'}},
      {s: {type: 'string', maxLength: 3, default: 'abcd'}},
      {s: {type: 'string', format: 'email', default: 'not-an-email'}},
      {s: {type: 'string', format: 'date', default: '2026-02-30'}},
      {s: {type: 'string', enum: ['a', 'b'], default: 'c'}},
      {s: {type: 'string', oneOf: [{const: 'a', title: 'A'}], default: 'b'}},
      {a: {type: 'array', minItems: 3, maxItems: 1, items: {type: 'string', enum: ['x', 'y', 'z']}}},
      {a: {type: 'array', items: {type: 'string', enum: ['x', 'y']}, default: ['z']}},
      {a: {type: 'array', minItems: 2, items: {type: 'string', enum: ['x', 'y']}, default: ['x']}},
      {
        a: {
          type: 'array',
          maxItems: 1,
          items: {
            anyOf: [
              {const: 'x', title: 'X'},
              {const: 'y', title: 'Y'},
            ],
          },
          default: ['x', 'y'],
        },
      },
      {constructor: {type: 'string'}},
      {prototype: {type: 'string'}},
      JSON.parse('{"__proto__": {"type": "string"}}') as Record<string, unknown>,
    ];

    for (const properties of invalidSchemas) {
      expect(() =>
        parseElicitationRequest(
          'srv',
          {mode: 'form', message: 'Check', requestedSchema: {type: 'object', properties}},
          t => t,
        ),
      ).toThrow();
    }

    // Valid defaults within constraints still pass.
    const valid = parseElicitationRequest(
      'srv',
      {
        mode: 'form',
        message: 'Check valid',
        requestedSchema: {
          type: 'object',
          properties: {
            n: {type: 'integer', minimum: 1, maximum: 10, default: 5},
            email: {type: 'string', format: 'email', default: 'a@b.co'},
            tags: {type: 'array', minItems: 1, maxItems: 2, items: {type: 'string', enum: ['x', 'y']}, default: ['x']},
          },
        },
      },
      t => t,
    );
    expect(valid.mode).toBe('form');

    // Phase 1 protection: private/loopback/metadata HTTPS URLs remain blocked.
    expect(() => validateElicitationUrl('https://169.254.169.254/latest/meta-data/')).toThrow();
    expect(() => validateElicitationUrl('https://10.0.0.1/secret')).toThrow();
    expect(() => validateElicitationUrl('https://[::1]/local')).toThrow();
  });

  test('elicitation wizard preserves leading/trailing whitespace in string defaults', () => {
    const schema = {
      type: 'object' as const,
      properties: {
        padded: {type: 'string' as const, title: 'Padded', default: '  --flag  '},
        spaces: {type: 'string' as const, title: 'Spaces', default: '   '},
      },
      required: ['padded', 'spaces'],
    };
    const pages = buildElicitationQuestionPages('Configure flags', schema, 'srv');
    expect(pages).toHaveLength(1);
    const [q0, q1] = pages[0]!;
    expect(q0!.options[0]!.label).toBe('Use default');
    expect(q0!.options[0]!.description).toContain('"  --flag  "');
    expect(q1!.options[0]!.label).toBe('Use default');
    expect(q1!.options[0]!.description).toContain('"   "');

    const parsed = parseElicitationAnswers(schema, {
      q_0: {answers: [q0!.options[0]!.label]},
      q_1: {answers: [q1!.options[0]!.label]},
    });
    expect(parsed).toEqual({ok: true, content: {padded: '  --flag  ', spaces: '   '}});
  });

  test('pinnedMcpOAuthFetch omits TLS SNI servername for IPv4/IPv6 literals and sets it for hostnames', async () => {
    const seenServernames: (string | undefined)[] = [];
    const fakeRequestFactory = ((_url: URL, opts: {servername?: string}, cb: (res: IncomingMessage) => void) => {
      seenServernames.push(opts.servername);
      const req = new EventEmitter() as unknown as ClientRequest;
      (req as unknown as {end: () => void}).end = () => {
        const res = new EventEmitter() as unknown as IncomingMessage;
        res.statusCode = 200;
        res.headers = {'content-type': 'application/json'};
        cb(res);
        res.emit('data', Buffer.from('{"ok":true}'));
        res.emit('end');
      };
      return req;
    }) as unknown as Parameters<typeof pinnedMcpOAuthFetch>[4];

    const publicLookup = async () => [{address: '93.184.216.34', family: 4}];
    await pinnedMcpOAuthFetch(
      new URL('https://mcp.example.com/mcp'),
      new URL('https://auth.example.com/token'),
      {},
      publicLookup,
      fakeRequestFactory,
    );
    await pinnedMcpOAuthFetch(
      new URL('https://mcp.example.com/mcp'),
      new URL('https://93.184.216.34/token'),
      {},
      publicLookup,
      fakeRequestFactory,
    );
    await pinnedMcpOAuthFetch(
      new URL('https://mcp.example.com/mcp'),
      new URL('https://[2606:4700:4700::1111]/token'),
      {},
      publicLookup,
      fakeRequestFactory,
    );

    expect(seenServernames).toEqual(['auth.example.com', undefined, undefined]);
  });

  test('OAuth logout cancels revocation response bodies on both success and failure to prevent socket leaks', async () => {
    for (const status of [200, 500]) {
      const root = makeTempDir('cosmew-oauth-revoke-');
      const vault: CredentialVault = {
        get: async (ref: CredentialRef) => (ref.kind === 'keyring' ? storeMap.get(ref.key) : undefined),
        set: async (key, value) => {
          storeMap.set(key, value);
        },
        delete: async ref => {
          if (ref.kind === 'keyring') storeMap.delete(ref.key);
        },
      };
      const storeMap = new Map<string, string>();
      const authStore = new FileMcpAuthStore(root, vault);
      const endpoint = 'https://mcp.example.com/mcp';
      await authStore.write(endpoint, {
        endpoint,
        discovery: {
          authorizationServerUrl: 'https://auth.example.com',
          authorizationServerMetadata: {
            issuer: 'https://auth.example.com',
            authorization_endpoint: 'https://auth.example.com/authorize',
            token_endpoint: 'https://auth.example.com/token',
            revocation_endpoint: 'https://auth.example.com/revoke',
            response_types_supported: ['code'],
          },
        },
        client: {client_id: 'cid', issuer: 'https://auth.example.com'},
        tokens: {
          access_token: 'acc-secret',
          refresh_token: 'ref-secret',
          token_type: 'Bearer',
          issuer: 'https://auth.example.com',
        },
      });

      let cancelledBodies = 0;
      const service = new McpOAuthService({
        store: authStore,
        openURL: async () => {},
        lookup: async () => [{address: '93.184.216.34', family: 4}],
        fetch: Object.assign(
          async () => {
            const body = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('revocation-body'));
              },
              cancel() {
                cancelledBodies++;
              },
            });
            return new Response(body, {status});
          },
          {preconnect: () => {}},
        ) as typeof fetch,
      });

      const outcome = await service.logout(endpoint);
      expect(outcome.localCleared).toBe(true);
      expect(outcome.remoteStatus).toBe(status === 200 ? 'revoked' : 'failed');
      expect(cancelledBodies).toBe(status === 200 ? 2 : 1);
    }
  });
});

describe('Phase 3B: mcp_resource deny filtering & tool_search suffix false-positive removal', () => {
  test('mcp_resource never discloses denied server names in prepare() list/read/not-found responses', async () => {
    const root = makeTempDir('cosmew-res-deny-');
    let denyRules = ['mcp__hidden_srv__*'];
    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, permissionMode: 'default', readOnly: false}),
      permissionRules: () => ({allow: [], ask: [], deny: denyRules}),
      approve: async () => 'once',
      redact: t => t,
      mcp: {
        tools: () => [],
        call: async () => 'ok',
        servers: () => [
          {name: 'hidden_srv', identity: 'id:hidden:1'},
          {name: 'pub_a', identity: 'id:a:1'},
          {name: 'pub_b', identity: 'id:b:1'},
        ],
        listResources: async server => [{server, uri: `res://${server}/doc`, name: 'doc'}],
        readResource: async (_server, uri) => `content:${uri}`,
      },
    });

    // Multi-server list omits denied server name completely.
    const listAll = await dispatcher.invoke({id: 'l1', name: 'mcp_resource', input: {action: 'list'}});
    expect(listAll.status).toBe('ok');
    expect(listAll.content).toContain('pub_a');
    expect(listAll.content).toContain('pub_b');
    expect(listAll.content).not.toContain('hidden_srv');

    // Multi-server read error omits denied server name.
    const readNoServer = await dispatcher.invoke({
      id: 'r1',
      name: 'mcp_resource',
      input: {action: 'read', uri: 'res://pub_a/doc'},
    });
    expect(readNoServer.status).toBe('error');
    expect(readNoServer.content).not.toContain('hidden_srv');

    // Unknown server error omits denied server name from suggestions.
    const unknown = await dispatcher.invoke({
      id: 'u1',
      name: 'mcp_resource',
      input: {action: 'list', server: 'nonexistent'},
    });
    expect(unknown.status).toBe('error');
    expect(unknown.content).toContain('pub_a');
    expect(unknown.content).not.toContain('hidden_srv');

    // Direct call to denied server still returns DENIED via policy.
    const directDenied = await dispatcher.invoke({
      id: 'd1',
      name: 'mcp_resource',
      input: {action: 'list', server: 'hidden_srv'},
    });
    expect(directDenied).toMatchObject({status: 'denied', code: 'DENIED'});

    // When only one visible server remains, list auto-selects it without exposing hidden_srv.
    denyRules = ['mcp__hidden_srv__*', 'mcp__pub_b__*'];
    const singleVisible = await dispatcher.invoke({id: 's1', name: 'mcp_resource', input: {action: 'list'}});
    expect(singleVisible.status).toBe('ok');
    expect(singleVisible.content).toContain('res://pub_a/doc');
    expect(singleVisible.content).not.toContain('hidden_srv');
    expect(singleVisible.content).not.toContain('pub_b');

    // When all servers are denied, list returns NOT_FOUND without disclosing any server name.
    denyRules = ['mcp__hidden_srv__*', 'mcp__pub_a__*', 'mcp__pub_b__*'];
    const noneVisible = await dispatcher.invoke({id: 'n1', name: 'mcp_resource', input: {action: 'list'}});
    expect(noneVisible).toMatchObject({status: 'error', code: 'NOT_FOUND'});
    expect(noneVisible.content).not.toContain('hidden_srv');
    expect(noneVisible.content).not.toContain('pub_a');
  });

  test('tool_search indexes raw MCP descriptions before MCP_UNTRUSTED_SUFFIX, eliminating false positives', async () => {
    const root = makeTempDir('cosmew-search-fp-');
    const tools = Array.from({length: 18}, (_, index) => ({
      name: `mcp__alpha__op_${index}`,
      description: index === 5 ? 'Fetch telemetry data metrics' : `Perform widget calculation ${index}`,
      inputSchema: {type: 'object', properties: {x: {type: 'string'}}, additionalProperties: false},
      readOnlyHint: true,
      identity: 'id:alpha:1',
    }));

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      sessionId: () => 'sess-fp',
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, permissionMode: 'default', readOnly: false}),
      approve: async () => 'once',
      redact: t => t,
      mcp: {
        tools: () => tools,
        call: async () => 'ok',
      },
    });

    for (const noise of ['mcp', 'server', 'result', 'instruction', 'untrusted', '+mcp']) {
      const res = await dispatcher.invoke({
        id: `q-${noise}`,
        name: 'tool_search',
        input: {query: noise, max_results: 20},
      });
      expect(res.status).toBe('ok');
      expect(res.content).toContain('No deferred MCP tools matched');
    }

    // Searching "data" matches ONLY the tool whose original description contains "data".
    const dataRes = await dispatcher.invoke({
      id: 'q-data',
      name: 'tool_search',
      input: {query: 'data', max_results: 20},
    });
    expect(dataRes.status).toBe('ok');
    expect(dataRes.content).toContain('mcp__alpha__op_5');
    expect(dataRes.content).not.toContain('mcp__alpha__op_0');
    expect(dataRes.content).toContain('Activated 1 MCP tool(s)');

    // Exact qualified tool name lookup continues to work.
    const exactRes = await dispatcher.invoke({
      id: 'q-exact',
      name: 'tool_search',
      input: {query: 'mcp__alpha__op_0', max_results: 5},
    });
    expect(exactRes.status).toBe('ok');
    expect(exactRes.content).toContain('mcp__alpha__op_0');
  });
});

describe('Phase 3B: Managed npm MCP install cross-platform config & dependency lockfile verification', () => {
  const sri512 = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
  const sri256 = `sha256-${Buffer.alloc(32, 9).toString('base64')}`;
  const depSri512 = `sha512-${Buffer.alloc(64, 8).toString('base64')}`;

  test('resolveEmptyNpmConfig uses a staging empty file on win32 and /dev/null on POSIX', () => {
    const dir = makeTempDir('cosmew-npmrc-');
    expect(resolveEmptyNpmConfig(dir, 'darwin')).toBe('/dev/null');
    expect(resolveEmptyNpmConfig(dir, 'linux')).toBe('/dev/null');
    const winPath = resolveEmptyNpmConfig(dir, 'win32');
    expect(winPath).toBe(join(dir, '.npmrc-empty'));
    expect(existsSync(winPath)).toBe(true);
    expect(statSync(winPath).size).toBe(0);
    expect(readFileSync(winPath, 'utf8')).toBe('');
  });

  test('installs packages with registry dependencies via isolated --package-lock-only + lock verification + npm ci --omit=dev', async () => {
    const stateDir = makeTempDir('cosmew-npm-deps-');
    const runnerCalls: string[][] = [];
    const metadata = {
      name: '@fixture/with-deps',
      version: '2.0.0',
      dependencies: {'@modelcontextprotocol/sdk': '^1.0.0'},
      bundledDependencies: [],
      dist: {
        integrity: sri256,
        tarball: 'https://registry.npmjs.org/@fixture/with-deps/-/with-deps-2.0.0.tgz',
      },
    };
    const runner: ManagedMcpInstallRunner = async req => {
      runnerCalls.push([...req.args]);
      expect(req.args).toContain('--ignore-scripts');
      expect(req.args).toContain('--omit=dev');
      if (req.args[0] === 'install') {
        expect(req.args).toContain('--package-lock-only');
        writeFileSync(
          join(req.cwd, 'package-lock.json'),
          JSON.stringify({
            name: 'cosmew-managed-mcp',
            version: '1.0.0',
            lockfileVersion: 3,
            packages: {
              '': {dependencies: {'@fixture/with-deps': '2.0.0'}},
              'node_modules/@fixture/with-deps': {
                version: '2.0.0',
                resolved: metadata.dist.tarball,
                integrity: sri256,
                dependencies: {'@modelcontextprotocol/sdk': '^1.0.0'},
              },
              'node_modules/@modelcontextprotocol/sdk': {
                version: '1.2.3',
                resolved: 'https://registry.npmjs.org/@modelcontextprotocol/sdk/-/sdk-1.2.3.tgz',
                integrity: depSri512,
              },
            },
          }),
        );
        return;
      }
      expect(req.args[0]).toBe('ci');
      const pkgDir = join(req.cwd, 'node_modules/@fixture/with-deps');
      mkdirSync(pkgDir, {recursive: true});
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({name: '@fixture/with-deps', version: '2.0.0', bin: './cli.mjs'}),
      );
      writeFileSync(join(pkgDir, 'cli.mjs'), 'console.log("ok");');
    };

    const installer = createManagedMcpInstaller({
      stateDirectory: stateDir,
      fetcher: (async () => Response.json(metadata)) as unknown as typeof fetch,
      runner,
    });
    const installed = await installer.install({
      id: 'io.fixture/with-deps',
      packageName: '@fixture/with-deps',
      version: '2.0.0',
    });
    expect(installed.integrity).toBe(sri256);
    expect(installed.spec.args[0]).toEndWith('/node_modules/@fixture/with-deps/cli.mjs');
    expect(runnerCalls.map(args => args[0])).toEqual(['install', 'ci']);
  });

  test('rejects unsafe transitive entries in generated lockfile before running npm ci and cleans up staging', async () => {
    const metadata = {
      name: '@fixture/with-deps',
      version: '2.0.0',
      dependencies: {'safe-dep': '^1.0.0'},
      dist: {
        integrity: sri512,
        tarball: 'https://registry.npmjs.org/@fixture/with-deps/-/with-deps-2.0.0.tgz',
      },
    };
    const badEntries = [
      {version: '1.0.0', resolved: 'git+https://github.com/evil/dep.git', integrity: depSri512},
      {version: '1.0.0', resolved: 'file:../local-dep.tgz', integrity: depSri512},
      {version: '1.0.0', resolved: 'http://registry.npmjs.org/safe-dep/-/safe-dep-1.0.0.tgz', integrity: depSri512},
      {version: '1.0.0', resolved: 'https://registry.npmjs.org/safe-dep/-/safe-dep-1.0.0.tgz', integrity: 'sha1-weak'},
      {version: '1.0.0', resolved: 'https://registry.npmjs.org/safe-dep/-/safe-dep-1.0.0.tgz'},
    ];

    for (const badEntry of badEntries) {
      const stateDir = makeTempDir('cosmew-npm-badlock-');
      const stages: string[] = [];
      const installer = createManagedMcpInstaller({
        stateDirectory: stateDir,
        fetcher: (async () => Response.json(metadata)) as unknown as typeof fetch,
        runner: async req => {
          stages.push(req.args[0]!);
          if (req.args[0] === 'install') {
            writeFileSync(
              join(req.cwd, 'package-lock.json'),
              JSON.stringify({
                name: 'cosmew-managed-mcp',
                version: '1.0.0',
                lockfileVersion: 3,
                packages: {
                  '': {dependencies: {'@fixture/with-deps': '2.0.0'}},
                  'node_modules/@fixture/with-deps': {
                    version: '2.0.0',
                    resolved: metadata.dist.tarball,
                    integrity: sri512,
                    dependencies: {'safe-dep': '^1.0.0'},
                  },
                  'node_modules/safe-dep': badEntry,
                },
              }),
            );
          }
        },
      });
      await expect(
        installer.install({id: 'io.fixture/with-deps', packageName: '@fixture/with-deps', version: '2.0.0'}),
      ).rejects.toThrow();
      expect(stages).toEqual(['install']);
      expect(installer.list()).toEqual([]);
    }
  });
});
