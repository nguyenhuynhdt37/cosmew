import {expect, spyOn, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {modelSchema, providerSchema, type Account} from '@cosmew/contracts';
import {ProviderAdapter, providerPresets} from '@cosmew/models';
import {SqliteAccountVerifications} from '@cosmew/persistence';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {execCli} from '../../apps/cli/src/cli/exec/cli';
import {memoryVault} from '../fixtures';

test.each([
  {reasoning: 'supported', efforts: ['high', 'minimal', 'low'], expected: ['minimal']},
  {reasoning: 'unsupported', efforts: ['high', 'minimal'], expected: [undefined]},
  {reasoning: 'unknown', efforts: ['high', 'minimal'], expected: [undefined]},
  {reasoning: 'supported', efforts: ['high', 'low'], rejectsEffort: true, expected: ['low', undefined]},
] as const)('$reasoning Responses verification sends effort $expected', async fixture => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-probe-'));
  const bodies: {reasoning?: {effort?: string}; max_output_tokens?: number; stream?: boolean}[] = [];
  const respond = (async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as (typeof bodies)[number];
    bodies.push(body);
    if ('rejectsEffort' in fixture && body.reasoning?.effort) {
      return Response.json({error: {message: 'Unsupported reasoning effort'}}, {status: 400});
    }
    return Response.json({
      id: 'resp_fixture',
      created_at: 1,
      model: 'fixture-model',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_fixture',
          role: 'assistant',
          status: 'completed',
          content: [{type: 'output_text', text: 'OK', annotations: []}],
        },
      ],
      usage: {input_tokens: 5, output_tokens: 1},
    });
  }) as typeof fetch;
  const app = startup(root, {vault: memoryVault(), fetch: respond, offline: true});
  try {
    app.registry.add(
      providerSchema.parse({
        id: 'probe',
        name: 'Probe fixture',
        protocol: 'responses',
        baseURL: 'https://probe.invalid/v1',
        auth: 'none',
        catalog: 'manual',
        models: ['fixture-model'],
        metadataVersion: 1,
      }),
    );
    await app.accounts.add('probe', 'probe', {kind: 'none'});
    const client = app.createFutrynClient(root);
    await client.discoverModels();
    client.selectModel('fixture-model');
    app.settings.update(state => {
      const catalog = state.catalogs[0]!;
      catalog.models[0] = modelSchema.parse({
        ...catalog.models[0],
        capabilities: {reasoning: fixture.reasoning},
        reasoningEfforts: fixture.efforts,
        defaultReasoningEffort: 'high',
      });
    });
    expect(await client.verifyAccount()).toEqual({ok: true});
    expect(bodies.map(body => body.reasoning?.effort)).toEqual([...fixture.expected]);
    expect(bodies.every(body => body.max_output_tokens === 16 && !body.stream)).toBe(true);
  } finally {
    await app.shutdownCommands();
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

async function withFixture(
  run: (fixture: {
    requests: string[];
    failWith: (status?: number) => void;
    withState: <T>(run: (app: ReturnType<typeof startup>) => T | Promise<T>) => Promise<T>;
    exec: (flags?: string[]) => Promise<{exit: number; events: Record<string, unknown>[]}>;
  }) => Promise<void>,
  firstParty = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-exec-verification-'));
  const state = join(root, 'state');
  const env = {...process.env};
  process.env.COSMEW_HOME = state;
  process.env.COSMEW_EXEC_TIMINGS = '1';
  delete process.env.COSMEW_EXEC_VERIFY_ACCOUNT;
  const requests: string[] = [];
  const lines: string[] = [];
  let failureStatus: number | undefined;
  const respond = (async (input, init) => {
    const request = new Request(input, init);
    expect(request.headers.get('authorization')).toBe('Bearer fake-provider-key-marker');
    if (request.method === 'GET') {
      expect(new URL(request.url).pathname).toBe(firstParty ? '/api/v1/models' : '/v1/models');
      requests.push('models');
      return Response.json({data: [{id: 'fixture-model'}]});
    }
    const body = (await request.json()) as {stream?: boolean; messages?: {content?: unknown}[]};
    const compaction = body.messages?.some(
      message => typeof message.content === 'string' && message.content.startsWith('CONTEXT CHECKPOINT.'),
    );
    const verify = body.messages?.some(message => message.content === 'Reply with OK.');
    requests.push(compaction ? 'compaction' : verify ? 'verify' : 'turn');
    if (verify && firstParty) expect(body.stream).toBe(true);
    if (failureStatus)
      return Response.json(
        {
          error: {
            message: 'Private provider diagnostic',
            ...(failureStatus === 429 ? {code: 'insufficient_quota'} : {}),
          },
        },
        {status: failureStatus},
      );
    const base = {id: 'fixture', created: 123, model: 'fixture-model'};
    if (!body.stream)
      return Response.json({
        ...base,
        object: 'chat.completion',
        choices: [
          {index: 0, message: {role: 'assistant', content: 'verification-response-marker'}, finish_reason: 'stop'},
        ],
      });
    const packets = [
      {...base, choices: [{index: 0, delta: {role: 'assistant', content: 'Answer'}, finish_reason: null}]},
      {...base, choices: [{index: 0, delta: {}, finish_reason: 'stop'}]},
    ];
    return new Response(packets.map(packet => `data: ${JSON.stringify(packet)}\n\n`).join('') + 'data: [DONE]\n\n', {
      headers: {'content-type': 'text/event-stream'},
    });
  }) as typeof fetch;
  const fetchFixture = spyOn(globalThis, 'fetch').mockImplementation(respond);
  const output = spyOn(process.stdout, 'write').mockImplementation(value => {
    lines.push(String(value));
    return true;
  });
  const withState = async <T>(run: (app: ReturnType<typeof startup>) => T | Promise<T>): Promise<T> => {
    const app = startup(state);
    try {
      return await run(app);
    } finally {
      await app.shutdownCommands();
      app.db.close();
    }
  };
  try {
    process.env.COSMEW_FIXTURE_VERIFICATION_KEY = 'fake-provider-key-marker';
    await withState(async app => {
      app.registry.add(
        providerSchema.parse({
          id: 'fixture',
          name: 'Fixture',
          protocol: 'chat',
          baseURL: firstParty ? 'https://openrouter.ai/api/v1' : 'https://fixture.invalid/v1',
          auth: 'api-key',
          catalog: 'openai',
          metadataVersion: 1,
        }),
      );
      await app.accounts.add('fixture', 'fixture', {kind: 'env', name: 'COSMEW_FIXTURE_VERIFICATION_KEY'});
      const client = app.createFutrynClient(root);
      await client.discoverModels();
      client.selectModel('fixture-model');
    });
    await run({
      requests,
      withState,
      failWith: status => {
        failureStatus = status;
      },
      exec: async (flags = []) => {
        requests.length = 0;
        lines.length = 0;
        const prompt = flags.includes('--goal') ? [] : ['Answer the prompt'];
        const exit = await execCli([...prompt, '--cd', root, '--json', ...flags]);
        return {exit, events: lines.map(line => JSON.parse(line))};
      },
    });
  } finally {
    output.mockRestore();
    fetchFixture.mockRestore();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    rmSync(root, {recursive: true, force: true});
  }
}

test('a later exec opens the same state and sends only the turn request', async () => {
  await withFixture(async ({exec, requests}) => {
    const first = await exec();
    expect(first.exit).toBe(0);
    expect(requests).toEqual(['verify', 'turn']);
    const second = await exec();
    expect(second.exit).toBe(0);
    expect(requests).toEqual(['turn']);
    expect(second.events).toContainEqual(expect.objectContaining({type: 'turn.completed'}));
    const timing = second.events.at(-1);
    const verificationMs = Number(timing?.verifyFinishedMs) - Number(timing?.verifyStartedMs);
    expect(timing).toMatchObject({
      type: 'exec.timings',
      verifyStartedMs: expect.any(Number),
      verifyFinishedMs: expect.any(Number),
    });
    expect(verificationMs).toBeGreaterThanOrEqual(0);
    expect(verificationMs).toBeLessThan(50);
  });
});

test('expired verification records require a fresh provider probe', async () => {
  await withFixture(async ({exec, requests, withState}) => {
    expect((await exec()).exit).toBe(0);
    await withState(app => {
      const account = app.accounts.get('fixture');
      new SqliteAccountVerifications(app.db).record(
        {
          accountId: account.id,
          authGeneration: account.authGeneration!,
          providerId: account.providerId,
          modelId: 'fixture-model',
        },
        Date.now() - 25 * 60 * 60 * 1000,
      );
    });
    expect((await exec()).exit).toBe(0);
    expect(requests).toEqual(['verify', 'turn']);
  });
});

test('changing generation and logging out delete verification records', async () => {
  await withFixture(async ({exec, requests, withState}) => {
    expect((await exec()).exit).toBe(0);
    await withState(app => {
      app.settings.update(state => {
        state.accounts[0]!.authGeneration = 2;
      });
      expect(app.db.query('SELECT * FROM account_verifications').all()).toEqual([]);
    });
    expect((await exec()).exit).toBe(0);
    expect(requests).toEqual(['verify', 'turn']);
    await withState(async app => {
      const account = app.accounts.get('fixture');
      await app.accounts.logout(account.id);
      expect(app.db.query('SELECT * FROM account_verifications').all()).toEqual([]);
    });
    expect((await exec()).exit).toBe(2);
    expect(requests).toEqual([]);
    await withState(async app => {
      const account = app.accounts.get('fixture');
      await app.accounts.reauthenticate(account.id, {kind: 'env', name: 'COSMEW_FIXTURE_VERIFICATION_KEY'});
      const client = app.createFutrynClient();
      await client.discoverModels();
      client.selectModel('fixture-model');
    });
    expect((await exec()).exit).toBe(0);
    expect(requests).toEqual(['verify', 'turn']);
  });
});

for (const firstParty of [false, true]) {
  test.each([
    {status: 401, exitCode: 1, code: 'AUTH'},
    {status: 403, exitCode: 1, code: 'AUTH'},
    {status: 402, exitCode: 3, code: 'PROVIDER_BILLING'},
    {status: 429, exitCode: 3, code: 'PROVIDER_BILLING'},
    {status: 404, exitCode: 2, code: 'NOT_FOUND'},
  ])(
    `cached exec (first-party=${firstParty}) maps HTTP $status like a failed probe and deletes the record`,
    async ({status, exitCode, code}) => {
      await withFixture(async ({exec, requests, failWith, withState}) => {
        expect((await exec()).exit).toBe(0);
        failWith(status);
        const cached = await exec();
        expect(cached.exit).toBe(exitCode);
        expect(requests).toEqual(['turn']);
        const failure = cached.events.find(event => event.type === 'turn.failed');
        expect(failure).toMatchObject({error: {code}});
        await withState(app => expect(app.db.query('SELECT * FROM account_verifications').all()).toEqual([]));
        const cold = await exec();
        expect(cold.exit).toBe(exitCode);
        expect(requests).toEqual(['verify']);
        expect(cold.events.find(event => event.type === 'turn.failed')?.error).toEqual(failure?.error);
        failWith();
        expect((await exec()).exit).toBe(0);
        expect(requests).toEqual(['verify', 'turn']);
      }, firstParty);
    },
  );
}

test('the environment override and flag both force preflight on a fresh record', async () => {
  await withFixture(async ({exec, requests, failWith, withState}) => {
    expect((await exec()).exit).toBe(0);
    process.env.COSMEW_EXEC_VERIFY_ACCOUNT = 'always';
    expect((await exec()).exit).toBe(0);
    expect(requests).toEqual(['verify', 'turn']);
    delete process.env.COSMEW_EXEC_VERIFY_ACCOUNT;
    failWith(401);
    expect((await exec(['--verify-account'])).exit).toBe(1);
    expect(requests).toEqual(['verify']);
    await withState(app => expect(app.db.query('SELECT * FROM account_verifications').all()).toEqual([]));
  });
});

test('a cached exec goal stops on the first missing-model response', async () => {
  await withFixture(async ({exec, requests, failWith}) => {
    expect((await exec()).exit).toBe(0);
    failWith(404);
    const goal = await exec(['--goal', 'Complete the fixture objective']);
    expect(goal.exit).toBe(1);
    expect(requests).toEqual(['turn']);
    expect(goal.events.find(event => event.type === 'turn.failed')).toMatchObject({error: {code: 'NOT_FOUND'}});
  });
});

test('a first-request authentication failure during compaction prevents another provider request', async () => {
  await withFixture(async ({exec, requests, failWith, withState}) => {
    expect((await exec()).exit).toBe(0);
    const sessionId = await withState(app => {
      const id = app.conversations.list()[0]!.id;
      app.settings.update(state => {
        const model = state.catalogs[0]!.models[0]!;
        model.contextLimit = 12_000;
        model.outputLimit = 1000;
      });
      for (let turn = 0; turn < 5; turn++) {
        app.conversations.append(id, {role: 'user', content: `Historical question ${turn}`}, 'committed');
        app.conversations.append(id, {role: 'assistant', content: 'Earlier context. '.repeat(450)}, 'committed');
      }
      return id;
    });
    failWith(401);
    const result = await exec(['--resume', sessionId]);
    expect(result.exit).toBe(1);
    expect(requests).toEqual(['compaction']);
    expect(result.events.find(event => event.type === 'turn.failed')).toMatchObject({error: {code: 'AUTH'}});
  });
});

test('old probes cannot recreate a verification after generation changes or account removal', async () => {
  await withFixture(async ({exec, withState}) => {
    expect((await exec()).exit).toBe(0);
    await withState(async app => {
      const account = app.accounts.get('fixture');
      const key = {
        accountId: account.id,
        authGeneration: 1,
        providerId: account.providerId,
        modelId: 'fixture-model',
      };
      const verifications = new SqliteAccountVerifications(app.db);
      expect(verifications.isFresh(key)).toBe(true);
      expect(verifications.isFresh({...key, modelId: 'other-model'})).toBe(false);
      expect(verifications.isFresh({...key, providerId: 'other-provider'})).toBe(false);
      await withState(other =>
        other.settings.update(state => {
          state.accounts[0]!.authGeneration = 2;
        }),
      );
      verifications.record(key);
      expect(verifications.isFresh(key)).toBe(false);
      const current = {...key, authGeneration: 2};
      verifications.record(current);
      expect(verifications.isFresh(current)).toBe(true);
      await withState(other => other.accounts.logout(account.id, true));
      verifications.record(current);
      expect(app.db.query('SELECT * FROM account_verifications').all()).toEqual([]);
    });
  });
});

test('the durable record contains only selection identity and a timestamp', async () => {
  await withFixture(async ({exec, withState}) => {
    expect((await exec()).exit).toBe(0);
    await withState(app => {
      const account = app.accounts.get('fixture');
      const rows = app.db.query('SELECT * FROM account_verifications').all();
      expect(rows).toEqual([
        {
          account_id: account.id,
          auth_generation: 1,
          provider_id: 'fixture',
          model_id: 'fixture-model',
          verified_at_ms: expect.any(Number),
        },
      ]);
      expect(JSON.stringify(rows)).not.toMatch(/fake-provider-key-marker|verification-response-marker/);
    });
  });
});

const responseCreated = {
  type: 'response.created',
  response: {id: 'resp_fixture', created_at: 1, model: 'fixture-model'},
};
const eventStream = (body: BodyInit) => new Response(body, {headers: {'content-type': 'text/event-stream'}});

async function probeFixture(
  fetch: typeof globalThis.fetch,
  run: (app: ReturnType<typeof startup>, account: Account) => Promise<void>,
  options: {oauth?: boolean; configured?: boolean; modelsDevFetch?: typeof globalThis.fetch} = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-probe-'));
  const vault = memoryVault();
  const app = startup(root, {vault, fetch, offline: !options.modelsDevFetch, modelsDevFetch: options.modelsDevFetch});
  try {
    const id = options.oauth ? 'chatgpt-api' : 'probe';
    if (options.oauth) app.registry.add(providerPresets.find(provider => provider.id === id)!);
    else
      app.registry.add(
        providerSchema.parse({
          id,
          name: 'Probe fixture',
          protocol: 'responses',
          baseURL: 'https://api.openai.com/v1',
          auth: 'none',
          catalog: 'openai',
          ...(options.configured ? {source: 'config'} : {}),
          metadataVersion: 1,
        }),
      );
    const account = await app.accounts.add(
      id,
      id,
      options.oauth ? {kind: 'keyring', key: crypto.randomUUID()} : {kind: 'none'},
      options.oauth
        ? JSON.stringify({
            v: 1,
            access: 'fixture-oauth-token',
            refresh: 'fixture-refresh-token',
            clientID: 'fixture',
            expires: Date.now() + 3600_000,
          })
        : undefined,
    );
    await run(app, {...account, defaultModel: 'fixture-model'});
  } finally {
    await app.shutdownCommands();
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  }
}

test.each([
  {oauth: false, frame: responseCreated, code: undefined},
  {oauth: true, frame: responseCreated, code: undefined},
  {
    oauth: false,
    frame: {type: 'error', sequence_number: 1, code: 'insufficient_quota', message: 'Insufficient quota'},
    code: 'PROVIDER_BILLING',
  },
  {
    oauth: false,
    frame: {
      type: 'response.failed',
      sequence_number: 1,
      response: {error: {code: 'model_not_found', message: 'Fixture failed'}},
    },
    code: 'NOT_FOUND',
  },
  {oauth: false, frame: {type: 'response.failed', sequence_number: 1, response: {error: null}}, code: 'PROTOCOL'},
])(
  'first-party streaming probe handles $frame.type before EOF (OAuth $oauth, code $code)',
  async ({oauth, frame, code}) => {
    let aborted = false;
    let cancelled = false;
    const fetch = (async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({stream: true, store: false, max_output_tokens: 16});
      if (oauth) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-oauth-token');
        expect(new Headers(init?.headers).has('content-encoding')).toBe(false);
      }
      return eventStream(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            const data = JSON.stringify(frame);
            // Deliver a successful frame and a failure in the same read when
            // the provider had already emitted both before we could accept.
            const frames =
              code === 'PROVIDER_BILLING' ? `${JSON.stringify(responseCreated)}\r\n\r\ndata: ${data}` : data;
            controller.enqueue(encoder.encode(`: keepalive\r\n\r\ndata: ${frames.slice(0, 12)}`));
            controller.enqueue(encoder.encode(`${frames.slice(12)}\r\n\r\n`));
            init?.signal?.addEventListener(
              'abort',
              () => {
                aborted = true;
                if (!cancelled) controller.error(init.signal?.reason);
              },
              {once: true},
            );
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    }) as typeof globalThis.fetch;
    await probeFixture(
      fetch,
      async (app, account) => {
        app.catalog(account).manual('fixture-model');
        const deadline = AbortSignal.timeout(1200);
        const result = app.validateAccount(account, deadline, true);
        if (code) await expect(result).rejects.toMatchObject({code});
        else expect(await result).toMatchObject({validation: 'generation'});
        expect(deadline.aborted).toBe(false);
        expect(aborted).toBe(true);
      },
      {oauth},
    );
  },
);

test('a config gateway on a preset URL waits for the complete non-streaming reply', async () => {
  const bodyStarted = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const fetch = (async (_input, init) => {
    expect(JSON.parse(String(init?.body)).stream).toBeFalsy();
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('{"id":"resp_fixture",'));
          bodyStarted.resolve();
          await finish.promise;
          controller.enqueue(
            encoder.encode(
              '"created_at":1,"model":"fixture-model","status":"completed","output":[],"usage":{"input_tokens":5,"output_tokens":0}}',
            ),
          );
          controller.close();
        },
      }),
      {headers: {'content-type': 'application/json'}},
    );
  }) as typeof globalThis.fetch;
  await probeFixture(
    fetch,
    async (app, account) => {
      app.catalog(account).manual('fixture-model');
      let verified = false;
      const result = app.validateAccount(account, AbortSignal.timeout(1200), true).then(value => {
        verified = true;
        return value;
      });
      await bodyStarted.promise;
      await Bun.sleep(0);
      expect(verified).toBe(false);
      finish.resolve();
      expect(await result).toMatchObject({validation: 'generation'});
    },
    {configured: true},
  );
});

test.each([true, false])('catalog and probe overlap only for a pinned model (pinned %s)', async pinned => {
  const delay = 180;
  let modelsFinished = false;
  let probeOverlapped = false;
  const fetch = (async (_input, init) => {
    if (init?.method !== 'POST') {
      await Bun.sleep(delay);
      modelsFinished = true;
      return Response.json({data: [{id: 'fixture-model'}]});
    }
    probeOverlapped = !modelsFinished;
    await Bun.sleep(delay);
    return eventStream(`data: ${JSON.stringify(responseCreated)}

`);
  }) as typeof globalThis.fetch;
  await probeFixture(fetch, async (app, account) => {
    const start = performance.now();
    const result = await app.validateAccount(pinned ? account : {...account, defaultModel: undefined}, undefined, true);
    expect(result.validation).toBe('generation');
    expect(probeOverlapped).toBe(pinned);
    if (pinned) expect(performance.now() - start).toBeLessThan(delay * 1.85);
  });
});

function untilAborted(signal: AbortSignal, onAbort: () => void): Promise<Response> {
  return new Promise((_, reject) => {
    const abort = () => {
      onAbort();
      reject(signal.reason);
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, {once: true});
  });
}

test.each(['catalog', 'probe', 'caller'] as const)(
  '%s failure or cancellation releases the other request',
  async source => {
    const started = {catalog: Promise.withResolvers<void>(), probe: Promise.withResolvers<void>()};
    const aborted: string[] = [];
    const fetch = (async (_input, init) => {
      const name = init?.method === 'POST' ? 'probe' : 'catalog';
      started[name].resolve();
      if (source === name) {
        const sibling = started[name === 'probe' ? 'catalog' : 'probe'].promise;
        await Promise.race([sibling, Bun.sleep(800)]);
        return Response.json({}, {status: name === 'probe' ? 401 : 404});
      }
      return untilAborted(init!.signal!, () => aborted.push(name));
    }) as typeof globalThis.fetch;
    await probeFixture(fetch, async (app, account) => {
      const caller = new AbortController();
      const deadline = AbortSignal.timeout(1500);
      const result = app.validateAccount(account, AbortSignal.any([caller.signal, deadline]), true);
      if (source === 'caller') {
        await Promise.race([Promise.all([started.catalog.promise, started.probe.promise]), Bun.sleep(800)]);
        caller.abort();
      }
      await expect(result).rejects.toMatchObject({
        code: source === 'probe' ? 'AUTH' : source === 'catalog' ? 'NOT_FOUND' : 'CANCELLED',
      });
      expect(deadline.aborted).toBe(false);
      expect(aborted.sort()).toEqual(
        source === 'caller' ? ['catalog', 'probe'] : [source === 'probe' ? 'catalog' : 'probe'],
      );
    });
  },
);

test('cancellation stops advisory metadata when verification is its only consumer', async () => {
  const metadataStarted = Promise.withResolvers<void>();
  let metadataAborted = false;
  const modelsDevFetch = (async (_input, init) => {
    metadataStarted.resolve();
    return untilAborted(init!.signal!, () => {
      metadataAborted = true;
    });
  }) as typeof globalThis.fetch;
  const fetch = (async (_input, init) => untilAborted(init!.signal!, () => {})) as typeof globalThis.fetch;
  await probeFixture(
    fetch,
    async (app, account) => {
      app.catalog(account).manual('fixture-model');
      const controller = new AbortController();
      const result = app.validateAccount(account, controller.signal, true);
      await metadataStarted.promise;
      controller.abort();
      await expect(result).rejects.toMatchObject({code: 'CANCELLED'});
      expect(metadataAborted).toBe(true);
    },
    {modelsDevFetch},
  );
});

test('ChatGPT OAuth streaming retains zstd encoding for large bodies', async () => {
  const prompt = 'x'.repeat(270_000);
  const fetch = (async (_input, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer fixture-oauth-token');
    expect(headers.get('content-encoding')).toBe('zstd');
    const payload = JSON.parse(new TextDecoder().decode(await Bun.zstdDecompress(init!.body as Uint8Array)));
    expect(payload).toMatchObject({stream: true, store: false, input: [{content: [{text: prompt}]}]});
    return eventStream(
      `data: ${JSON.stringify(responseCreated)}\n\ndata: ${JSON.stringify({
        type: 'response.completed',
        response: {...responseCreated.response, usage: {input_tokens: 10, output_tokens: 1}},
      })}\n\n`,
    );
  }) as typeof globalThis.fetch;
  await probeFixture(
    fetch,
    async (app, account) => {
      const adapter = new ProviderAdapter(app.transport(account), 'fixture-model');
      const events = await Array.fromAsync(
        adapter.stream({
          requestId: crypto.randomUUID(),
          modelId: 'fixture-model',
          messages: [{role: 'user', content: prompt}],
          tools: [],
        }),
      );
      expect(events.at(-1)).toMatchObject({type: 'completed', usage: {inputTokens: 10, outputTokens: 1}});
    },
    {oauth: true},
  );
});

test('a successful probe cannot verify a stale catalog', async () => {
  const catalogStarted = Promise.withResolvers<void>();
  const releaseCatalog = Promise.withResolvers<void>();
  const probeAccepted = Promise.withResolvers<void>();
  const fetch = (async (_input, init) => {
    if (init?.method === 'POST') {
      init.signal?.addEventListener('abort', () => probeAccepted.resolve(), {once: true});
      return eventStream(`data: ${JSON.stringify(responseCreated)}\n\n`);
    }
    catalogStarted.resolve();
    await releaseCatalog.promise;
    return Response.json({}, {status: 503, headers: {'retry-after': '0'}});
  }) as typeof globalThis.fetch;
  await probeFixture(fetch, async (app, account) => {
    const deadline = AbortSignal.timeout(1500);
    const result = app.validateAccount(account, deadline, true);
    await catalogStarted.promise;
    try {
      expect(await Promise.race([probeAccepted.promise.then(() => true), Bun.sleep(800).then(() => false)])).toBe(true);
      // Discovery returns stale if a cache becomes available while /models is in flight.
      app.catalog(account).manual('fixture-model');
    } finally {
      releaseCatalog.resolve();
      await expect(result).rejects.toMatchObject({code: 'TRANSPORT'});
    }
    expect(deadline.aborted).toBe(false);
    expect(app.db.query('SELECT * FROM account_verifications').all()).toEqual([]);
  });
});

test('a first-party streaming probe retries once without rejected effort', async () => {
  const efforts: (string | undefined)[] = [];
  const fetch = (async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({stream: true, max_output_tokens: 16});
    efforts.push(body.reasoning?.effort);
    if (body.reasoning?.effort) return Response.json({error: {message: 'Unsupported reasoning effort'}}, {status: 400});
    return eventStream(`data: ${JSON.stringify(responseCreated)}\n\n`);
  }) as typeof globalThis.fetch;
  await probeFixture(fetch, async (app, account) => {
    app.catalog(account).manual('fixture-model');
    app.settings.update(state => {
      const model = state.catalogs[0]!.models[0]!;
      model.capabilities.reasoning = 'supported';
      model.reasoningEfforts = ['low', 'high'];
    });
    expect(await app.validateAccount(account, AbortSignal.timeout(1200), true)).toMatchObject({
      validation: 'generation',
    });
    expect(efforts).toEqual(['low', undefined]);
  });
});
