import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  modelSchema,
  providerSchema,
  type Account,
  type Message,
  type ModelInfo,
  type ModelPort,
  type ModelRequest,
  type ProviderReplay,
  type ToolPort,
} from '@cosmew/contracts';
import {Conversation, estimateTokens} from '@cosmew/core';
import {estimateRequestInputTokens, ProviderAdapter, ProviderTransport} from '@cosmew/models';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {ConfiguredNetworkPolicy} from '@cosmew/security';
import {dialogFixture} from '../../apps/tui/src/core/features/picker/test-fixture';
import {contextSize, snapshotSourceHash} from '../../packages/core/src/context/builder';
import {memoryVault} from '../fixtures';

const openAI = 'https://api.openai.com/v1';
const gateway = 'https://api.example.test/v1';
const selection = {accountId: '00000000-0000-4000-8000-000000000001', modelId: 'o3'};
const encryptedContent = 'PRIVATE_REPLAY_MARKER'.padEnd(500_000, 'X');
const providerReplay: ProviderReplay = {
  version: 1,
  providerId: 'openai',
  ...selection,
  protocol: 'responses',
  endpointHash: 'a'.repeat(64),
  parts: [{type: 'reasoning', text: '', metadata: {itemId: 'rs_history', reasoningEncryptedContent: encryptedContent}}],
};
const previousAnswer: Message = {role: 'assistant', content: 'Previous answer'};
const user: Message = {role: 'user', content: 'Continue'};
const longReasoning = '考'.repeat(166_667);

test('context sizing excludes assistant replay and reasoning while durable fingerprints still include both', () => {
  const history = [user, previousAnswer];
  for (const metadata of [{providerReplay}, {reasoning: longReasoning}, {providerReplay, reasoning: longReasoning}]) {
    const withMetadata = [user, {...previousAnswer, ...metadata}];
    expect(contextSize(withMetadata)).toEqual(contextSize(history));
    expect(estimateTokens(withMetadata)).toBe(estimateTokens(history));
    expect(snapshotSourceHash(withMetadata)).not.toBe(snapshotSourceHash(history));
  }
});

test('context sizing counts reasoning and replay keys on objects other than assistant messages', () => {
  const value = {
    inputSchema: {type: 'object', properties: {reasoning: {type: 'string', description: 'Giải thích'}}},
    plain: {reasoning: longReasoning, providerReplay: 'schema data'},
    tool: {role: 'tool', reasoning: 'tool data'},
  };
  const bytes = Buffer.byteLength(JSON.stringify(value));
  expect(contextSize(value)).toEqual({bytes, media: 0});
  expect(estimateTokens(value)).toBe(Math.ceil(bytes / 3));
});

const baseRequest: ModelRequest = {
  requestId: crypto.randomUUID(),
  modelId: selection.modelId,
  messages: [user],
  tools: [],
};

function responsesFixture(
  id: string,
  baseURL: string,
  reasoning: ModelInfo['capabilities']['reasoning'],
  options: Pick<ModelInfo, 'reasoningEfforts' | 'reasoningOptions'> = {},
  modelId = selection.modelId,
) {
  const provider = providerSchema.parse({
    id,
    name: id,
    baseURL,
    protocol: 'responses',
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const account: Account = {
    id: selection.accountId,
    providerId: id,
    alias: id,
    credential: {kind: 'none'},
    status: 'valid',
    validatedAt: null,
  };
  const model = modelSchema.parse({
    id: modelId,
    name: modelId,
    capabilities: {reasoning},
    ...options,
    contextLimit: 8000,
    outputLimit: 1000,
    pricing: {inputPerMillion: 3, outputPerMillion: 15, currency: 'USD'},
    source: 'provider',
    fetchedAt: new Date().toISOString(),
    metadataSource: null,
    metadataFetchedAt: null,
  });
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({
      id: 'resp_fixture',
      created_at: 1,
      model: modelId,
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_fixture',
          role: 'assistant',
          status: 'completed',
          content: [{type: 'output_text', text: 'Done', annotations: []}],
        },
      ],
      usage: {input_tokens: 10, output_tokens: 1},
    });
  }) as typeof fetch;
  const transport = new ProviderTransport(provider, account, memoryVault(), new ConfiguredNetworkPolicy(), fetchImpl);
  return {adapter: new ProviderAdapter(transport, modelId, model), bodies, request: {...baseRequest, modelId}};
}

test('request input estimates exclude replay and reasoning from messages', () => {
  const request = {...baseRequest, messages: [user, previousAnswer]};
  for (const metadata of [{providerReplay}, {reasoning: longReasoning}, {providerReplay, reasoning: longReasoning}]) {
    expect(estimateRequestInputTokens({...request, messages: [user, {...previousAnswer, ...metadata}]})).toBe(
      estimateRequestInputTokens(request),
    );
  }
});

test('the request cost guard permits replay under an affordable cap and still rejects a genuinely low cap', async () => {
  const {adapter, bodies, request} = responsesFixture('openai', openAI, 'supported');
  const boundReplay = {...providerReplay, endpointHash: new Bun.CryptoHasher('sha256').update(openAI).digest('hex')};
  const cappedRequest = {
    ...request,
    messages: [user, {...previousAnswer, providerReplay: boundReplay, reasoning: longReasoning}, user],
    maxOutputTokens: 100,
    maxEstimatedCostUSD: 0.005,
  };
  await expect(adapter.generate(cappedRequest)).resolves.toMatchObject({text: 'Done'});
  expect(bodies[0]?.input).toContainEqual(
    expect.objectContaining({type: 'reasoning', encrypted_content: encryptedContent}),
  );
  await expect(adapter.generate({...cappedRequest, maxEstimatedCostUSD: 0.0001})).rejects.toMatchObject({
    code: 'BUDGET',
  });
  expect(bodies).toHaveLength(1);
});

test('a turn with 500 KB of replay stays within an 8,000-token window, persists final reasoning, and keeps replay private', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cosmew-thinking-efficiency-'));
  const db = openPrivateDatabase(directory);
  try {
    const store = new SqliteConversations(db);
    const requests: ModelRequest[] = [];
    const usage = {inputTokens: 10, outputTokens: 1, costUSD: null};
    const model: ModelPort = {
      async *stream(request) {
        requests.push(request);
        const first = requests.length === 1;
        yield {type: 'reasoningDelta', text: first ? 'Previous reasoning' : 'Final reasoning'};
        yield {type: 'textDelta', text: first ? previousAnswer.content : 'Final answer'};
        if (first) yield {type: 'providerReplay', replay: providerReplay};
        yield {type: 'completed', finishReason: 'stop', usage};
      },
      generate: async () => {
        throw new Error('Unexpected compaction request');
      },
    };
    const conversation = new Conversation(selection, model, store, undefined, undefined, undefined, undefined, {
      contextLimit: () => 8000,
    });
    const first = await Array.fromAsync(conversation.send('Start'));
    const second = await Array.fromAsync(conversation.send('Continue'));
    expect(second.at(-1)).toMatchObject({type: 'completed', finishReason: 'stop'});
    expect([...first, ...second].map(e => e.type)).not.toContain('context.compacted');
    expect([...first, ...second].map(e => e.type)).not.toContain('providerReplay');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages).toContainEqual({...previousAnswer, reasoning: 'Previous reasoning', providerReplay});
    const stored = new SqliteConversations(db).get(conversation.id)!;
    expect(stored.recovery?.messages.at(-1)).toEqual({
      role: 'assistant',
      content: 'Final answer',
      reasoning: 'Final reasoning',
    });
    const {client} = dialogFixture({getSession: () => stored});
    const publicSession = client.getSession(conversation.id);
    expect(publicSession?.messages.filter(message => message.role === 'assistant')).toMatchObject([
      {content: 'Previous answer', reasoning: 'Previous reasoning'},
      {content: 'Final answer', reasoning: 'Final reasoning'},
    ]);
    expect(JSON.stringify(publicSession)).not.toContain('providerReplay');
    expect(JSON.stringify(publicSession)).not.toContain('PRIVATE_REPLAY_MARKER');
  } finally {
    db.close();
    rmSync(directory, {recursive: true, force: true});
  }
});

test.each(['provider pause', 'steering', 'artifact check', 'Stop hook'] as const)(
  'the %s continuation keeps reasoning in the next request and committed history',
  async continuation => {
    const directory = mkdtempSync(join(tmpdir(), 'cosmew-thinking-continuation-'));
    const db = openPrivateDatabase(directory);
    try {
      const store = new SqliteConversations(db);
      const requests: ModelRequest[] = [];
      const usage = {inputTokens: 10, outputTokens: 1, costUSD: null};
      const pause = continuation === 'provider pause';
      const replay: ProviderReplay = {
        ...providerReplay,
        parts: [{type: 'reasoning', text: '', metadata: {reasoningEncryptedContent: 'pause-state'}}],
      };
      const model: ModelPort = {
        async *stream(request) {
          requests.push(request);
          if (requests.length === 1) {
            yield {type: 'reasoningDelta', text: 'Continuation reasoning'};
            if (pause) yield {type: 'providerReplay', replay};
            else yield {type: 'textDelta', text: 'Initial response'};
            yield {type: 'completed', finishReason: 'stop', ...(pause ? {endTurn: false} : {}), usage};
          } else {
            yield {type: 'reasoningDelta', text: 'Final reasoning'};
            yield {type: 'textDelta', text: 'Final answer'};
            yield {type: 'completed', finishReason: 'stop', usage};
          }
        },
        generate: async () => {
          throw new Error('Unexpected compaction request');
        },
      };
      const artifact = continuation === 'artifact check';
      const tools: ToolPort | undefined = artifact
        ? {
            descriptors: () => [
              {name: 'write', description: 'Write a file', inputSchema: {type: 'object'}, capability: 'fs.write'},
            ],
            invoke: async () => {
              throw new Error('Unexpected tool call');
            },
          }
        : undefined;
      const conversation = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {
        hooks:
          continuation === 'Stop hook'
            ? {
                snapshot: () => ({supported: true, hooks: []}),
                run: async input => ({
                  action: input.event === 'Stop' && !input.stopHookActive ? 'block' : 'continue',
                  events: [],
                }),
              }
            : undefined,
      });
      for await (const event of conversation.send(artifact ? 'Create report.md' : 'Explain the result')) {
        if (continuation === 'steering' && event.type === 'textDelta' && event.text === 'Initial response') {
          expect(conversation.steer('Add one example', undefined, {preempt: false}).accepted).toBe(true);
        }
      }
      const assistantStep: Message = {
        role: 'assistant',
        content: pause ? '' : 'Initial response',
        reasoning: 'Continuation reasoning',
        ...(pause ? {providerReplay: replay} : {}),
      };
      expect(requests).toHaveLength(2);
      expect(requests[1]?.messages).toContainEqual(assistantStep);
      expect(store.recover(conversation.id).messages.filter(message => message.role === 'assistant')).toEqual([
        assistantStep,
        {role: 'assistant', content: 'Final answer', reasoning: 'Final reasoning'},
      ]);
    } finally {
      db.close();
      rmSync(directory, {recursive: true, force: true});
    }
  },
);

test.each([
  {id: 'openai', baseURL: openAI, reasoning: 'supported', expected: {summary: 'auto'}},
  {id: 'openai', baseURL: openAI, reasoning: 'unsupported', expected: undefined},
  {id: 'openai', baseURL: openAI, reasoning: 'unknown', expected: undefined},
  {id: 'chatgpt-api', baseURL: 'https://chatgpt.com/backend-api/codex', reasoning: 'supported', expected: undefined},
  {id: 'openai', baseURL: gateway, reasoning: 'supported', expected: undefined},
] as const)(
  '$id at $baseURL with $reasoning reasoning uses the provider default',
  async ({id, baseURL, reasoning, expected}) => {
    const {adapter, bodies, request} = responsesFixture(id, baseURL, reasoning);
    await adapter.generate(request);
    expect(bodies[0]?.reasoning).toEqual(expected);
  },
);

test.each([{reasoningEfforts: ['high']}, {reasoningOptions: {efforts: ['high']}}] satisfies Array<
  Pick<ModelInfo, 'reasoningEfforts' | 'reasoningOptions'>
>)('advertised effort levels enable direct OpenAI summaries with provider default effort', async options => {
  const {adapter, bodies, request} = responsesFixture('openai', openAI, 'unknown', options);
  await adapter.generate(request);
  expect(bodies[0]?.reasoning).toEqual({summary: 'auto'});
});

test('direct OpenAI requests a default summary when the provider advertises reasoning for a model the SDK does not recognize', async () => {
  const {adapter, bodies, request} = responsesFixture('openai', openAI, 'supported', {}, 'fixture-reasoning-model');
  await adapter.generate(request);
  expect(bodies[0]?.reasoning).toEqual({summary: 'auto'});
});

test('an explicit unsupported capability takes precedence over advisory effort levels', async () => {
  const {adapter, bodies, request} = responsesFixture('openai', openAI, 'unsupported', {
    reasoningOptions: {efforts: ['high']},
  });
  await adapter.generate(request);
  expect(bodies[0]?.reasoning).toBeUndefined();
});

test.each([
  {id: 'openai', baseURL: openAI, expected: {effort: 'high', summary: 'auto'}},
  {id: 'chatgpt-api', baseURL: 'https://chatgpt.com/backend-api/codex', expected: {effort: 'high'}},
  {id: 'custom', baseURL: gateway, expected: {effort: 'high'}},
])('$id at $baseURL preserves the existing explicit reasoning effort policy', async ({id, baseURL, expected}) => {
  const {adapter, bodies, request} = responsesFixture(id, baseURL, 'supported', {reasoningEfforts: ['high']});
  await adapter.generate({...request, reasoningEffort: 'high'});
  expect(bodies[0]?.reasoning).toEqual(expected);
});
