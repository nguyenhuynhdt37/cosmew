import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  accountSchema,
  modelSchema,
  providerSchema,
  supportsFastMode,
  type ModelPort,
  type ModelRequest,
  type Provider,
  type Selection,
} from '@cosmew/contracts';
import {Conversation} from '@cosmew/core';
import {ProviderAdapter, ProviderTransport} from '@cosmew/models';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  parseSlashCommand,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {ConfiguredNetworkPolicy} from '@cosmew/security';
import {createClientFixture} from '../../apps/tui/src/core/testing/client-fixture';
import {memoryVault} from '../fixtures';

test('Fast Mode is gated by the provider protocol and model family', () => {
  for (const [id, protocol, models] of [
    [
      'openai',
      'responses',
      [
        'gpt-5.4',
        'gpt-5-mini',
        'gpt-5.6-sol',
        'GPT-6.2-SOL',
        'gpt-7',
        'gpt-50',
        'gpt-4o',
        'gpt-4.1-mini',
        'o3',
        'o4-mini',
      ],
    ],
    ['openai', 'chat', ['gpt-5', 'o3-mini']],
    ['openai', 'openai-chat', ['gpt-4o']],
    ['chatgpt-api', 'openai-responses', ['gpt-5.4', 'gpt-6.2-sol']],
    ['anthropic', 'anthropic', ['claude-opus-4-6', 'claude-sonnet-4-6']],
    ['vertex', 'vertex-anthropic', ['claude-opus-4-6', 'claude-sonnet-4-6']],
  ] as const) {
    for (const model of models) expect(supportsFastMode({id, protocol}, model)).toBe(true);
  }
  for (const [id, protocol, model] of [
    ['openai', 'responses', 'gpt-5-nano'],
    ['openai', 'responses', 'gpt-5.4-nano'],
    ['openai', 'responses', 'gpt-5-chat-latest'],
    ['openai', 'responses', 'o30'],
    ['openai', 'responses', 'o4'],
    ['openai', 'responses', 'gpt-3.5-turbo'],
    ['openai', 'azure', 'gpt-5.4'],
    ['google', 'gemini', 'gemini-2.5-pro'],
    ['deepseek', 'chat', 'deepseek-reasoner'],
    ['custom', 'openai-chat', 'gpt-6.2-sol'],
    ['openrouter', 'responses', 'gpt-5.4'],
    ['ollama', 'chat', 'gpt-5.4'],
    ['bedrock', 'bedrock', 'claude-opus-4-6'],
    ['anthropic', 'anthropic', 'claude-3-5-sonnet-20241022'],
    ['vertex', 'vertex-anthropic', 'claude-3-5-sonnet-20241022'],
  ] as const) {
    expect(supportsFastMode({id, protocol}, model)).toBe(false);
  }
  expect(supportsFastMode(null, 'gpt-4o')).toBe(false);
  expect(supportsFastMode({id: 'anthropic', protocol: 'anthropic'}, undefined)).toBe(false);
});

function providerFixture(id: string, protocol: Provider['protocol']) {
  const provider = providerSchema.parse({
    id,
    protocol,
    name: id,
    baseURL: id === 'openai' ? 'https://api.openai.com/v1' : 'https://api.example.test/v1',
    auth: id === 'chatgpt-api' ? 'oauth' : 'none',
    catalog: protocol === 'anthropic' ? 'anthropic' : 'openai',
    metadataVersion: 1,
  });
  const account = accountSchema.parse({
    id: crypto.randomUUID(),
    providerId: id,
    alias: id,
    credential: id === 'chatgpt-api' ? {kind: 'keyring', key: crypto.randomUUID()} : {kind: 'none'},
    status: 'valid',
    validatedAt: null,
  });
  return {provider, account};
}

function modelFixture(id: string) {
  return modelSchema.parse({
    id,
    name: id,
    capabilities: {reasoning: 'supported'},
    reasoningEfforts: ['high'],
    contextLimit: 128_000,
    outputLimit: 8192,
    pricing: null,
    source: 'provider',
    fetchedAt: new Date().toISOString(),
    metadataSource: null,
    metadataFetchedAt: null,
  });
}

function wireFixture(id: string, protocol: Provider['protocol'], modelId: string) {
  const {provider, account} = providerFixture(id, protocol);
  const requests: {url: string; body: Record<string, unknown>; headers: Headers}[] = [];
  const fetchImpl = (async (url, init) => {
    requests.push({url: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers)});
    if (protocol === 'anthropic') {
      return Response.json({
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model: modelId,
        content: [{type: 'text', text: 'Done'}],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: {input_tokens: 10, output_tokens: 1},
      });
    }
    if (protocol === 'chat') {
      return Response.json({
        id: 'chatcmpl_fixture',
        created: 1,
        model: modelId,
        choices: [{index: 0, message: {role: 'assistant', content: 'Done'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 10, completion_tokens: 1, total_tokens: 11},
      });
    }
    if (protocol === 'gemini') {
      return Response.json({
        candidates: [{content: {role: 'model', parts: [{text: 'Done'}]}, finishReason: 'STOP'}],
        usageMetadata: {promptTokenCount: 10, candidatesTokenCount: 1},
      });
    }
    const message = {
      type: 'message',
      id: 'msg_fixture',
      role: 'assistant',
      status: 'completed',
      content: [{type: 'output_text', text: 'Done', annotations: []}],
    };
    const response = {
      id: 'resp_fixture',
      created_at: 1,
      model: modelId,
      status: 'completed',
      output: [message],
      usage: {input_tokens: 10, output_tokens: 1},
    };
    if (!requests.at(-1)?.body.stream) return Response.json(response);
    const events = [
      {type: 'response.created', response: {...response, status: 'in_progress', output: []}},
      {type: 'response.output_item.added', output_index: 0, item: {...message, content: []}},
      {type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: message.id, delta: 'Done'},
      {type: 'response.output_item.done', output_index: 0, item: message},
      {type: 'response.completed', response},
    ];
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
      headers: {'content-type': 'text/event-stream'},
    });
  }) as typeof fetch;
  const transport = new ProviderTransport(
    provider,
    account,
    memoryVault(),
    new ConfiguredNetworkPolicy(),
    fetchImpl,
    async () => 'fixture-oauth-token',
  );
  const adapter = new ProviderAdapter(transport, modelId, modelFixture(modelId));
  const request: ModelRequest = {
    requestId: crypto.randomUUID(),
    modelId,
    messages: [{role: 'user', content: 'Hello'}],
    tools: [],
    instructions: 'Be brief.',
    cacheKey: 'fixture-session',
    maxOutputTokens: 4096,
  };
  return {adapter, request, requests};
}

const fastBeta = 'fast-mode-2026-02-01';

test.each(['openai', 'chatgpt-api'])('%s Responses sends priority with existing options intact', async id => {
  const {adapter, request, requests} = wireFixture(id, 'responses', 'gpt-5.4');
  await adapter.generate({...request, reasoningEffort: 'high', fastMode: false});
  await adapter.generate({...request, reasoningEffort: 'high', fastMode: true});
  const [standard, fast] = requests;
  expect(fast?.url).toEndWith('/responses');
  expect(standard?.body).toMatchObject({store: false, reasoning: {effort: 'high'}});
  expect(typeof standard?.body.prompt_cache_key).toBe('string');
  expect(standard?.body).not.toHaveProperty('service_tier');
  expect(fast?.body).toEqual({...standard?.body, service_tier: 'priority'});
  expect(fast?.headers.get('session_id')).toBe(standard?.headers.get('session_id'));
  if (id === 'chatgpt-api') expect(fast?.headers.get('authorization')).toBe('Bearer fixture-oauth-token');
});

test('OpenAI Chat sends native priority and retains explicit reasoning effort', async () => {
  const {adapter, request, requests} = wireFixture('openai', 'chat', 'gpt-5.4');
  await adapter.generate({...request, reasoningEffort: 'high', fastMode: true});
  expect(requests[0]?.url).toEndWith('/chat/completions');
  expect(requests[0]?.body).toMatchObject({reasoning_effort: 'high', service_tier: 'priority'});
  await adapter.generate({...request, reasoningEffort: 'high'});
  expect(requests[1]?.body).toMatchObject({reasoning_effort: 'high'});
  expect(requests[1]?.body).not.toHaveProperty('service_tier');
});

test('Anthropic speed enables the SDK beta and preserves adaptive thinking and effort', async () => {
  const {adapter, request, requests} = wireFixture('anthropic', 'anthropic', 'claude-opus-4-6');
  await adapter.generate({...request, reasoningEffort: 'high', fastMode: false});
  await adapter.generate({...request, reasoningEffort: 'high', fastMode: true});
  await adapter.generate(request);
  await adapter.generate({...request, fastMode: true});
  const [standard, fast, omitted, fastWithoutEffort] = requests;
  expect(standard?.body).toMatchObject({thinking: {type: 'adaptive'}, output_config: {effort: 'high'}});
  expect(fast?.body).toEqual({...standard?.body, speed: 'fast'});
  expect(fastWithoutEffort?.body.speed).toBe('fast');
  expect(fast?.headers.get('anthropic-beta')?.split(',')).toContain(fastBeta);
  expect(fastWithoutEffort?.headers.get('anthropic-beta')?.split(',')).toContain(fastBeta);
  for (const entry of [standard, omitted]) {
    expect(entry?.body).not.toHaveProperty('speed');
    expect(entry?.body).not.toHaveProperty('service_tier');
    expect(entry?.headers.get('anthropic-beta') ?? '').not.toContain(fastBeta);
  }
});

test.each([
  ['deepseek', 'chat', 'deepseek-reasoner'],
  ['google', 'gemini', 'gemini-2.5-pro'],
  ['openai', 'responses', 'gpt-5-nano'],
] as const)('%s / %s / %s cannot serialize Fast Mode', async (id, protocol, modelId) => {
  const {adapter, request, requests} = wireFixture(id, protocol, modelId);
  await adapter.generate({...request, fastMode: true});
  await adapter.generate({...request, fastMode: false});
  expect(requests[0]?.body).toEqual(requests[1]?.body);
  expect(requests[0]?.body).not.toHaveProperty('service_tier');
  expect(requests[0]?.body).not.toHaveProperty('speed');
  expect(requests[0]?.headers.get('anthropic-beta') ?? '').not.toContain(fastBeta);
});

function sessionFixture() {
  const {provider, account} = providerFixture('openai', 'responses');
  const supported = modelFixture('gpt-5.4');
  const unsupported = modelFixture('gpt-5-nano');
  const selection = {accountId: account.id, modelId: supported.id};
  const session = (id: string, pick: Selection) => ({id, selection: pick, messages: []});
  const sent: (boolean | undefined)[] = [];
  const fixture = createClientFixture({
    listAccounts: () => [account],
    getAccount: () => account,
    resolveSelection: () => selection,
    cachedModels: () => [supported, unsupported],
    startSession: (_project, pick) => session(crypto.randomUUID(), pick ?? selection),
    setSessionSelection: session,
    async *sendTurn(_id, _content, _signal, _max, _cost, _effort, _input, _attachments, fastMode) {
      sent.push(fastMode);
      yield {type: 'textDelta', text: 'Done'};
    },
  });
  fixture.settings.providers = [provider];
  fixture.settings.accounts = [account];
  fixture.settings.activeAccountId = account.id;
  return {...fixture, sent, supported, unsupported};
}

test('Fast Mode is opt-in, forwarded, and restricted to the idle session', async () => {
  const {client, sent, settings, supported, unsupported} = sessionFixture();
  expect(client.status()).toMatchObject({fastMode: false, fastModeSupported: true});
  const before = structuredClone(settings);
  client.setFastMode(true);
  expect(client.status().fastMode).toBe(true);
  expect(settings).toEqual(before);

  const turn = client.sendMessage('First request')[Symbol.asyncIterator]();
  try {
    await turn.next();
    expect(sent).toEqual([true]);
    expect(client.status().fastMode).toBe(true);
    expect(() => client.setFastMode(false)).toThrow(expect.objectContaining({code: 'POLICY'}));
  } finally {
    await turn.return?.();
  }

  client.selectModel(unsupported.id, {scope: 'session'});
  expect(client.status()).toMatchObject({fastMode: false, fastModeSupported: false});
  expect(() => client.setFastMode(true)).toThrow(expect.objectContaining({code: 'UNSUPPORTED'}));
  await Array.fromAsync(client.sendMessage('Unsupported model'));
  expect(sent).toEqual([true, undefined]);

  client.selectModel(supported.id, {scope: 'session'});
  expect(client.status().fastMode).toBe(false);
  client.setFastMode(true);
  client.createSession();
  expect(client.status().fastMode).toBe(false);
  client.setFastMode(true);
  client.clearSessionView();
  expect(client.status().fastMode).toBe(false);
});

test('pending Fast Mode is scoped to the selected account even without cached model metadata', async () => {
  const {client, ports, sent, settings, supported} = sessionFixture();
  ports.cachedModels = () => [];
  const otherAccount = {...settings.accounts[0]!, id: crypto.randomUUID(), alias: 'project'};
  settings.accounts.push(otherAccount);
  const startSession = ports.startSession;
  ports.startSession = (project, pick) =>
    startSession(project, project ? {accountId: otherAccount.id, modelId: supported.id} : pick);

  expect(client.status()).toMatchObject({activeModel: null, fastModeSupported: true});
  client.setFastMode(true);
  await Array.fromAsync(client.sendMessage('Project request', {projectScoped: true}));
  expect(sent).toEqual([undefined]);
  expect(client.status()).toMatchObject({fastMode: false, fastModeSupported: true});
});

test('core forwards Fast Mode on continuation requests and omits it on a standard turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-fast-turn-'));
  const db = openPrivateDatabase(root);
  try {
    const requests: ModelRequest[] = [];
    const model: ModelPort = {
      async *stream(request) {
        requests.push(request);
        if (requests.length > 1) yield {type: 'textDelta', text: 'Done'};
        yield {
          type: 'completed',
          finishReason: 'stop',
          ...(requests.length === 1 ? {endTurn: false} : {}),
          usage: {inputTokens: 10, outputTokens: 1, costUSD: null},
        };
      },
      async generate() {
        throw new Error('Unexpected generation outside of the turn');
      },
    };
    const selection = {accountId: crypto.randomUUID(), modelId: 'gpt-5.4'};
    const conversation = new Conversation(selection, model, new SqliteConversations(db));
    await Array.fromAsync(
      conversation.send('Fast', undefined, undefined, undefined, 'high', undefined, undefined, true),
    );
    expect(requests).toHaveLength(2);
    for (const request of requests) expect(request).toMatchObject({fastMode: true, reasoningEffort: 'high'});
    await Array.fromAsync(conversation.send('Standard'));
    expect(requests).toHaveLength(3);
    expect(requests[2]).not.toHaveProperty('fastMode');
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('Fast Mode changes and errors propagate over remote IPC', async () => {
  const {client, unsupported} = sessionFixture();
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  const host = new CosmewIpcHost(client, {
    send: message => replies.forEach(listener => listener(message)),
    onMessage(listener) {
      requests.add(listener);
      return () => requests.delete(listener);
    },
  });
  try {
    const remote = await RemoteCosmewClient.connect({
      send: message => requests.forEach(listener => listener(message)),
      onMessage(listener) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onExit: () => () => {},
      close: () => replies.clear(),
    });
    expect(remote.status()).toMatchObject({fastMode: false, fastModeSupported: true});
    await remote.call('setFastMode', true);
    expect(remote.status().fastMode).toBe(true);
    await remote.call('setFastMode', false);
    expect(remote.status().fastMode).toBe(false);
    await remote.call('selectModel', unsupported.id, {scope: 'session'});
    await expect(remote.call('setFastMode', true)).rejects.toMatchObject({code: 'UNSUPPORTED'});
    expect(remote.status()).toMatchObject({fastMode: false, fastModeSupported: false});
  } finally {
    await host.dispose();
  }
});

test.each(['', 'on', 'off', 'status'])('/fast %s uses the Fast Mode handler', args => {
  const parsed = parseSlashCommand(args ? '/fast ' + args : '/fast');
  expect(parsed.error).toBeUndefined();
  expect(parsed.definition?.handler).toBe('fast');
  expect(parsed.args).toBe(args);
});
