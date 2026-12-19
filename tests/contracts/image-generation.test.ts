import {afterEach, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BUILTIN_AGENT_PROFILES, filterSubagentTools, profileFromDefinition} from '@cosmew/agents';
import {
  CosmewError,
  FutrynError,
  ProviderBillingError,
  accountSchema,
  emptySettings,
  isToolUnconditionallyDenied,
  modelSchema,
  permissionModeDecision,
  permissionRuleDecision,
  providerSchema,
  settingsSchema,
  type Account,
  type CustomAgentDefinition,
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
  type ToolDescriptor,
} from '@cosmew/contracts';
import {
  AccountManager,
  ImageGenerationRouter,
  ProviderTransport,
  discoverImageCandidates,
  inferImageWire,
  invokeImageWire,
  loadHostModelRouting,
  mapAspectRatioToOpenAISize,
  mapOpenAIImageQuality,
  providerPresets,
  resolveImageCandidate,
  sniffImageBytes,
  type ImageCatalogSnapshot,
  type TokenSource,
} from '@cosmew/models';
import {
  APPROVAL_KIND_FOR_REASON,
  ConfiguredNetworkPolicy,
  Redactor,
  SessionGrants,
  evaluateWrite,
} from '@cosmew/security';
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

// Valid minimal JPEG (FF D8 FF header) and GIF87a/GIF89a payloads.
const VALID_JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff, 0xd9,
]);
const VALID_JPEG_B64 = Buffer.from(VALID_JPEG_BYTES).toString('base64');
const VALID_GIF87A_BYTES = Uint8Array.from([
  0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b,
]);
const VALID_GIF87A_B64 = Buffer.from(VALID_GIF87A_BYTES).toString('base64');
const VALID_GIF89A_BYTES = Uint8Array.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b,
]);
const VALID_GIF89A_B64 = Buffer.from(VALID_GIF89A_BYTES).toString('base64');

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
      quality: 'hd',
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

  test('mapOpenAIImageQuality and mapAspectRatioToOpenAISize map gpt-image-1, dall-e-3, dall-e-2, grok-2-image, and gateway models accurately', async () => {
    const openai = preset('openai');
    const xai = preset('xai');
    const routerProvider = makeGatewayProvider('agy-ultra', 'AGY Ultra Gateway', 'http://localhost:20128/v1');

    // Direct codec mapping assertions.
    expect(mapOpenAIImageQuality('standard', openai, 'gpt-image-1')).toBe('medium');
    expect(mapOpenAIImageQuality('high', openai, 'gpt-image-1')).toBe('high');
    expect(mapOpenAIImageQuality(undefined, openai, 'gpt-image-1')).toBeUndefined();
    expect(mapAspectRatioToOpenAISize('16:9', 'gpt-image-1')).toBe('1536x1024');
    expect(mapAspectRatioToOpenAISize('9:16', 'gpt-image-1')).toBe('1024x1536');

    expect(mapOpenAIImageQuality('standard', openai, 'dall-e-3')).toBe('standard');
    expect(mapOpenAIImageQuality('high', openai, 'dall-e-3')).toBe('hd');

    expect(mapOpenAIImageQuality('high', openai, 'dall-e-2')).toBeUndefined();
    expect(mapAspectRatioToOpenAISize('16:9', 'dall-e-2')).toBe('1024x1024');
    expect(mapAspectRatioToOpenAISize('9:16', 'dall-e-2')).toBe('1024x1024');

    for (const [prov, modelId] of [
      [xai, 'grok-2-image'],
      [routerProvider, 'ag/gemini-3.1-flash-image'],
    ] as const) {
      expect(mapOpenAIImageQuality('standard', prov, modelId)).toBeUndefined();
      expect(mapOpenAIImageQuality('high', prov, modelId)).toBeUndefined();
      expect(mapAspectRatioToOpenAISize('9:16', modelId)).toBe('1024x1792');
      expect(mapAspectRatioToOpenAISize('3:2', modelId)).toBe('1536x1024');
      expect(mapAspectRatioToOpenAISize('2:3', modelId)).toBe('1024x1536');
    }

    // Wire-level body assertions for gpt-image-1 (never sends response_format).
    const gptHarness = await createTransportWithMockFetch(openai, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}]}),
    );
    await invokeImageWire({
      transport: gptHarness.transport,
      candidate: candidateFor(openai, gptHarness.account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Architectural atrium', aspectRatio: '16:9', quality: 'standard'},
    });
    await invokeImageWire({
      transport: gptHarness.transport,
      candidate: candidateFor(openai, gptHarness.account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Vertical poster', aspectRatio: '9:16', quality: 'high'},
    });
    expect(gptHarness.calls[0]!.body).toEqual({
      model: 'gpt-image-1',
      prompt: 'Architectural atrium',
      n: 1,
      size: '1536x1024',
      quality: 'medium',
    });
    expect('response_format' in gptHarness.calls[0]!.body).toBe(false);
    expect(gptHarness.calls[1]!.body).toEqual({
      model: 'gpt-image-1',
      prompt: 'Vertical poster',
      n: 1,
      size: '1024x1536',
      quality: 'high',
    });
    expect('response_format' in gptHarness.calls[1]!.body).toBe(false);

    // Wire-level body assertions for dall-e-3 standard and dall-e-2 (no quality, fixed 1024x1024).
    await invokeImageWire({
      transport: gptHarness.transport,
      candidate: candidateFor(openai, gptHarness.account, 'dall-e-3', 'openai-images', 2),
      request: {prompt: 'Ceramic cup', aspectRatio: '1:1', quality: 'standard'},
    });
    expect(gptHarness.calls[2]!.body).toEqual({
      model: 'dall-e-3',
      prompt: 'Ceramic cup',
      n: 1,
      size: '1024x1024',
      quality: 'standard',
      response_format: 'b64_json',
    });

    await invokeImageWire({
      transport: gptHarness.transport,
      candidate: candidateFor(openai, gptHarness.account, 'dall-e-2', 'openai-images', 2),
      request: {prompt: 'Retro tile', aspectRatio: '16:9', quality: 'high'},
    });
    expect(gptHarness.calls[3]!.body).toEqual({
      model: 'dall-e-2',
      prompt: 'Retro tile',
      n: 1,
      size: '1024x1024',
      response_format: 'b64_json',
    });
    expect('quality' in gptHarness.calls[3]!.body).toBe(false);

    // Wire-level body assertions for grok-2-image and 9Router ag/gemini-3.1-flash-image (no quality).
    const xaiHarness = await createTransportWithMockFetch(xai, 'xai-main', 'sk-xai', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}]}),
    );
    await invokeImageWire({
      transport: xaiHarness.transport,
      candidate: candidateFor(xai, xaiHarness.account, 'grok-2-image', 'openai-images', 4),
      request: {prompt: 'Portrait tower', aspectRatio: '9:16', quality: 'high'},
    });
    expect(xaiHarness.calls[0]!.body).toEqual({
      model: 'grok-2-image',
      prompt: 'Portrait tower',
      n: 1,
      size: '1024x1792',
      response_format: 'b64_json',
    });
    expect('quality' in xaiHarness.calls[0]!.body).toBe(false);

    const gwHarness = await createTransportWithMockFetch(routerProvider, 'agy-ultra', 'sk-9router', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}]}),
    );
    await invokeImageWire({
      transport: gwHarness.transport,
      candidate: candidateFor(routerProvider, gwHarness.account, 'ag/gemini-3.1-flash-image', 'openai-images', 3),
      request: {prompt: 'Wide still life', aspectRatio: '3:2', quality: 'high'},
    });
    await invokeImageWire({
      transport: gwHarness.transport,
      candidate: candidateFor(routerProvider, gwHarness.account, 'ag/gemini-3.1-flash-image', 'openai-images', 3),
      request: {prompt: 'Tall still life', aspectRatio: '2:3', quality: 'high'},
    });
    expect(gwHarness.calls[0]!.body).toEqual({
      model: 'ag/gemini-3.1-flash-image',
      prompt: 'Wide still life',
      n: 1,
      size: '1536x1024',
      response_format: 'b64_json',
    });
    expect(gwHarness.calls[1]!.body).toEqual({
      model: 'ag/gemini-3.1-flash-image',
      prompt: 'Tall still life',
      n: 1,
      size: '1024x1536',
      response_format: 'b64_json',
    });
    expect('quality' in gwHarness.calls[0]!.body).toBe(false);
    expect('quality' in gwHarness.calls[1]!.body).toBe(false);
  });

  test('Azure useDeploymentBasedUrls targets /deployments/<model>/images/generations and rejects traversal modelIds', async () => {
    const azureOpenAiBase = providerSchema.parse({
      id: 'azure-openai',
      name: 'Azure OpenAI',
      protocol: 'azure',
      baseURL: 'https://contoso.openai.azure.com/openai',
      auth: 'api-key',
      catalog: 'openai',
      metadataVersion: 1,
      timeoutMs: 30_000,
      azure: {useDeploymentBasedUrls: true},
    });
    const azureHarness = await createTransportWithMockFetch(azureOpenAiBase, 'azure-main', 'sk-azure', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}]}),
    );
    const out = await invokeImageWire({
      transport: azureHarness.transport,
      candidate: candidateFor(azureOpenAiBase, azureHarness.account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Azure deployment render'},
    });
    expect(azureHarness.calls).toHaveLength(1);
    expect(azureHarness.calls[0]!.url).toBe(
      'https://contoso.openai.azure.com/openai/deployments/gpt-image-1/images/generations',
    );
    expect(azureHarness.calls[0]!.headers.get('api-key')).toBe('sk-azure');
    expect(out.bytes).toEqual(VALID_PNG_BYTES);

    // Azure host root without /openai suffix automatically prepends /openai/deployments/<model>/images/generations.
    const azureRootBase = providerSchema.parse({
      id: 'azure-root',
      name: 'Azure Root',
      protocol: 'azure',
      baseURL: 'https://contoso.openai.azure.com',
      auth: 'api-key',
      catalog: 'openai',
      metadataVersion: 1,
      timeoutMs: 30_000,
      azure: {useDeploymentBasedUrls: true, apiVersion: '2024-06-01'},
    });
    const azureRootHarness = await createTransportWithMockFetch(azureRootBase, 'azure-root', 'sk-azure', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}]}),
    );
    await invokeImageWire({
      transport: azureRootHarness.transport,
      candidate: candidateFor(azureRootBase, azureRootHarness.account, 'dall-e-3', 'openai-images', 2),
      request: {prompt: 'Azure root render'},
    });
    expect(azureRootHarness.calls[0]!.url).toBe(
      'https://contoso.openai.azure.com/openai/deployments/dall-e-3/images/generations?api-version=2024-06-01',
    );

    // Path traversal segments in modelId must be rejected before issuing any HTTP request.
    const callsBefore = azureHarness.calls.length;
    for (const unsafeModel of ['..', '.', 'a/../b']) {
      let caught: unknown;
      try {
        await invokeImageWire({
          transport: azureHarness.transport,
          candidate: candidateFor(azureOpenAiBase, azureHarness.account, unsafeModel, 'openai-images', 2),
          request: {prompt: 'Traversal attempt'},
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(CosmewError);
      expect((caught as CosmewError).code).toBe('INVALID_INPUT');
    }
    expect(azureHarness.calls).toHaveLength(callsBefore);
  });

  test('maxWireBytes allows 4/3 base64 + 256 KiB JSON overhead while enforcing decoded maxBytes', async () => {
    const provider = preset('openai');
    // VALID_PNG_BYTES is 67B; base64 is 92B (> 90B), plus ~4 KiB JSON metadata envelope.
    // A naive HTTP cap of maxBytes=90 would reject this, whereas maxWireBytes = ceil(90*4/3) + 256 KiB allows it.
    const envelopePadding = 'x'.repeat(4096);
    const okHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}], meta: envelopePadding}),
    );
    const okOut = await invokeImageWire({
      transport: okHarness.transport,
      candidate: candidateFor(provider, okHarness.account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Tiny PNG'},
      maxBytes: 90,
    });
    expect(okOut.bytes).toEqual(VALID_PNG_BYTES);
    expect(okOut.mimeType).toBe('image/png');

    // Decoded PNG (67B) exceeding maxBytes=66 (passes fast base64 length check 69 <= 66+4, fails post-decode cap) => PROTOCOL.
    await expect(
      invokeImageWire({
        transport: okHarness.transport,
        candidate: candidateFor(provider, okHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Too large after decode'},
        maxBytes: 66,
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL'});

    // Wire JSON envelope exceeding ceil(90*4/3) + 256 KiB (~262,264 bytes) is rejected by ProviderTransport with PROTOCOL.
    const oversizedHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: VALID_PNG_B64}], meta: 'z'.repeat(270 * 1024)}),
    );
    await expect(
      invokeImageWire({
        transport: oversizedHarness.transport,
        candidate: candidateFor(provider, oversizedHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Oversized HTTP envelope'},
        maxBytes: 90,
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL'});
  });

  test('strict base64 padding, JPEG/GIF magic-byte decoding, and truncated < 12 byte buffers', async () => {
    const provider = preset('openai');

    // Strict base64 padding: length % 4 === 1 and padded strings whose length % 4 !== 0 must fail with PROTOCOL.
    for (const badB64 of ['AAAAA', 'QU=', VALID_PNG_B64.slice(0, -1)]) {
      const badHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
        Response.json({data: [{b64_json: badB64}]}),
      );
      await expect(
        invokeImageWire({
          transport: badHarness.transport,
          candidate: candidateFor(provider, badHarness.account, 'gpt-image-1', 'openai-images', 2),
          request: {prompt: 'Bad padding'},
        }),
      ).rejects.toMatchObject({code: 'PROTOCOL'});
    }

    // JPEG (FF D8 FF), GIF87a, and GIF89a magic bytes decode cleanly with accurate MIME types.
    expect(sniffImageBytes(VALID_JPEG_BYTES)).toBe('image/jpeg');
    expect(sniffImageBytes(VALID_GIF87A_BYTES)).toBe('image/gif');
    expect(sniffImageBytes(VALID_GIF89A_BYTES)).toBe('image/gif');

    for (const [b64, expectedBytes, expectedMime] of [
      [VALID_JPEG_B64, VALID_JPEG_BYTES, 'image/jpeg'],
      [VALID_GIF87A_B64, VALID_GIF87A_BYTES, 'image/gif'],
      [VALID_GIF89A_B64, VALID_GIF89A_BYTES, 'image/gif'],
    ] as const) {
      const harness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
        Response.json({data: [{b64_json: b64}]}),
      );
      const out = await invokeImageWire({
        transport: harness.transport,
        candidate: candidateFor(provider, harness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Format check'},
      });
      expect(out.mimeType).toBe(expectedMime);
      expect(out.bytes).toEqual(expectedBytes);
    }

    // Truncated < 12 byte buffers (including 11-byte RIFF/WEBP prefix) must return null and reject with PROTOCOL.
    const truncatedWebp11 = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42]);
    const truncatedPng7 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]);
    const truncatedJpeg2 = Uint8Array.from([0xff, 0xd8]);
    const truncatedGif5 = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39]);
    for (const shortBuf of [new Uint8Array(0), truncatedWebp11, truncatedPng7, truncatedJpeg2, truncatedGif5]) {
      expect(shortBuf.byteLength).toBeLessThan(12);
      expect(sniffImageBytes(shortBuf)).toBeNull();
    }
    const shortHarness = await createTransportWithMockFetch(provider, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: Buffer.from(truncatedWebp11).toString('base64')}]}),
    );
    await expect(
      invokeImageWire({
        transport: shortHarness.transport,
        candidate: candidateFor(provider, shortHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Truncated WebP'},
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL'});
  });

  test('HTTP 401 invalidates short-lived credentials and retries exactly once', async () => {
    const oauthProvider = providerSchema.parse({
      id: 'oauth-img',
      name: 'OAuth Image Provider',
      protocol: 'chat',
      baseURL: 'https://oauth-images.example.com/v1',
      auth: 'oauth',
      catalog: 'openai',
      metadataVersion: 1,
      timeoutMs: 30_000,
    });
    const vault = memoryVault();
    const account = makeAccount('oauth-img', 'oauth-main', 'valid');

    // Scenario A: first request gets 401 with stale token, invalidates once, second request succeeds with fresh token.
    let currentToken = 'tok-expired';
    let invalidations = 0;
    const tokenSource: TokenSource = Object.assign(async () => currentToken, {
      invalidate: () => {
        invalidations++;
        currentToken = 'tok-fresh';
      },
    });
    const seenAuthHeaders: (string | null)[] = [];
    const okTransport = new ProviderTransport(
      oauthProvider,
      account,
      vault,
      new ConfiguredNetworkPolicy(),
      asFetch(async (_input, init) => {
        const authHeader = new Headers(init?.headers).get('authorization');
        seenAuthHeaders.push(authHeader);
        if (authHeader === 'Bearer tok-expired') return new Response(null, {status: 401});
        return Response.json({data: [{b64_json: VALID_PNG_B64}]});
      }),
      tokenSource,
    );

    const out = await invokeImageWire({
      transport: okTransport,
      candidate: candidateFor(oauthProvider, account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Refresh token test'},
    });
    expect(invalidations).toBe(1);
    expect(seenAuthHeaders).toEqual(['Bearer tok-expired', 'Bearer tok-fresh']);
    expect(out.bytes).toEqual(VALID_PNG_BYTES);

    // Scenario B: persistent HTTP 401 retries at most once (2 total HTTP requests, 1 invalidation) then throws AUTH.
    let failAttempts = 0;
    let failInvalidations = 0;
    const failTokenSource: TokenSource = Object.assign(async () => `tok-${failInvalidations}`, {
      invalidate: () => {
        failInvalidations++;
      },
    });
    const failTransport = new ProviderTransport(
      oauthProvider,
      account,
      vault,
      new ConfiguredNetworkPolicy(),
      asFetch(async () => {
        failAttempts++;
        return new Response(null, {status: 401});
      }),
      failTokenSource,
    );
    let caught: unknown;
    try {
      await invokeImageWire({
        transport: failTransport,
        candidate: candidateFor(oauthProvider, account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Persistent 401'},
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CosmewError);
    expect((caught as CosmewError).code).toBe('AUTH');
    expect(failInvalidations).toBe(1);
    expect(failAttempts).toBe(2);
  });

  test('HTTP 200 error/billing/rate-limit payloads, Gemini SAFETY block, chat-modalities markdown & inline_data, and openAIImages edge formats', async () => {
    const openai = preset('openai');
    const gemini = preset('gemini');
    const gateway = makeGatewayProvider('agy-ultra', 'AGY Ultra Gateway', 'https://agy.example.com/v1');

    // 1. HTTP 200 generic error payload -> PROTOCOL with sanitized message.
    const genericErrHarness = await createTransportWithMockFetch(openai, 'openai-main', 'sk-openai', () =>
      Response.json({error: {message: 'Upstream model rejected prompt', type: 'invalid_request_error'}}),
    );
    await expect(
      invokeImageWire({
        transport: genericErrHarness.transport,
        candidate: candidateFor(openai, genericErrHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Bad request on 200'},
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL', message: expect.stringContaining('Upstream model rejected prompt')});

    // 2. HTTP 200 billing error payload -> ProviderBillingError.
    const billingErrHarness = await createTransportWithMockFetch(openai, 'openai-main', 'sk-openai', () =>
      Response.json({error: {message: 'Insufficient credits on this workspace', type: 'insufficient_quota'}}),
    );
    let billingCaught: unknown;
    try {
      await invokeImageWire({
        transport: billingErrHarness.transport,
        candidate: candidateFor(openai, billingErrHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Billing error on 200'},
      });
    } catch (error) {
      billingCaught = error;
    }
    expect(billingCaught).toBeInstanceOf(ProviderBillingError);
    expect((billingCaught as ProviderBillingError).code).toBe('PROVIDER_BILLING');

    // 3. HTTP 200 rate-limit error payload -> retryable RATE_LIMIT.
    const rateLimitHarness = await createTransportWithMockFetch(openai, 'openai-main', 'sk-openai', () =>
      Response.json({error: {message: 'Rate limit exceeded for image requests', code: 429}}),
    );
    await expect(
      invokeImageWire({
        transport: rateLimitHarness.transport,
        candidate: candidateFor(openai, rateLimitHarness.account, 'gpt-image-1', 'openai-images', 2),
        request: {prompt: 'Rate limit on 200'},
      }),
    ).rejects.toMatchObject({code: 'RATE_LIMIT', retryable: true});

    // 4. Gemini promptFeedback.blockReason = 'SAFETY' -> PROTOCOL with blockReason details.
    const safetyHarness = await createTransportWithMockFetch(gemini, 'google-main', 'sk-gemini', () =>
      Response.json({candidates: [], promptFeedback: {blockReason: 'SAFETY'}}),
    );
    await expect(
      invokeImageWire({
        transport: safetyHarness.transport,
        candidate: candidateFor(gemini, safetyHarness.account, 'gemini-2.5-flash-image', 'gemini-native', 1),
        request: {prompt: 'Blocked image'},
      }),
    ).rejects.toMatchObject({code: 'PROTOCOL', message: expect.stringContaining('blockReason: SAFETY')});

    // 5. chat-modalities markdown image strips base64 data URL from revisedPrompt.
    const mdHarness = await createTransportWithMockFetch(gateway, 'agy-ultra', 'sk-agy', () =>
      Response.json({
        choices: [
          {
            message: {
              content: `Warm gallery lighting\n![hero](data:image/png;base64,${VALID_PNG_B64})`,
            },
          },
        ],
      }),
    );
    const mdOut = await invokeImageWire({
      transport: mdHarness.transport,
      candidate: candidateFor(gateway, mdHarness.account, 'ag/gemini-3-pro-image', 'chat-modalities', 3),
      request: {prompt: 'Gallery hero'},
    });
    expect(mdOut.mimeType).toBe('image/png');
    expect(mdOut.bytes).toEqual(VALID_PNG_BYTES);
    expect(mdOut.revisedPrompt).toBe('Warm gallery lighting');
    expect(mdOut.revisedPrompt).not.toContain('data:image/');
    expect(mdOut.revisedPrompt).not.toContain(VALID_PNG_B64);

    // 6. chat-modalities array content part with {inline_data}.
    const arrayHarness = await createTransportWithMockFetch(gateway, 'agy-ultra', 'sk-agy', () =>
      Response.json({
        choices: [
          {
            message: {
              content: [
                {type: 'text', text: 'Minimalist slate desk'},
                {type: 'image', inline_data: {mime_type: 'image/png', data: VALID_PNG_B64}},
              ],
            },
          },
        ],
      }),
    );
    const arrayOut = await invokeImageWire({
      transport: arrayHarness.transport,
      candidate: candidateFor(gateway, arrayHarness.account, 'ag/gemini-3-pro-image', 'chat-modalities', 3),
      request: {prompt: 'Slate desk'},
    });
    expect(arrayOut.mimeType).toBe('image/png');
    expect(arrayOut.bytes).toEqual(VALID_PNG_BYTES);
    expect(arrayOut.revisedPrompt).toBe('Minimalist slate desk');

    // 7. openAIImages skips empty leading b64_json entries and decodes data:image/png;base64,... values.
    const skipEmptyHarness = await createTransportWithMockFetch(openai, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: ''}, {b64_json: VALID_PNG_B64}]}),
    );
    const skipOut = await invokeImageWire({
      transport: skipEmptyHarness.transport,
      candidate: candidateFor(openai, skipEmptyHarness.account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Skip empty first item'},
    });
    expect(skipOut.bytes).toEqual(VALID_PNG_BYTES);

    const dataUrlHarness = await createTransportWithMockFetch(openai, 'openai-main', 'sk-openai', () =>
      Response.json({data: [{b64_json: `data:image/png;base64,${VALID_PNG_B64}`}]}),
    );
    const dataUrlOut = await invokeImageWire({
      transport: dataUrlHarness.transport,
      candidate: candidateFor(openai, dataUrlHarness.account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Inline data URL in b64_json'},
    });
    expect(dataUrlOut.mimeType).toBe('image/png');
    expect(dataUrlOut.bytes).toEqual(VALID_PNG_BYTES);
  });

  test('custom OpenRouter baseURL selects chat-modalities and accounts without catalogs fall back to official presets', () => {
    const customOpenRouter = makeGatewayProvider(
      'custom-openrouter',
      'Custom OpenRouter',
      'https://openrouter.ai/api/v1',
    );
    const subdomainOpenRouter = makeGatewayProvider(
      'sub-openrouter',
      'Subdomain OpenRouter',
      'https://api.openrouter.ai/api/v1',
    );
    const lookalikeGateway = makeGatewayProvider(
      'lookalike-or',
      'Lookalike Gateway',
      'https://notopenrouter.ai/api/v1',
    );

    expect(inferImageWire(customOpenRouter, 'google/gemini-2.5-flash-image')).toBe('chat-modalities');
    expect(inferImageWire(subdomainOpenRouter, 'google/gemini-2.5-flash-image')).toBe('chat-modalities');
    expect(inferImageWire(lookalikeGateway, 'google/gemini-2.5-flash-image')).toBe('openai-images');

    const customOrAcc = makeAccount('custom-openrouter', 'custom-or-main', 'valid');
    const customCandidates = discoverImageCandidates({
      providers: [customOpenRouter],
      accounts: [customOrAcc],
      catalogs: [
        {
          accountId: customOrAcc.id,
          providerFingerprint: JSON.stringify(customOpenRouter),
          models: [makeModel('google/gemini-2.5-flash-image', 'Gemini 2.5 Flash Image')],
        },
      ],
      activeAccountId: null,
      pinned: null,
      configuredModel: null,
    });
    expect(customCandidates).toHaveLength(1);
    expect(customCandidates[0]!.wire).toBe('chat-modalities');

    // Accounts with empty catalogs fall back to officialPresetsFor(...) with catalogVerified=false.
    const gemini = preset('gemini');
    const openai = preset('openai');
    const openrouter = preset('openrouter');
    const xai = preset('xai');
    const gAcc = makeAccount('gemini', 'g-empty', 'valid');
    const oAcc = makeAccount('openai', 'o-empty', 'valid');
    const rAcc = makeAccount('openrouter', 'r-empty', 'valid');
    const xAcc = makeAccount('xai', 'x-empty', 'valid');

    const presetCandidates = discoverImageCandidates({
      providers: [gemini, openai, openrouter, xai],
      accounts: [gAcc, oAcc, rAcc, xAcc],
      catalogs: [],
      activeAccountId: null,
      pinned: null,
      configuredModel: null,
    });
    expect(presetCandidates.every(c => c.catalogVerified === false)).toBe(true);
    expect(presetCandidates.map(c => `${c.providerId}/${c.modelId}:${c.wire}`)).toEqual([
      'gemini/gemini-2.5-flash-image:gemini-native',
      'gemini/imagen-3.0-generate-002:gemini-imagen',
      'openai/gpt-image-1:openai-images',
      'openai/dall-e-3:openai-images',
      'openrouter/google/gemini-2.5-flash-image:chat-modalities',
      'xai/grok-2-image:openai-images',
    ]);
  });

  test('referenceImages routes Gemini inlineData, gateway Gemini chat-modalities, OpenAI multipart /images/edits, and rejects unsupported wires', async () => {
    const refImage = {bytes: VALID_PNG_BYTES, mimeType: 'image/png' as const, name: 'face.png'};

    // 1) gemini-native includes inlineData alongside prompt text
    const gemini = preset('gemini');
    const geminiHarness = await createTransportWithMockFetch(gemini, 'gemini-ref', 'sk-gem', () =>
      Response.json({
        candidates: [{content: {parts: [{inlineData: {mimeType: 'image/png', data: VALID_PNG_B64}}]}}],
      }),
    );
    await invokeImageWire({
      transport: geminiHarness.transport,
      candidate: candidateFor(gemini, geminiHarness.account, 'gemini-2.5-flash-image', 'gemini-native', 1),
      request: {prompt: 'Portrait in charcoal suit', referenceImages: [refImage]},
    });
    const gemParts = ((geminiHarness.calls[0]!.body.contents as Array<{parts: unknown[]}>)[0]?.parts ?? []) as Array<
      Record<string, unknown>
    >;
    expect(gemParts).toHaveLength(2);
    expect(gemParts[1]).toEqual({inlineData: {mimeType: 'image/png', data: VALID_PNG_B64}});

    // 2) OpenAI-compatible gateway wrapping Gemini (e.g. agy-ultra) upgrades openai-images -> chat-modalities with image_url data URI
    const routerProvider = makeGatewayProvider('agy-ultra', 'agy ultra', 'https://router.example.test/v1');
    const gwHarness = await createTransportWithMockFetch(routerProvider, 'agy-ultra', 'sk-gw', () =>
      Response.json({
        choices: [{message: {role: 'assistant', content: `![image](data:image/png;base64,${VALID_PNG_B64})`}}],
      }),
    );
    const gwOut = await invokeImageWire({
      transport: gwHarness.transport,
      candidate: candidateFor(routerProvider, gwHarness.account, 'ag/gemini-3.1-flash-image', 'openai-images', 3),
      request: {prompt: 'Keep face and dress in suit', aspectRatio: '3:4', referenceImages: [refImage]},
    });
    expect(gwHarness.calls[0]!.url).toBe('https://router.example.test/v1/chat/completions');
    expect(gwHarness.calls[0]!.body.modalities).toEqual(['image', 'text']);
    const gwContent =
      (gwHarness.calls[0]!.body.messages as Array<{content: Array<Record<string, unknown>>}>)[0]?.content ?? [];
    expect(gwContent[1]).toEqual({type: 'image_url', image_url: {url: `data:image/png;base64,${VALID_PNG_B64}`}});
    expect(gwOut.bytes).toEqual(VALID_PNG_BYTES);

    // 3) OpenAI gpt-image-1 sends multipart/form-data to /images/edits
    const openai = preset('openai');
    let capturedMultipartCt = '';
    let capturedMultipartBody = '';
    let capturedEditUrl = '';
    const oaHarness = await createTransportWithMockFetch(openai, 'oa-ref', 'sk-oa', (url, init) => {
      capturedEditUrl = url;
      capturedMultipartCt = new Headers(init.headers).get('content-type') ?? '';
      capturedMultipartBody = new TextDecoder().decode(init.body as Uint8Array);
      return Response.json({data: [{b64_json: VALID_PNG_B64}]});
    });
    await invokeImageWire({
      transport: oaHarness.transport,
      candidate: candidateFor(openai, oaHarness.account, 'gpt-image-1', 'openai-images', 2),
      request: {prompt: 'Edit background', referenceImages: [refImage, refImage]},
    });
    expect(capturedEditUrl).toBe('https://api.openai.com/v1/images/edits');
    expect(capturedMultipartCt).toContain('multipart/form-data; boundary=');
    expect(capturedMultipartBody).toContain('name="image[]"; filename="face.png"');

    // 4) gemini-imagen and dall-e-3 fail explicitly with UNSUPPORTED when referenceImages are provided
    await expect(
      invokeImageWire({
        transport: geminiHarness.transport,
        candidate: candidateFor(gemini, geminiHarness.account, 'imagen-3.0-generate-002', 'gemini-imagen', 1),
        request: {prompt: 'Unsupported', referenceImages: [refImage]},
      }),
    ).rejects.toMatchObject({code: 'UNSUPPORTED'});

    await expect(
      invokeImageWire({
        transport: oaHarness.transport,
        candidate: candidateFor(openai, oaHarness.account, 'dall-e-3', 'openai-images', 2),
        request: {prompt: 'Unsupported', referenceImages: [refImage]},
      }),
    ).rejects.toMatchObject({code: 'UNSUPPORTED'});
  });
});

// ---------------------------------------------------------------------------------------------
// Group 3 — Fail-explicit default vs. opt-in fallback

describe('Group 3 — Fail-explicit default and opt-in image_fallback', () => {
  async function createTwoAccountRouter(options: {
    fallbackEnabled: boolean;
    acc1Status: number;
    acc1Handler?: (init?: RequestInit) => Response | Promise<Response>;
    acc2Handler?: (init?: RequestInit) => Response | Promise<Response>;
  }) {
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
      asFetch(async (_input, init) => {
        acc1Calls++;
        if (options.acc1Handler) return await options.acc1Handler(init);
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
      asFetch(async (_input, init) => {
        acc2Calls++;
        if (options.acc2Handler) return await options.acc2Handler(init);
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

  test('AbortSignal aborts immediately (pre-aborted or in-flight) with CANCELLED and never falls back to candidate #2', async () => {
    // 1. Pre-aborted signal rejects with CANCELLED and makes 0 provider calls.
    const preHarness = await createTwoAccountRouter({fallbackEnabled: true, acc1Status: 429});
    const preAbort = new AbortController();
    preAbort.abort();
    await expect(preHarness.router.generate({prompt: 'Cancelled upfront'}, preAbort.signal)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(preHarness.getCalls()).toEqual({acc1Calls: 0, acc2Calls: 0});

    // 2. Signal aborted mid-flight on candidate #1 rejects with CANCELLED and MUST NOT fall back to candidate #2.
    const midAbort = new AbortController();
    const midHarness = await createTwoAccountRouter({
      fallbackEnabled: true,
      acc1Status: 500,
      acc1Handler: init => {
        midAbort.abort();
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        return new Response(null, {status: 500});
      },
    });

    let caught: unknown;
    try {
      await midHarness.router.generate({prompt: 'Cancelled in flight'}, midAbort.signal);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CosmewError);
    expect((caught as CosmewError).code).toBe('CANCELLED');
    expect(midHarness.getCalls()).toEqual({acc1Calls: 1, acc2Calls: 0});
  });

  test('when all candidates fail with fallbackEnabled=true, error reports candidate count and preserves ProviderBillingError', async () => {
    const harness = await createTwoAccountRouter({
      fallbackEnabled: true,
      acc1Status: 429,
      acc2Handler: () =>
        new Response(JSON.stringify({error: {message: 'Insufficient credits on billing account'}}), {
          status: 402,
          headers: {'content-type': 'application/json'},
        }),
    });

    let caught: unknown;
    try {
      await harness.router.generate({prompt: 'All candidates exhausted'});
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProviderBillingError);
    expect(caught).toBeInstanceOf(CosmewError);
    const err = caught as ProviderBillingError;
    expect(err.code).toBe('PROVIDER_BILLING');
    expect(err.message).toContain('after trying 2 candidates');
    expect(err.message).toContain('openai-main (openai/gpt-image-1)');
    expect(harness.getCalls()).toEqual({acc1Calls: 1, acc2Calls: 1});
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

  const ALT_CANDIDATE: ImageModelCandidate = {
    accountId: '22222222-2222-4222-8222-222222222222',
    accountAlias: 'openai-main',
    accountStatus: 'valid',
    providerId: 'openai',
    providerName: 'OpenAI',
    modelId: 'gpt-image-1',
    modelName: 'GPT Image 1',
    wire: 'openai-images',
    tier: 2,
    score: 84,
    activeAccount: false,
    pinned: false,
    configuredDefault: false,
    catalogVerified: true,
  };

  function createStubImagePort(bytes: Uint8Array = VALID_PNG_BYTES, revisedPrompt = 'Warm sunlit composition') {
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
          revisedPrompt,
        };
      },
    };
    return {port, calls};
  }

  function createDeferredImagePort(candidate: ImageModelCandidate = SAMPLE_CANDIDATE) {
    const calls: ImageGenerationRequest[] = [];
    let notifyStarted!: () => void;
    let resolveGenerate!: (result: ImageGenerationResult) => void;
    let rejectGenerate!: (error: unknown) => void;
    const started = new Promise<void>(resolve => {
      notifyStarted = resolve;
    });
    const pending = new Promise<ImageGenerationResult>((resolve, reject) => {
      resolveGenerate = resolve;
      rejectGenerate = reject;
    });
    const port: ImageGenerationPort = {
      preview: () => ({candidate, source: 'priority-ranked'}),
      listCandidates: () => [candidate],
      async generate(request): Promise<ImageGenerationResult> {
        calls.push(request);
        notifyStarted();
        return await pending;
      },
    };
    return {
      port,
      calls,
      started,
      resolveValid: (bytes: Uint8Array = VALID_PNG_BYTES) =>
        resolveGenerate({
          bytes,
          mimeType: 'image/png',
          candidate,
          source: 'priority-ranked',
          revisedPrompt: 'Deferred render',
        }),
      rejectWith: rejectGenerate,
    };
  }

  /**
   * Simulates the real CLI/SDK permission mode gate (`permissionModeDecision` + `buildWritePermissionInput`):
   * in `acceptEdits`, ordinary workspace writes (`workspace-patch`) auto-approve without prompting the user,
   * while `secret-file-write`, `outside-writable-roots`, and `project-write-rule` ALWAYS prompt the user.
   */
  function createModeAwareDispatcher(config: {
    workspaceRoot: string;
    mode: PermissionMode;
    getMode?: () => PermissionMode;
    port?: ImageGenerationPort;
    rules?: PermissionRuleSet;
    getRules?: () => PermissionRuleSet | undefined;
    grants?: SessionGrants;
    analysisOnly?: boolean;
    redact?: (text: string) => string;
    checkpoints?: ToolDispatcherOptions['checkpoints'];
    onPrompt?: (request: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;
  }) {
    const allApprovals: ApprovalRequest[] = [];
    const userPrompts: ApprovalRequest[] = [];
    const grants = config.grants ?? new SessionGrants();
    const readMode = () => config.getMode?.() ?? config.mode;
    const readRules = () => (config.getRules ? config.getRules() : config.rules);
    const options: ToolDispatcherOptions = {
      workspace: new WorkspaceRoot(config.workspaceRoot),
      grants,
      analysisOnly: () => Boolean(config.analysisOnly),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, permissionMode: readMode()}),
      permissionRules: () => readRules(),
      toolPolicy: tool => permissionRuleDecision(readRules(), {tool: 'Tool', target: tool}),
      readPolicy: relative => permissionRuleDecision(readRules(), {tool: 'Read', target: relative}),
      writePolicy: relative => permissionRuleDecision(readRules(), {tool: 'Edit', target: relative}),
      web: config.port ? {imageGeneration: config.port} : undefined,
      redact: config.redact ?? (s => s),
      ...(config.checkpoints ? {checkpoints: config.checkpoints} : {}),
      approve: async request => {
        allApprovals.push(request);
        const forcedAsk =
          request.reason === 'secret-file-write' ||
          request.reason === 'outside-writable-roots' ||
          request.reason === 'outside-working-directories' ||
          request.reason === 'project-write-rule';
        const kind = APPROVAL_KIND_FOR_REASON[request.reason] ?? 'edit';
        if (!forcedAsk && permissionModeDecision(readMode(), kind) === 'allow') {
          return 'once';
        }
        userPrompts.push(request);
        return config.onPrompt ? await config.onPrompt(request) : 'deny';
      },
    };
    const dispatcher = new ToolDispatcher(options);
    return {dispatcher, grants, allApprovals, userPrompts};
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

  test('revalidate() denies with 0 API calls when grants, mode, rules, or preview change between approval and execution', async () => {
    const root = makeTempDir('cosmew-img-reval-');
    const stub = createStubImagePort();

    // 1. Changing grants.generationFor('fs.write') via grants.clear() during approval -> APPROVAL_REVOKED, 0 API calls.
    {
      const grants = new SessionGrants();
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'default',
        grants,
        port: stub.port,
        onPrompt: () => {
          grants.clear();
          return 'once';
        },
      });
      const res = await env.dispatcher.invoke({
        id: 'reval-gen',
        name: 'generate_image',
        input: {prompt: 'Revoked generation', path: 'assets/reval-gen.png'},
      });
      expect(res).toMatchObject({status: 'denied', code: 'APPROVAL_REVOKED'});
      expect(stub.calls).toHaveLength(0);
      expect(existsSync(join(root, 'assets/reval-gen.png'))).toBe(false);
    }

    // 2. Clearing fs.write session grant after a prior 'session' approval revokes cached approval -> DENIED, 0 new API calls.
    {
      const sessionStub = createStubImagePort();
      const grants = new SessionGrants();
      let nextDecision: ApprovalDecision = 'session';
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'default',
        grants,
        port: sessionStub.port,
        onPrompt: () => nextDecision,
      });
      const first = await env.dispatcher.invoke({
        id: 'session-1',
        name: 'generate_image',
        input: {prompt: 'Session seed', path: 'assets/session.png'},
      });
      expect(first.status).toBe('ok');
      expect(env.userPrompts).toHaveLength(1);
      expect(sessionStub.calls).toHaveLength(1);

      const second = await env.dispatcher.invoke({
        id: 'session-2',
        name: 'generate_image',
        input: {prompt: 'Session reuse', path: 'assets/session.png'},
      });
      expect(second.status).toBe('ok');
      expect(env.userPrompts).toHaveLength(1);
      expect(sessionStub.calls).toHaveLength(2);

      grants.clear('fs.write');
      nextDecision = 'deny';
      const third = await env.dispatcher.invoke({
        id: 'session-3',
        name: 'generate_image',
        input: {prompt: 'After revoke', path: 'assets/session.png'},
      });
      expect(third).toMatchObject({status: 'denied', code: 'DENIED'});
      expect(env.userPrompts).toHaveLength(2);
      expect(sessionStub.calls).toHaveLength(2);
    }

    // 3. Switching mode to 'plan' during approval -> MODE_RESTRICTED in revalidate(), 0 API calls.
    {
      let liveMode: PermissionMode = 'default';
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'default',
        getMode: () => liveMode,
        port: stub.port,
        onPrompt: () => {
          liveMode = 'plan';
          return 'once';
        },
      });
      const res = await env.dispatcher.invoke({
        id: 'reval-plan',
        name: 'generate_image',
        input: {prompt: 'Mode switched to plan', path: 'assets/reval-plan.png'},
      });
      expect(res).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
      expect(stub.calls).toHaveLength(0);
      expect(existsSync(join(root, 'assets/reval-plan.png'))).toBe(false);
    }

    // 4. Adding Edit or Tool(generate_image) deny/ask rules during approval -> DENIED in revalidate(), 0 API calls.
    for (const [label, nextRules] of [
      ['edit-deny', {allow: [], ask: [], deny: ['Edit(assets/**)']}],
      ['tool-deny', {allow: [], ask: [], deny: ['Tool(generate_image)']}],
      ['edit-ask', {allow: [], ask: ['Edit(assets/**)'], deny: []}],
      ['tool-ask', {allow: [], ask: ['Tool(generate_image)'], deny: []}],
    ] as const) {
      let liveRules: PermissionRuleSet | undefined;
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'default',
        getRules: () => liveRules,
        port: stub.port,
        onPrompt: () => {
          liveRules = {allow: [...nextRules.allow], ask: [...nextRules.ask], deny: [...nextRules.deny]};
          return 'once';
        },
      });
      const res = await env.dispatcher.invoke({
        id: `reval-${label}`,
        name: 'generate_image',
        input: {prompt: `Rule ${label}`, path: `assets/reval-${label}.png`},
      });
      expect(res).toMatchObject({status: 'denied', code: 'DENIED'});
      expect(stub.calls).toHaveLength(0);
      expect(existsSync(join(root, `assets/reval-${label}.png`))).toBe(false);
    }

    // 5. Mutating live preview (account/model) during approval shifts imageWriteScopeKey -> DENIED, 0 API calls.
    {
      let liveCandidate: ImageModelCandidate = SAMPLE_CANDIDATE;
      const switchingCalls: ImageGenerationRequest[] = [];
      const switchingPort: ImageGenerationPort = {
        preview: () => ({candidate: liveCandidate, source: 'priority-ranked'}),
        listCandidates: () => [SAMPLE_CANDIDATE, ALT_CANDIDATE],
        async generate(request) {
          switchingCalls.push(request);
          return {
            bytes: VALID_PNG_BYTES,
            mimeType: 'image/png',
            candidate: liveCandidate,
            source: 'priority-ranked',
          };
        },
      };
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'default',
        port: switchingPort,
        onPrompt: () => {
          liveCandidate = ALT_CANDIDATE;
          return 'once';
        },
      });
      const res = await env.dispatcher.invoke({
        id: 'reval-preview-drift',
        name: 'generate_image',
        input: {prompt: 'Model changed mid-approval', path: 'assets/reval-drift.png'},
      });
      expect(res).toMatchObject({status: 'denied', code: 'DENIED'});
      expect(res.content).toContain('model or account changed');
      expect(switchingCalls).toHaveLength(0);
      expect(existsSync(join(root, 'assets/reval-drift.png'))).toBe(false);
    }
  });

  test('post-generate revalidateBeforeWrite() blocks disk writes when mode, grants, or deny rules tighten mid-flight', async () => {
    const root = makeTempDir('cosmew-img-post-reval-');

    // 1. Mode switches to 'plan' while port.generate() is in flight -> MODE_RESTRICTED, 0 bytes written.
    {
      const deferred = createDeferredImagePort();
      let liveMode: PermissionMode = 'acceptEdits';
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'acceptEdits',
        getMode: () => liveMode,
        port: deferred.port,
      });
      const invokePromise = env.dispatcher.invoke({
        id: 'post-plan',
        name: 'generate_image',
        input: {prompt: 'Post plan switch', path: 'assets/post-plan.png'},
      });
      await deferred.started;
      liveMode = 'plan';
      deferred.resolveValid();
      const res = await invokePromise;
      expect(res).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
      expect(existsSync(join(root, 'assets/post-plan.png'))).toBe(false);
    }

    // 2. grants.clear() while port.generate() is in flight after 'once' approval -> APPROVAL_REVOKED, 0 bytes written.
    {
      const deferred = createDeferredImagePort();
      const grants = new SessionGrants();
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'default',
        grants,
        port: deferred.port,
        onPrompt: () => 'once',
      });
      const invokePromise = env.dispatcher.invoke({
        id: 'post-revoke-once',
        name: 'generate_image',
        input: {prompt: 'Post revoke once', path: 'assets/post-revoke-once.png'},
      });
      await deferred.started;
      grants.clear();
      deferred.resolveValid();
      const res = await invokePromise;
      expect(res).toMatchObject({status: 'denied', code: 'APPROVAL_REVOKED'});
      expect(existsSync(join(root, 'assets/post-revoke-once.png'))).toBe(false);
    }

    // 3. grants.clear('fs.write') while port.generate() is in flight after 'session' approval -> DENIED, 0 bytes written.
    {
      const deferred = createDeferredImagePort();
      const grants = new SessionGrants();
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'default',
        grants,
        port: deferred.port,
        onPrompt: () => 'session',
      });
      const invokePromise = env.dispatcher.invoke({
        id: 'post-revoke-session',
        name: 'generate_image',
        input: {prompt: 'Post revoke session', path: 'assets/post-revoke-session.png'},
      });
      await deferred.started;
      grants.clear('fs.write');
      deferred.resolveValid();
      const res = await invokePromise;
      expect(res).toMatchObject({status: 'denied', code: 'DENIED'});
      expect(res.content).toContain('approval was revoked');
      expect(existsSync(join(root, 'assets/post-revoke-session.png'))).toBe(false);
    }

    // 4. Adding a deny rule while port.generate() is in flight -> DENIED, 0 bytes written.
    {
      const deferred = createDeferredImagePort();
      let liveRules: PermissionRuleSet | undefined;
      const env = createModeAwareDispatcher({
        workspaceRoot: root,
        mode: 'acceptEdits',
        getRules: () => liveRules,
        port: deferred.port,
      });
      const invokePromise = env.dispatcher.invoke({
        id: 'post-deny-rule',
        name: 'generate_image',
        input: {prompt: 'Post deny rule', path: 'assets/post-deny.png'},
      });
      await deferred.started;
      liveRules = {allow: [], ask: [], deny: ['Edit(assets/**)']};
      deferred.resolveValid();
      const res = await invokePromise;
      expect(res).toMatchObject({status: 'denied', code: 'DENIED'});
      expect(existsSync(join(root, 'assets/post-deny.png'))).toBe(false);
    }
  });

  test('writeBinaryFileSecure hardening: ..assets dir, 0o600 preservation, directory target, overwrite=false race, and .cosmew-img- protected-path', async () => {
    const root = makeTempDir('cosmew-img-hardening-');

    // 1. Valid directory prefixed with ".." (`..assets/hero.png`) must succeed (not confused with ".." traversal).
    const dotDotAssetPath = join(root, '..assets', 'hero.png');
    const dotDotWritten = writeBinaryFileSecure({
      baseRoot: root,
      targetPath: dotDotAssetPath,
      bytes: VALID_PNG_BYTES,
    });
    expect(dotDotWritten).toEqual({bytesWritten: VALID_PNG_BYTES.byteLength, existed: false});
    expect(new Uint8Array(readFileSync(dotDotAssetPath))).toEqual(VALID_PNG_BYTES);

    // 2. On non-win32, overwrite=true on a 0o600 file preserves mode 0o600 instead of downgrading to 0o644.
    if (process.platform !== 'win32') {
      mkdirSync(join(root, 'private'), {recursive: true});
      const restrictedPath = join(root, 'private', 'secret-asset.png');
      writeFileSync(restrictedPath, VALID_WEBP_BYTES, {mode: 0o600});
      chmodSync(restrictedPath, 0o600);
      expect(statSync(restrictedPath).mode & 0o777).toBe(0o600);

      const overwritten = writeBinaryFileSecure({
        baseRoot: root,
        targetPath: restrictedPath,
        bytes: VALID_PNG_BYTES,
        overwrite: true,
      });
      expect(overwritten).toEqual({bytesWritten: VALID_PNG_BYTES.byteLength, existed: true});
      expect(new Uint8Array(readFileSync(restrictedPath))).toEqual(VALID_PNG_BYTES);
      expect(statSync(restrictedPath).mode & 0o777).toBe(0o600);
    }

    // 3. Directory at destination path is rejected with UNSAFE_PATH / DENIED before spending provider quota.
    const dirTarget = join(root, 'assets', 'dir.png');
    mkdirSync(dirTarget, {recursive: true});
    let dirError: unknown;
    try {
      writeBinaryFileSecure({baseRoot: root, targetPath: dirTarget, bytes: VALID_PNG_BYTES});
    } catch (error) {
      dirError = error;
    }
    expect(dirError).toBeInstanceOf(WriteBoundaryError);
    expect((dirError as WriteBoundaryError).code).toBe('UNSAFE_PATH');

    const stub = createStubImagePort();
    const dirEnv = createModeAwareDispatcher({workspaceRoot: root, mode: 'acceptEdits', port: stub.port});
    const dirRes = await dirEnv.dispatcher.invoke({
      id: 'dest-dir',
      name: 'generate_image',
      input: {prompt: 'Directory clash', path: 'assets/dir.png'},
    });
    expect(dirRes).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(stub.calls).toHaveLength(0);

    // 4. overwrite=false race: destination does not exist during preflight, appears while port.generate() runs -> STALE_CONTENT, original intact, 0 temp files left.
    const deferred = createDeferredImagePort();
    const raceEnv = createModeAwareDispatcher({workspaceRoot: root, mode: 'acceptEdits', port: deferred.port});
    const raceRelPath = 'assets/race-target.png';
    const raceAbsPath = join(root, raceRelPath);
    const sentinelBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);

    const racePromise = raceEnv.dispatcher.invoke({
      id: 'race-overwrite-false',
      name: 'generate_image',
      input: {prompt: 'Race condition check', path: raceRelPath, overwrite: false},
    });
    await deferred.started;
    mkdirSync(join(root, 'assets'), {recursive: true});
    writeFileSync(raceAbsPath, sentinelBytes);
    deferred.resolveValid(VALID_PNG_BYTES);

    const raceRes = await racePromise;
    expect(raceRes).toMatchObject({status: 'error', code: 'STALE_CONTENT'});
    expect(new Uint8Array(readFileSync(raceAbsPath))).toEqual(sentinelBytes);
    const leftoverTemps = readdirSync(join(root, 'assets')).filter(name => name.startsWith('.cosmew-img-'));
    expect(leftoverTemps).toEqual([]);

    // 5. evaluateWrite hard-denies .cosmew-img-* temporary prefixes as protected-path.
    expect(
      evaluateWrite('assets/.cosmew-img-foo.tmp', join(root, 'assets/.cosmew-img-foo.tmp'), {writable: true}),
    ).toEqual({effect: 'deny', reason: 'protected-path'});
    expect(
      evaluateWrite('assets/.COSMEW-IMG-bar.tmp', join(root, 'assets/.COSMEW-IMG-bar.tmp'), {writable: true}),
    ).toEqual({effect: 'deny', reason: 'protected-path'});
    const protectedRes = await dirEnv.dispatcher.invoke({
      id: 'protected-tmp-prefix',
      name: 'generate_image',
      input: {prompt: 'Temp prefix write', path: 'assets/.cosmew-img-foo.tmp'},
    });
    expect(protectedRes).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(stub.calls).toHaveLength(0);
  });

  test('checkpoints.untrackedEffect, diffPreview fallback/redaction/control-bidi escaping, INVALID_INPUT, and TOOL_UNAVAILABLE', async () => {
    const root = makeTempDir('cosmew-img-meta-');
    const redactor = new Redactor();
    const secret = 'sk-super-secret-image-token-999';
    redactor.register(secret);

    let untrackedEffects = 0;
    const checkpoints: ToolDispatcherOptions['checkpoints'] = {
      capture: () => {},
      restore: () => {
        throw new Error('restore not expected');
      },
      untrackedEffect: () => {
        untrackedEffects++;
      },
    };

    const calls: ImageGenerationRequest[] = [];
    const fallbackPort: ImageGenerationPort = {
      preview: () => ({candidate: SAMPLE_CANDIDATE, source: 'priority-ranked'}),
      status: () => ({fallbackEnabled: true, candidates: [SAMPLE_CANDIDATE, ALT_CANDIDATE]}),
      listCandidates: () => [SAMPLE_CANDIDATE, ALT_CANDIDATE],
      async generate(request) {
        calls.push(request);
        return {
          bytes: VALID_PNG_BYTES,
          mimeType: 'image/png',
          candidate: SAMPLE_CANDIDATE,
          source: 'priority-ranked',
          revisedPrompt: `Refined render using ${secret} with sunlit marble`,
        };
      },
    };

    const env = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'default',
      port: fallbackPort,
      redact: text => redactor.text(text),
      checkpoints,
      onPrompt: () => 'once',
    });

    const okRes = await env.dispatcher.invoke({
      id: 'meta-ok',
      name: 'generate_image',
      input: {
        prompt: `Draw poster with ${secret} \x1b[31mred\u202ebidi\u2066isolate`,
        path: 'assets/meta.png',
      },
    });
    expect(okRes.status).toBe('ok');
    expect(untrackedEffects).toBe(1);
    expect(calls).toHaveLength(1);

    // diffPreview shows fallback note, redacts secret, and escapes control/bidi characters.
    expect(env.userPrompts).toHaveLength(1);
    const preview = env.userPrompts[0]!.diffPreview ?? '';
    expect(preview).toContain('fallback enabled across 2 models');
    expect(preview).toContain('[REDACTED]');
    expect(preview).not.toContain(secret);
    expect(preview).not.toContain('\x1b');
    expect(preview).not.toContain('\u202e');
    expect(preview).not.toContain('\u2066');
    expect(preview).toContain('\\u001b');
    expect(preview).toContain('\\u202e');
    expect(preview).toContain('\\u2066');

    // revisedPrompt in ToolResult content is redacted and never leaks the secret.
    expect(okRes.content).toContain('Revised prompt:');
    expect(okRes.content).toContain('[REDACTED]');
    expect(okRes.content).not.toContain(secret);

    // INVALID_INPUT checks: blank prompt, uppercase WxH size ('1024X1024'), and unknown keys.
    for (const [id, input] of [
      ['bad-empty-prompt', {prompt: '   ', path: 'assets/bad1.png'}],
      ['bad-uppercase-size', {prompt: 'Hero', path: 'assets/bad2.png', size: '1024X1024'}],
      ['bad-unknown-key', {prompt: 'Hero', path: 'assets/bad3.png', extra_flag: true}],
    ] as const) {
      const badRes = await env.dispatcher.invoke({id, name: 'generate_image', input});
      expect(badRes).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
    }
    expect(calls).toHaveLength(1);
    expect(untrackedEffects).toBe(1);

    // TOOL_UNAVAILABLE when no image candidates are available.
    const emptyPort: ImageGenerationPort = {
      preview: () => null,
      listCandidates: () => [],
      async generate() {
        throw new Error('should not execute');
      },
    };
    const emptyEnv = createModeAwareDispatcher({workspaceRoot: root, mode: 'acceptEdits', port: emptyPort});
    expect(emptyEnv.dispatcher.descriptors().some(d => d.name === 'generate_image')).toBe(false);
    const unavailableRes = await emptyEnv.dispatcher.invoke({
      id: 'no-candidates',
      name: 'generate_image',
      input: {prompt: 'Hero', path: 'assets/unavail.png'},
    });
    expect(unavailableRes).toMatchObject({status: 'error', code: 'TOOL_UNAVAILABLE'});
  });

  test('subagent isolation strips generate_image from explore, plan, and analysis-only worker, and marks custom image agents non-readOnly', () => {
    const root = makeTempDir('cosmew-img-subagent-');
    const stub = createStubImagePort();
    const env = createModeAwareDispatcher({workspaceRoot: root, mode: 'acceptEdits', port: stub.port});
    const parentDescriptors: ToolDescriptor[] = env.dispatcher.descriptors();
    expect(parentDescriptors.some(d => d.name === 'read')).toBe(true);
    expect(parentDescriptors.some(d => d.name === 'generate_image')).toBe(true);

    const exploreTools = filterSubagentTools(parentDescriptors, BUILTIN_AGENT_PROFILES.explore, {
      depth: 1,
      maxDepth: 2,
    }).map(d => d.name);
    expect(exploreTools).toContain('read');
    expect(exploreTools).not.toContain('generate_image');

    const planTools = filterSubagentTools(parentDescriptors, BUILTIN_AGENT_PROFILES.plan, {
      depth: 1,
      maxDepth: 2,
    }).map(d => d.name);
    expect(planTools).toContain('read');
    expect(planTools).not.toContain('generate_image');

    const analysisWorkerTools = filterSubagentTools(parentDescriptors, BUILTIN_AGENT_PROFILES.worker, {
      depth: 1,
      maxDepth: 2,
      parentAnalysisOnly: true,
    }).map(d => d.name);
    expect(analysisWorkerTools).toContain('read');
    expect(analysisWorkerTools).not.toContain('generate_image');

    const writableWorkerTools = filterSubagentTools(parentDescriptors, BUILTIN_AGENT_PROFILES.worker, {
      depth: 1,
      maxDepth: 2,
      parentAnalysisOnly: false,
    }).map(d => d.name);
    expect(writableWorkerTools).toContain('generate_image');

    const illustratorDef: CustomAgentDefinition = {
      name: 'illustrator',
      description: 'Generates visual assets',
      tools: ['read', 'generate_image'],
      source: 'project',
      shortPath: '.cosmew/agents/illustrator.md',
      body: 'Produce clean visual assets for the workspace.',
    };
    const illustratorProfile = profileFromDefinition(illustratorDef);
    expect(illustratorProfile.readOnly).toBe(false);
    expect(illustratorProfile.allowedTools).toEqual(['read', 'generate_image']);
    expect(
      filterSubagentTools(parentDescriptors, illustratorProfile, {depth: 1, maxDepth: 2}).map(d => d.name),
    ).toContain('generate_image');
    expect(
      filterSubagentTools(parentDescriptors, illustratorProfile, {
        depth: 1,
        maxDepth: 2,
        parentAnalysisOnly: true,
      }).map(d => d.name),
    ).not.toContain('generate_image');

    const readerOnlyProfile = profileFromDefinition({...illustratorDef, name: 'reader', tools: ['read']});
    expect(readerOnlyProfile.readOnly).toBe(true);
  });

  test('generate_image reference_images enforces Read policy, outside-workspace approval, magic bytes, secret scan, and scopeKey isolation', async () => {
    const root = makeTempDir('cosmew-img-refs-');
    const outsideDir = makeTempDir('cosmew-img-outside-');
    writeFileSync(join(root, 'face.png'), VALID_PNG_BYTES);
    writeFileSync(join(root, 'secret-face.png'), VALID_PNG_BYTES);
    writeFileSync(join(root, 'fake.png'), 'not-a-real-png-file-just-text');
    writeFileSync(join(outsideDir, 'ext-face.png'), VALID_PNG_BYTES);

    const stub = createStubImagePort();
    const denyRules = {deny: ['Read(./secret-face.png)'], ask: [], allow: []};
    const env = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      port: stub.port,
      rules: denyRules,
      onPrompt: async req => {
        if (req.reason === 'outside-working-directories') return 'deny';
        return 'once';
      },
    });

    // 1) Valid workspace reference_images succeeds, passes verified bytes, and includes References in diffPreview
    const okRes = await env.dispatcher.invoke({
      id: 'ref-ok',
      name: 'generate_image',
      input: {
        prompt: 'Portrait wearing a black suit',
        path: 'out/suit.png',
        reference_images: ['face.png'],
      },
    });
    expect(okRes.status).toBe('ok');
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]!.referenceImages).toHaveLength(1);
    expect(stub.calls[0]!.referenceImages![0]!.mimeType).toBe('image/png');
    expect(stub.calls[0]!.referenceImages![0]!.bytes).toEqual(VALID_PNG_BYTES);
    expect(env.allApprovals.at(-1)?.diffPreview).toContain('References: face.png');

    // 2) Denied Read(...) rule blocks reference_images before calling port.generate()
    const callsBeforeDeny = stub.calls.length;
    const deniedRes = await env.dispatcher.invoke({
      id: 'ref-deny',
      name: 'generate_image',
      input: {
        prompt: 'Use denied image',
        path: 'out/denied.png',
        reference_images: ['secret-face.png'],
      },
    });
    expect(deniedRes.status).toBe('denied');
    expect(stub.calls).toHaveLength(callsBeforeDeny);

    // 3) Outside-workspace reference image prompts with fs.read outside-working-directories and blocks on deny
    const outsideRes = await env.dispatcher.invoke({
      id: 'ref-outside',
      name: 'generate_image',
      input: {
        prompt: 'Use outside photo',
        path: 'out/outside.png',
        reference_images: [join(outsideDir, 'ext-face.png')],
      },
    });
    expect(outsideRes.status).toBe('denied');
    expect(env.userPrompts.some(p => p.capability === 'fs.read' && p.reason === 'outside-working-directories')).toBe(
      true,
    );
    expect(stub.calls).toHaveLength(callsBeforeDeny);

    // 4) Non-image file disguised as .png is rejected with INVALID_INPUT before calling provider
    const fakeRes = await env.dispatcher.invoke({
      id: 'ref-fake',
      name: 'generate_image',
      input: {
        prompt: 'Use fake png',
        path: 'out/fake.png',
        reference_images: ['fake.png'],
      },
    });
    expect(fakeRes).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
    expect(stub.calls).toHaveLength(callsBeforeDeny);

    // 5) Image containing a registered secret is blocked before upload
    const secretMarker = 'sk-cosmew-ref-secret-9999';
    const taintedPng = new Uint8Array(VALID_PNG_BYTES.length + secretMarker.length);
    taintedPng.set(VALID_PNG_BYTES, 0);
    taintedPng.set(new TextEncoder().encode(secretMarker), VALID_PNG_BYTES.length);
    writeFileSync(join(root, 'tainted.png'), taintedPng);
    const redactEnv = createModeAwareDispatcher({
      workspaceRoot: root,
      mode: 'acceptEdits',
      port: stub.port,
      redact: s => s.replaceAll(secretMarker, '[REDACTED]'),
    });
    const taintedRes = await redactEnv.dispatcher.invoke({
      id: 'ref-secret',
      name: 'generate_image',
      input: {
        prompt: 'Use tainted png',
        path: 'out/tainted.png',
        reference_images: ['tainted.png'],
      },
    });
    expect(taintedRes).toMatchObject({status: 'denied', code: 'DENIED'});
    expect(stub.calls).toHaveLength(callsBeforeDeny);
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

  test('accepts image_model account alias containing spaces and rejects aliases with control characters', () => {
    const withSpaces = loadHostModelRouting(
      Bun.TOML.parse(`
        [model_routing]
        image_model = "My Google:gemini-2.5-flash-image"
      `),
    );
    expect(withSpaces).toEqual({
      imageModel: 'My Google:gemini-2.5-flash-image',
      diagnostics: [],
    });

    // End-to-end check: account alias with spaces resolves cleanly via configuredModel.
    const gemini = preset('gemini');
    const spacedAccount = makeAccount('gemini', 'My Google', 'valid');
    const resolved = resolveImageCandidate({
      providers: [gemini],
      accounts: [spacedAccount],
      catalogs: [
        {
          accountId: spacedAccount.id,
          providerFingerprint: JSON.stringify(gemini),
          models: [makeModel('gemini-2.5-flash-image', 'Gemini 2.5 Flash Image')],
        },
      ],
      activeAccountId: null,
      pinned: null,
      configuredModel: withSpaces.imageModel ?? null,
    });
    expect(resolved?.source).toBe('config');
    expect(resolved?.candidate).toMatchObject({
      accountId: spacedAccount.id,
      accountAlias: 'My Google',
      modelId: 'gemini-2.5-flash-image',
      configuredDefault: true,
    });

    // Aliases with control characters or malformed colon scopes are rejected with diagnostics.
    for (const badValue of [
      'My\u0007Google:gemini-2.5-flash-image',
      'My\u001bGoogle:gemini-2.5-flash-image',
      'My\tGoogle:gemini-2.5-flash-image',
      ':gemini-2.5-flash-image',
      'My Google:',
    ]) {
      const invalid = loadHostModelRouting({model_routing: {image_model: badValue}});
      expect(invalid.imageModel).toBeUndefined();
      expect(invalid.diagnostics.map(d => d.message)).toContain('model_routing.image_model must be a valid model id.');
    }
  });
});
