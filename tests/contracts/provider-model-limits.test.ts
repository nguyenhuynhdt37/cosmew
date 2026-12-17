import {Database} from 'bun:sqlite';
import {expect, test} from 'bun:test';
import {
  FutrynError,
  providerSchema,
  type Account,
  type ModelEvent,
  type ModelRequest,
  type Provider,
  type ProviderLimits,
  type SessionRecord,
} from '@cosmew/contracts';
import {ModelCatalog, ProviderAdapter, ProviderTransport, fingerprintForProvider} from '@cosmew/models';
import {SqliteSettings} from '@cosmew/persistence';
import {LocalCosmewClient, type FutrynBackendPorts} from '@cosmew/sdk';
import {ConfiguredNetworkPolicy} from '@cosmew/security';
import {memoryVault} from '../fixtures';

interface FixtureOptions {
  id?: string;
  protocol?: 'chat' | 'responses' | 'anthropic' | 'gemini';
  catalog?: Provider['catalog'];
  models?: string[];
  limits?: ProviderLimits;
  items?: Record<string, unknown>[];
}

function catalogFixture(options: FixtureOptions = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE settings(id INTEGER PRIMARY KEY, data TEXT)');
  const store = new SqliteSettings(db);
  const protocol = options.protocol ?? 'chat';
  const provider = providerSchema.parse({
    id: options.id ?? 'custom',
    name: 'Custom Gateway',
    protocol,
    baseURL: 'https://api.example.test/v1',
    auth: 'none',
    catalog: options.catalog ?? 'openai',
    metadataVersion: 1,
    ...(options.models ? {models: options.models} : {}),
    ...(options.limits ? {limits: options.limits} : {}),
  });
  const account: Account = {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: provider.id,
    credential: {kind: 'none'},
    status: 'valid',
    validatedAt: new Date().toISOString(),
  };
  store.update(s => {
    s.providers.push(provider);
    s.accounts.push(account);
  });

  let advertised: Record<string, unknown>[] = options.items ?? [{id: 'fixture-model'}];
  const bodies: Record<string, unknown>[] = [];
  const transport = new ProviderTransport(provider, account, memoryVault(), new ConfiguredNetworkPolicy(), (async (
    _url,
    init,
  ) => {
    if (!init?.body) return Response.json({data: advertised});
    bodies.push(JSON.parse(String(init.body)));
    if (protocol === 'anthropic') {
      return Response.json({
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model: String(bodies.at(-1)?.model ?? 'fixture-model'),
        content: [{type: 'text', text: 'ok'}],
        stop_reason: 'end_turn',
        usage: {input_tokens: 1, output_tokens: 1},
      });
    }
    if (protocol === 'gemini') {
      return Response.json({
        candidates: [{content: {role: 'model', parts: [{text: 'ok'}]}, finishReason: 'STOP'}],
        usageMetadata: {promptTokenCount: 1, candidatesTokenCount: 1},
      });
    }
    return Response.json({
      id: 'fixture',
      model: 'fixture-model',
      choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
      usage: {prompt_tokens: 1, completion_tokens: 1},
    });
  }) as typeof fetch);

  const readRawModel = (modelId: string) =>
    store
      .read()
      .catalogs.find(c => c.accountId === account.id && c.providerFingerprint === fingerprintForProvider(provider))
      ?.models.find(m => m.id === modelId);

  return {
    db,
    store,
    provider,
    account,
    transport,
    bodies,
    readRawModel,
    advertise: (items: Record<string, unknown>[]) => {
      advertised = items;
    },
    close: () => db.close(),
  };
}

test('precedence follows per-model > provider-level > discovered and models.dev enrichment', async () => {
  const x = catalogFixture({
    items: [
      {id: 'ag/gemini-4-neon-xhigh', context_length: 128_000, max_output_tokens: 8_192},
      {id: 'provider-default', context_length: 128_000, max_output_tokens: 8_192},
      {id: 'enriched-only'},
    ],
  });
  try {
    const modelsDev = {
      custom: {
        models: {
          'ag/gemini-4-neon-xhigh': {limit: {context: 200_000, output: 16_384}},
          'enriched-only': {limit: {context: 200_000, output: 16_384}},
        },
      },
    };

    const catalog = new ModelCatalog(x.store, x.transport);
    await catalog.discover();
    catalog.enrichModelsDev(modelsDev);
    const baseline = Object.fromEntries(
      catalog.cached().map(m => [m.id, {contextLimit: m.contextLimit, outputLimit: m.outputLimit}]),
    );
    expect(baseline).toEqual({
      'ag/gemini-4-neon-xhigh': {contextLimit: 128_000, outputLimit: 8_192},
      'provider-default': {contextLimit: 128_000, outputLimit: 8_192},
      'enriched-only': {contextLimit: 200_000, outputLimit: 16_384},
    });

    x.provider.limits = {
      contextLimit: 256_000,
      outputLimit: 32_768,
      models: {
        'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536},
      },
    };
    const discovered = await catalog.discover();
    catalog.enrichModelsDev(modelsDev);

    const expectResolved = (
      models: readonly {id: string; contextLimit: number | null; outputLimit: number | null}[],
    ) => {
      const byId = Object.fromEntries(
        models.map(m => [m.id, {contextLimit: m.contextLimit, outputLimit: m.outputLimit}]),
      );
      expect(byId).toEqual({
        'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536},
        'provider-default': {contextLimit: 256_000, outputLimit: 32_768},
        'enriched-only': {contextLimit: 256_000, outputLimit: 32_768},
      });
    };

    expectResolved(discovered.models);
    expectResolved(catalog.cached());

    // Object.hasOwn guards prototype keys like "toString" so they fall back cleanly to provider-level limits.
    expect(catalog.manual('toString')).toMatchObject({contextLimit: 256_000, outputLimit: 32_768});
  } finally {
    x.close();
  }
});

test('manual catalog applies provider and per-model limits across cached(true), discover(), and manual()', async () => {
  const x = catalogFixture({
    catalog: 'manual',
    models: ['ag/gemini-4-neon-xhigh', 'configured-fallback'],
    limits: {
      contextLimit: 262_144,
      outputLimit: 16_384,
      models: {
        'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536},
      },
    },
  });
  try {
    const catalog = new ModelCatalog(x.store, x.transport, async () => ({
      custom: {
        models: {
          'configured-fallback': {limit: {context: 100_000, output: 4_096}},
          'ag/gemini-4-neon-xhigh': {limit: {context: 128_000, output: 8_192}},
        },
      },
    }));

    // Before discover() populates SQLite, cached(true) resolves configured models with provider/per-model limits.
    const beforeDiscover = Object.fromEntries(
      catalog.cached(true).map(m => [m.id, {contextLimit: m.contextLimit, outputLimit: m.outputLimit}]),
    );
    expect(beforeDiscover).toEqual({
      'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536},
      'configured-fallback': {contextLimit: 262_144, outputLimit: 16_384},
    });

    // Manual discover() runs models.dev enrichment and still keeps user-declared limits on top.
    const discovered = await catalog.discover();
    expect(discovered.stale).toBe(false);
    expect(
      Object.fromEntries(
        discovered.models.map(m => [m.id, {contextLimit: m.contextLimit, outputLimit: m.outputLimit}]),
      ),
    ).toEqual({
      'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536},
      'configured-fallback': {contextLimit: 262_144, outputLimit: 16_384},
    });

    // manual() resolves both new user-pinned IDs and models with per-model overrides.
    const pinnedNew = catalog.manual('user-pinned');
    expect({contextLimit: pinnedNew.contextLimit, outputLimit: pinnedNew.outputLimit}).toEqual({
      contextLimit: 262_144,
      outputLimit: 16_384,
    });
    const pinnedOverride = catalog.manual('ag/gemini-4-neon-xhigh');
    expect({contextLimit: pinnedOverride.contextLimit, outputLimit: pinnedOverride.outputLimit}).toEqual({
      contextLimit: 1_048_576,
      outputLimit: 65_536,
    });
  } finally {
    x.close();
  }
});

test('partial overrides inherit the unspecified limit independently from provider-level or discovered metadata', async () => {
  // Per-model overrides only outputLimit while inheriting contextLimit from provider-level.
  const providerCtx = catalogFixture({
    items: [{id: 'm', context_length: 128_000, max_output_tokens: 8_192}],
    limits: {contextLimit: 256_000, models: {m: {outputLimit: 32_768}}},
  });
  try {
    const model = (await new ModelCatalog(providerCtx.store, providerCtx.transport).discover()).models[0]!;
    expect({contextLimit: model.contextLimit, outputLimit: model.outputLimit}).toEqual({
      contextLimit: 256_000,
      outputLimit: 32_768,
    });
  } finally {
    providerCtx.close();
  }

  // Per-model overrides only outputLimit while inheriting contextLimit from discovered metadata.
  const discoveredCtx = catalogFixture({
    items: [{id: 'm', context_length: 128_000, max_output_tokens: 8_192}],
    limits: {models: {m: {outputLimit: 32_768}}},
  });
  try {
    const model = (await new ModelCatalog(discoveredCtx.store, discoveredCtx.transport).discover()).models[0]!;
    expect({contextLimit: model.contextLimit, outputLimit: model.outputLimit}).toEqual({
      contextLimit: 128_000,
      outputLimit: 32_768,
    });
  } finally {
    discoveredCtx.close();
  }

  // Per-model overrides only contextLimit while inheriting outputLimit from provider-level.
  const providerOut = catalogFixture({
    items: [{id: 'm', context_length: 128_000, max_output_tokens: 8_192}],
    limits: {outputLimit: 16_384, models: {m: {contextLimit: 1_048_576}}},
  });
  try {
    const model = (await new ModelCatalog(providerOut.store, providerOut.transport).discover()).models[0]!;
    expect({contextLimit: model.contextLimit, outputLimit: model.outputLimit}).toEqual({
      contextLimit: 1_048_576,
      outputLimit: 16_384,
    });
  } finally {
    providerOut.close();
  }

  // Per-model overrides only contextLimit while inheriting outputLimit from discovered metadata.
  const discoveredOut = catalogFixture({
    items: [{id: 'm', context_length: 128_000, max_output_tokens: 8_192}],
    limits: {models: {m: {contextLimit: 1_048_576}}},
  });
  try {
    const model = (await new ModelCatalog(discoveredOut.store, discoveredOut.transport).discover()).models[0]!;
    expect({contextLimit: model.contextLimit, outputLimit: model.outputLimit}).toEqual({
      contextLimit: 1_048_576,
      outputLimit: 8_192,
    });
  } finally {
    discoveredOut.close();
  }

  // Manual models without discovered limits keep the unspecified side null.
  const manualPartial = catalogFixture({
    catalog: 'manual',
    limits: {
      models: {
        'only-ctx': {contextLimit: 500_000},
        'only-out': {outputLimit: 24_576},
      },
    },
  });
  try {
    const catalog = new ModelCatalog(manualPartial.store, manualPartial.transport);
    expect(catalog.manual('only-ctx')).toMatchObject({contextLimit: 500_000, outputLimit: null});
    expect(catalog.manual('only-out')).toMatchObject({contextLimit: null, outputLimit: 24_576});
  } finally {
    manualPartial.close();
  }
});

test('lowering contextLimit at a higher precedence tier clamps inherited outputLimit below contextLimit', async () => {
  const cases: {
    name: string;
    discovered?: {context_length: number; max_output_tokens: number};
    limits: ProviderLimits;
    expected: {contextLimit: number; outputLimit: number | null};
  }[] = [
    {
      name: 'per-model contextLimit below provider outputLimit clamps to contextLimit - 1',
      limits: {outputLimit: 65_536, models: {m: {contextLimit: 32_768}}},
      expected: {contextLimit: 32_768, outputLimit: 32_767},
    },
    {
      name: 'per-model contextLimit equal to provider outputLimit clamps to contextLimit - 1',
      limits: {outputLimit: 32_768, models: {m: {contextLimit: 32_768}}},
      expected: {contextLimit: 32_768, outputLimit: 32_767},
    },
    {
      name: 'provider contextLimit below discovered outputLimit clamps to contextLimit - 1',
      discovered: {context_length: 200_000, max_output_tokens: 64_000},
      limits: {contextLimit: 32_000},
      expected: {contextLimit: 32_000, outputLimit: 31_999},
    },
    {
      name: 'per-model contextLimit below discovered outputLimit clamps to contextLimit - 1',
      discovered: {context_length: 200_000, max_output_tokens: 64_000},
      limits: {models: {m: {contextLimit: 16_000}}},
      expected: {contextLimit: 16_000, outputLimit: 15_999},
    },
    {
      name: 'contextLimit = 1 clamps inherited outputLimit to null because no positive integer is smaller',
      discovered: {context_length: 200_000, max_output_tokens: 8_192},
      limits: {models: {m: {contextLimit: 1}}},
      expected: {contextLimit: 1, outputLimit: null},
    },
    {
      name: 'inherited outputLimit already smaller than higher-tier contextLimit stays unchanged',
      limits: {outputLimit: 16_384, models: {m: {contextLimit: 32_768}}},
      expected: {contextLimit: 32_768, outputLimit: 16_384},
    },
  ];

  for (const scenario of cases) {
    const x = catalogFixture({
      items: [{id: 'm', ...(scenario.discovered ?? {})}],
      limits: scenario.limits,
    });
    try {
      const model = (await new ModelCatalog(x.store, x.transport).discover()).models[0]!;
      expect({
        name: scenario.name,
        contextLimit: model.contextLimit,
        outputLimit: model.outputLimit,
      }).toEqual({
        name: scenario.name,
        ...scenario.expected,
      });
      if (model.contextLimit !== null && model.outputLimit !== null) {
        expect(model.outputLimit).toBeLessThan(model.contextLimit);
      }
    } finally {
      x.close();
    }
  }
});

test('SQLite raw cache preserves original limits and metadataSource so models.dev still enriches missing fields', async () => {
  // Discovered limits in SQLite remain untouched even when provider.limits overrides resolved output.
  const preserved = catalogFixture({
    items: [{id: 'orig', context_length: 128_000, max_output_tokens: 16_384}],
    limits: {contextLimit: 1_048_576, outputLimit: 65_536},
  });
  try {
    const catalog = new ModelCatalog(preserved.store, preserved.transport);
    const discovered = (await catalog.discover()).models[0]!;
    expect(discovered).toMatchObject({
      contextLimit: 1_048_576,
      outputLimit: 65_536,
      metadataSource: 'https://api.example.test/v1/models',
    });
    expect(catalog.cached()[0]).toMatchObject({contextLimit: 1_048_576, outputLimit: 65_536});
    expect(catalog.manual('orig')).toMatchObject({contextLimit: 1_048_576, outputLimit: 65_536});

    // Verify directly against persisted SQLite JSON row and store.read().
    const row = preserved.db.query('SELECT data FROM settings WHERE id=1').get() as {data: string};
    const parsedRow = JSON.parse(row.data) as {
      catalogs: {
        models: {id: string; contextLimit: number | null; outputLimit: number | null; metadataSource: string | null}[];
      }[];
    };
    const persisted = parsedRow.catalogs[0]?.models.find(m => m.id === 'orig');
    expect(persisted).toMatchObject({
      contextLimit: 128_000,
      outputLimit: 16_384,
      metadataSource: 'https://api.example.test/v1/models',
    });
    expect(preserved.readRawModel('orig')).toMatchObject({
      contextLimit: 128_000,
      outputLimit: 16_384,
      metadataSource: 'https://api.example.test/v1/models',
    });
  } finally {
    preserved.close();
  }

  // Partial provider.limits leaves raw SQLite cache null so models.dev can still enrich missing fields.
  const enrichable = catalogFixture({
    items: [{id: 'gap-model'}],
    limits: {contextLimit: 1_048_576},
  });
  try {
    const catalog = new ModelCatalog(enrichable.store, enrichable.transport);
    await catalog.discover();
    expect(enrichable.readRawModel('gap-model')).toMatchObject({
      contextLimit: null,
      outputLimit: null,
      metadataSource: null,
    });
    expect(catalog.cached()[0]).toMatchObject({
      contextLimit: 1_048_576,
      outputLimit: null,
      metadataSource: null,
    });

    catalog.enrichModelsDev({
      custom: {
        models: {
          'gap-model': {
            limit: {context: 200_000, output: 32_768},
            cost: {input: 2, output: 8},
          },
        },
      },
    });

    expect(enrichable.readRawModel('gap-model')).toMatchObject({
      contextLimit: 200_000,
      outputLimit: 32_768,
      pricing: {inputPerMillion: 2, outputPerMillion: 8, currency: 'USD'},
      metadataSource: 'https://models.dev/api.json',
    });
    expect(catalog.cached()[0]).toMatchObject({
      contextLimit: 1_048_576,
      outputLimit: 32_768,
      pricing: {inputPerMillion: 2, outputPerMillion: 8, currency: 'USD'},
      metadataSource: 'https://models.dev/api.json',
    });
  } finally {
    enrichable.close();
  }
});

test('rememberObservedContext records runtime context in SQLite while provider.limits retains precedence', async () => {
  const modelId = 'ag/gemini-4-neon-xhigh';
  const x = catalogFixture({
    catalog: 'manual',
    models: [modelId],
    limits: {contextLimit: 1_048_576, outputLimit: 65_536},
  });
  try {
    const catalog = new ModelCatalog(x.store, x.transport);
    const pinned = catalog.manual(modelId);
    expect(pinned).toMatchObject({contextLimit: 1_048_576, outputLimit: 65_536, metadataSource: null});
    expect(x.readRawModel(modelId)).toMatchObject({contextLimit: null, outputLimit: null, metadataSource: null});

    const selection = {accountId: x.account.id, modelId};
    const sessionId = crypto.randomUUID();
    const sessionRecord: SessionRecord = {
      id: sessionId,
      title: '',
      selection,
      revision: 1,
      messageCount: 0,
      lastState: 'committed',
      preview: '',
      messages: [],
      turns: [],
    };
    const observedLimits = [512_000, 600_000];
    let turnIndex = 0;

    const client = new LocalCosmewClient({
      workspace: '/tmp/ws',
      skipAdvisoryMetadataOnSend: true,
      settings: x.store,
      listProviders: () => [x.provider],
      listProviderPresets: () => [],
      addProvider: () => {
        throw new FutrynError('UNSUPPORTED');
      },
      removeProvider: () => {},
      listIntegrations: () => [],
      listAccounts: () => [x.account],
      getAccount: () => x.account,
      addAccount: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      reauthenticateAccount: async () => {
        throw new FutrynError('UNSUPPORTED');
      },
      useAccount: () => x.account,
      renameAccount: () => x.account,
      logoutAccount: async () => {},
      validateAccount: async () => ({models: 1, validation: 'catalog'}),
      discoverModels: async () => ({models: catalog.cached(true), stale: false}),
      cachedModels: () => catalog.cached(true),
      addManualModel: () => catalog.manual(modelId),
      selectModel: () => selection,
      resolveSelection: () => selection,
      listSessions: () => [sessionRecord],
      getSession: (id: string) => (id === sessionId ? sessionRecord : undefined),
      startSession: () => ({id: sessionId, selection, messages: []}),
      resumeSession: () => ({id: sessionId, selection, messages: []}),
      deleteSession: () => true,
      async *sendTurn(): AsyncIterable<ModelEvent> {
        const limitTokens = observedLimits[turnIndex++]!;
        const requestId = crypto.randomUUID();
        yield {type: 'started', requestId};
        yield {
          type: 'context',
          context: {
            usedTokens: 12_000,
            limitTokens,
            source: 'provider',
            measuredAt: '2026-12-17T00:00:00.000Z',
          },
        };
        yield {
          type: 'completed',
          finishReason: 'stop',
          usage: {inputTokens: 100, outputTokens: 20, costUSD: null},
        };
      },
      loadCustomThemes: () => ({themes: [], errors: []}),
      saveCustomTheme: <T>(m: T) => m,
      removeCustomTheme: () => false,
      listWorkspaceFiles: () => [],
      getWorkspaceDiff: () => ({
        workspace: '/tmp/ws',
        gitAvailable: false,
        state: 'error',
        message: '',
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      }),
      sanitizeText: (t: string) => t,
    } as unknown as FutrynBackendPorts);

    client.createSession();

    // Turn 1: raw cache in SQLite had contextLimit=null so rememberObservedContext records 512,000.
    await Array.fromAsync(client.sendMessage('turn 1'));
    expect(x.readRawModel(modelId)).toMatchObject({
      contextLimit: 512_000,
      metadataSource: 'provider:observed-context',
    });
    expect(catalog.cached()[0]).toMatchObject({
      contextLimit: 1_048_576,
      outputLimit: 65_536,
      metadataSource: 'provider:observed-context',
    });

    // Turn 2: subsequent observed context still updates SQLite cache because metadataSource ends with :observed-context.
    await Array.fromAsync(client.sendMessage('turn 2'));
    expect(x.readRawModel(modelId)).toMatchObject({
      contextLimit: 600_000,
      metadataSource: 'provider:observed-context',
    });
    expect(catalog.cached()[0]).toMatchObject({
      contextLimit: 1_048_576,
      outputLimit: 65_536,
      metadataSource: 'provider:observed-context',
    });
  } finally {
    x.close();
  }
});

test('selectableReasoningEfforts uses resolved outputLimit from provider.limits for thinking budget checks', async () => {
  const geminiId = 'gemini-2.5-flash';
  const geminiMetadata = {custom: {models: {[geminiId]: {reasoning_options: [{type: 'budget_tokens', min: 1000}]}}}};

  // Without an output limit, Gemini budget thinking cannot compute a positive budget and only exposes ['none'].
  const noLimit = catalogFixture({protocol: 'gemini', items: [{id: geminiId}]});
  try {
    const catalog = new ModelCatalog(noLimit.store, noLimit.transport);
    catalog.manual(geminiId);
    catalog.enrichModelsDev(geminiMetadata);
    expect(catalog.cached()[0]?.outputLimit).toBeNull();
    expect(catalog.cached()[0]?.reasoningEfforts).toEqual(['none']);
  } finally {
    noLimit.close();
  }

  // Declaring outputLimit in provider.limits unlocks all budget efforts and reaches the wire cap.
  const withLimit = catalogFixture({
    protocol: 'gemini',
    items: [{id: geminiId}],
    limits: {models: {[geminiId]: {outputLimit: 10_000}}},
  });
  try {
    const catalog = new ModelCatalog(withLimit.store, withLimit.transport);
    catalog.manual(geminiId);
    catalog.enrichModelsDev(geminiMetadata);
    const info = catalog.cached()[0]!;
    expect(info.outputLimit).toBe(10_000);
    expect(info.reasoningEfforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

    const request: ModelRequest = {
      requestId: crypto.randomUUID(),
      modelId: geminiId,
      messages: [{role: 'user', content: 'hi'}],
      tools: [],
      reasoningEffort: 'high',
    };
    await new ProviderAdapter(withLimit.transport, geminiId, info).generate(request);
    expect(withLimit.bodies[0]?.generationConfig).toMatchObject({
      maxOutputTokens: 10_000,
      thinkingConfig: {thinkingBudget: 5_000, includeThoughts: true},
    });
  } finally {
    withLimit.close();
  }

  // A clamped outputLimit (contextLimit=1000 -> outputLimit=999 < budgetMin=1000) hides positive budget efforts.
  const clampedTooSmall = catalogFixture({
    protocol: 'gemini',
    items: [{id: geminiId}],
    limits: {outputLimit: 10_000, models: {[geminiId]: {contextLimit: 1_000}}},
  });
  try {
    const catalog = new ModelCatalog(clampedTooSmall.store, clampedTooSmall.transport);
    catalog.manual(geminiId);
    catalog.enrichModelsDev(geminiMetadata);
    const info = catalog.cached()[0]!;
    expect(info.outputLimit).toBe(999);
    expect(info.reasoningEfforts).toEqual(['none']);
  } finally {
    clampedTooSmall.close();
  }

  // Anthropic budget thinking also honors provider.limits outputLimit when gating and capping requests.
  const anthropicId = 'claude-sonnet-4-5-20250929';
  const anthropicMetadata = {
    custom: {models: {[anthropicId]: {reasoning_options: [{type: 'budget_tokens', min: 1024}]}}},
  };
  const anthTooSmall = catalogFixture({
    protocol: 'anthropic',
    items: [{id: anthropicId}],
    limits: {models: {[anthropicId]: {outputLimit: 1024}}},
  });
  try {
    const catalog = new ModelCatalog(anthTooSmall.store, anthTooSmall.transport);
    catalog.manual(anthropicId);
    catalog.enrichModelsDev(anthropicMetadata);
    expect(catalog.cached()[0]?.outputLimit).toBe(1024);
    expect(catalog.cached()[0]?.reasoningEfforts).toEqual(['none']);
  } finally {
    anthTooSmall.close();
  }

  const anthOk = catalogFixture({
    protocol: 'anthropic',
    items: [{id: anthropicId}],
    limits: {models: {[anthropicId]: {outputLimit: 8_192}}},
  });
  try {
    const catalog = new ModelCatalog(anthOk.store, anthOk.transport);
    catalog.manual(anthropicId);
    catalog.enrichModelsDev(anthropicMetadata);
    const info = catalog.cached()[0]!;
    expect(info.outputLimit).toBe(8_192);
    expect(info.reasoningEfforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

    await new ProviderAdapter(anthOk.transport, anthropicId, info).generate({
      requestId: crypto.randomUUID(),
      modelId: anthropicId,
      messages: [{role: 'user', content: 'hi'}],
      tools: [],
      reasoningEffort: 'high',
    });
    expect(anthOk.bodies[0]).toMatchObject({
      max_tokens: 8_192,
      thinking: {type: 'enabled', budget_tokens: 4_096},
    });
  } finally {
    anthOk.close();
  }
});

test('fingerprintForProvider changes whenever provider.limits is added, modified, or removed', () => {
  const base = providerSchema.parse({
    id: 'router',
    name: '9Router',
    protocol: 'chat',
    baseURL: 'https://router.example/v1',
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
  });
  const withProviderLimits = providerSchema.parse({
    ...base,
    limits: {contextLimit: 200_000, outputLimit: 32_768},
  });
  const changedContext = providerSchema.parse({
    ...base,
    limits: {contextLimit: 1_048_576, outputLimit: 32_768},
  });
  const changedOutput = providerSchema.parse({
    ...base,
    limits: {contextLimit: 200_000, outputLimit: 65_536},
  });
  const withModelOverride = providerSchema.parse({
    ...base,
    limits: {
      contextLimit: 200_000,
      outputLimit: 32_768,
      models: {'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576}},
    },
  });
  const changedModelOverride = providerSchema.parse({
    ...base,
    limits: {
      contextLimit: 200_000,
      outputLimit: 32_768,
      models: {'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536}},
    },
  });

  const fingerprints = [
    base,
    withProviderLimits,
    changedContext,
    changedOutput,
    withModelOverride,
    changedModelOverride,
  ].map(provider => fingerprintForProvider(provider));

  expect(new Set(fingerprints).size).toBe(fingerprints.length);
  expect(fingerprintForProvider(structuredClone(withModelOverride))).toBe(fingerprintForProvider(withModelOverride));
});
