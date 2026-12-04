import {expect, spyOn, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {modelSchema, providerSchema} from '@cosmew/contracts';
import {SqliteAccountVerifications} from '@cosmew/persistence';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {execCli} from '../../apps/cli/src/exec';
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
      expect(new URL(request.url).pathname).toBe('/v1/models');
      requests.push('models');
      return Response.json({data: [{id: 'fixture-model'}]});
    }
    const body = (await request.json()) as {stream?: boolean; messages?: {content?: unknown}[]};
    const compaction = body.messages?.some(
      message => typeof message.content === 'string' && message.content.startsWith('CONTEXT CHECKPOINT.'),
    );
    requests.push(compaction ? 'compaction' : body.stream ? 'turn' : 'verify');
    if (failureStatus) return Response.json({error: {message: 'Private provider diagnostic'}}, {status: failureStatus});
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
          baseURL: 'https://fixture.invalid/v1',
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

test.each([
  {status: 401, exitCode: 1, code: 'AUTH'},
  {status: 403, exitCode: 1, code: 'AUTH'},
  {status: 402, exitCode: 3, code: 'PROVIDER_BILLING'},
  {status: 404, exitCode: 2, code: 'NOT_FOUND'},
])('cached exec maps HTTP $status like a failed probe and deletes the record', async ({status, exitCode, code}) => {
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
  });
});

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

test.each([
  {baseURL: 'https://api.openai.com/v1', status: 200, expected: {ok: true}},
  {baseURL: 'https://api.openai.com/v1', status: 401, expected: {ok: false, reason: 'auth'}},
  {baseURL: 'https://probe.invalid/v1', status: 200, expected: {ok: false, reason: 'network'}},
] as const)(
  'verification probe to $baseURL with HTTP $status accepts early only for first-party success',
  async fixture => {
    const root = mkdtempSync(join(tmpdir(), 'cosmew-probe-early-'));
    let aborted = 0;
    const respond = (async (_input, init) => {
      if (fixture.status !== 200) return Response.json({error: {message: 'bad key'}}, {status: fixture.status});
      const signal = init?.signal;
      // One body chunk, then the reply never finishes unless the request is aborted.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":"resp_fixture",'));
          signal?.addEventListener('abort', () => {
            aborted++;
            controller.error(signal.reason);
          });
        },
      });
      return new Response(body, {status: 200, headers: {'content-type': 'application/json'}});
    }) as typeof fetch;
    const app = startup(root, {vault: memoryVault(), fetch: respond, offline: true});
    try {
      app.registry.add(
        providerSchema.parse({
          id: 'probe',
          name: 'Probe fixture',
          protocol: 'responses',
          baseURL: fixture.baseURL,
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
      const started = performance.now();
      // A third-party gateway must finish its reply; the caller's deadline ends the hanging fixture.
      expect(await client.verifyAccount(AbortSignal.timeout(1500))).toEqual(fixture.expected);
      if (fixture.baseURL.includes('openai') && fixture.status === 200) {
        expect(performance.now() - started).toBeLessThan(1000);
        expect(aborted).toBe(1);
      }
    } finally {
      await app.shutdownCommands();
      app.db.close();
      rmSync(root, {recursive: true, force: true});
    }
  },
);
