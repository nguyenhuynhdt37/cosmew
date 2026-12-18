import {
  FutrynError,
  modelSchema,
  providerSchema,
  type Account,
  type CommandRuntime,
  type ModelEvent,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type ToolPort,
  type Usage,
} from '@cosmew/contracts';
import {COMPACTION_PROMPT, Conversation} from '@cosmew/core';
import {loadHostModelRouting} from '@cosmew/models';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {Redactor} from '@cosmew/security';
import {afterEach, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {HostConfigStore} from '../../apps/cli/src/config/host-config-store';
import {ProviderHookPromptEvaluator} from '../../apps/cli/src/hooks/evaluators';
import type {EphemeralTasksDeps} from '../../apps/cli/src/runtime/ephemeral/model-routing';
import {runGenerateSessionTitle} from '../../apps/cli/src/runtime/ephemeral/session-title';
import {ProviderGoalEvaluator} from '../../apps/cli/src/runtime/goal-evaluator';
import {memoryVault, scriptedView} from '../fixtures';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const USAGE: Usage = {inputTokens: 40, outputTokens: 20, costUSD: null};

const stubCommands: CommandRuntime = {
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
  async run() {
    return {kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 1};
  },
};

function writeHostConfig(stateDir: string, toml: string): void {
  const path = join(stateDir, 'config.toml');
  writeFileSync(path, toml, {mode: 0o600});
  chmodSync(path, 0o600);
}

function sseChatResponse(
  model: string,
  reply: {text?: string; calls?: {id: string; name: string; input: unknown}[]},
  counter: number,
  usage = {prompt_tokens: 15, completion_tokens: 8, total_tokens: 23},
): Response {
  const base = {id: `chunk-${counter}`, object: 'chat.completion.chunk', created: 123, model};
  const toolCalls = reply.calls?.map((c, index) => ({
    index,
    id: c.id,
    type: 'function',
    function: {name: c.name, arguments: JSON.stringify(c.input)},
  }));
  const packets = [
    {
      ...base,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            ...(reply.text !== undefined ? {content: reply.text} : {}),
            ...(toolCalls?.length ? {tool_calls: toolCalls} : {}),
          },
          finish_reason: null,
        },
      ],
    },
    {
      ...base,
      choices: [{index: 0, delta: {}, finish_reason: toolCalls?.length ? 'tool_calls' : 'stop'}],
      usage,
    },
  ];
  return new Response(packets.map(p => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: {'content-type': 'text/event-stream'},
  });
}

async function createRoutingApp(options: {
  configToml?: string;
  repoConfigToml?: string;
  models: Array<{id: string; tools?: boolean; contextLength?: number}>;
  primaryModel?: string;
  onStream: (
    request: {
      model: string;
      body: Record<string, unknown>;
      system: string;
      user: string[];
      results: {name?: string; content: string}[];
    },
    signal?: AbortSignal,
  ) => Response | Promise<Response>;
}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-routing-')));
  cleanups.push(() => rmSync(root, {recursive: true, force: true}));
  const project = join(root, 'project');
  const home = join(root, 'home');
  const state = join(home, '.cosmew');
  mkdirSync(project, {recursive: true});
  mkdirSync(state, {recursive: true, mode: 0o700});

  if (options.configToml !== undefined) writeHostConfig(state, options.configToml);
  if (options.repoConfigToml !== undefined) {
    mkdirSync(join(project, '.cosmew'), {recursive: true});
    writeFileSync(join(project, '.cosmew', 'config.toml'), options.repoConfigToml);
    writeFileSync(join(project, 'config.toml'), options.repoConfigToml);
  }

  const fetchFixture = (async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'GET') {
      return Response.json({
        data: options.models.map(m => ({
          id: m.id,
          context_length: m.contextLength ?? 128_000,
          supported_parameters: m.tools === false ? [] : ['tools'],
        })),
      });
    }
    const body = (await request.json()) as Record<string, unknown>;
    const model = String(body.model ?? '');
    const view = scriptedView('chat', body);
    const messages = Array.isArray(body.messages) ? (body.messages as Array<{role?: string; content?: unknown}>) : [];
    const user = messages
      .filter(m => m.role === 'user')
      .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
    return await options.onStream(
      {model, body, system: view.system, user, results: view.results},
      init?.signal ?? undefined,
    );
  }) as typeof globalThis.fetch;

  const app = startup(state, {
    permissions: {mode: 'acceptEdits'},
    vault: memoryVault(),
    fetch: fetchFixture,
    skillsHome: home,
    memoriesHome: home,
    commands: () => stubCommands,
  });
  cleanups.push(async () => {
    await app.shutdownCommands();
    app.db.close();
  });

  app.registry.add(
    providerSchema.parse({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.invalid/v1',
      auth: 'none',
      catalog: 'openai',
      requestMaxRetries: 0,
      metadataVersion: 1,
    }),
  );
  const account = await app.accounts.add('fixture', 'main', {kind: 'none'});
  const client = app.createCosmewClient(project);
  await client.discoverModels();
  for (const model of options.models) {
    if (model.tools === false) app.catalog(account).markToolsUnsupported(model.id);
  }
  client.selectModel(options.primaryModel ?? options.models[0]!.id);
  client.setToolsEnabled(true);
  return {app, client, state, project};
}

// ---------------------------------------------------------------------------------------------
// 1. Config parsing, validation, diagnostics, and user-only trust boundary

test('loadHostModelRouting parses valid keys, trims values, and emits diagnostics for invalid types or unknown keys', () => {
  const valid = loadHostModelRouting(
    Bun.TOML.parse(`
      [model_routing]
      small_model = "  openai:gpt-5-mini  "
      compact = "anthropic/claude-haiku-4.5"
      title = "small-title-v1"
    `),
  );
  expect(valid).toEqual({
    smallModel: 'openai:gpt-5-mini',
    compact: 'anthropic/claude-haiku-4.5',
    title: 'small-title-v1',
    diagnostics: [],
  });

  const nonTable = loadHostModelRouting({model_routing: 'gpt-5-mini'});
  expect(nonTable.smallModel).toBeUndefined();
  expect(nonTable.diagnostics).toHaveLength(1);
  expect(nonTable.diagnostics[0]!.message).toContain('model_routing must be a table');

  const mixed = loadHostModelRouting(
    Bun.TOML.parse(`
      [model_routing]
      small_model = "gpt-5-mini"
      compact = 42
      title = "bad model with spaces"
      explore = "should-not-be-here"
    `),
  );
  expect(mixed.smallModel).toBe('gpt-5-mini');
  expect(mixed.compact).toBeUndefined();
  expect(mixed.title).toBeUndefined();
  const messages = mixed.diagnostics.map(d => d.message);
  expect(messages).toContain('model_routing.compact must be a valid model id.');
  expect(messages).toContain('model_routing.title must be a valid model id.');
  expect(messages).toContain('model_routing.explore is not a supported field.');
});

test('HostConfigStore reads [model_routing] strictly from stateDirectory/config.toml and ignores repository configs', async () => {
  const seenModels: string[] = [];
  let seq = 0;
  const {app, client, state} = await createRoutingApp({
    repoConfigToml: `
      [model_routing]
      small_model = "small-model"
      compact = "small-model"
      title = "small-model"
    `,
    models: [{id: 'main-model'}, {id: 'small-model'}],
    onStream: ({model}) => {
      seenModels.push(model);
      return sseChatResponse(model, {text: 'Repo config ignored cleanly'}, ++seq);
    },
  });

  const loaded = new HostConfigStore(state).load();
  expect(loaded.usable).toBe(true);
  expect(loaded.modelRouting).toEqual({});
  expect(app.hostConfigDiagnostics()).toEqual([]);

  for await (const _ of client.sendMessage('Hello world')) {
    /* drain */
  }
  seenModels.length = 0;
  await client.renameCurrentSession();
  expect(seenModels).toEqual(['main-model']);
});

test('HostConfigStore merges [model_routing] diagnostics into hostConfigDiagnostics without breaking valid keys', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-host-routing-diag-')));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  writeHostConfig(
    dir,
    `
      [model_routing]
      small_model = "gpt-5-mini"
      unknown_role = "gpt-5-nano"
      title = ""
    `,
  );
  const loaded = new HostConfigStore(dir).load();
  expect(loaded.usable).toBe(true);
  expect(loaded.modelRouting).toEqual({smallModel: 'gpt-5-mini'});
  expect(loaded.diagnostics.map(d => d.message)).toEqual([
    'model_routing.unknown_role is not a supported field.',
    'model_routing.title must be a valid model id.',
  ]);
});

// ---------------------------------------------------------------------------------------------
// 2. Session title generation precedence and safe fallbacks

test('generateSessionTitle follows title > small_model > main precedence and falls back on missing, error, or empty reply', async () => {
  let seq = 0;
  const titleRequests: string[] = [];
  let failTitleModel = false;
  let emptySmallModel = false;
  let abortInFlight: AbortController | undefined;

  const {client, state} = await createRoutingApp({
    configToml: `
      [model_routing]
      small_model = "small-model"
      title = "title-model"
    `,
    models: [{id: 'main-model'}, {id: 'small-model'}, {id: 'title-model'}],
    onStream: ({model, system}) => {
      const isTitle = system.includes('Generate a short descriptive title');
      if (isTitle) {
        titleRequests.push(model);
        if (model === 'title-model' && abortInFlight) {
          abortInFlight.abort();
          throw new DOMException('Aborted', 'AbortError');
        }
        if (model === 'title-model' && failTitleModel) {
          return new Response('upstream error', {status: 500});
        }
        if (model === 'small-model' && emptySmallModel) {
          return sseChatResponse(model, {text: '   '}, ++seq);
        }
        return sseChatResponse(model, {text: `Title from ${model}`}, ++seq);
      }
      return sseChatResponse(model, {text: 'Primary turn answer'}, ++seq);
    },
  });

  for await (const _ of client.sendMessage('Investigate routing precedence')) {
    /* drain */
  }

  // 1) Explicit title overrides small_model
  titleRequests.length = 0;
  expect(await client.renameCurrentSession()).toBe('Title from title-model');
  expect(titleRequests).toEqual(['title-model']);

  // 2) Provider failure on routed title model falls back cleanly to main-model
  failTitleModel = true;
  titleRequests.length = 0;
  expect(await client.renameCurrentSession()).toBe('Title from main-model');
  expect(titleRequests).toEqual(['title-model', 'main-model']);
  failTitleModel = false;

  // 3) Only small_model configured -> uses small-model
  writeHostConfig(state, `[model_routing]\nsmall_model = "small-model"\n`);
  titleRequests.length = 0;
  expect(await client.renameCurrentSession()).toBe('Title from small-model');
  expect(titleRequests).toEqual(['small-model']);

  // 4) Empty/whitespace response from small_model -> falls back cleanly to main-model
  emptySmallModel = true;
  titleRequests.length = 0;
  expect(await client.renameCurrentSession()).toBe('Title from main-model');
  expect(titleRequests).toEqual(['small-model', 'main-model']);
  emptySmallModel = false;

  // 5) Missing model in catalog -> falls back cleanly to main-model without error
  writeHostConfig(state, `[model_routing]\nsmall_model = "missing-model"\n`);
  titleRequests.length = 0;
  expect(await client.renameCurrentSession()).toBe('Title from main-model');
  expect(titleRequests).toEqual(['main-model']);

  // 6) User cancellation during routed title call does NOT fall back to main-model
  writeHostConfig(state, `[model_routing]\ntitle = "title-model"\n`);
  abortInFlight = new AbortController();
  titleRequests.length = 0;
  await expect(client.renameCurrentSession(undefined, abortInFlight.signal)).rejects.toThrow();
  expect(titleRequests).toEqual(['title-model']);
  abortInFlight = undefined;
});

test('runGenerateSessionTitle sizes maxOutputTokens for reasoning targets, selects low effort, and only falls back before output or usage', async () => {
  const makeTitleModelInfo = (overrides: Partial<ModelInfo> = {}): ModelInfo =>
    modelSchema.parse({
      id: 'title-model',
      name: 'Title Model',
      capabilities: {
        text: 'supported',
        tools: 'supported',
        streaming: 'supported',
        vision: 'unknown',
        reasoning: 'unsupported',
      },
      contextLimit: 128_000,
      outputLimit: 16_384,
      pricing: null,
      source: 'provider',
      fetchedAt: new Date(0).toISOString(),
      metadataSource: null,
      metadataFetchedAt: null,
      ...overrides,
    });

  const reasoningCaps = {
    text: 'supported' as const,
    tools: 'supported' as const,
    streaming: 'supported' as const,
    vision: 'unknown' as const,
    reasoning: 'supported' as const,
  };

  const runTitleCase = async (options: {
    primaryInfo: ModelInfo;
    routedInfo?: ModelInfo;
    stream: (req: ModelRequest, attempt: number, signal?: AbortSignal) => AsyncIterable<ModelEvent>;
    signal?: AbortSignal;
  }) => {
    const dir = mkdtempSync(join(tmpdir(), 'cosmew-title-reasoning-'));
    const db = openPrivateDatabase(dir);
    cleanups.push(() => {
      db.close();
      rmSync(dir, {recursive: true, force: true});
    });
    const store = new SqliteConversations(db);
    const accountId = crypto.randomUUID();
    const account: Account = {
      id: accountId,
      providerId: 'fixture',
      alias: 'main',
      credential: {kind: 'none'},
      status: 'valid',
      validatedAt: new Date(0).toISOString(),
    };
    const selection = {accountId, modelId: options.primaryInfo.id};
    const sessionId = store.create(selection);
    store.append(sessionId, {role: 'user', content: 'Fix OAuth token refresh handling'}, 'committed');
    store.append(sessionId, {role: 'assistant', content: 'Updated token refresh and added tests.'}, 'committed');

    const requests: ModelRequest[] = [];
    let attempt = 0;
    const model: ModelPort = {
      async generate() {
        throw new FutrynError('UNSUPPORTED');
      },
      async *stream(req, signal) {
        requests.push(structuredClone(req));
        yield* options.stream(req, attempt++, signal);
      },
    };

    const deps: EphemeralTasksDeps = {
      accounts: {
        get(id: string) {
          if (id !== accountId) throw new FutrynError('NOT_FOUND');
          return account;
        },
      } as unknown as EphemeralTasksDeps['accounts'],
      cachedModel: (_acc, modelId) => {
        if (modelId === options.primaryInfo.id) return options.primaryInfo;
        if (options.routedInfo && modelId === options.routedInfo.id) return options.routedInfo;
        return undefined;
      },
      modelPort: () => model,
      redactor: new Redactor(),
      conversations: store,
      assertSessionWorkspace: () => {},
      toolsEnabled: () => true,
      memoriesAutoExtract: false,
      memories: () => ({}) as ReturnType<EphemeralTasksDeps['memories']>,
      activeSessionId: () => sessionId,
      getMode: () => 'chat',
      getPermissionMode: () => 'default',
      ...(options.routedInfo
        ? {
            currentModelRouting: () => ({title: options.routedInfo!.id}),
            resolveSubagentModel: (ref: string, defaultAccountId: string) =>
              ref === options.routedInfo!.id
                ? {
                    selection: {accountId: defaultAccountId, modelId: options.routedInfo!.id},
                    model: options.routedInfo!,
                  }
                : undefined,
          }
        : {}),
    };

    const run = () => runGenerateSessionTitle(deps, sessionId, options.signal);
    return {run, requests};
  };

  const titleStream = (title: string) =>
    async function* (req: ModelRequest): AsyncIterable<ModelEvent> {
      yield {type: 'started', requestId: req.requestId};
      yield {type: 'textDelta', text: title};
      yield {type: 'completed', finishReason: 'stop', usage: USAGE};
    };

  // 1. Reasoning target expands maxOutputTokens to 2048 and picks safe low effort.
  const reasoningLow = await runTitleCase({
    primaryInfo: makeTitleModelInfo({
      id: 'reasoning-main',
      capabilities: reasoningCaps,
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      outputLimit: 16_384,
      contextLimit: 128_000,
    }),
    stream: titleStream('OAuth Token Refresh Fix'),
  });
  expect(await reasoningLow.run()).toBe('OAuth Token Refresh Fix');
  expect(reasoningLow.requests).toHaveLength(1);
  expect(reasoningLow.requests[0]).toMatchObject({maxOutputTokens: 2048, reasoningEffort: 'low'});

  // 2. Clamped by outputLimit and contextLimit; respects 'minimal' and toggle 'none'.
  const outputClamped = await runTitleCase({
    primaryInfo: makeTitleModelInfo({
      capabilities: reasoningCaps,
      reasoningEfforts: ['minimal', 'low', 'medium'],
      outputLimit: 1_024,
      contextLimit: 128_000,
    }),
    stream: titleStream('Clamped Output Title'),
  });
  expect(await outputClamped.run()).toBe('Clamped Output Title');
  expect(outputClamped.requests[0]).toMatchObject({maxOutputTokens: 1_024, reasoningEffort: 'minimal'});

  const contextClamped = await runTitleCase({
    primaryInfo: makeTitleModelInfo({
      capabilities: reasoningCaps,
      reasoningOptions: {toggle: true, efforts: ['none', 'minimal', 'low']},
      outputLimit: 8_192,
      contextLimit: 1_024,
    }),
    stream: titleStream('Clamped Context Title'),
  });
  expect(await contextClamped.run()).toBe('Clamped Context Title');
  expect(contextClamped.requests[0]).toMatchObject({maxOutputTokens: 256, reasoningEffort: 'none'});

  // 3. Non-reasoning and manual targets keep maxOutputTokens=256 and omit reasoningEffort.
  const nonReasoning = await runTitleCase({
    primaryInfo: makeTitleModelInfo({id: 'plain-model'}),
    stream: titleStream('Plain Title'),
  });
  expect(await nonReasoning.run()).toBe('Plain Title');
  expect(nonReasoning.requests[0]).toMatchObject({maxOutputTokens: 256});
  expect('reasoningEffort' in nonReasoning.requests[0]!).toBe(false);

  const manualTarget = await runTitleCase({
    primaryInfo: makeTitleModelInfo({
      id: 'manual-model',
      source: 'manual',
      capabilities: {
        text: 'unknown',
        tools: 'unknown',
        streaming: 'unknown',
        vision: 'unknown',
        reasoning: 'unknown',
      },
      outputLimit: null,
      contextLimit: null,
    }),
    stream: titleStream('Manual Title'),
  });
  expect(await manualTarget.run()).toBe('Manual Title');
  expect(manualTarget.requests[0]).toMatchObject({maxOutputTokens: 256});
  expect('reasoningEffort' in manualTarget.requests[0]!).toBe(false);

  // 4. Fallback omits reasoningEffort on UNSUPPORTED and INVALID_INPUT before any output/usage.
  const reasoningInfo = makeTitleModelInfo({
    id: 'reasoning-fallback',
    capabilities: reasoningCaps,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  });

  for (const errorCode of ['UNSUPPORTED', 'INVALID_INPUT'] as const) {
    const recovered = await runTitleCase({
      primaryInfo: reasoningInfo,
      async *stream(req, attempt) {
        yield {type: 'started', requestId: req.requestId};
        if (attempt === 0) throw new FutrynError(errorCode);
        yield {type: 'textDelta', text: `Recovered After ${errorCode}`};
        yield {type: 'completed', finishReason: 'stop', usage: USAGE};
      },
    });
    expect(await recovered.run()).toBe(`Recovered After ${errorCode}`);
    expect(recovered.requests).toHaveLength(2);
    expect(recovered.requests[0]!.reasoningEffort).toBe('low');
    expect('reasoningEffort' in recovered.requests[1]!).toBe(false);
  }

  // 5. Do NOT fallback once output or usage has already been observed on the stream.
  const midStreamCases: Array<{event: ModelEvent; errorCode: 'UNSUPPORTED' | 'INVALID_INPUT'}> = [
    {event: {type: 'textDelta', text: 'Partial title output emitted. '}, errorCode: 'UNSUPPORTED'},
    {event: {type: 'reasoningDelta', text: 'Thinking through conversation context. '}, errorCode: 'INVALID_INPUT'},
    {event: {type: 'usage', usage: USAGE}, errorCode: 'UNSUPPORTED'},
  ];
  for (const scenario of midStreamCases) {
    const midStream = await runTitleCase({
      primaryInfo: reasoningInfo,
      async *stream(req) {
        yield {type: 'started', requestId: req.requestId};
        yield scenario.event;
        throw new FutrynError(scenario.errorCode);
      },
    });
    await expect(midStream.run()).rejects.toMatchObject({code: scenario.errorCode});
    expect(midStream.requests).toHaveLength(1);
    expect(midStream.requests[0]!.reasoningEffort).toBe('low');
  }

  // 6. Routed reasoning title target applies the same sizing and pre-output fallback before falling back to primary.
  const routedReasoning = await runTitleCase({
    primaryInfo: makeTitleModelInfo({id: 'primary-plain'}),
    routedInfo: makeTitleModelInfo({
      id: 'routed-reasoning',
      capabilities: reasoningCaps,
      reasoningEfforts: ['low', 'medium', 'high'],
      outputLimit: 16_384,
      contextLimit: 128_000,
    }),
    async *stream(req, attempt) {
      yield {type: 'started', requestId: req.requestId};
      if (attempt === 0) throw new FutrynError('UNSUPPORTED');
      yield {type: 'textDelta', text: 'Routed Reasoning Title'};
      yield {type: 'completed', finishReason: 'stop', usage: USAGE};
    },
  });
  expect(await routedReasoning.run()).toBe('Routed Reasoning Title');
  expect(routedReasoning.requests).toHaveLength(2);
  expect(routedReasoning.requests[0]).toMatchObject({
    modelId: 'routed-reasoning',
    maxOutputTokens: 2048,
    reasoningEffort: 'low',
  });
  expect(routedReasoning.requests[1]).toMatchObject({
    modelId: 'routed-reasoning',
    maxOutputTokens: 2048,
  });
  expect('reasoningEffort' in routedReasoning.requests[1]!).toBe(false);
});

// ---------------------------------------------------------------------------------------------
// 3. Compaction summary precedence, fallback to primary model, and KV-cache stability

test('manual compaction follows compact > small_model > main precedence and falls back to primary on error or missing model', async () => {
  let seq = 0;
  const compactRequests: string[] = [];
  let failCompactModel = false;
  const bulk = 'Detailed technical context for compaction testing. '.repeat(60);

  const {client, state} = await createRoutingApp({
    configToml: `
      [model_routing]
      small_model = "small-model"
      compact = "compact-model"
    `,
    models: [{id: 'main-model'}, {id: 'small-model'}, {id: 'compact-model'}],
    onStream: ({model, user}) => {
      const isCompact = user.some(text => text.startsWith(COMPACTION_PROMPT.slice(0, 30)));
      if (isCompact) {
        compactRequests.push(model);
        if (model === 'compact-model' && failCompactModel) {
          return new Response('compact upstream down', {status: 500});
        }
        return sseChatResponse(model, {text: `Short handoff from ${model}.`}, ++seq);
      }
      return sseChatResponse(model, {text: bulk}, ++seq);
    },
  });

  for (let i = 0; i < 3; i++) {
    for await (const _ of client.sendMessage(`Turn ${i}: explain module details`)) {
      /* drain */
    }
  }

  // 1) compact overrides small_model
  compactRequests.length = 0;
  const first = await client.compact();
  expect(first.compacted).toBe(true);
  expect(first.strategy).toBe('model');
  expect(compactRequests).toEqual(['compact-model']);

  // Add fresh bulk history so the next compaction shrinks again
  for (let i = 0; i < 3; i++) {
    for await (const _ of client.sendMessage(`Second batch ${i}: more context`)) {
      /* drain */
    }
  }

  // 2) Provider failure on compact-model falls back immediately to main-model (still strategy: 'model')
  failCompactModel = true;
  compactRequests.length = 0;
  const second = await client.compact();
  expect(second.compacted).toBe(true);
  expect(second.strategy).toBe('model');
  expect(second.fallback).toBeUndefined();
  expect(compactRequests).toEqual(['compact-model', 'main-model']);
  failCompactModel = false;

  for (let i = 0; i < 3; i++) {
    for await (const _ of client.sendMessage(`Third batch ${i}: more context`)) {
      /* drain */
    }
  }

  // 3) Only small_model configured -> uses small-model
  writeHostConfig(state, `[model_routing]\nsmall_model = "small-model"\n`);
  compactRequests.length = 0;
  const third = await client.compact();
  expect(third.compacted).toBe(true);
  expect(third.strategy).toBe('model');
  expect(compactRequests).toEqual(['small-model']);

  for (let i = 0; i < 3; i++) {
    for await (const _ of client.sendMessage(`Fourth batch ${i}: more context`)) {
      /* drain */
    }
  }

  // 4) Unresolvable compact model -> falls back silently to main-model
  writeHostConfig(state, `[model_routing]\ncompact = "nonexistent-compact"\n`);
  compactRequests.length = 0;
  const fourth = await client.compact();
  expect(fourth.compacted).toBe(true);
  expect(fourth.strategy).toBe('model');
  expect(compactRequests).toEqual(['main-model']);
});

test('auto-compaction preserves warm KV-cache prefix when unconfigured, omits cachePrefix/reasoningEffort on distinct routed model, and falls back to primary on non-cancel error', async () => {
  const runAutoCompactionScenario = async (mode: 'unconfigured' | 'routed-ok' | 'routed-fails' | 'routed-aborts') => {
    const dir = mkdtempSync(join(tmpdir(), `cosmew-compact-cache-${mode}-`));
    const db = openPrivateDatabase(dir);
    cleanups.push(() => {
      db.close();
      rmSync(dir, {recursive: true, force: true});
    });
    const store = new SqliteConversations(db);
    const primaryRequests: ModelRequest[] = [];
    const routedRequests: ModelRequest[] = [];
    const mainSelection = {accountId: crypto.randomUUID(), modelId: 'main-opus'};
    const smallSelection = {accountId: mainSelection.accountId, modelId: 'small-haiku'};
    const smallInfo = modelSchema.parse({
      id: 'small-haiku',
      name: 'Small Haiku',
      capabilities: {
        text: 'supported',
        tools: 'supported',
        streaming: 'supported',
        vision: 'unknown',
        reasoning: 'unsupported',
      },
      contextLimit: 12_000,
      outputLimit: 2_048,
      pricing: null,
      source: 'provider',
      fetchedAt: new Date(0).toISOString(),
      metadataSource: null,
      metadataFetchedAt: null,
    });

    const isSummary = (req: ModelRequest) =>
      req.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30)) === true;
    let toolRounds = 0;
    const abortController = new AbortController();

    const primaryModel: ModelPort = {
      async *stream(request): AsyncGenerator<ModelEvent> {
        primaryRequests.push(structuredClone(request));
        if (isSummary(request)) {
          yield {type: 'textDelta', text: 'Primary summary handoff.'};
          yield {type: 'completed', finishReason: 'stop', usage: USAGE};
          return;
        }
        // Run tool rounds inside one turn so round 0 sets observedCacheRead=true and a subsequent
        // round triggers mid-turn auto-compaction with an active warm KV-cache prefix.
        if (toolRounds < 3) {
          const callId = `read-${++toolRounds}`;
          yield {type: 'toolCallComplete', call: {id: callId, name: 'read', input: {path: `file-${toolRounds}.ts`}}};
          yield {
            type: 'completed',
            finishReason: 'tool_calls',
            usage: {inputTokens: 400, outputTokens: 120, cacheReadTokens: 250, costUSD: null},
          };
          return;
        }
        yield {type: 'textDelta', text: 'Final answer after compaction.'};
        yield {type: 'completed', finishReason: 'stop', usage: USAGE};
      },
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
    };

    const routedModel: ModelPort = {
      async *stream(request): AsyncGenerator<ModelEvent> {
        routedRequests.push(structuredClone(request));
        if (mode === 'routed-fails') throw new FutrynError('TRANSPORT');
        if (mode === 'routed-aborts') {
          abortController.abort();
          throw new FutrynError('CANCELLED');
        }
        yield {type: 'textDelta', text: 'Routed compact summary handoff.'};
        yield {type: 'completed', finishReason: 'stop', usage: USAGE};
      },
      generate: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
    };

    const tools: ToolPort = {
      descriptors: () => [
        {name: 'read', description: 'Read file', inputSchema: {type: 'object'}, capability: 'fs.read'},
      ],
      invoke: async call => ({
        callId: call.id,
        name: call.name,
        status: 'ok',
        // ~3.5k estimated tokens per tool output -> 3 rounds cross 80% of 12k window while staying <95%
        content: `FILE-${call.id} ` + 'alpha beta gamma delta '.repeat(420),
      }),
    };

    const conv = new Conversation(mainSelection, primaryModel, store, undefined, tools, undefined, undefined, {
      contextLimit: () => 12_000,
      outputLimit: () => 512,
      sleep: async () => {},
      ...(mode === 'unconfigured'
        ? {}
        : {
            resolveCompactionModel: () => ({
              model: routedModel,
              selection: smallSelection,
              info: smallInfo,
              providerId: 'fixture',
            }),
          }),
    });

    const allEvents: ModelEvent[] = [];
    for await (const event of conv.send(
      'Investigate these files thoroughly',
      abortController.signal,
      undefined,
      undefined,
      'high',
    )) {
      allEvents.push(event);
    }
    return {primaryRequests, routedRequests, allEvents, isSummary};
  };

  // A. Unconfigured: 100% preserved KV-cache prefix replay on primary model
  const unconfigured = await runAutoCompactionScenario('unconfigured');
  const unconfiguredSummary = unconfigured.primaryRequests.find(unconfigured.isSummary);
  expect(unconfiguredSummary).toBeDefined();
  expect(unconfiguredSummary!.modelId).toBe('main-opus');
  expect(unconfiguredSummary!.cacheKey).toBeDefined();
  expect(unconfiguredSummary!.toolChoice).toBe('none');
  expect(unconfiguredSummary!.tools.length).toBeGreaterThan(0);
  expect(unconfiguredSummary!.reasoningEffort).toBe('high');
  expect(unconfigured.routedRequests).toHaveLength(0);

  // B. Distinct routed model succeeds: NO primary cacheKey/tools/toolChoice/reasoningEffort leaked
  const routedOk = await runAutoCompactionScenario('routed-ok');
  expect(routedOk.routedRequests).toHaveLength(1);
  const routedReq = routedOk.routedRequests[0]!;
  expect(routedReq.modelId).toBe('small-haiku');
  expect(routedReq.cacheKey).toBeUndefined();
  expect(routedReq.toolChoice).toBeUndefined();
  expect(routedReq.tools).toEqual([]);
  expect(routedReq.reasoningEffort).toBeUndefined();
  expect(routedOk.primaryRequests.some(routedOk.isSummary)).toBe(false);
  expect(routedOk.allEvents.some(e => e.type === 'context.compacted' && e.strategy === 'model')).toBe(true);

  // C. Distinct routed model fails (non-cancel): falls back immediately to primary model with warm cache prefix
  const routedFails = await runAutoCompactionScenario('routed-fails');
  expect(routedFails.routedRequests).toHaveLength(1);
  const fallbackSummary = routedFails.primaryRequests.find(routedFails.isSummary);
  expect(fallbackSummary).toBeDefined();
  expect(fallbackSummary!.modelId).toBe('main-opus');
  expect(fallbackSummary!.cacheKey).toBeDefined();
  expect(fallbackSummary!.toolChoice).toBe('none');
  expect(routedFails.allEvents.some(e => e.type === 'context.compacted' && e.strategy === 'model')).toBe(true);

  // D. User cancellation during routed compaction: does NOT fall back to primary model
  await expect(runAutoCompactionScenario('routed-aborts')).rejects.toThrow();
});

// ---------------------------------------------------------------------------------------------
// 4. Subagent per-role routing precedence (explore & plan only, never forcing worker/general)

test('subagent routing enforces requestedModel > [agents.<role>].model > small_model (explore/plan only) > agents.default_model > parent and falls back when small_model is unavailable', async () => {
  const spawnCase = async (
    configToml: string,
    calls: Array<{id: string; agentType: string; prompt: string; model?: string}>,
    availableModels: Array<{id: string; tools?: boolean}> = [
      {id: 'parent-model'},
      {id: 'default-agent-model'},
      {id: 'small-model'},
      {id: 'role-explore-model'},
      {id: 'explicit-call-model'},
    ],
  ) => {
    let seq = 0;
    const childModels = new Map<string, string>();
    const toolResults = new Map<string, string>();

    const {client} = await createRoutingApp({
      configToml,
      models: availableModels,
      primaryModel: 'parent-model',
      onStream: ({model, system, user, results}) => {
        const isChild =
          system.includes('You are an explore subagent') ||
          system.includes('You are a read-only planning subagent') ||
          system.includes('You are a worker subagent') ||
          system.includes('You are a general-purpose subagent');
        if (isChild) {
          const joined = user.join('\n');
          for (const item of calls) {
            if (joined.includes(item.prompt)) {
              childModels.set(item.id, model);
            }
          }
          return sseChatResponse(model, {text: `child done on ${model}`}, ++seq);
        }
        if (!results.length) {
          return sseChatResponse(
            model,
            {
              calls: calls.map(item => ({
                id: item.id,
                name: 'agent',
                input: {
                  agent_type: item.agentType,
                  description: `run ${item.id}`,
                  prompt: item.prompt,
                  ...(item.model ? {model: item.model} : {}),
                },
              })),
            },
            ++seq,
          );
        }
        for (const result of results) toolResults.set(result.content, result.content);
        return sseChatResponse(model, {text: 'all children complete'}, ++seq);
      },
    });

    for await (const _ of client.sendMessage('Delegate tasks')) {
      /* drain */
    }
    return {childModels, toolResults};
  };

  // A. small_model alone applies ONLY to explore and plan; worker and general stay on parent-model
  const onlySmall = await spawnCase(
    `
      [model_routing]
      small_model = "small-model"
    `,
    [
      {id: 'c-explore', agentType: 'explore', prompt: 'TASK_EXPLORE_ONLY_SMALL'},
      {id: 'c-plan', agentType: 'plan', prompt: 'TASK_PLAN_ONLY_SMALL'},
      {id: 'c-worker', agentType: 'worker', prompt: 'TASK_WORKER_ONLY_SMALL'},
      {id: 'c-general', agentType: 'general', prompt: 'TASK_GENERAL_ONLY_SMALL'},
    ],
  );
  expect(onlySmall.childModels.get('c-explore')).toBe('small-model');
  expect(onlySmall.childModels.get('c-plan')).toBe('small-model');
  expect(onlySmall.childModels.get('c-worker')).toBe('parent-model');
  expect(onlySmall.childModels.get('c-general')).toBe('parent-model');

  // B. Full 5-level precedence: requestedModel > [agents.<role>].model > small_model > agents.default_model > parent
  const fullPrecedence = await spawnCase(
    `
      [model_routing]
      small_model = "small-model"

      [agents]
      default_model = "default-agent-model"

      [agents.explore]
      model = "role-explore-model"
    `,
    [
      {id: 'c-explicit', agentType: 'explore', prompt: 'TASK_EXPLICIT', model: 'explicit-call-model'},
      {id: 'c-role', agentType: 'explore', prompt: 'TASK_ROLE_OVERRIDE'},
      {id: 'c-plan', agentType: 'plan', prompt: 'TASK_PLAN_SMALL'},
      {id: 'c-worker', agentType: 'worker', prompt: 'TASK_WORKER_DEFAULT'},
    ],
  );
  expect(fullPrecedence.childModels.get('c-explicit')).toBe('explicit-call-model');
  expect(fullPrecedence.childModels.get('c-role')).toBe('role-explore-model');
  expect(fullPrecedence.childModels.get('c-plan')).toBe('small-model');
  expect(fullPrecedence.childModels.get('c-worker')).toBe('default-agent-model');

  // C. Missing small_model on current account/catalog falls back smoothly to agents.default_model (step 4)
  const missingToDefault = await spawnCase(
    `
      [model_routing]
      small_model = "other-provider-only-model"

      [agents]
      default_model = "default-agent-model"
    `,
    [
      {id: 'c-explore', agentType: 'explore', prompt: 'TASK_MISSING_TO_DEFAULT_EXPLORE'},
      {id: 'c-plan', agentType: 'plan', prompt: 'TASK_MISSING_TO_DEFAULT_PLAN'},
    ],
  );
  expect(missingToDefault.childModels.get('c-explore')).toBe('default-agent-model');
  expect(missingToDefault.childModels.get('c-plan')).toBe('default-agent-model');

  // D. Missing small_model with no default_model falls back smoothly to parent-model (step 5)
  const missingToParent = await spawnCase(
    `
      [model_routing]
      small_model = "other-provider-only-model"
    `,
    [{id: 'c-explore', agentType: 'explore', prompt: 'TASK_MISSING_TO_PARENT'}],
  );
  expect(missingToParent.childModels.get('c-explore')).toBe('parent-model');

  // E. small_model without tool support does NOT fail explore spawn; falls back smoothly to parent-model
  const toollessSmall = await spawnCase(
    `
      [model_routing]
      small_model = "text-only-small"
    `,
    [{id: 'c-explore', agentType: 'explore', prompt: 'TASK_TOOLLESS_SMALL'}],
    [
      {id: 'parent-model', tools: true},
      {id: 'text-only-small', tools: false},
    ],
  );
  expect(toollessSmall.childModels.get('c-explore')).toBe('parent-model');
});

test('routed compaction with a smaller context window falls back to primary instead of silently omitting older history', async () => {
  const {summarizeWithCompactionRouting} = await import('../../packages/core/src/context/model-compaction');
  const routedRequests: ModelRequest[] = [];
  const primaryRequests: ModelRequest[] = [];
  const primarySelection = {accountId: crypto.randomUUID(), modelId: 'primary-large'};
  const routedSelection = {accountId: primarySelection.accountId, modelId: 'small-compact'};
  const routedModel: ModelPort = {
    async *stream(request) {
      routedRequests.push(structuredClone(request));
      yield {type: 'textDelta', text: 'Should not summarize truncated history.'};
      yield {type: 'completed', finishReason: 'stop', usage: USAGE};
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const primaryModel: ModelPort = {
    async *stream(request) {
      primaryRequests.push(structuredClone(request));
      yield {type: 'textDelta', text: 'Complete primary handoff with full history.'};
      yield {type: 'completed', finishReason: 'stop', usage: USAGE};
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };

  // Multi-turn history (~9K tokens) overflows routed 4K window even after tool truncation,
  // but comfortably fits the primary 32K window.
  const visible = Array.from({length: 6}, (_, index) => [
    {role: 'user' as const, content: `Turn ${index}: ` + 'constraint '.repeat(320)},
    {role: 'assistant' as const, content: `Reply ${index}: ` + 'analysis '.repeat(320)},
  ]).flat();

  const result = await summarizeWithCompactionRouting({
    model: primaryModel,
    selection: primarySelection,
    routedTarget: {
      model: routedModel,
      selection: routedSelection,
      info: modelSchema.parse({
        id: 'small-compact',
        name: 'Small Compact',
        capabilities: {
          text: 'supported',
          tools: 'supported',
          streaming: 'supported',
          vision: 'unknown',
          reasoning: 'unsupported',
        },
        contextLimit: 4_000,
        outputLimit: 512,
        pricing: null,
        source: 'provider',
        fetchedAt: new Date(0).toISOString(),
        metadataSource: null,
        metadataFetchedAt: null,
      }),
    },
    visible,
    window: 32_000,
  });

  expect(result.text).toBe('Complete primary handoff with full history.');
  expect(routedRequests).toHaveLength(0);
  expect(primaryRequests).toHaveLength(1);
  expect(primaryRequests[0]!.messages.some(m => m.content.includes('Older exchanges omitted'))).toBe(false);
  expect(primaryRequests[0]!.messages.some(m => m.content.includes('Turn 0:'))).toBe(true);
});

test('compaction PreModelRequest/PostModelRequest hooks identify each provider and guard both routed and fallback requests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-compact-hooks-routing-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  const store = new SqliteConversations(db);
  const hookCalls: Array<{
    event: string;
    model?: string;
    providerId?: string;
    samplingKind?: string;
    modelRequestStatus?: string;
    tokenUsage?: {inputTokens: number; outputTokens: number; totalTokens: number};
  }> = [];

  const mainSelection = {accountId: crypto.randomUUID(), modelId: 'main-opus'};
  const routedSelection = {accountId: mainSelection.accountId, modelId: 'compact-mini'};
  let failRoutedAfterUsage = false;
  let blockedProvider: string | undefined;
  let routedRequests = 0;
  let primaryRequests = 0;

  const primaryModel: ModelPort = {
    async *stream(request) {
      const isCompact = request.messages.at(-1)?.content.startsWith(COMPACTION_PROMPT.slice(0, 30));
      if (isCompact) {
        primaryRequests++;
        yield {type: 'textDelta', text: 'Primary fallback compact summary.'};
        yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 500, outputTokens: 80, costUSD: null}};
        return;
      }
      yield {type: 'textDelta', text: 'Bulk response '.repeat(120)};
      yield {type: 'completed', finishReason: 'stop', usage: USAGE};
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };

  const routedModel: ModelPort = {
    async *stream() {
      routedRequests++;
      if (failRoutedAfterUsage) {
        yield {type: 'usage', usage: {inputTokens: 120, outputTokens: 15, costUSD: null}};
        throw new FutrynError('PROTOCOL');
      }
      yield {type: 'textDelta', text: 'Routed compact summary.'};
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 90, outputTokens: 20, costUSD: null}};
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };

  const conv = new Conversation(mainSelection, primaryModel, store, undefined, undefined, undefined, undefined, {
    contextLimit: () => 16_000,
    providerId: 'primary-provider',
    sleep: async () => {},
    resolveCompactionModel: () => ({model: routedModel, selection: routedSelection, providerId: 'compact-provider'}),
    hooks: {
      snapshot: () => ({supported: true, hooks: []}),
      async run(input) {
        if (input.event === 'PreModelRequest' || input.event === 'PostModelRequest') {
          hookCalls.push({
            event: input.event,
            model: input.model,
            providerId: input.providerId,
            samplingKind: input.samplingKind,
            modelRequestStatus: 'modelRequestStatus' in input ? input.modelRequestStatus : undefined,
            tokenUsage: 'tokenUsage' in input ? input.tokenUsage : undefined,
          });
        }
        if (
          input.event === 'PreModelRequest' &&
          input.samplingKind === 'compaction' &&
          blockedProvider &&
          input.providerId === blockedProvider
        )
          return {action: 'block', reason: 'Provider blocked by policy', events: []};
        return {action: 'continue', events: []};
      },
    },
  });

  for (let i = 0; i < 3; i++) {
    for await (const _ of conv.send(`Turn ${i} details ` + 'context '.repeat(40))) {
      /* drain */
    }
  }

  // 1) Routed compaction succeeds -> both Pre and Post report compact-mini.
  hookCalls.length = 0;
  const first = await conv.compact();
  expect(first.compacted).toBe(true);
  expect(hookCalls).toEqual([
    {
      event: 'PreModelRequest',
      model: 'compact-mini',
      providerId: 'compact-provider',
      samplingKind: 'compaction',
      modelRequestStatus: undefined,
      tokenUsage: undefined,
    },
    {
      event: 'PostModelRequest',
      model: 'compact-mini',
      providerId: 'compact-provider',
      samplingKind: 'compaction',
      modelRequestStatus: 'completed',
      tokenUsage: {inputTokens: 90, outputTokens: 20, totalTokens: 110},
    },
  ]);

  for (let i = 0; i < 3; i++) {
    for await (const _ of conv.send(`Second batch ${i} ` + 'context '.repeat(40))) {
      /* drain */
    }
  }

  // 2) Routed compaction emits usage then fails -> each Post reports usage for its own target.
  failRoutedAfterUsage = true;
  hookCalls.length = 0;
  const second = await conv.compact();
  expect(second.compacted).toBe(true);
  expect(hookCalls).toEqual([
    {
      event: 'PreModelRequest',
      model: 'compact-mini',
      providerId: 'compact-provider',
      samplingKind: 'compaction',
      modelRequestStatus: undefined,
      tokenUsage: undefined,
    },
    {
      event: 'PostModelRequest',
      model: 'compact-mini',
      providerId: 'compact-provider',
      samplingKind: 'compaction',
      modelRequestStatus: 'failed',
      tokenUsage: {inputTokens: 120, outputTokens: 15, totalTokens: 135},
    },
    {
      event: 'PreModelRequest',
      model: 'main-opus',
      providerId: 'primary-provider',
      samplingKind: 'compaction',
      modelRequestStatus: undefined,
      tokenUsage: undefined,
    },
    {
      event: 'PostModelRequest',
      model: 'main-opus',
      providerId: 'primary-provider',
      samplingKind: 'compaction',
      modelRequestStatus: 'completed',
      tokenUsage: {inputTokens: 500, outputTokens: 80, totalTokens: 580},
    },
  ]);
  expect(second.usage?.breakdown).toEqual(
    expect.arrayContaining([
      expect.objectContaining({providerId: 'compact-provider', modelId: 'compact-mini', inputTokens: 120}),
      expect.objectContaining({providerId: 'primary-provider', modelId: 'main-opus', inputTokens: 500}),
    ]),
  );

  blockedProvider = 'compact-provider';
  hookCalls.length = 0;
  await conv.compact();
  expect(routedRequests).toBe(2);
  expect(primaryRequests).toBe(2);
  expect(hookCalls.map(({event, providerId}) => [event, providerId])).toEqual([
    ['PreModelRequest', 'compact-provider'],
    ['PreModelRequest', 'primary-provider'],
    ['PostModelRequest', 'primary-provider'],
  ]);

  blockedProvider = 'primary-provider';
  hookCalls.length = 0;
  await conv.compact();
  expect(routedRequests).toBe(3);
  expect(primaryRequests).toBe(2);
  expect(hookCalls.map(({event, providerId}) => [event, providerId])).toEqual([
    ['PreModelRequest', 'compact-provider'],
    ['PostModelRequest', 'compact-provider'],
    ['PreModelRequest', 'primary-provider'],
  ]);
});

test('loadHostModelRouting parses goal_evaluator and validates invalid values', () => {
  const valid = loadHostModelRouting({
    model_routing: {
      small_model: 'mini-small',
      goal_evaluator: 'eval-fast',
    },
  });
  expect(valid.smallModel).toBe('mini-small');
  expect(valid.goalEvaluator).toBe('eval-fast');
  expect(valid.diagnostics).toEqual([]);

  const invalid = loadHostModelRouting({
    model_routing: {
      goal_evaluator: 123,
    },
  });
  expect(invalid.goalEvaluator).toBeUndefined();
  expect(invalid.diagnostics.map(d => d.message)).toContain('model_routing.goal_evaluator must be a valid model id.');
});

test('ProviderGoalEvaluator uses low effort, routes via resolveRoutedModel, and falls back safely', async () => {
  const baseInfo = modelSchema.parse({
    id: 'neon-xhigh',
    name: 'neon-xhigh',
    capabilities: {reasoning: 'supported'},
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    contextLimit: 200_000,
    outputLimit: 32_768,
    pricing: null,
    source: 'provider',
    fetchedAt: new Date().toISOString(),
    metadataSource: null,
    metadataFetchedAt: null,
  });

  const makeStreamModel = (
    handler: (req: ModelRequest, signal?: AbortSignal) => AsyncIterable<ModelEvent>,
  ): ModelPort => ({
    async generate() {
      throw new Error('generate must not be called');
    },
    stream: handler,
  });

  const routedRequests: ModelRequest[] = [];
  const primaryRequests: ModelRequest[] = [];
  const recorded: string[] = [];

  // 1) Routed model succeeds after retrying once without effort on pre-output UNSUPPORTED.
  let rejectEffortOnce = true;
  const routedModel = makeStreamModel(async function* (req) {
    routedRequests.push(req);
    if (rejectEffortOnce && req.reasoningEffort === 'low') {
      rejectEffortOnce = false;
      throw new FutrynError('UNSUPPORTED');
    }
    yield {type: 'textDelta', text: '{"decision":"done","summary":"Verified","nextFocus":""}'};
    yield {type: 'completed', finishReason: 'stop', usage: USAGE};
  });
  const primaryModel = makeStreamModel(async function* (req) {
    primaryRequests.push(req);
    yield {type: 'textDelta', text: '{"decision":"continue","summary":"From primary","nextFocus":"Fix"}'};
    yield {type: 'completed', finishReason: 'stop', usage: USAGE};
  });

  const evaluator = new ProviderGoalEvaluator({
    redact: text => text,
    resolveModel: () => ({
      model: primaryModel,
      modelId: baseInfo.id,
      info: baseInfo,
      recordUsage: () => recorded.push('primary'),
    }),
    resolveRoutedModel: () => ({
      model: routedModel,
      modelId: 'eval-mini',
      info: {...baseInfo, id: 'eval-mini', name: 'eval-mini'},
      recordUsage: () => recorded.push('routed'),
    }),
  });

  const input = {
    objective: 'Finish tests',
    turn: 1,
    maxTurns: 4,
    lastAssistantText: 'All checks passed.',
    evidence: {openFailedChecks: [], modifiedFiles: []},
  };

  const first = await evaluator.evaluate(input, new AbortController().signal);
  expect(first).toEqual({decision: 'done', summary: 'Verified', nextFocus: ''});
  expect(routedRequests.map(r => r.reasoningEffort)).toEqual(['low', undefined]);
  expect(routedRequests[0]?.maxOutputTokens).toBe(4096);
  expect(primaryRequests).toHaveLength(0);
  expect(recorded).toEqual(['routed']);

  // 2) Routed model fails with PROTOCOL error -> falls back cleanly to primary model with low effort.
  const failingRouted = makeStreamModel(async function* () {
    throw new FutrynError('PROTOCOL');
  });
  const fallbackEvaluator = new ProviderGoalEvaluator({
    redact: text => text,
    resolveModel: () => ({
      model: primaryModel,
      modelId: baseInfo.id,
      info: baseInfo,
      recordUsage: () => recorded.push('primary'),
    }),
    resolveRoutedModel: () => ({
      model: failingRouted,
      modelId: 'eval-mini',
      info: {...baseInfo, id: 'eval-mini', name: 'eval-mini'},
      recordUsage: () => recorded.push('routed'),
    }),
  });
  const second = await fallbackEvaluator.evaluate(input, new AbortController().signal);
  expect(second).toEqual({decision: 'continue', summary: 'From primary', nextFocus: 'Fix'});
  expect(primaryRequests).toHaveLength(1);
  expect(primaryRequests[0]?.reasoningEffort).toBe('low');

  // 3) Cancellation on routed model does NOT fall back to primary model.
  const abortingRouted = makeStreamModel(async function* () {
    throw new FutrynError('CANCELLED');
  });
  const abortEvaluator = new ProviderGoalEvaluator({
    redact: text => text,
    resolveModel: () => ({
      model: primaryModel,
      modelId: baseInfo.id,
      info: baseInfo,
      recordUsage: () => recorded.push('primary'),
    }),
    resolveRoutedModel: () => ({
      model: abortingRouted,
      modelId: 'eval-mini',
      info: {...baseInfo, id: 'eval-mini', name: 'eval-mini'},
      recordUsage: () => recorded.push('routed'),
    }),
  });
  await expect(abortEvaluator.evaluate(input, new AbortController().signal)).rejects.toMatchObject({code: 'CANCELLED'});
  expect(primaryRequests).toHaveLength(1);
});

test('ProviderHookPromptEvaluator routes via small_model only when hook omits explicit model', async () => {
  const info = modelSchema.parse({
    id: 'main-model',
    name: 'main-model',
    capabilities: {reasoning: 'supported'},
    reasoningEfforts: ['low', 'high'],
    contextLimit: 128_000,
    outputLimit: 16_384,
    pricing: null,
    source: 'provider',
    fetchedAt: new Date().toISOString(),
    metadataSource: null,
    metadataFetchedAt: null,
  });
  const calls: Array<{target: string; effort?: string}> = [];
  const makeModel = (target: string, fail = false): ModelPort => ({
    async generate() {
      throw new Error('generate must not be called');
    },
    async *stream(req) {
      calls.push({target, effort: req.reasoningEffort});
      if (fail) throw new FutrynError('PROTOCOL');
      yield {type: 'textDelta', text: '{"ok":true}'};
      yield {type: 'completed', finishReason: 'stop', usage: USAGE};
    },
  });

  let failRouted = false;
  const hookEvaluator = new ProviderHookPromptEvaluator({
    redact: text => text,
    resolveModel: requested => ({
      model: makeModel(requested ?? 'primary'),
      modelId: requested ?? 'main-model',
      info,
      recordUsage: () => {},
    }),
    resolveRoutedModel: () => ({
      model: makeModel('routed', failRouted),
      modelId: 'small-model',
      info: {...info, id: 'small-model', name: 'small-model'},
      recordUsage: () => {},
    }),
  });

  expect(await hookEvaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}'})).toEqual({ok: true});
  expect(calls).toEqual([{target: 'routed', effort: 'low'}]);

  // Explicit request.model bypasses routed small_model.
  calls.length = 0;
  expect(
    await hookEvaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}', model: 'explicit-model'}),
  ).toEqual({ok: true});
  expect(calls).toEqual([{target: 'explicit-model', effort: 'low'}]);

  // Routed error falls back cleanly to primary model.
  calls.length = 0;
  failRouted = true;
  expect(await hookEvaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}'})).toEqual({ok: true});
  expect(calls).toEqual([
    {target: 'routed', effort: 'low'},
    {target: 'primary', effort: 'low'},
  ]);
});

test('startup wires [model_routing].goal_evaluator from host config only and ignores repository config', async () => {
  const seenModels: Array<{model: string; system: string}> = [];
  let counter = 0;
  const hostToml = `
[model_providers.custom]
name = "Custom"
base_url = "https://api.example.test/v1"
wire_api = "chat"
env_key = "CUSTOM_KEY"

[model_routing]
goal_evaluator = "eval-mini"
`;
  const repoToml = `
[model_routing]
goal_evaluator = "repo-hijack"
`;
  const {client} = await createRoutingApp({
    configToml: hostToml,
    repoConfigToml: repoToml,
    models: [{id: 'main-big'}, {id: 'eval-mini'}, {id: 'repo-hijack'}],
    primaryModel: 'main-big',
    onStream: ({model, system}) => {
      seenModels.push({model, system});
      if (system.includes('independent, read-only goal evaluator')) {
        return sseChatResponse(model, {text: '{"decision":"done","summary":"All good","nextFocus":""}'}, ++counter);
      }
      return sseChatResponse(model, {text: 'Implemented the requested change.'}, ++counter);
    },
  });

  client.startGoal({objective: 'Complete feature cleanly', maxTurns: 2});
  expect(await client.waitForGoal()).toMatchObject({status: 'completed'});
  const evalCalls = seenModels.filter(entry => entry.system.includes('independent, read-only goal evaluator'));
  expect(evalCalls).toHaveLength(1);
  expect(evalCalls[0]?.model).toBe('eval-mini');
  expect(seenModels.some(entry => entry.model === 'repo-hijack')).toBe(false);
});
