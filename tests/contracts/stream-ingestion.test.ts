import {expect, spyOn, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {accountSchema, providerSchema, settingsSchema, type ModelEvent, type ModelRequest} from '@cosmew/contracts';
import {ProviderAdapter, ProviderTransport} from '@cosmew/models';
import {ConfiguredNetworkPolicy} from '@cosmew/security';
import {openPrivateDatabase, SqliteSettings} from '@cosmew/persistence';
import {providerAccessPolicy} from '../../apps/cli/src/bootstrap/provider-access';
import {memoryVault} from '../fixtures';

const provider = providerSchema.parse({
  id: 'p6-chat',
  name: 'Chat fixture',
  protocol: 'chat',
  baseURL: 'https://provider.example/v1',
  auth: 'none',
  catalog: 'openai',
  metadataVersion: 1,
  timeoutMs: 2000,
  streamIdleTimeoutMs: 250,
});

const account = accountSchema.parse({
  id: crypto.randomUUID(),
  providerId: provider.id,
  alias: 'fixture',
  credential: {kind: 'none'},
  status: 'unvalidated',
  validatedAt: null,
});

const request: ModelRequest = {
  requestId: crypto.randomUUID(),
  modelId: 'chat-fixture',
  messages: [{role: 'user', content: 'Start'}],
  tools: [],
};

const packet = (delta: object, finish: 'stop' | null = null) =>
  `data: ${JSON.stringify({
    id: 'fixture',
    choices: [{index: 0, delta, finish_reason: finish}],
    ...(finish ? {usage: {prompt_tokens: 5, completion_tokens: 3, total_tokens: 8}} : {}),
  })}\r\n\r\n`;

function adapterFor(chunks: Uint8Array[], delay?: (at: number) => number) {
  const fetchFixture = (async () => {
    let at = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (at === chunks.length) {
            controller.close();
            return;
          }
          const sleep = delay?.(at);
          if (sleep) await Bun.sleep(sleep);
          controller.enqueue(chunks[at++]!);
        },
      }),
      {headers: {'content-type': 'text/event-stream'}},
    );
  }) as unknown as typeof fetch;
  const transport = new ProviderTransport(
    provider,
    account,
    memoryVault(),
    new ConfiguredNetworkPolicy(),
    fetchFixture,
  );
  return new ProviderAdapter(transport, request.modelId);
}
const encode = (text: string) => new TextEncoder().encode(text);

test('socket-free SSE preserves fragmented UTF-8 and order when total stream time exceeds the idle deadline', async () => {
  const first = encode(packet({content: 'first 🙂'}));
  const split = first.indexOf(0xf0) + 1;
  const events: ModelEvent[] = [];
  const adapter = adapterFor(
    [
      first.slice(0, split),
      first.slice(split),
      ...Array.from({length: 5}, (_, at) => encode(packet({content: String(at)}))),
      encode(packet({}, 'stop') + 'data: [DONE]\r\n\r\n'),
    ],
    () => 55,
  );
  for await (const event of adapter.stream(request)) events.push(event);
  expect(events.filter(event => event.type === 'textDelta').map(event => event.text)).toEqual([
    'first 🙂',
    '0',
    '1',
    '2',
    '3',
    '4',
  ]);
  expect(events.at(-1)).toMatchObject({type: 'completed', usage: {inputTokens: 5, outputTokens: 3}});
});

test('socket-free SSE still times out after the last activity and rejects invalid tool schemas at request setup', async () => {
  const adapter = adapterFor([encode(packet({content: 'first'})), encode(packet({}, 'stop'))], at => (at ? 550 : 40));
  const events: ModelEvent[] = [];
  const consume = async (modelRequest: ModelRequest) => {
    for await (const event of adapter.stream(modelRequest)) events.push(event);
  };
  await expect(consume(request)).rejects.toMatchObject({code: 'TIMEOUT'});
  expect(events).toContainEqual({type: 'textDelta', text: 'first'});
  expect(events.some(event => event.type === 'completed')).toBe(false);
  await expect(
    consume({
      ...request,
      tools: [{name: 'bad', description: 'invalid tool schema', inputSchema: {type: 'not-a-schema-type'}}],
    }),
  ).rejects.toMatchObject({code: 'INVALID_INPUT'});
});

test('transport policy reuses a validated grant and immediately sees cross-connection revocation', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cosmew-p6-grant-'));
  const db = openPrivateDatabase(directory);
  const other = openPrivateDatabase(directory);
  try {
    const settings = new SqliteSettings(db);
    const writer = new SqliteSettings(other);
    settings.update(state => {
      state.accounts.push(account);
      state.providers.push(provider);
    });
    const configured = new ConfiguredNetworkPolicy();
    const parse = spyOn(configured, 'authorize');
    const guard = providerAccessPolicy(settings, configured, provider, account);
    for (let i = 0; i < 40; i++) guard.authorize(provider, account);
    expect(parse).toHaveBeenCalledTimes(1);

    // Journal commits change the database revision, but leave the validated
    // provider and grant intact. The full Zod policy need not run again.
    db.exec('CREATE TABLE p6_journal_fixture (id INTEGER); INSERT INTO p6_journal_fixture VALUES (1)');
    guard.authorize(provider, account);
    expect(parse).toHaveBeenCalledTimes(1);

    writer.update(state => {
      state.accounts[0]!.status = 'logged-out';
    });
    expect(() => guard.authorize(provider, account)).toThrow(expect.objectContaining({code: 'POLICY'}));
    expect(parse).toHaveBeenCalledTimes(2);
    expect(() => guard.authorize(provider, account)).toThrow(expect.objectContaining({code: 'POLICY'}));

    writer.update(state => {
      state.accounts[0]!.status = 'valid';
      state.accounts[0]!.authGeneration = 2;
    });
    expect(() => guard.authorize(provider, account)).toThrow(expect.objectContaining({code: 'POLICY'}));

    settings.update(state => {
      state.accounts[0]!.authGeneration = 1;
      state.providers[0]!.baseURL = 'https://replacement.example/v1';
    });
    expect(() => guard.authorize(provider, account)).toThrow(expect.objectContaining({code: 'POLICY'}));
  } finally {
    other.close();
    db.close();
    rmSync(directory, {recursive: true, force: true});
  }
});

test('journal and other unrelated writes leave the provider grant revision stable', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cosmew-settings-revision-'));
  const db = openPrivateDatabase(directory);
  const other = openPrivateDatabase(directory);
  try {
    const settings = new SqliteSettings(db);
    const writer = new SqliteSettings(other);
    settings.update(state => {
      state.accounts.push(account);
      state.providers.push(provider);
    });
    const guard = providerAccessPolicy(settings, new ConfiguredNetworkPolicy(), provider, account);
    guard.authorize(provider, account);
    const read = spyOn(settings, 'read');
    void settingsSchema.parse;
    const parse = spyOn(settingsSchema, 'parse');
    try {
      for (const connection of [db, other]) {
        connection.query('INSERT INTO conversations(id,selection) VALUES(?,?)').run(crypto.randomUUID(), '{}');
        for (let i = 0; i < 50; i++) guard.authorize(provider, account);
      }
      expect(read).toHaveBeenCalledTimes(0);
      expect(parse).toHaveBeenCalledTimes(0);
    } finally {
      parse.mockRestore();
      read.mockRestore();
    }
    // Even a writer outside SqliteSettings invalidates the grant.
    other
      .query('UPDATE settings SET data=? WHERE id=1')
      .run(JSON.stringify({...writer.read(), accounts: [{...account, status: 'logged-out'}]}));
    expect(() => guard.authorize(provider, account)).toThrow(expect.objectContaining({code: 'POLICY'}));
  } finally {
    other.close();
    db.close();
    rmSync(directory, {recursive: true, force: true});
  }
});

test('transport passes original byte views through on demand and cancels the source', async () => {
  const chunks = [encode('first'), encode('second')];
  const pull = spyOn(
    {
      read(controller: ReadableStreamDefaultController<Uint8Array>) {
        controller.enqueue(chunks.shift()!);
      },
    },
    'read',
  );
  const cancel = spyOn({cancel(_reason: unknown) {}}, 'cancel');
  const transport = new ProviderTransport(
    provider,
    account,
    memoryVault(),
    new ConfiguredNetworkPolicy(),
    (async () =>
      new Response(new ReadableStream<Uint8Array>({pull, cancel}, {highWaterMark: 0}), {
        headers: {'content-type': 'text/event-stream'},
      })) as unknown as typeof fetch,
  );
  const response = await transport.request('https://provider.example/v1/chat/completions');
  const reader = response.body!.getReader();
  await Bun.sleep(0);
  expect(pull).toHaveBeenCalledTimes(0);
  const first = chunks[0];
  expect((await reader.read()).value).toBe(first);
  await Bun.sleep(0);
  expect(pull).toHaveBeenCalledTimes(1);
  await reader.cancel('finished');
  expect(cancel).toHaveBeenCalledWith('finished');
});

test('tool schemas compile once across adapter instances and rebuild after an in-place schema change', async () => {
  const requireModelDependency = createRequire(new URL('../../packages/models/package.json', import.meta.url));
  const Ajv = requireModelDependency('ajv').default;
  // Spy on the shared Ajv core prototype: a spy on the subclass prototype leaves an own `compile`
  // behind after restore and hides later core-prototype spies in the same process.
  const ajvCore = Object.getPrototypeOf(Ajv.prototype) as {compile(schema: unknown): unknown};
  const compile = spyOn(ajvCore, 'compile');
  const property = {type: 'string'};
  const tools = [
    {
      name: 'cache_fixture_lookup',
      description: 'Cache fixture',
      inputSchema: {type: 'object', properties: {key: property}},
    },
  ];
  const chunks = [encode(packet({content: 'result'}) + packet({}, 'stop') + 'data: [DONE]\r\n\r\n')];
  const stream = (descriptors: ModelRequest['tools']) =>
    Array.fromAsync(adapterFor(chunks).stream({...request, tools: descriptors}));
  try {
    await stream(tools);
    expect(compile).toHaveBeenCalledTimes(1);
    await stream(structuredClone(tools));
    expect(compile).toHaveBeenCalledTimes(1);
    property.type = 'number';
    await stream(tools);
    expect(compile).toHaveBeenCalledTimes(2);
    property.type = 'invalid';
    await expect(stream(tools)).rejects.toMatchObject({code: 'INVALID_INPUT'});
  } finally {
    compile.mockRestore();
  }
});
