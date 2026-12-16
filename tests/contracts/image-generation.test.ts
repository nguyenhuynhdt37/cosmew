import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  accountSchema,
  emptySettings,
  isToolUnconditionallyDenied,
  modelSchema,
  permissionModeDecision,
  permissionRuleDecision,
  providerSchema,
  settingsSchema,
  type Account,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageModelCandidate,
  type ModelInfo,
  type PermissionMode,
  type PermissionRuleSet,
  type Provider,
  type Settings,
  type SettingsStore,
} from '@cosmew/contracts';
import {
  AccountManager,
  ImageGenerationRouter,
  ProviderTransport,
  discoverImageCandidates,
  invokeImageWire,
  loadHostModelRouting,
  providerPresets,
  resolveImageCandidate,
  type ImageCatalogSnapshot,
} from '@cosmew/models';
import {APPROVAL_KIND_FOR_REASON, ConfiguredNetworkPolicy, SessionGrants} from '@cosmew/security';
import {
  DEFAULT_SANDBOX_CONFIG,
  ToolDispatcher,
  type ApprovalDecision,
  type ApprovalRequest,
  type ToolDispatcherOptions,
} from '@cosmew/tools';
import {WorkspaceRoot, WriteBoundaryError, writeBinaryFileSecure} from '@cosmew/workspace';
import {memoryVault} from '../fixtures';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

// Valid 1x1 transparent PNG (67 bytes, real PNG magic header + IHDR/IDAT/IEND chunks).
const VALID_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const VALID_PNG_B64 = Buffer.from(VALID_PNG_BYTES).toString('base64');

// Valid minimal RIFF/WEBP payload (>= 12 bytes with RIFF....WEBP magic bytes).
const VALID_WEBP_BYTES = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0x0d, 0x00, 0x00,
  0x00, 0x2f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
const VALID_WEBP_B64 = Buffer.from(VALID_WEBP_BYTES).toString('base64');

const FAKE_HTML_B64 = Buffer.from('<!doctype html><html><body>403 Forbidden</body></html>', 'utf8').toString('base64');
const FAKE_JSON_B64 = Buffer.from('{"error":"not an image"}', 'utf8').toString('base64');

const asFetch = (
  fn: (input: string | URL | Request, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch => fn as unknown as typeof fetch;

const NOW = '2026-12-16T00:00:00.000Z';

function preset(id: string): Provider {
  const found = providerPresets.find(item => item.id === id);
  if (!found) throw new Error(`Missing preset: ${id}`);
  return found;
}

function makeGatewayProvider(id: string, name: string, baseURL: string): Provider {
  return providerSchema.parse({
    id,
    name,
    protocol: 'chat',
    baseURL,
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
    timeoutMs: 30_000,
  });
}

function makeModel(id: string, name = id): ModelInfo {
  return modelSchema.parse({
    id,
    name,
    capabilities: {
      text: 'supported',
      tools: 'supported',
      streaming: 'supported',
      vision: 'supported',
      reasoning: 'unknown',
    },
    contextLimit: 128_000,
    outputLimit: 8_192,
    pricing: null,
    source: 'provider',
    fetchedAt: NOW,
    metadataSource: null,
    metadataFetchedAt: null,
  });
}

function makeAccount(providerId: string, alias: string, status: Account['status']): Account {
  return accountSchema.parse({
    id: crypto.randomUUID(),
    providerId,
    alias,
    credential: {kind: 'keyring', key: crypto.randomUUID()},
    status,
    validatedAt: status === 'valid' ? NOW : null,
    authGeneration: 1,
  });
}

function makeMemorySettingsStore(initial: Settings): SettingsStore {
  let state = settingsSchema.parse(structuredClone(initial));
  return {
    read: () => structuredClone(state),
    update(change) {
      const next = structuredClone(state);
      change(next);
      state = settingsSchema.parse(next);
    },
  };
}

function makeTempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function createMultiAccountFixture() {
  const geminiProvider = preset('gemini');
  const openaiProvider = preset('openai');
  const openrouterProvider = preset('openrouter');
  const xaiProvider = preset('xai');
  const anthropicProvider = preset('anthropic');
  const agyGateway = makeGatewayProvider('agy-ultra', 'AGY Ultra Gateway', 'https://agy.example.com/v1');

  const googleAcc = makeAccount('gemini', 'google-main', 'valid');
  const openaiAcc = makeAccount('openai', 'openai-main', 'valid');
  const openrouterAcc = makeAccount('openrouter', 'openrouter-main', 'valid');
  const agyAcc = makeAccount('agy-ultra', 'agy-ultra', 'unvalidated');
  const xaiAcc = makeAccount('xai', 'xai-main', 'valid');
  const anthropicAcc = makeAccount('anthropic', 'claude-main', 'valid');
  const loggedOutAcc = makeAccount('gemini', 'google-logged-out', 'logged-out');
  const invalidAcc = makeAccount('openai', 'openai-invalid', 'invalid');

  const providers: Provider[] = [
    geminiProvider,
    openaiProvider,
    openrouterProvider,
    agyGateway,
    xaiProvider,
    anthropicProvider,
  ];
  const accounts: Account[] = [
    googleAcc,
    openaiAcc,
    openrouterAcc,
    agyAcc,
    xaiAcc,
    anthropicAcc,
    loggedOutAcc,
    invalidAcc,
  ];
  const catalogs = [
    {
      accountId: googleAcc.id,
      providerFingerprint: JSON.stringify(geminiProvider),
      fetchedAt: NOW,
      models: [
        makeModel('gemini-2.5-flash-image', 'Gemini 2.5 Flash Image'),
        makeModel('imagen-3.0-generate-002', 'Imagen 3.0'),
      ],
    },
    {
      accountId: openaiAcc.id,
      providerFingerprint: JSON.stringify(openaiProvider),
      fetchedAt: NOW,
      models: [makeModel('gpt-image-1', 'GPT Image 1'), makeModel('dall-e-3', 'DALL-E 3')],
    },
    {
      accountId: openrouterAcc.id,
      providerFingerprint: JSON.stringify(openrouterProvider),
      fetchedAt: NOW,
      models: [makeModel('google/gemini-2.5-flash-image', 'Gemini 2.5 Flash Image (OpenRouter)')],
    },
    {
      accountId: agyAcc.id,
      providerFingerprint: JSON.stringify(agyGateway),
      fetchedAt: NOW,
      models: [makeModel('ag/gemini-3-pro-image', 'AG Gemini 3 Pro Image')],
    },
    {
      accountId: xaiAcc.id,
      providerFingerprint: JSON.stringify(xaiProvider),
      fetchedAt: NOW,
      models: [makeModel('grok-2-image', 'Grok 2 Image')],
    },
    {
      accountId: loggedOutAcc.id,
      providerFingerprint: JSON.stringify(geminiProvider),
      fetchedAt: NOW,
      models: [makeModel('gemini-3-pro-image-preview', 'Gemini 3 Pro Image')],
    },
    {
      accountId: invalidAcc.id,
      providerFingerprint: JSON.stringify(openaiProvider),
      fetchedAt: NOW,
      models: [makeModel('gpt-image-2', 'GPT Image 2')],
    },
  ];

  return {
    providers,
    accounts,
    catalogs,
    geminiProvider,
    openaiProvider,
    openrouterProvider,
    agyGateway,
    xaiProvider,
    anthropicProvider,
    googleAcc,
    openaiAcc,
    openrouterAcc,
    agyAcc,
    xaiAcc,
    anthropicAcc,
    loggedOutAcc,
    invalidAcc,
  };
}

// ---------------------------------------------------------------------------------------------
// Group 1 — 4-tier priority ranking, multi-account discovery & logout cleanup

describe('Group 1 — Multi-account 4-tier image ranking & logout invariants', () => {
  test('discoverImageCandidates ranks 4 tiers deterministically and excludes logged-out/invalid/unsupported accounts', () => {
    const f = createMultiAccountFixture();
    const snapshot: ImageCatalogSnapshot = {
      providers: f.providers,
      accounts: f.accounts,
      catalogs: f.catalogs,
      activeAccountId: null,
      pinned: null,
      configuredModel: null,
    };

    const candidates = discoverImageCandidates(snapshot);

    // Logged-out, invalid, and Anthropic accounts must be completely excluded.
    const accountIds = new Set(candidates.map(c => c.accountId));
    expect(accountIds.has(f.loggedOutAcc.id)).toBe(false);
    expect(accountIds.has(f.invalidAcc.id)).toBe(false);
    expect(accountIds.has(f.anthropicAcc.id)).toBe(false);

    // Every eligible image-capable account is discovered with expected tier & wire adapter.
    expect(
      candidates.map(c => ({
        alias: c.accountAlias,
        model: c.modelId,
        tier: c.tier,
        wire: c.wire,
      })),
    ).toEqual([
      {alias: 'google-main', model: 'gemini-2.5-flash-image', tier: 1, wire: 'gemini-native'},
      {alias: 'google-main', model: 'imagen-3.0-generate-002', tier: 1, wire: 'gemini-imagen'},
      {alias: 'openai-main', model: 'gpt-image-1', tier: 2, wire: 'openai-images'},
      {alias: 'openai-main', model: 'dall-e-3', tier: 2, wire: 'openai-images'},
      {alias: 'openrouter-main', model: 'google/gemini-2.5-flash-image', tier: 3, wire: 'chat-modalities'},
      {alias: 'agy-ultra', model: 'ag/gemini-3-pro-image', tier: 3, wire: 'openai-images'},
      {alias: 'xai-main', model: 'grok-2-image', tier: 4, wire: 'openai-images'},
    ]);

    // Verify strict tier monotonicity: Tier 1 > Tier 2 > Tier 3 > Tier 4.
    for (let i = 1; i < candidates.length; i++) {
      expect(candidates[i]!.tier).toBeGreaterThanOrEqual(candidates[i - 1]!.tier);
      expect(candidates[i]!.score).toBeLessThanOrEqual(candidates[i - 1]!.score);
    }
  });

  test('resolveImageCandidate honors all 5 precedence levels: explicit > pinned > config > active-account > priority-ranked', () => {
    const f = createMultiAccountFixture();
    const baseSnapshot: ImageCatalogSnapshot = {
      providers: f.providers,
      accounts: f.accounts,
      catalogs: f.catalogs,
      activeAccountId: f.xaiAcc.id,
      pinned: {accountId: f.openaiAcc.id, modelId: 'gpt-image-1'},
      configuredModel: 'openrouter-main:google/gemini-2.5-flash-image',
    };

    // 1a. Explicit via separate account + model overrides pinned, config, and active account.
    const explicitSplit = resolveImageCandidate(baseSnapshot, {
      account: 'agy-ultra',
      model: 'ag/gemini-3-pro-image',
    });
    expect(explicitSplit?.source).toBe('explicit');
    expect(explicitSplit?.candidate).toMatchObject({
      accountId: f.agyAcc.id,
      providerId: 'agy-ultra',
      modelId: 'ag/gemini-3-pro-image',
      wire: 'openai-images',
    });

    // 1b. Explicit via `alias:modelId` syntax.
    const explicitScoped = resolveImageCandidate(baseSnapshot, {
      model: 'xai-main:grok-2-image',
    });
    expect(explicitScoped?.source).toBe('explicit');
    expect(explicitScoped?.candidate).toMatchObject({
      accountId: f.xaiAcc.id,
      modelId: 'grok-2-image',
      wire: 'openai-images',
    });

    // 2. Pinned overrides config, active-account, and priority-ranked.
    const pinned = resolveImageCandidate(baseSnapshot);
    expect(pinned?.source).toBe('pinned');
    expect(pinned?.candidate).toMatchObject({
      accountId: f.openaiAcc.id,
      modelId: 'gpt-image-1',
      pinned: true,
    });

    // 3. Config ([model_routing].image_model) overrides active-account and priority-ranked.
    const fromConfig = resolveImageCandidate({...baseSnapshot, pinned: null});
    expect(fromConfig?.source).toBe('config');
    expect(fromConfig?.candidate).toMatchObject({
      accountId: f.openrouterAcc.id,
      modelId: 'google/gemini-2.5-flash-image',
      configuredDefault: true,
    });

    // 4. Active account overrides priority-ranked when active account is image-capable.
    const fromActive = resolveImageCandidate({...baseSnapshot, pinned: null, configuredModel: null});
    expect(fromActive?.source).toBe('active-account');
    expect(fromActive?.candidate).toMatchObject({
      accountId: f.xaiAcc.id,
      modelId: 'grok-2-image',
      activeAccount: true,
    });

    // 5. Priority-ranked chooses Tier 1 Google Gemini when active account is non-image (Anthropic) or null.
    const fromPriorityAnthropic = resolveImageCandidate({
      ...baseSnapshot,
      pinned: null,
      configuredModel: null,
      activeAccountId: f.anthropicAcc.id,
    });
    expect(fromPriorityAnthropic?.source).toBe('priority-ranked');
    expect(fromPriorityAnthropic?.candidate).toMatchObject({
      accountId: f.googleAcc.id,
      providerId: 'gemini',
      modelId: 'gemini-2.5-flash-image',
      tier: 1,
    });

    const fromPriorityNull = resolveImageCandidate({
      ...baseSnapshot,
      pinned: null,
      configuredModel: null,
      activeAccountId: null,
    });
    expect(fromPriorityNull?.source).toBe('priority-ranked');
    expect(fromPriorityNull?.candidate.accountId).toBe(f.googleAcc.id);
  });

  test('AccountManager.logout clears pinned settings.imageSelection and keeps settingsSchema valid', async () => {
    const vault = memoryVault();
    const initial = emptySettings();
    initial.providers = [preset('gemini'), preset('openai')];
    const store = makeMemorySettingsStore(initial);
    const accounts = new AccountManager(store, vault);

    const google = await accounts.add('gemini', 'google-main', {kind: 'keyring', key: crypto.randomUUID()}, 'sk-g-1');
    const openai = await accounts.add('openai', 'openai-main', {kind: 'keyring', key: crypto.randomUUID()}, 'sk-o-1');
    accounts.validation(google.id, true);
    accounts.validation(openai.id, true);

    store.update(s => {
      s.imageSelection = {accountId: google.id, modelId: 'gemini-2.5-flash-image'};
    });
    expect(store.read().imageSelection).toEqual({accountId: google.id, modelId: 'gemini-2.5-flash-image'});

    // Logging out the pinned account must clear imageSelection atomically and preserve settingsSchema invariants.
    await accounts.logout(google.id, false);
    const afterLogout = store.read();
    expect(afterLogout.imageSelection).toBeNull();
    expect(settingsSchema.safeParse(afterLogout).success).toBe(true);

    // Re-pointing imageSelection to a logged-out account must be rejected by settingsSchema.
    expect(
      settingsSchema.safeParse({
        ...afterLogout,
        imageSelection: {accountId: google.id, modelId: 'gemini-2.5-flash-image'},
      }).success,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Group 2 — All 4 Wire Adapters over ProviderTransport + SSRF & Magic-Bytes protection

describe('Group 2 — Wire adapters over ProviderTransport, SSRF guard & magic bytes', () => {
  async function createTransportWithMockFetch(
    provider: Provider,
    alias: string,
    secret: string,
    handler: (url: string, init: RequestInit) => Response | Promise<Response>,
  ) {
    const vault = memoryVault();
    const key = crypto.randomUUID();
    await vault.set(key, secret);
    const account = accountSchema.parse({
      id: crypto.randomUUID(),
      providerId: provider.id,
      alias,
      credential: {kind: 'keyring', key},
      status: 'valid',
      validatedAt: NOW,
      authGeneration: 1,
    });
    const calls: {url: string; method: string; headers: Headers; body: Record<string, unknown>}[] = [];
    const fetchImpl = asFetch(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {},
      });
      return await handler(url, init ?? {});
    });

    const transport = new ProviderTransport(provider, account, vault, new ConfiguredNetworkPolicy(), fetchImpl);
    return {transport, account, calls};
  }

  function candidateFor(
    provider: Provider,
    account: Account,
    modelId: string,
    wire: ImageModelCandidate['wire'],
    tier = 1,
  ): ImageModelCandidate {
    return {
      accountId: account.id,
      accountAlias: account.alias,
      accountStatus: account.status,
      providerId: provider.id,
      providerName: provider.name,
      modelId,
      modelName: modelId,
      wire,
      tier,
      score: 96,
      activeAccount: false,
      pinned: false,
      configuredDefault: false,
      catalogVerified: true,
    };
  }

  test('gemini-native wire calls :generateContent with responseModalities IMAGE+TEXT and returns PNG + revisedPrompt', async () => {
    const provider = preset('gemini');
    const {transport, account, calls} = await createTransportWithMockFetch(provider, 'google-main', 'sk-gemini', () =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                {text: 'Refined warm travertine still life'},
                {inlineData: {mimeType: 'image/png', data: VALID_PNG_B64}},
              ],
            },
          },
        ],
      }),
    );

    const out = await invokeImageWire({
      transport,
      candidate: candidateFor(provider, account, 'gemini-2.5-flash-image', 'gemini-native', 1),
      request: {prompt: 'Ceramic cup in morning sun', aspectRatio: '16:9'},
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${provider.baseURL}/models/gemini-2.5-flash-image:generateContent`);
    expect(calls[0]!.body).toEqual({
      contents: [{role: 'user', parts: [{text: 'Ceramic cup in morning sun'}]}],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: {aspectRatio: '16:9'},
      },
    });
    expect(out.mimeType).toBe('image/png');
    expect(out.bytes).toEqual(VALID_PNG_BYTES);
    expect(out.revisedPrompt).toBe('Refined warm travertine still life');
  });

  test('gemini-imagen wire calls :predict and decodes bytesBase64Encoded PNG', async () => {
    const provider = preset('gemini');
    const {transport, account, calls} = await createTransportWithMockFetch(provider, 'google-main', 'sk-gemini', () =>
      Response.json({
        predictions: [{bytesBase64Encoded: VALID_PNG_B64, prompt: 'Enhanced editorial studio shot'}],
      }),
    );

    const out = await invokeImageWire({
      transport,
      candidate: candidateFor(provider, account, 'imagen-3.0-generate-002', 'gemini-imagen', 1),
      request: {prompt: 'Brushed aluminum headphones', aspectRatio: '4:3'},
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${provider.baseURL}/models/imagen-3.0-generate-002:predict`);
    expect(calls[0]!.body).toEqual({
      instances: [{prompt: 'Brushed aluminum headphones'}],
      parameters: {sampleCount: 1, aspectRatio: '4:3'},
    });
    expect(out.mimeType).toBe('image/png');
    expect(out.bytes).toEqual(VALID_PNG_BYTES);
    expect(out.revisedPrompt).toBe('Enhanced editorial studio shot');
  });

  test('openai-images wire decodes b64_json PNG and rejects URL-only responses (SSRF invariant)', async () => {
    const provider = preset('openai');
    const okHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
      Response.json({
        data: [{b64_json: VALID_PNG_B64, revised_prompt: 'Studio-lit glass prism on slate'}],
      }),
    );

    const out = await invokeImageWire({
      transport: okHarness.transport,
      candidate: candidateFor(provider, okHarness.account, 'dall-e-3', 'openai-images', 2),
      request: {prompt: 'Glass prism', aspectRatio: '16:9', quality: 'high'},
    });

    expect(okHarness.calls).toHaveLength(1);
    expect(okHarness.calls[0]!.url).toBe(`${provider.baseURL}/images/generations`);
    expect(okHarness.calls[0]!.body).toEqual({
      model: 'dall-e-3',
      prompt: 'Glass prism',
      n: 1,
      size: '1792x1024',
      quality: 'high',
      response_format: 'b64_json',
    });
    expect(out.mimeType).toBe('image/png');
    expect(out.bytes).toEqual(VALID_PNG_BYTES);
    expect(out.revisedPrompt).toBe('Studio-lit glass prism on slate');

    // OpenAI-compatible gateways (e.g., 9Router `ag/gemini-3.1-flash-image`) use /images/generations with exact 16:9 size.
    const routerProvider = makeGatewayProvider('agy-ultra', 'AGY Ultra Gateway', 'http://localhost:20128/v1');
    const routerHarness = await createTransportWithMockFetch(routerProvider, 'agy-ultra', 'sk-9router', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}]}),
    );
    const routerOut = await invokeImageWire({
      transport: routerHarness.transport,
      candidate: candidateFor(routerProvider, routerHarness.account, 'ag/gemini-3.1-flash-image', 'openai-images', 3),
      request: {prompt: 'Editorial architectural render', aspectRatio: '16:9'},
    });
    expect(routerHarness.calls).toHaveLength(1);
    expect(routerHarness.calls[0]!.url).toBe('http://localhost:20128/v1/images/generations');
    expect(routerHarness.calls[0]!.body).toEqual({
      model: 'ag/gemini-3.1-flash-image',
      prompt: 'Editorial architectural render',
      n: 1,
      size: '1792x1024',
      response_format: 'b64_json',
    });
    expect(routerOut.mimeType).toBe('image/png');

    // URL-only response without b64_json MUST fail with PROTOCOL and perform zero follow-up fetches.
    const ssrfHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
      Response.json({
        data: [{url: 'https://169.254.169.254/latest/meta-data/iam/security-credentials/'}],
      }),
    );
    await expect(
      invokeImageWire({
        transport: ssrfHarness.transport,
        candidate: candidateFor(provider, ssrfHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Hero banner'},
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL'});
    expect(ssrfHarness.calls).toHaveLength(1);
  });

  test('chat-modalities wire decodes inline data:image/webp;base64 and rejects external https URLs (SSRF invariant)', async () => {
    const provider = makeGatewayProvider('agy-ultra', 'AGY Ultra Gateway', 'https://agy.example.com/v1');
    const okHarness = await createTransportWithMockFetch(provider, 'agy-ultra', 'sk-agy', () =>
      Response.json({
        choices: [
          {
            message: {
              content: 'Atmospheric dusk coastal lighthouse',
              images: [{image_url: {url: `data:image/webp;base64,${VALID_WEBP_B64}`}}],
            },
          },
        ],
      }),
    );

    const out = await invokeImageWire({
      transport: okHarness.transport,
      candidate: candidateFor(provider, okHarness.account, 'ag/gemini-3-pro-image', 'chat-modalities', 3),
      request: {prompt: 'Coastal lighthouse at dusk', aspectRatio: '3:2'},
    });

    expect(okHarness.calls).toHaveLength(1);
    expect(okHarness.calls[0]!.url).toBe('https://agy.example.com/v1/chat/completions');
    expect(okHarness.calls[0]!.body).toEqual({
      model: 'ag/gemini-3-pro-image',
      messages: [{role: 'user', content: 'Coastal lighthouse at dusk'}],
      modalities: ['image', 'text'],
      image_config: {aspect_ratio: '3:2'},
    });
    expect(out.mimeType).toBe('image/webp');
    expect(out.bytes).toEqual(VALID_WEBP_BYTES);
    expect(out.revisedPrompt).toBe('Atmospheric dusk coastal lighthouse');

    // External https URL in chat response MUST be rejected without fetching it.
    const ssrfHarness = await createTransportWithMockFetch(provider, 'agy-ultra', 'sk-agy', () =>
      Response.json({
        choices: [
          {
            message: {
              content: 'External image link',
              images: [{image_url: {url: 'https://attacker.example.com/redirect-to-internal.png'}}],
            },
          },
        ],
      }),
    );
    await expect(
      invokeImageWire({
        transport: ssrfHarness.transport,
        candidate: candidateFor(provider, ssrfHarness.account, 'ag/gemini-3-pro-image', 'chat-modalities', 3),
        request: {prompt: 'Hero banner'},
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL'});
    expect(ssrfHarness.calls).toHaveLength(1);
  });

  test('forged base64 payloads (HTML or JSON) fail with PROTOCOL and never write to disk', async () => {
    const provider = preset('openai');
    const htmlHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: FAKE_HTML_B64}]}),
    );
    await expect(
      invokeImageWire({
        transport: htmlHarness.transport,
        candidate: candidateFor(provider, htmlHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Product hero'},
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL'});

    // End-to-end through ImageGenerationRouter + ToolDispatcher: forged JSON base64 writes 0 bytes on disk.
    const root = makeTempDir('cosmew-img-forged-');
    const jsonHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: FAKE_JSON_B64}]}),
    );
    const settings = emptySettings();
    settings.providers = [provider];
    settings.accounts = [jsonHarness.account];
    settings.activeAccountId = jsonHarness.account.id;
    const router = new ImageGenerationRouter({
      store: makeMemorySettingsStore(settings),
      transport: () => jsonHarness.transport,
    });

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: 'default'}),
      web: {imageGeneration: router},
      approve: async () => 'once',
      redact: s => s,
    });

    const result = await dispatcher.invoke({
      id: 'forged-json-img',
      name: 'generate_image',
      input: {prompt: 'Editorial poster', path: 'assets/poster.png'},
    });
    expect(result.status).toBe('error');
    expect(result.code).toBe('PROTOCOL');
    expect(existsSync(join(root, 'assets/poster.png'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Group 3 — Fail-explicit default vs. opt-in fallback

describe('Group 3 — Fail-explicit default and opt-in image_fallback', () => {
  async function createTwoAccountRouter(options: {fallbackEnabled: boolean; acc1Status: number}) {
    const gemini = preset('gemini');
    const openai = preset('openai');
    const vault = memoryVault();
    const gKey = crypto.randomUUID();
    const oKey = crypto.randomUUID();
    await vault.set(gKey, 'sk-gemini-secret');
    await vault.set(oKey, 'sk-openai-secret');

    const googleAcc = accountSchema.parse({
      id: crypto.randomUUID(),
      providerId: 'gemini',
      alias: 'google-main',
      credential: {kind: 'keyring', key: gKey},
      status: 'valid',
      validatedAt: NOW,
      authGeneration: 1,
    });
    const openaiAcc = accountSchema.parse({
      id: crypto.randomUUID(),
      providerId: 'openai',
      alias: 'openai-main',
      credential: {kind: 'keyring', key: oKey},
      status: 'valid',
      validatedAt: NOW,
      authGeneration: 1,
    });

    const settings = emptySettings();
    settings.providers = [gemini, openai];
    settings.accounts = [googleAcc, openaiAcc];
    settings.catalogs = [
      {
        accountId: googleAcc.id,
        providerFingerprint: JSON.stringify(gemini),
        fetchedAt: NOW,
        models: [makeModel('gemini-2.5-flash-image', 'Gemini 2.5 Flash Image')],
      },
      {
        accountId: openaiAcc.id,
        providerFingerprint: JSON.stringify(openai),
        fetchedAt: NOW,
        models: [makeModel('gpt-image-1', 'GPT Image 1')],
      },
    ];

    let acc1Calls = 0;
    let acc2Calls = 0;
    const policy = new ConfiguredNetworkPolicy();
    const transport1 = new ProviderTransport(
      gemini,
      googleAcc,
      vault,
      policy,
      asFetch(async () => {
        acc1Calls++;
        return new Response(JSON.stringify({error: {message: 'rate limit exceeded'}}), {
          status: options.acc1Status,
          headers: {'content-type': 'application/json'},
        });
      }),
    );
    const transport2 = new ProviderTransport(
      openai,
      openaiAcc,
      vault,
      policy,
      asFetch(async () => {
        acc2Calls++;
        return Response.json({data: [{b64_json: VALID_PNG_B64, revised_prompt: 'Fallback OpenAI render'}]});
      }),
    );

    const router = new ImageGenerationRouter({
      store: makeMemorySettingsStore(settings),
      transport: account => (account.id === googleAcc.id ? transport1 : transport2),
      fallbackEnabled: options.fallbackEnabled,
    });

    return {router, googleAcc, openaiAcc, getCalls: () => ({acc1Calls, acc2Calls})};
  }

  test('default fallbackEnabled=false fails explicitly on HTTP 429 without calling account #2 and suggests /image-model', async () => {
    const {router, getCalls} = await createTwoAccountRouter({fallbackEnabled: false, acc1Status: 429});

    let caught: unknown;
    try {
      await router.generate({prompt: 'Minimalist book cover'});
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(FutrynError);
    const err = caught as FutrynError;
    expect(err.message).toContain('google-main (gemini/gemini-2.5-flash-image)');
    expect(err.message).toContain('openai-main (openai/gpt-image-1)');
    expect(err.message).toContain('/image-model');
    expect(getCalls()).toEqual({acc1Calls: 1, acc2Calls: 0});
  });

  test('fallbackEnabled=true falls through from HTTP 429 on account #1 to account #2, while explicit override stays fail-explicit', async () => {
    const {router, openaiAcc, getCalls} = await createTwoAccountRouter({fallbackEnabled: true, acc1Status: 429});

    const result = await router.generate({prompt: 'Minimalist book cover'});
    expect(getCalls()).toEqual({acc1Calls: 1, acc2Calls: 1});
    expect(result.candidate.accountId).toBe(openaiAcc.id);
    expect(result.candidate.modelId).toBe('gpt-image-1');
    expect(result.bytes).toEqual(VALID_PNG_BYTES);
    expect(result.mimeType).toBe('image/png');
    expect(result.source).toBe('priority-ranked');

    // Explicit account/model override must NEVER silently fall back to another account even when fallbackEnabled=true.
    const explicitHarness = await createTwoAccountRouter({fallbackEnabled: true, acc1Status: 429});
    await expect(
      explicitHarness.router.generate({
        prompt: 'Strict Google request',
        account: 'google-main',
        model: 'gemini-2.5-flash-image',
      }),
    ).rejects.toThrow(/google-main \(gemini\/gemini-2\.5-flash-image\)/);
    expect(explicitHarness.getCalls()).toEqual({acc1Calls: 1, acc2Calls: 0});
  });
});

// ---------------------------------------------------------------------------------------------
// Group 4 — ToolDispatcher & writeBinaryFileSecure security invariants

describe('Group 4 — ToolDispatcher & writeBinaryFileSecure security invariants', () => {
  const SAMPLE_CANDIDATE: ImageModelCandidate = {
    accountId: '11111111-1111-4111-8111-111111111111',
    accountAlias: 'google-main',
    accountStatus: 'valid',
    providerId: 'gemini',
    providerName: 'Google Gemini',
    modelId: 'gemini-2.5-flash-image',
    modelName: 'Gemini 2.5 Flash Image',
    wire: 'gemini-native',
    tier: 1,
    score: 96,
    activeAccount: false,
    pinned: false,
    configuredDefault: false,
    catalogVerified: true,
  };

  function createStubImagePort(bytes: Uint8Array = VALID_PNG_BYTES) {
    const calls: ImageGenerationRequest[] = [];
    const port: ImageGenerationPort = {
      preview: () => ({candidate: SAMPLE_CANDIDATE, source: 'priority-ranked'}),
      listCandidates: () => [SAMPLE_CANDIDATE],
      async generate(request): Promise<ImageGenerationResult> {
        calls.push(request);
        return {
          bytes,
          mimeType: 'image/png',
          candidate: SAMPLE_CANDIDATE,
          source: 'priority-ranked',
          revisedPrompt: 'Warm sunlit composition',
        };
      },
    };
    return {port, calls};
  }

  /**
   * Simulates the real CLI/SDK permission mode gate (`permissionModeDecision` + `buildWritePermissionInput`):
   * in `acceptEdits`, ordinary workspace writes (`workspace-patch`) auto-approve without prompting the user,
   * while `secret-file-write`, `outside-writable-roots`, and `project-write-rule` ALWAYS prompt the user.
   */
  function createModeAwareDispatcher(config: {
    workspaceRoot: string;
    mode: PermissionMode;
    port: ImageGenerationPort;
    rules?: PermissionRuleSet;
    analysisOnly?: boolean;
    onPrompt?: (request: ApprovalRequest) => ApprovalDecision;
  }) {
    const allApprovals: ApprovalRequest[] = [];
    const userPrompts: ApprovalRequest[] = [];
    const rules = config.rules;
    const options: ToolDispatcherOptions = {
      workspace: new WorkspaceRoot(config.workspaceRoot),
      grants: new SessionGrants(),
      analysisOnly: () => Boolean(config.analysisOnly),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: config.mode}),
      permissionRules: () => rules,
      toolPolicy: tool => permissionRuleDecision(rules, {tool: 'Tool', target: tool}),
      writePolicy: relative => permissionRuleDecision(rules, {tool: 'Edit', target: relative}),
      web: {imageGeneration: config.port},
      redact: s => s,
      approve: async request => {
        allApprovals.push(request);
        const forcedAsk =
          request.reason === 'secret-file-write' ||
          request.reason === 'outside-writable-roots' ||
          request.reason === 'project-write-rule';
        const kind = APPROVAL_KIND_FOR_REASON[request.reason] ?? 'edit';
        if (!forcedAsk && permissionModeDecision(config.mode, kind) === 'allow') {
          return 'once';
        }
        userPrompts.push(request);
        return config.onPrompt ? config.onPrompt(request) : 'deny';
      },
    };
    const dispatcher = new ToolDispatcher(options);
    return {dispatcher, allApprovals, userPrompts};
  }

  test('plan mode and analysisOnly refuse with MODE_RESTRICTED before calling port.generate() or writing disk', async () => {
    const root = makeTempDir('cosmew-img-plan-');
    const stub = createStubImagePort();

    const planEnv = createModeAwareDispatcher({workspaceRoot: root, mode: 'plan', port: stub.port});
    const planRes = await planEnv.dispatcher.invoke({
      id: 'plan-call',
      name: 'generate_image',
      input: {prompt: 'Architecture diagram', path: 'assets/arch.png'},
    });
    expect(planRes).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
    expect(stub.calls).toHaveLength(0);
    expect(planEnv.allApprovals).toHaveLength(0);
    expect(existsSync(join(root, 'assets/arch.png'))).toBe(false);

    // analysisOnly also refuses even if permissionMode is acceptEdits.
    const analysisEnv = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      analysisOnly: true,
      port: stub.port,
    });
    const analysisRes = await analysisEnv.dispatcher.invoke({
      id: 'analysis-call',
      name: 'generate_image',
      input: {prompt: 'Architecture diagram', path: 'assets/arch2.png'},
    });
    expect(analysisRes).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
    expect(stub.calls).toHaveLength(0);
    expect(existsSync(join(root, 'assets/arch2.png'))).toBe(false);
  });

  test('default mode prompts with fs.write diffPreview, respects deny (0 API calls), and writes exact PNG bytes on once', async () => {
    const root = makeTempDir('cosmew-img-default-');
    const stub = createStubImagePort();
    let nextAnswer: ApprovalDecision = 'deny';

    const env = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'default',
      port: stub.port,
      onPrompt: () => nextAnswer,
    });

    // User denies: 0 provider calls, 0 disk writes, rich diffPreview inspected.
    const denied = await env.dispatcher.invoke({
      id: 'default-deny',
      name: 'generate_image',
      input: {prompt: 'Minimal ceramic vase on warm travertine', path: 'assets/hero.png'},
    });
    expect(denied).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(stub.calls).toHaveLength(0);
    expect(existsSync(join(root, 'assets/hero.png'))).toBe(false);
    expect(env.userPrompts).toHaveLength(1);
    const req = env.userPrompts[0]!;
    expect(req.capability).toBe('fs.write');
    expect(req.tool).toBe('generate_image');
    expect(req.target).toBe('assets/hero.png');
    expect(req.diffPreview).toContain('assets/hero.png');
    expect(req.diffPreview).toContain('google-main · gemini/gemini-2.5-flash-image [priority-ranked]');

    // User approves once: calls API once and writes exact PNG bytes to disk.
    nextAnswer = 'once';
    const approved = await env.dispatcher.invoke({
      id: 'default-allow',
      name: 'generate_image',
      input: {prompt: 'Minimal ceramic vase on warm travertine', path: 'assets/hero.png'},
    });
    expect(approved.status).toBe('ok');
    expect(stub.calls).toHaveLength(1);
    expect(new Uint8Array(readFileSync(join(root, 'assets/hero.png')))).toEqual(VALID_PNG_BYTES);
  });

  test('acceptEdits auto-writes workspace files, blocks .git/.cosmew, prompts on secret files even with allow rules, and marks outside workspace', async () => {
    const root = makeTempDir('cosmew-img-accept-');
    const outside = makeTempDir('cosmew-img-outside-');
    mkdirSync(join(root, '.git'), {recursive: true});
    mkdirSync(join(root, '.cosmew'), {recursive: true});
    const stub = createStubImagePort();

    const env = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      port: stub.port,
      onPrompt: () => 'deny',
    });

    // Normal workspace write auto-approves in acceptEdits with zero user prompts.
    const ok = await env.dispatcher.invoke({
      id: 'accept-ok',
      name: 'generate_image',
      input: {prompt: 'Editorial cover art', path: 'public/cover.png'},
    });
    expect(ok.status).toBe('ok');
    expect(env.userPrompts).toHaveLength(0);
    expect(stub.calls).toHaveLength(1);
    expect(new Uint8Array(readFileSync(join(root, 'public/cover.png')))).toEqual(VALID_PNG_BYTES);

    // .git and .cosmew are hard-denied before prompt or API call.
    const gitRes = await env.dispatcher.invoke({
      id: 'accept-git',
      name: 'generate_image',
      input: {prompt: 'Evil', path: '.git/evil.png'},
    });
    expect(gitRes).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(existsSync(join(root, '.git/evil.png'))).toBe(false);

    const cosmewRes = await env.dispatcher.invoke({
      id: 'accept-cosmew',
      name: 'generate_image',
      input: {prompt: 'Evil', path: '.cosmew/evil.png'},
    });
    expect(cosmewRes).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(existsSync(join(root, '.cosmew/evil.png'))).toBe(false);
    expect(stub.calls).toHaveLength(1);

    // Secret files (.env, secret.key) MUST still prompt with secret-file-write even in acceptEdits + blanket allow rules!
    const allowAllRules: PermissionRuleSet = {allow: ['Edit(**)', 'Tool(generate_image)'], ask: [], deny: []};
    const secretEnv = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      rules: allowAllRules,
      port: stub.port,
      onPrompt: () => 'deny',
    });
    const envFileRes = await secretEnv.dispatcher.invoke({
      id: 'secret-env',
      name: 'generate_image',
      input: {prompt: 'Overwrite env', path: '.env'},
    });
    expect(envFileRes).toMatchObject({status: 'denied', code: 'DENIED'});
    const keyFileRes = await secretEnv.dispatcher.invoke({
      id: 'secret-key',
      name: 'generate_image',
      input: {prompt: 'Overwrite key', path: 'secret.key'},
    });
    expect(keyFileRes).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(secretEnv.userPrompts.map(r => r.reason)).toEqual(['secret-file-write', 'secret-file-write']);
    expect(existsSync(join(root, '.env'))).toBe(false);
    expect(existsSync(join(root, 'secret.key'))).toBe(false);
    expect(stub.calls).toHaveLength(1);

    // Path outside workspace MUST prompt with review.outsideWorkspace = true.
    const outsideTarget = join(outside, 'escaped.png');
    const outsideRes = await env.dispatcher.invoke({
      id: 'outside-ws',
      name: 'generate_image',
      input: {prompt: 'Outside image', path: outsideTarget},
    });
    expect(outsideRes).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(env.userPrompts).toHaveLength(1);
    expect(env.userPrompts[0]!.reason).toBe('outside-writable-roots');
    expect(env.userPrompts[0]!.review).toEqual({outsideWorkspace: true});
    expect(existsSync(outsideTarget)).toBe(false);
    expect(stub.calls).toHaveLength(1);
  });

  test('Tool(generate_image) deny hides descriptor & blocks calls; Tool(generate_image) ask forces prompt in acceptEdits', async () => {
    const root = makeTempDir('cosmew-img-rules-');
    const stub = createStubImagePort();

    const denyRules: PermissionRuleSet = {allow: [], ask: [], deny: ['Tool(generate_image)']};
    expect(isToolUnconditionallyDenied(denyRules, 'generate_image')).toBe(true);

    const denyEnv = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      rules: denyRules,
      port: stub.port,
    });
    expect(denyEnv.dispatcher.descriptors().some(d => d.name === 'generate_image')).toBe(false);
    const denied = await denyEnv.dispatcher.invoke({
      id: 'rule-deny',
      name: 'generate_image',
      input: {prompt: 'Poster', path: 'assets/denied.png'},
    });
    expect(denied).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(stub.calls).toHaveLength(0);
    expect(denyEnv.allApprovals).toHaveLength(0);

    const askRules: PermissionRuleSet = {allow: [], ask: ['Tool(generate_image)'], deny: []};
    const askEnv = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      rules: askRules,
      port: stub.port,
      onPrompt: () => 'deny',
    });
    const asked = await askEnv.dispatcher.invoke({
      id: 'rule-ask',
      name: 'generate_image',
      input: {prompt: 'Poster', path: 'assets/asked.png'},
    });
    expect(asked).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(askEnv.userPrompts).toHaveLength(1);
    expect(askEnv.userPrompts[0]!.reason).toBe('project-write-rule');
    expect(stub.calls).toHaveLength(0);
    expect(existsSync(join(root, 'assets/asked.png'))).toBe(false);
  });

  test('symlink escape via ancestor directory or destination file is hard-refused and never writes outside workspace', async () => {
    const root = makeTempDir('cosmew-img-sym-root-');
    const outside = makeTempDir('cosmew-img-sym-out-');
    const stub = createStubImagePort();

    // 1. Symlinked parent directory pointing outside workspace.
    const linkedDir = join(root, 'linked-dir');
    symlinkSync(outside, linkedDir);

    const env = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      port: stub.port,
      onPrompt: () => 'deny',
    });
    const parentEscape = await env.dispatcher.invoke({
      id: 'sym-parent',
      name: 'generate_image',
      input: {prompt: 'Escape', path: 'linked-dir/escape.png'},
    });
    expect(parentEscape.status).toBe('denied');
    expect(existsSync(join(outside, 'escape.png'))).toBe(false);

    // Direct writeBinaryFileSecure guard on symlink ancestor must also throw UNSAFE_PATH.
    expect(() =>
      writeBinaryFileSecure({
        baseRoot: root,
        targetPath: join(linkedDir, 'direct.png'),
        bytes: VALID_PNG_BYTES,
      }),
    ).toThrow(WriteBoundaryError);
    expect(existsSync(join(outside, 'direct.png'))).toBe(false);

    // 2. Symlink at destination file pointing outside workspace.
    mkdirSync(join(root, 'assets'), {recursive: true});
    const destLink = join(root, 'assets/link.png');
    const outsideTarget = join(outside, 'target.png');
    symlinkSync(outsideTarget, destLink);

    const callsBefore = stub.calls.length;
    const destEscape = await env.dispatcher.invoke({
      id: 'sym-dest',
      name: 'generate_image',
      input: {prompt: 'Escape dest', path: 'assets/link.png'},
    });
    expect(destEscape.status).toBe('denied');
    // Fail-fast before spending provider quota when destination is a symlink.
    expect(stub.calls.length).toBe(callsBefore);
    expect(existsSync(outsideTarget)).toBe(false);

    expect(() =>
      writeBinaryFileSecure({
        baseRoot: root,
        targetPath: destLink,
        bytes: VALID_PNG_BYTES,
      }),
    ).toThrow(WriteBoundaryError);
    expect(existsSync(outsideTarget)).toBe(false);
  });

  test('overwrite=false protects existing image files with STALE_CONTENT and avoids spending provider quota', async () => {
    const root = makeTempDir('cosmew-img-overwrite-');
    mkdirSync(join(root, 'assets'), {recursive: true});
    const existingPath = join(root, 'assets/existing.png');
    const originalBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04]);
    writeFileSync(existingPath, originalBytes);

    const stub = createStubImagePort();
    const env = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      port: stub.port,
    });

    const result = await env.dispatcher.invoke({
      id: 'no-overwrite',
      name: 'generate_image',
      input: {prompt: 'New image', path: 'assets/existing.png', overwrite: false},
    });
    expect(result).toMatchObject({status: 'error', code: 'STALE_CONTENT'});
    expect(stub.calls).toHaveLength(0);
    expect(new Uint8Array(readFileSync(existingPath))).toEqual(originalBytes);
  });
});

// ---------------------------------------------------------------------------------------------
// Group 5 — config.toml [model_routing] parser for image_model & image_fallback

describe('Group 5 — config.toml [model_routing] image_model & image_fallback parser', () => {
  test('parses valid image_model and boolean image_fallback, and reports diagnostic for non-boolean image_fallback', () => {
    const valid = loadHostModelRouting(
      Bun.TOML.parse(`
        [model_routing]
        image_model = "gemini:gemini-2.5-flash-image"
        image_fallback = true
      `),
    );
    expect(valid).toEqual({
      imageModel: 'gemini:gemini-2.5-flash-image',
      imageFallback: true,
      diagnostics: [],
    });

    const invalidFallback = loadHostModelRouting(
      Bun.TOML.parse(`
        [model_routing]
        image_model = "gemini:gemini-2.5-flash-image"
        image_fallback = "yes"
      `),
    );
    expect(invalidFallback.imageModel).toBe('gemini:gemini-2.5-flash-image');
    expect(invalidFallback.imageFallback).toBeUndefined();
    expect(invalidFallback.diagnostics.map(d => d.message)).toContain(
      'model_routing.image_fallback must be true or false; using false.',
    );
  });
});
