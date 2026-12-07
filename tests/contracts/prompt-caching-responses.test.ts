import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {
  SAMPLED_PROMPT,
  type Account,
  type ModelRequest,
  type Provider,
  type SampledPromptEvent,
} from '@cosmew/contracts';
import {SqliteSettings} from '@cosmew/persistence';
import {ConfiguredNetworkPolicy} from '@cosmew/security';
import {
  applyCatalogMetadata,
  ModelCatalog,
  normalizeModel,
  promptCacheKey,
  ProviderAdapter,
  ProviderTransport,
  toModelMessages,
} from '@cosmew/models';
import {memoryVault} from '../fixtures';

function makeTransport(providerOverrides: Partial<Provider>, fetchImpl: typeof fetch) {
  const provider: Provider = {
    id: 'openai',
    name: 'OpenAI Fixture',
    protocol: 'responses',
    baseURL: 'http://127.0.0.1:19999/v1',
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
    timeoutMs: 5000,
    ...providerOverrides,
  };
  const vault = memoryVault();
  const key = crypto.randomUUID();
  vault.values.set(key, 'fixture-secret');
  const account: Account = {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: 'test',
    credential: {kind: 'keyring', key},
    status: 'valid',
    validatedAt: new Date().toISOString(),
  };
  const transport = new ProviderTransport(provider, account, vault, new ConfiguredNetworkPolicy(), fetchImpl);
  return {provider, account, vault, transport};
}

function responsesMessagePayload(
  model: string,
  items: Array<{id: string; text: string; phase?: string}>,
  usage: {input_tokens: number; output_tokens: number; cached_tokens?: number} = {input_tokens: 100, output_tokens: 20},
) {
  const output = items.map(item => ({
    type: 'message',
    id: item.id,
    role: 'assistant',
    status: 'completed',
    ...(item.phase !== undefined ? {phase: item.phase} : {}),
    content: [{type: 'output_text', text: item.text, annotations: []}],
  }));
  return {
    id: 'resp_fixture',
    object: 'response',
    created_at: 1700000000,
    model,
    status: 'completed',
    output,
    error: null,
    incomplete_details: null,
    usage: {
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      total_tokens: usage.input_tokens + usage.output_tokens,
      ...(usage.cached_tokens !== undefined ? {input_tokens_details: {cached_tokens: usage.cached_tokens}} : {}),
    },
  };
}

function responsesSse(response: ReturnType<typeof responsesMessagePayload>) {
  const events: unknown[] = [
    {type: 'response.created', response: {...response, status: 'in_progress', output: []}},
    ...response.output.flatMap((item, index) => [
      {type: 'response.output_item.added', output_index: index, item: {...item, content: []}},
      {
        type: 'response.content_part.added',
        item_id: item.id,
        output_index: index,
        content_index: 0,
        part: {type: 'output_text', text: '', annotations: []},
      },
      {
        type: 'response.output_text.delta',
        item_id: item.id,
        output_index: index,
        content_index: 0,
        delta: item.content[0]!.text,
      },
      {type: 'response.output_item.done', output_index: index, item},
    ]),
    {type: 'response.completed', response},
  ];
  return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n', {
    status: 200,
    headers: {'content-type': 'text/event-stream'},
  });
}

test('Responses API captureReplay and toModelMessages preserve phase (commentary/final_answer) and ignore invalid phase values', async () => {
  const wireBodies: Record<string, unknown>[] = [];
  const {transport, provider, account} = makeTransport({}, (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    wireBodies.push(body);
    const payload = responsesMessagePayload('gpt-6.2-sol', [
      {id: 'msg_commentary', text: 'Inspecting files...', phase: 'commentary'},
      {id: 'msg_final', text: 'Done.', phase: 'final_answer'},
    ]);
    return body.stream ? responsesSse(payload) : Response.json(payload);
  }) as unknown as typeof fetch);

  const adapter = new ProviderAdapter(transport, 'gpt-6.2-sol');
  const baseRequest: ModelRequest = {
    requestId: crypto.randomUUID(),
    modelId: 'gpt-6.2-sol',
    messages: [{role: 'user', content: 'Check the repo'}],
    tools: [],
  };

  // Non-streaming captureReplay preserves itemId + phase.
  const generated = await adapter.generate(baseRequest);
  expect(generated.providerReplay).toBeDefined();
  expect(generated.providerReplay?.parts).toEqual([
    {type: 'text', text: 'Inspecting files...', metadata: {itemId: 'msg_commentary', phase: 'commentary'}},
    {type: 'text', text: 'Done.', metadata: {itemId: 'msg_final', phase: 'final_answer'}},
  ]);

  // Streaming captureReplay preserves itemId + phase as well.
  const streamEvents = await Array.fromAsync(adapter.stream({...baseRequest, requestId: crypto.randomUUID()}));
  const streamReplayEvent = streamEvents.find(event => event.type === 'providerReplay');
  expect(streamReplayEvent?.type).toBe('providerReplay');
  if (streamReplayEvent?.type === 'providerReplay') {
    expect(streamReplayEvent.replay.parts).toEqual([
      {type: 'text', text: 'Inspecting files...', metadata: {itemId: 'msg_commentary', phase: 'commentary'}},
      {type: 'text', text: 'Done.', metadata: {itemId: 'msg_final', phase: 'final_answer'}},
    ]);
  }

  // toModelMessages forwards metadata (including phase) into providerOptions.openai.
  const endpointHash = new Bun.CryptoHasher('sha256').update(provider.baseURL).digest('hex');
  const modelMessages = toModelMessages(
    [
      {role: 'user', content: 'Check the repo'},
      {role: 'assistant', content: 'Inspecting files...Done.', providerReplay: generated.providerReplay},
      {role: 'user', content: 'Follow up'},
    ],
    {
      protocol: 'responses',
      replayBinding: {
        providerId: provider.id,
        accountId: account.id,
        protocol: 'responses',
        modelId: 'gpt-6.2-sol',
        endpointHash,
      },
    },
  );
  const assistantMessage = modelMessages[1]!;
  expect(assistantMessage.role).toBe('assistant');
  expect(assistantMessage.content).toEqual([
    {
      type: 'text',
      text: 'Inspecting files...',
      providerOptions: {openai: {itemId: 'msg_commentary', phase: 'commentary'}},
    },
    {type: 'text', text: 'Done.', providerOptions: {openai: {itemId: 'msg_final', phase: 'final_answer'}}},
  ]);

  // Round 2 wire payload replays assistant phase to Responses API input items.
  await adapter.generate({
    ...baseRequest,
    requestId: crypto.randomUUID(),
    messages: [
      {role: 'user', content: 'Check the repo'},
      {role: 'assistant', content: 'Inspecting files...Done.', providerReplay: generated.providerReplay},
      {role: 'user', content: 'Follow up'},
    ],
  });
  const round2Input = wireBodies.at(-1)?.input as Array<Record<string, unknown>>;
  expect(round2Input).toEqual(
    expect.arrayContaining([
      expect.objectContaining({role: 'assistant', content: 'Inspecting files...', phase: 'commentary'}),
      expect.objectContaining({role: 'assistant', content: 'Done.', phase: 'final_answer'}),
    ]),
  );

  // Invalid/unknown phase values are silently ignored instead of failing providerReplaySchema validation.
  const capture = (adapter as unknown as {captureReplay(content: readonly unknown[]): unknown}).captureReplay.bind(
    adapter,
  );
  const withInvalidPhase = capture([
    {type: 'text', text: 'keep itemId', providerMetadata: {openai: {itemId: 'msg_1', phase: 'unexpected_phase'}}},
    {type: 'text', text: 'valid phase', providerMetadata: {openai: {phase: 'final_answer'}}},
  ]) as {parts: Array<{type: string; text: string; metadata?: Record<string, unknown>}>};
  expect(withInvalidPhase.parts).toEqual([
    {type: 'text', text: 'keep itemId', metadata: {itemId: 'msg_1'}},
    {type: 'text', text: 'valid phase', metadata: {phase: 'final_answer'}},
  ]);
  const onlyInvalidPhase = capture([
    {type: 'text', text: 'drop invalid only', providerMetadata: {openai: {phase: 'bogus'}}},
  ]);
  expect(onlyInvalidPhase).toBeUndefined();
});

test('Responses API for gpt-6.2-sol sends role developer, session_id header and stable prompt_cache_key across rounds', async () => {
  const wireBodies: Record<string, unknown>[] = [];
  const wireHeaders: Headers[] = [];
  const {transport} = makeTransport({id: 'openai', protocol: 'responses'}, (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    wireBodies.push(body);
    wireHeaders.push(new Headers(init?.headers));
    const payload = responsesMessagePayload('gpt-6.2-sol', [{id: 'msg_1', text: 'ok'}]);
    return body.stream ? responsesSse(payload) : Response.json(payload);
  }) as unknown as typeof fetch);

  const adapter = new ProviderAdapter(transport, 'gpt-6.2-sol');
  const cacheKey = 'conversation-gpt-6.2-sol';
  for (let round = 0; round < 3; round++) {
    const events = await Array.fromAsync(
      adapter.stream({
        requestId: crypto.randomUUID(),
        modelId: 'gpt-6.2-sol',
        instructions: 'You are Cosmew.',
        cacheKey,
        messages: [{role: 'user', content: `Round ${round + 1}`}],
        tools: [],
      }),
    );
    expect(events.at(-1)?.type).toBe('completed');
  }

  expect(wireBodies).toHaveLength(3);
  const expectedKey = promptCacheKey(cacheKey);
  for (let i = 0; i < wireBodies.length; i++) {
    const body = wireBodies[i]!;
    expect(body.prompt_cache_key).toBe(expectedKey);
    expect(wireHeaders[i]!.get('session_id')).toBe(expectedKey);
    const input = body.input as Array<{role?: string; content?: unknown}>;
    expect(input[0]).toEqual({role: 'developer', content: 'You are Cosmew.'});
  }
});

test('Responses API sends prompt_cache_retention 24h for openai/chatgpt-api and retries once on 400 rejection', async () => {
  for (const mode of ['generate', 'stream'] as const) {
    const wireBodies: Record<string, unknown>[] = [];
    const {transport} = makeTransport({id: 'openai', protocol: 'responses'}, (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      wireBodies.push(body);
      if ('prompt_cache_retention' in body) {
        return Response.json(
          {error: {message: "Unknown parameter: 'prompt_cache_retention'.", type: 'invalid_request_error'}},
          {status: 400},
        );
      }
      const payload = responsesMessagePayload('gpt-5.4', [{id: 'msg_ok', text: 'Recovered'}]);
      return body.stream ? responsesSse(payload) : Response.json(payload);
    }) as unknown as typeof fetch);

    const adapter = new ProviderAdapter(transport, 'gpt-5.4');
    const req = (): ModelRequest => ({
      requestId: crypto.randomUUID(),
      modelId: 'gpt-5.4',
      instructions: 'System prompt',
      cacheKey: 'conv-retention',
      messages: [{role: 'user', content: 'hi'}],
      tools: [],
    });

    if (mode === 'generate') {
      const first = await adapter.generate(req());
      expect(first.text).toBe('Recovered');
      const second = await adapter.generate(req());
      expect(second.text).toBe('Recovered');
    } else {
      const first = await Array.fromAsync(adapter.stream(req()));
      expect(first.at(-1)?.type).toBe('completed');
      const second = await Array.fromAsync(adapter.stream(req()));
      expect(second.at(-1)?.type).toBe('completed');
    }

    expect(wireBodies).toHaveLength(3);
    expect(wireBodies[0]?.prompt_cache_retention).toBe('24h');
    expect(wireBodies[0]?.prompt_cache_key).toBe(promptCacheKey('conv-retention'));
    expect(wireBodies[1]?.prompt_cache_retention).toBeUndefined();
    expect(wireBodies[1]?.prompt_cache_key).toBe(promptCacheKey('conv-retention'));
    // Adapter remembers retention is unsupported and avoids another 400 roundtrip.
    expect(wireBodies[2]?.prompt_cache_retention).toBeUndefined();
  }
});

test('usage costUSD uses explicit cache read rates and preserves unknown cost for missing rates or invalid counters', async () => {
  let reportedUsage = {input_tokens: 1000, output_tokens: 100, cached_tokens: 800};
  const {transport: responsesTransport} = makeTransport({id: 'openai', protocol: 'responses'}, (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const payload = responsesMessagePayload('gpt-5.4', [{id: 'msg_1', text: 'ok'}], reportedUsage);
    return body.stream ? responsesSse(payload) : Response.json(payload);
  }) as unknown as typeof fetch);

  const req: ModelRequest = {
    requestId: crypto.randomUUID(),
    modelId: 'gpt-5.4',
    messages: [{role: 'user', content: 'hi'}],
    tools: [],
  };

  // 1. Explicit cacheReadPerMillion is honored.
  const explicitInfo = normalizeModel('gpt-5.4', 'GPT 5.4');
  explicitInfo.pricing = {inputPerMillion: 2.5, outputPerMillion: 10, cacheReadPerMillion: 0.25, currency: 'USD'};
  const explicitResult = await new ProviderAdapter(responsesTransport, 'gpt-5.4', explicitInfo).generate(req);
  // (200 * 2.5 + 800 * 0.25 + 100 * 10) / 1_000_000 = 0.0017
  expect(explicitResult.usage.costUSD).toBeCloseTo(0.0017, 10);
  expect(explicitResult.usage.costEstimated).toBe(true);

  // 2. Responses usage with a cache hit and a missing read rate has unknown cost.
  const missingRateInfo = normalizeModel('gpt-5.4', 'GPT 5.4');
  missingRateInfo.pricing = {inputPerMillion: 10, outputPerMillion: 30, currency: 'USD'};
  const defaultResult = await new ProviderAdapter(responsesTransport, 'gpt-5.4', missingRateInfo).generate(req);
  expect(defaultResult.usage.costUSD).toBeNull();
  expect(defaultResult.usage.costEstimated).toBeUndefined();

  // 3. Malformed provider counter (cacheReadTokens > inputTokens) never produces negative or NaN costUSD.
  reportedUsage = {input_tokens: 100, output_tokens: 10, cached_tokens: 500};
  const malformedResult = await new ProviderAdapter(responsesTransport, 'gpt-5.4', explicitInfo).generate(req);
  expect(malformedResult.usage.cacheReadTokens).toBe(500);
  expect(malformedResult.usage.costUSD).toBeNull();

  // 4. The normalized Anthropic input includes cache hits and also requires a cache rate.
  const {transport: anthropicTransport} = makeTransport(
    {id: 'anthropic', protocol: 'anthropic', catalog: 'anthropic'},
    (async () =>
      Response.json({
        id: 'msg_anth',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{type: 'text', text: 'ok'}],
        stop_reason: 'end_turn',
        usage: {input_tokens: 200, output_tokens: 100, cache_read_input_tokens: 800},
      })) as unknown as typeof fetch,
  );
  const anthropicInfo = normalizeModel('claude-sonnet-4-6', 'Claude Sonnet 4.6');
  anthropicInfo.pricing = {inputPerMillion: 3, outputPerMillion: 15, currency: 'USD'};
  const anthResult = await new ProviderAdapter(anthropicTransport, 'claude-sonnet-4-6', anthropicInfo).generate({
    ...req,
    modelId: 'claude-sonnet-4-6',
  });
  // AI SDK Anthropic totals inputTokens = input_tokens + cache_read_input_tokens = 1000, cacheReadTokens = 800.
  expect(anthResult.usage).toMatchObject({inputTokens: 1000, cacheReadTokens: 800, costUSD: null});
});

test('catalog.ts parses cacheReadPerMillion and cacheWritePerMillion for per-token, per-million, and models.dev pricing', () => {
  // 1. Per-token pricing (OpenRouter style: prompt/completion + input_cache_read/input_cache_write)
  const perToken = normalizeModel('openai/gpt-5.4', 'GPT 5.4');
  applyCatalogMetadata(
    perToken,
    {
      pricing: {
        prompt: '0.0000025',
        completion: '0.00001',
        input_cache_read: '0.00000025',
        input_cache_write: '0.000003125',
      },
    },
    'https://openrouter.ai/api/v1',
    'openai',
  );
  expect(perToken.pricing).toEqual({
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.25,
    cacheWritePerMillion: 3.125,
    currency: 'USD',
  });

  // 2. Per-million pricing (input/output + cached_input/cache_creation)
  const perMillion = normalizeModel('gpt-5.4', 'GPT 5.4');
  applyCatalogMetadata(
    perMillion,
    {
      pricing: {
        input: 3,
        output: 15,
        cached_input: 0.3,
        cache_creation: 3.75,
      },
    },
    'https://api.openai.com/v1',
    'openai',
  );
  expect(perMillion.pricing).toEqual({
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
    currency: 'USD',
  });

  // 3. models.dev enrichment preserves cache_read / cache_write per million
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE settings(id INTEGER PRIMARY KEY, data TEXT)');
    const store = new SqliteSettings(db);
    const {provider, account, transport} = makeTransport({id: 'openai', protocol: 'responses'}, fetch);
    store.update(s => {
      s.providers.push(provider);
      s.accounts.push(account);
    });
    const catalog = new ModelCatalog(store, transport);
    catalog.manual('gpt-5.4');
    catalog.enrichModelsDev({
      openai: {
        models: {
          'gpt-5.4': {
            cost: {input: 2.5, output: 10, cache_read: 0.25, cache_write: 3.125},
          },
        },
      },
    });
    expect(catalog.cached()[0]?.pricing).toEqual({
      inputPerMillion: 2.5,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.25,
      cacheWritePerMillion: 3.125,
      currency: 'USD',
    });
  } finally {
    db.close();
  }
});

test('Responses API sends parallel_tool_calls: true when tools are provided and omits it without tools', async () => {
  const wireBodies: Record<string, unknown>[] = [];
  const {transport} = makeTransport({id: 'openai', protocol: 'responses'}, (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    wireBodies.push(body);
    const payload = responsesMessagePayload('gpt-5.4', [{id: 'msg_1', text: 'ok'}]);
    return body.stream ? responsesSse(payload) : Response.json(payload);
  }) as unknown as typeof fetch);

  const adapter = new ProviderAdapter(transport, 'gpt-5.4');
  const tools = [
    {
      name: 'read',
      description: 'Read a file',
      inputSchema: {type: 'object', properties: {path: {type: 'string'}}, required: ['path']},
    },
  ];

  const streamWithTools = await Array.fromAsync(
    adapter.stream({
      requestId: crypto.randomUUID(),
      modelId: 'gpt-5.4',
      messages: [{role: 'user', content: 'Inspect repo'}],
      tools,
    }),
  );
  expect(streamWithTools.at(-1)?.type).toBe('completed');
  expect(wireBodies[0]?.parallel_tool_calls).toBe(true);

  await adapter.generate({
    requestId: crypto.randomUUID(),
    modelId: 'gpt-5.4',
    messages: [{role: 'user', content: 'Plain answer'}],
    tools: [],
  });
  expect(wireBodies[1]?.parallel_tool_calls).toBeUndefined();
});

test('Responses API sends text.verbosity for gpt-5.4, honors COSMEW_TEXT_VERBOSITY, and retries once on 400 rejection', async () => {
  const previousVerbosity = process.env.COSMEW_TEXT_VERBOSITY;
  delete process.env.COSMEW_TEXT_VERBOSITY;
  try {
    for (const mode of ['generate', 'stream'] as const) {
      const wireBodies: Record<string, unknown>[] = [];
      const provider: Provider = {
        id: 'openai',
        name: 'OpenAI Fixture',
        protocol: 'responses',
        baseURL: 'http://127.0.0.1:19999/v1',
        auth: 'api-key',
        catalog: 'openai',
        metadataVersion: 1,
        timeoutMs: 5000,
      };
      const vault = memoryVault();
      const key = crypto.randomUUID();
      vault.values.set(key, 'fixture-secret');
      const account: Account = {
        id: crypto.randomUUID(),
        providerId: provider.id,
        alias: 'test',
        credential: {kind: 'keyring', key},
        status: 'valid',
        validatedAt: new Date().toISOString(),
      };
      const transport = new ProviderTransport(
        provider,
        account,
        vault,
        new ConfiguredNetworkPolicy(),
        (async (_url: string | URL | Request, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          wireBodies.push(body);
          const text = body.text as {verbosity?: unknown} | undefined;
          if (text?.verbosity !== undefined) {
            return Response.json(
              {error: {message: "Unknown parameter: 'text.verbosity'.", type: 'invalid_request_error'}},
              {status: 400},
            );
          }
          const payload = responsesMessagePayload('gpt-5.4', [{id: 'msg_ok', text: 'Recovered'}]);
          return body.stream ? responsesSse(payload) : Response.json(payload);
        }) as unknown as typeof fetch,
        undefined,
        text => text,
      );

      const adapter = new ProviderAdapter(transport, 'gpt-5.4');
      const req = (): ModelRequest => ({
        requestId: crypto.randomUUID(),
        modelId: 'gpt-5.4',
        instructions: 'System prompt',
        cacheKey: 'conv-verbosity',
        messages: [{role: 'user', content: 'hi'}],
        tools: [],
      });

      if (mode === 'generate') {
        expect((await adapter.generate(req())).text).toBe('Recovered');
        expect((await adapter.generate(req())).text).toBe('Recovered');
      } else {
        expect((await Array.fromAsync(adapter.stream(req()))).at(-1)?.type).toBe('completed');
        expect((await Array.fromAsync(adapter.stream(req()))).at(-1)?.type).toBe('completed');
      }

      expect(wireBodies).toHaveLength(3);
      expect(wireBodies[0]?.text).toEqual({verbosity: 'medium'});
      expect(wireBodies[0]?.prompt_cache_retention).toBe('24h');
      expect((wireBodies[1]?.text as {verbosity?: unknown} | undefined)?.verbosity).toBeUndefined();
      // Explicit text.verbosity rejection preserves prompt_cache_retention.
      expect(wireBodies[1]?.prompt_cache_retention).toBe('24h');
      // Adapter remembers text.verbosity is unsupported and avoids another 400 roundtrip.
      expect((wireBodies[2]?.text as {verbosity?: unknown} | undefined)?.verbosity).toBeUndefined();
    }

    // Env overrides: explicit level and disabling via `off`.
    const envBodies: Record<string, unknown>[] = [];
    const {transport: envTransport} = makeTransport({id: 'openai', protocol: 'responses'}, (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      envBodies.push(body);
      return Response.json(responsesMessagePayload('gpt-5.4', [{id: 'msg_env', text: 'ok'}]));
    }) as unknown as typeof fetch);
    const envAdapter = new ProviderAdapter(envTransport, 'gpt-5.4');
    process.env.COSMEW_TEXT_VERBOSITY = 'high';
    await envAdapter.generate({
      requestId: crypto.randomUUID(),
      modelId: 'gpt-5.4',
      messages: [{role: 'user', content: 'hi'}],
      tools: [],
    });
    process.env.COSMEW_TEXT_VERBOSITY = 'off';
    await envAdapter.generate({
      requestId: crypto.randomUUID(),
      modelId: 'gpt-5.4',
      messages: [{role: 'user', content: 'hi'}],
      tools: [],
    });
    expect(envBodies[0]?.text).toEqual({verbosity: 'high'});
    expect((envBodies[1]?.text as {verbosity?: unknown} | undefined)?.verbosity).toBeUndefined();
  } finally {
    if (previousVerbosity === undefined) delete process.env.COSMEW_TEXT_VERBOSITY;
    else process.env.COSMEW_TEXT_VERBOSITY = previousVerbosity;
  }
});

test('Responses API stream sets SAMPLED_PROMPT.commentaryOnly only for commentary-only stop turns', async () => {
  const previousOptMode = process.env.COSMEW_OPT_MODE;
  let items: Array<{id: string; text: string; phase?: string}> = [];
  const {transport} = makeTransport({id: 'openai', protocol: 'responses'}, (async () =>
    responsesSse(responsesMessagePayload('gpt-5.4', items))) as unknown as typeof fetch);
  const adapter = new ProviderAdapter(transport, 'gpt-5.4');
  const runStream = async () => {
    const events = await Array.fromAsync(
      adapter.stream({
        requestId: crypto.randomUUID(),
        modelId: 'gpt-5.4',
        messages: [{role: 'user', content: 'Check status'}],
        tools: [],
      }),
    );
    return events.find(event => event.type === 'completed') as SampledPromptEvent | undefined;
  };

  try {
    items = [{id: 'msg_commentary', text: 'Checking files first...', phase: 'commentary'}];
    const commentaryCompleted = await runStream();
    expect(commentaryCompleted?.finishReason).toBe('stop');
    expect(commentaryCompleted?.[SAMPLED_PROMPT]?.commentaryOnly).toBe(true);

    items = [
      {id: 'msg_commentary', text: 'Checking files first...', phase: 'commentary'},
      {id: 'msg_final', text: 'All checks passed.', phase: 'final_answer'},
    ];
    const finalCompleted = await runStream();
    expect(finalCompleted?.finishReason).toBe('stop');
    expect(finalCompleted?.[SAMPLED_PROMPT]?.commentaryOnly).toBeUndefined();

    // Even when cache optimization flags are both off, commentaryOnly still attaches replay + flag.
    process.env.COSMEW_OPT_MODE = '0';
    items = [{id: 'msg_commentary_only', text: 'Still working...', phase: 'commentary'}];
    const flagsOffCommentary = await runStream();
    expect(flagsOffCommentary?.[SAMPLED_PROMPT]?.commentaryOnly).toBe(true);
    expect(flagsOffCommentary?.[SAMPLED_PROMPT]?.replay.modelId).toBe('gpt-5.4');

    items = [{id: 'msg_final_only', text: 'Done.', phase: 'final_answer'}];
    const flagsOffFinal = await runStream();
    expect(flagsOffFinal?.[SAMPLED_PROMPT]).toBeUndefined();
  } finally {
    if (previousOptMode === undefined) delete process.env.COSMEW_OPT_MODE;
    else process.env.COSMEW_OPT_MODE = previousOptMode;
  }
});
