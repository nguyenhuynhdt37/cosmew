import {expect, test} from 'bun:test';
import {
  appendProvider,
  fetchCustomProviderModels,
  loadHostConfig,
  removeProvider,
  renderProviderToml,
  replaceProvider,
} from '@cosmew/models';

const load = (toml: string, reserved: string[] = ['chatgpt']) =>
  loadHostConfig(Bun.TOML.parse(toml), new Set(reserved));

const NINE_ROUTER = `
# my gateway
[model_providers.router9]
name = "9Router"
base_url = "https://router.example.com/api/openai/v1"
wire_api = "chat"
env_key = "ROUTER9_API_KEY"
env_key_instructions = "Create a key in the 9Router dashboard."
request_max_retries = 7
stream_max_retries = 500
stream_idle_timeout_ms = 900000
models = ["anthropic/claude-sonnet-4", "openai/gpt-5"]

[model_providers.router9.query_params]
api-version = "2025-01-01"

[model_providers.router9.http_headers]
X-Title = "Futryn"
HTTP-Referer = "https://futryn.dev"

[model_providers.router9.env_http_headers]
X-Org = "ROUTER9_ORG"
`;

test('a 9Router-style gateway parses: path prefix, headers, query, env header, vendor/model ids, Codex caps', () => {
  const {providers, diagnostics} = load(NINE_ROUTER);
  expect(diagnostics).toEqual([]);
  expect(providers).toHaveLength(1);
  expect(providers[0]!.provider).toMatchObject({
    id: 'router9',
    name: '9Router',
    baseURL: 'https://router.example.com/api/openai/v1',
    protocol: 'chat',
    auth: 'api-key',
    source: 'config',
    envKey: 'ROUTER9_API_KEY',
    queryParams: {'api-version': '2025-01-01'},
    httpHeaders: {'X-Title': 'Futryn', 'HTTP-Referer': 'https://futryn.dev'},
    envHttpHeaders: {'X-Org': 'ROUTER9_ORG'},
    requestMaxRetries: 7,
    streamMaxRetries: 100, // Codex hard cap
    streamIdleTimeoutMs: 900000,
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-5'],
    catalog: 'manual',
  });
});

test('no models list means the gateway is asked for /models; http is allowed only for loopback', () => {
  const dynamic = load(`[model_providers.gw]\nbase_url = "https://h.example/v1"\n`);
  expect(dynamic.providers[0]!.provider.catalog).toBe('openai');
  expect(
    load(`[model_providers.local]\nbase_url = "http://127.0.0.1:20128/v1"\nrequires_auth = false\n`).providers[0]!
      .provider,
  ).toMatchObject({
    auth: 'none',
  });
  const remote = load(`[model_providers.bad]\nbase_url = "http://gateway.example.com/v1"\n`);
  expect(remote.providers).toEqual([]);
  expect(remote.diagnostics[0]).toMatchObject({providerId: 'bad'});
  expect(remote.diagnostics[0]!.message).toContain('https');
});

test('config files cannot carry credentials or unknown fields', () => {
  const cases: [string, string][] = [
    [`experimental_bearer_token = "sk-live-abcdefghijklmnop"`, 'plaintext tokens'],
    [`mystery = 1`, 'not a supported field'],
    [`gateway_oauth = {}`, 'not supported'],
    [`[model_providers.x.http_headers]\nAuthorization = "Bearer abc"`, 'credential headers'],
    [`[model_providers.x.http_headers]\nX-Api-Key = "abc"`, 'credential headers'],
    [`[model_providers.x.http_headers]\nX-Custom = "sk-abcdefghijklmnopqrstuvwxyz"`, 'looks like a credential'],
    [`[model_providers.x.http_headers]\nX-Custom = "eyJhbGciOiJIUzI1NiJ9.payload.sig"`, 'looks like a credential'],
    [`[model_providers.x.query_params]\nkey = "abc"`, 'credentials do not belong in the URL'],
    [`[model_providers.x.query_params]\napi_key = "abc"`, 'credentials do not belong in the URL'],
    [`env_key = "sk-this-is-a-key-not-a-name"`, 'NAME'],
  ];
  for (const [fragment, message] of cases) {
    const toml = `[model_providers.x]\nbase_url = "https://h.example/v1"\n${fragment}\n`;
    const result = load(toml);
    expect({fragment, providers: result.providers.length}).toEqual({fragment, providers: 0});
    expect(result.diagnostics.map(d => d.message).join(' ')).toContain(message);
  }
  // Ordinary descriptive headers are fine.
  expect(
    load(
      `[model_providers.x]\nbase_url = "https://h.example/v1"\n[model_providers.x.http_headers]\nX-Title = "My Agent 1.0"\n`,
    ).providers,
  ).toHaveLength(1);
});

test('the token command is an executable, never a shell line', () => {
  const base = `[model_providers.x]\nbase_url = "https://h.example/v1"\n[model_providers.x.auth]\n`;
  for (const command of ['./relative/tool', 'sh -c "echo hi"', 'a;b', '']) {
    expect(load(base + `command = ${JSON.stringify(command)}\n`).providers).toEqual([]);
  }
  const ok = load(base + `command = "/usr/bin/print-token"\nargs = ["--json"]\ntimeout_ms = 999999\n`).providers[0]!;
  expect(ok.provider.auth).toBe('command');
  expect(ok.tokenCommand).toEqual({
    command: '/usr/bin/print-token',
    args: ['--json'],
    timeoutMs: 60000,
    refreshIntervalMs: 300000,
  });
  // The command is not part of the persisted provider (it stays in memory only).
  expect(JSON.stringify(ok.provider)).not.toContain('print-token');
  expect(
    load(
      `[model_providers.x]\nbase_url = "https://h.example/v1"\nrequires_auth = false\n[model_providers.x.auth]\ncommand = "tok"\n`,
    ).providers,
  ).toEqual([]);
});

test('model_catalog_url must stay on the gateway origin and below base_url; subscription ids are reserved', () => {
  const head = `[model_providers.x]\nbase_url = "https://h.example/api/v1"\n`;
  expect(load(head + `model_catalog_url = "https://evil.example/api/v1/models"\n`).providers).toEqual([]);
  expect(load(head + `model_catalog_url = "https://h.example/other/models"\n`).providers).toEqual([]);
  expect(
    load(head + `model_catalog_url = "https://h.example/api/v1/catalog"\n`).providers[0]!.provider.modelCatalogURL,
  ).toBe('https://h.example/api/v1/catalog');
  expect(load(`[model_providers.chatgpt]\nbase_url = "https://h.example/v1"\n`).diagnostics[0]!.message).toContain(
    'built-in',
  );
});

test('one bad provider is reported and skipped without hiding the good ones', () => {
  const result = load(
    `[model_providers.good]\nbase_url = "https://h.example/v1"\n[model_providers.bad]\nbase_url = "ftp://h"\n[model_providers."bad id"]\nbase_url = "https://h.example"\n`,
  );
  expect(result.providers.map(p => p.provider.id)).toEqual(['good']);
  expect(result.diagnostics.map(d => d.providerId).sort()).toEqual(['bad', 'bad id']);
});

test('render, append and remove keep the rest of the user file and round-trip through the validator', () => {
  const original = load(NINE_ROUTER).providers[0]!;
  const rendered = renderProviderToml(original);
  const back = load(rendered).providers[0]!;
  expect(back.provider).toEqual(original.provider);
  const gateway = load(`[model_providers.gw]\nbase_url = "https://h.example/v1"\nname = "GW"\n`).providers[0]!;
  const text = `# keep me\nmodel = "x"\n\n` + NINE_ROUTER;
  const added = appendProvider(text, gateway);
  expect(added).toContain('# keep me');
  expect(() => appendProvider(added, gateway)).toThrow();
  expect(load(added).providers.map(p => p.provider.id)).toEqual(['router9', 'gw']);
  const removed = removeProvider(added, 'router9');
  expect(removed).toContain('# keep me');
  expect(removed).not.toContain('router9');
  expect(load(removed).providers.map(p => p.provider.id)).toEqual(['gw']);
  expect(removeProvider(removed, 'router9')).toBe(removed);
});

test('reasoning declarations parse and round-trip with strict nested validation', () => {
  const head = '[model_providers.x]\nbase_url = "https://h.example/v1"\n';
  const good = load(
    head +
      '[model_providers.x.reasoning]\nefforts = ["low", "high"]\n[model_providers.x.reasoning.budgets]\nhigh = 4096\n[model_providers.x.reasoning.models."grok-4.7"]\nsupported = true\nefforts = ["high"]\n[model_providers.x.reasoning.models."grok-4.7".budgets]\nhigh = 8192\n[model_providers.x.reasoning.models.disabled]\nsupported = false\n',
  );
  expect(good.diagnostics).toEqual([]);
  expect(good.providers[0]!.provider.reasoning).toEqual({
    efforts: ['low', 'high'],
    budgets: {high: 4096},
    models: {'grok-4.7': {supported: true, efforts: ['high'], budgets: {high: 8192}}, disabled: {supported: false}},
  });
  expect(load(renderProviderToml(good.providers[0]!)).providers[0]!.provider).toEqual(good.providers[0]!.provider);
  for (const bad of [
    {efforts: []},
    {efforts: ['low', 'low']},
    {efforts: ['']},
    {efforts: ['a'.repeat(41)]},
    {efforts: Array.from({length: 21}, (_, i) => `level${i}`)},
    {efforts: ['low high']},
    {efforts: [1]},
    {efforts: ['default']},
    {supported: 'yes'},
    {unknown: true},
    {supported: false, efforts: ['high']},
    {supported: false, budgets: {low: 1024}},
    {budgets: {none: 0}},
    {budgets: {high: 0}},
    {budgets: {high: 1.5}},
    {budgets: {high: '1024'}},
    {models: {'bad model id': {supported: true}}},
    {models: {valid: {effort: ['low']}}},
    {models: {valid: {supported: false, efforts: ['low']}}},
  ]) {
    const result = loadHostConfig({model_providers: {x: {base_url: 'https://h.example/v1', reasoning: bad}}});
    expect({bad, count: result.providers.length}).toEqual({bad, count: 0});
    expect(result.diagnostics[0]?.message).toContain('reasoning');
  }
});

test('replaceProvider updates a custom provider in place while preserving comments and other tables', () => {
  const initial = `# Top comment\n[agents]\nmax_threads = 6\n\n[model_providers.gw]\nname = "Old Gateway"\nbase_url = "https://old.example/v1"\nwire_api = "chat"\n\n[model_providers.other]\nname = "Other"\nbase_url = "https://other.example/v1"\n`;
  const updated = load(
    `[model_providers.gw]\nname = "New Gateway"\nbase_url = "https://new.example/v1"\nwire_api = "anthropic"\nmodels = ["claude-custom"]\n`,
  ).providers[0]!;
  const replaced = replaceProvider(initial, 'gw', updated);
  expect(replaced).toContain('# Top comment');
  expect(replaced).toContain('max_threads = 6');
  expect(replaced).toContain('[model_providers.other]');
  expect(replaced).toContain('name = "New Gateway"');
  expect(replaced).toContain('wire_api = "anthropic"');
  expect(replaced).not.toContain('Old Gateway');
  expect(load(replaced).providers.map(p => p.provider.id)).toEqual(['gw', 'other']);
});

test('fetchCustomProviderModels validates URLs, forbids redirects/oversized responses, and calls only GET /models', async () => {
  const badUrls = [
    'http://remote.example.com/v1',
    'file:///etc/passwd',
    'ftp://files.example.com/v1',
    'https://user:pass@api.example.com/v1',
    'https://api.example.com/v1?key=secret',
    'https://api.example.com/v1?',
    'https://api.example.com/v1#frag',
    'https://api.example.com/v1#',
  ];
  for (const baseURL of badUrls) {
    await expect(
      fetchCustomProviderModels({
        baseURL,
        protocol: 'chat',
        apiKey: 'sk-test-key-1234',
        fetch: (async () => {
          throw new Error('should not fetch');
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({code: 'POLICY'});
  }

  const seen: {url: string; auth: string | null; anthropicKey: string | null; redirect?: RequestRedirect}[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    seen.push({
      url,
      auth: headers.get('authorization'),
      anthropicKey: headers.get('x-api-key'),
      redirect: init?.redirect,
    });
    return Response.json({
      data: [{id: 'model-1', name: 'Model 1', context_length: 65536}],
    });
  }) as unknown as typeof fetch;

  const chatModels = await fetchCustomProviderModels({
    baseURL: 'http://localhost:8080/v1',
    protocol: 'chat',
    apiKey: 'sk-local-1234',
    fetch: fakeFetch,
  });
  expect(chatModels.map(m => m.id)).toEqual(['model-1']);
  expect(seen[0]).toEqual({
    url: 'http://localhost:8080/v1/models',
    auth: 'Bearer sk-local-1234',
    anthropicKey: null,
    redirect: 'error',
  });

  const anthModels = await fetchCustomProviderModels({
    baseURL: 'https://proxy.example.com/v1',
    protocol: 'anthropic',
    apiKey: 'sk-ant-5678',
    fetch: fakeFetch,
  });
  expect(anthModels.map(m => m.id)).toEqual(['model-1']);
  expect(seen[1]).toEqual({
    url: 'https://proxy.example.com/v1/models',
    auth: null,
    anthropicKey: 'sk-ant-5678',
    redirect: 'error',
  });

  // Oversized response is rejected with PROTOCOL
  const oversizedFetch = (async () =>
    new Response(JSON.stringify({data: [{id: 'a'.repeat(5000)}]}), {status: 200})) as unknown as typeof fetch;
  await expect(
    fetchCustomProviderModels({
      baseURL: 'https://proxy.example.com/v1',
      protocol: 'chat',
      fetch: oversizedFetch,
      maxBytes: 1024,
    }),
  ).rejects.toMatchObject({code: 'PROTOCOL'});
});

test('custom catalog timeout covers a stalled body and cancels the underlying stream', async () => {
  let cancelled = false;
  const response = new Response(
    new ReadableStream({
      cancel() {
        cancelled = true;
      },
    }),
  );
  await expect(
    fetchCustomProviderModels({
      baseURL: 'https://proxy.example.com/v1',
      protocol: 'chat',
      fetch: (async () => response) as unknown as typeof fetch,
      timeoutMs: 100,
    }),
  ).rejects.toMatchObject({code: 'TIMEOUT'});
  expect(cancelled).toBe(true);
});

test('renderProviderToml preserves explicit discovery catalog when models list is also configured', () => {
  const openaiWithModels = load(
    `[model_providers.router]\nname = "9Router"\nbase_url = "http://localhost:20128/v1"\nwire_api = "chat"\ncatalog = "openai"\nmodels = ["ag/gemini-4-neon-xhigh"]\n`,
  ).providers[0]!;
  expect(openaiWithModels.provider.catalog).toBe('openai');
  const renderedOpenai = renderProviderToml(openaiWithModels);
  expect(renderedOpenai).toContain('catalog = "openai"');
  expect(load(renderedOpenai).providers[0]!.provider).toEqual(openaiWithModels.provider);

  const anthropicWithModels = load(
    `[model_providers.antgw]\nname = "Ant GW"\nbase_url = "https://ant.example/v1"\nwire_api = "anthropic"\ncatalog = "anthropic"\nmodels = ["claude-sonnet-4-5"]\n`,
  ).providers[0]!;
  const renderedAnth = renderProviderToml(anthropicWithModels);
  expect(renderedAnth).toContain('catalog = "anthropic"');
  expect(load(renderedAnth).providers[0]!.provider).toEqual(anthropicWithModels.provider);

  const manualWithCatalogUrl = load(
    `[model_providers.manurl]\nname = "Manual With URL"\nbase_url = "https://man.example/v1"\nwire_api = "chat"\ncatalog = "manual"\nmodel_catalog_url = "https://man.example/v1/models"\nmodels = ["m1"]\n`,
  ).providers[0]!;
  const renderedManualUrl = renderProviderToml(manualWithCatalogUrl);
  expect(renderedManualUrl).toContain('catalog = "manual"');
  expect(load(renderedManualUrl).providers[0]!.provider).toEqual(manualWithCatalogUrl.provider);

  // Manual catalog with models and no model_catalog_url keeps concise TOML without redundant catalog line.
  const implicitManual = load(
    `[model_providers.onlymanual]\nname = "Only Manual"\nbase_url = "https://only.example/v1"\nwire_api = "chat"\nmodels = ["m1"]\n`,
  ).providers[0]!;
  const renderedImplicitManual = renderProviderToml(implicitManual);
  expect(renderedImplicitManual).not.toContain('catalog =');
  expect(load(renderedImplicitManual).providers[0]!.provider).toEqual(implicitManual.provider);
});

test('provider-level shorthand context_limit and output_limit parse into provider.limits', () => {
  const both = load(`
[model_providers.router]
base_url = "https://router.example/v1"
context_limit = 1048576
output_limit = 65536
`);
  expect(both.diagnostics).toEqual([]);
  expect(both.providers[0]!.provider.limits).toEqual({
    contextLimit: 1_048_576,
    outputLimit: 65_536,
  });

  const contextOnly = load(`
[model_providers.ctx]
base_url = "https://ctx.example/v1"
context_limit = 500000
`);
  expect(contextOnly.diagnostics).toEqual([]);
  expect(contextOnly.providers[0]!.provider.limits).toEqual({contextLimit: 500_000});

  const outputOnly = load(`
[model_providers.out]
base_url = "https://out.example/v1"
output_limit = 16384
`);
  expect(outputOnly.diagnostics).toEqual([]);
  expect(outputOnly.providers[0]!.provider.limits).toEqual({outputLimit: 16_384});

  // Shorthand field can coexist with non-overlapping [limits] fields and per-model overrides.
  const combined = load(`
[model_providers.mix]
base_url = "https://mix.example/v1"
context_limit = 200000

[model_providers.mix.limits]
output_limit = 32768

[model_providers.mix.limits.models."ag/gemini-4-neon-xhigh"]
context_limit = 1048576
`);
  expect(combined.diagnostics).toEqual([]);
  expect(combined.providers[0]!.provider.limits).toEqual({
    contextLimit: 200_000,
    outputLimit: 32_768,
    models: {'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576}},
  });

  // Maximum permitted boundaries are accepted.
  const maxBounds = load(`
[model_providers.maxed]
base_url = "https://maxed.example/v1"
context_limit = 100000000
output_limit = 10000000
`);
  expect(maxBounds.diagnostics).toEqual([]);
  expect(maxBounds.providers[0]!.provider.limits).toEqual({
    contextLimit: 100_000_000,
    outputLimit: 10_000_000,
  });
});

test('limits tables and per-model overrides parse slash/dot model IDs and camelCase keys', () => {
  const standard = load(`
[model_providers.router]
name = "9Router"
base_url = "https://router.example/v1"
models = ["ag/gemini-4-neon-xhigh", "anthropic/claude-4.5-sonnet", "openai/gpt-5.2"]

[model_providers.router.limits]
context_limit = 200000
output_limit = 32768

[model_providers.router.limits.models."ag/gemini-4-neon-xhigh"]
context_limit = 1048576
output_limit = 65536

[model_providers.router.limits.models."anthropic/claude-4.5-sonnet"]
output_limit = 16384

[model_providers.router.limits.models."openai/gpt-5.2"]
context_limit = 400000
`);
  expect(standard.diagnostics).toEqual([]);
  expect(standard.providers[0]!.provider.limits).toEqual({
    contextLimit: 200_000,
    outputLimit: 32_768,
    models: {
      'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536},
      'anthropic/claude-4.5-sonnet': {outputLimit: 16_384},
      'openai/gpt-5.2': {contextLimit: 400_000},
    },
  });

  const modelsOnly = load(`
[model_providers.permodel]
base_url = "https://permodel.example/v1"

[model_providers.permodel.limits.models."ag/gemini-4-neon-xhigh"]
context_limit = 1048576
output_limit = 65536
`);
  expect(modelsOnly.diagnostics).toEqual([]);
  expect(modelsOnly.providers[0]!.provider.limits).toEqual({
    models: {'ag/gemini-4-neon-xhigh': {contextLimit: 1_048_576, outputLimit: 65_536}},
  });

  const camel = load(`
[model_providers.camel]
base_url = "https://camel.example/v1"

[model_providers.camel.limits]
contextLimit = 256000
outputLimit = 16384

[model_providers.camel.limits.models."vendor/model.v2"]
contextLimit = 512000
outputLimit = 32768
`);
  expect(camel.diagnostics).toEqual([]);
  expect(camel.providers[0]!.provider.limits).toEqual({
    contextLimit: 256_000,
    outputLimit: 16_384,
    models: {'vendor/model.v2': {contextLimit: 512_000, outputLimit: 32_768}},
  });
});

test('invalid provider limits declarations are rejected with clear diagnostics', () => {
  const tomlCases: [string, string][] = [
    ['context_limit = -1', 'limits'],
    ['output_limit = -10', 'limits'],
    ['context_limit = 0', 'limits'],
    ['output_limit = 0', 'limits'],
    ['context_limit = 128000.5', 'limits'],
    ['output_limit = 4096.25', 'limits'],
    ['context_limit = "1048576"', 'limits'],
    ['output_limit = "65536"', 'limits'],
    ['context_limit = 100000001', 'limits'],
    ['context_limit = 20000000\noutput_limit = 10000001', 'limits'],
    ['context_limit = 65536\noutput_limit = 65536', 'outputLimit must be smaller than contextLimit'],
    ['context_limit = 32768\noutput_limit = 65536', 'outputLimit must be smaller than contextLimit'],
    ['[model_providers.x.limits]', 'must specify contextLimit, outputLimit, or models'],
    ['[model_providers.x.limits.models]', 'must specify contextLimit, outputLimit, or models'],
    ['[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]', 'must specify contextLimit or outputLimit'],
    ['[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\ncontext_limit = -5', 'limits'],
    ['[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\ncontext_limit = 0', 'limits'],
    ['[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\noutput_limit = 12.5', 'limits'],
    ['[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\noutput_limit = "8192"', 'limits'],
    ['[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\ncontext_limit = 100000001', 'limits'],
    [
      '[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\ncontext_limit = 20000000\noutput_limit = 10000001',
      'limits',
    ],
    [
      '[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\ncontext_limit = 65536\noutput_limit = 65536',
      'outputLimit must be smaller than contextLimit',
    ],
    [
      '[model_providers.x.limits.models."ag/gemini-4-neon-xhigh"]\ncontext_limit = 32768\noutput_limit = 65536',
      'outputLimit must be smaller than contextLimit',
    ],
    [
      'context_limit = 65536\n[model_providers.x.limits]\noutput_limit = 65536',
      'outputLimit must be smaller than contextLimit',
    ],
    ['context_limit = 100000\n[model_providers.x.limits]\ncontext_limit = 200000', 'not both'],
    ['output_limit = 8192\n[model_providers.x.limits]\noutput_limit = 16384', 'not both'],
    ['context_limit = 100000\n[model_providers.x.limits]\ncontextLimit = 200000', 'not both'],
    ['[model_providers.x.limits]\ncontext_limit = 200000\noutputLimit = 16384', 'cannot mix'],
    ['[model_providers.x.limits.models.m]\ncontextLimit = 200000\noutput_limit = 16384', 'cannot mix'],
    ['[model_providers.x.limits]\nmax_tokens = 4096', 'limits.max_tokens is not supported'],
    ['[model_providers.x.limits.models.m]\nunknown = 1', 'limits.models.m.unknown is not supported'],
    ['[model_providers.x.limits.models.m]\nmodels = {}', 'limits.models.m.models is not supported'],
    ['contextLimit = 100000', 'not a supported field'],
    ['limits = 123', 'limits must be a table'],
    ['[model_providers.x.limits]\nmodels = "bad"', 'limits.models must be a table'],
    ['[model_providers.x.limits.models]\nm = 123', 'limits.models.m must be a table'],
    ['[model_providers.x.limits.models."bad model id"]\ncontext_limit = 100000', 'limits'],
  ];

  for (const [fragment, message] of tomlCases) {
    const toml = `[model_providers.x]\nbase_url = "https://h.example/v1"\n${fragment}\n`;
    const result = load(toml);
    expect({fragment, providers: result.providers.length}).toEqual({fragment, providers: 0});
    expect(result.diagnostics.map(d => d.message).join(' ')).toContain(message);
  }
});

test('provider limits round-trip cleanly through renderProviderToml, appendProvider, replaceProvider, and removeProvider', () => {
  const shorthand = load(`
[model_providers.short]
name = "Short"
base_url = "https://short.example/v1"
context_limit = 1048576
output_limit = 65536
`).providers[0]!;
  const renderedShort = renderProviderToml(shorthand);
  expect(renderedShort).toContain('[model_providers.short.limits]');
  expect(load(renderedShort).providers[0]!.provider).toEqual(shorthand.provider);

  const modelsOnly = load(`
[model_providers.permodel]
name = "PerModel"
base_url = "https://permodel.example/v1"

[model_providers.permodel.limits.models."ag/gemini-4-neon-xhigh"]
context_limit = 1048576
output_limit = 65536
`).providers[0]!;
  const renderedModelsOnly = renderProviderToml(modelsOnly);
  expect(renderedModelsOnly).not.toContain('[model_providers.permodel.limits]\n');
  expect(renderedModelsOnly).toContain('[model_providers.permodel.limits.models."ag/gemini-4-neon-xhigh"]');
  expect(load(renderedModelsOnly).providers[0]!.provider).toEqual(modelsOnly.provider);

  const full = load(`
[model_providers.router]
name = "9Router"
base_url = "https://router.example/v1"
models = ["ag/gemini-4-neon-xhigh", "anthropic/claude-4.5-sonnet", "plain-model"]

[model_providers.router.limits]
context_limit = 200000
output_limit = 32768

[model_providers.router.limits.models."ag/gemini-4-neon-xhigh"]
context_limit = 1048576
output_limit = 65536

[model_providers.router.limits.models."anthropic/claude-4.5-sonnet"]
output_limit = 16384

[model_providers.router.limits.models.plain-model]
context_limit = 400000
`).providers[0]!;
  const renderedFull = renderProviderToml(full);
  expect(load(renderedFull).providers[0]!.provider).toEqual(full.provider);

  const baseFile = `# Keep top comment\n[agents]\nmax_threads = 4\n\n[model_providers.other]\nname = "Other"\nbase_url = "https://other.example/v1"\n`;
  const appended = appendProvider(baseFile, full);
  expect(appended).toContain('# Keep top comment');
  expect(appended).toContain('max_threads = 4');
  expect(load(appended).providers.map(p => p.provider)).toEqual([load(baseFile).providers[0]!.provider, full.provider]);

  // replaceProvider replaces all [model_providers.router.limits*] sub-tables cleanly.
  const replacementWithNewLimits = load(`
[model_providers.router]
name = "9Router v2"
base_url = "https://router-v2.example/v1"

[model_providers.router.limits.models."openai/gpt-5.2"]
context_limit = 500000
`).providers[0]!;
  const replacedOnce = replaceProvider(appended, 'router', replacementWithNewLimits);
  expect(replacedOnce).toContain('# Keep top comment');
  expect(replacedOnce).toContain('max_threads = 4');
  expect(replacedOnce).toContain('[model_providers.other]');
  expect(replacedOnce).not.toContain('ag/gemini-4-neon-xhigh');
  expect(replacedOnce).not.toContain('anthropic/claude-4.5-sonnet');
  expect(replacedOnce).not.toContain('plain-model');
  expect(replacedOnce).toContain('[model_providers.router.limits.models."openai/gpt-5.2"]');
  expect(load(replacedOnce).providers.find(p => p.provider.id === 'router')!.provider).toEqual(
    replacementWithNewLimits.provider,
  );

  // replaceProvider removing limits entirely leaves zero stale limits sub-tables behind.
  const replacementNoLimits = load(`
[model_providers.router]
name = "9Router Plain"
base_url = "https://router-plain.example/v1"
`).providers[0]!;
  const replacedNoLimits = replaceProvider(replacedOnce, 'router', replacementNoLimits);
  expect(replacedNoLimits).not.toContain('model_providers.router.limits');
  expect(replacedNoLimits).not.toContain('openai/gpt-5.2');
  expect(load(replacedNoLimits).providers.find(p => p.provider.id === 'router')!.provider.limits).toBeUndefined();

  // removeProvider strips the provider table and all nested [model_providers.router.limits*] sub-tables.
  const removed = removeProvider(appended, 'router');
  expect(removed).toContain('# Keep top comment');
  expect(removed).toContain('max_threads = 4');
  expect(removed).toContain('[model_providers.other]');
  expect(removed).not.toContain('model_providers.router');
  expect(removed).not.toContain('ag/gemini-4-neon-xhigh');
  expect(removed).not.toContain('anthropic/claude-4.5-sonnet');
  expect(removed).not.toContain('1048576');
  expect(load(removed).providers.map(p => p.provider.id)).toEqual(['other']);
});
