import {afterEach, describe, expect, test} from 'bun:test';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ChildProcessByStdio} from 'node:child_process';
import type {Readable, Writable} from 'node:stream';
import {
  CosmewError,
  ProviderBillingError,
  providerSchema,
  type Account,
  type CredentialVault,
  type Message,
  type ModelRequest,
  type NetworkPolicy,
  type Provider,
} from '@cosmew/contracts';
import {ConfiguredNetworkPolicy} from '@cosmew/security';
import {
  GoogleAdcTokenProvider,
  ProviderAdapter,
  ProviderTransport,
  isPromptCacheRetentionRejectionError,
  normalizeError,
  normalizeModel,
  probeCustomProvider,
  toModelMessages,
} from '@cosmew/models';
import {McpClient, McpHub, McpOAuthService, type McpAuthStore, type McpServerSpec} from '@cosmew/mcp';
import {FileMcpAuthStore} from '@cosmew/persistence';
import {clip} from '../../packages/mcp/src/client/result-normalizer';
import {ProcessGroupStdioTransport} from '../../packages/mcp/src/hub/stdio-process-group';
import {memoryVault} from '../fixtures';

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) {
    await fn();
  }
});

const asFetch = (fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) =>
  fn as unknown as typeof fetch;

const allowAllPolicy: NetworkPolicy = {authorize: () => {}};

function makeProviderTransport(
  providerOverrides: Partial<Provider>,
  fetchImpl: typeof fetch,
  options: {
    vault?: CredentialVault & {values: Map<string, string>};
    tokenSource?: () => Promise<string | undefined>;
    sanitizeErrorText?: (text: string) => string;
    policy?: NetworkPolicy;
  } = {},
) {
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
  const vault = options.vault ?? memoryVault();
  const key = crypto.randomUUID();
  vault.values.set(key, 'fixture-secret');
  const account: Account = {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: 'test',
    credential: provider.auth === 'oauth' || provider.auth === 'none' ? {kind: 'none'} : {kind: 'keyring', key},
    status: 'valid',
    validatedAt: new Date().toISOString(),
  };
  const transport = new ProviderTransport(
    provider,
    account,
    vault,
    options.policy ?? new ConfiguredNetworkPolicy(),
    fetchImpl,
    options.tokenSource,
    options.sanitizeErrorText,
  );
  return {provider, account, vault, transport};
}

function responsesMessagePayload(model: string, text: string) {
  return {
    id: 'resp_audit_1',
    object: 'response',
    created_at: 1700000000,
    model,
    status: 'completed',
    output: [
      {
        type: 'message',
        id: 'msg_audit_1',
        role: 'assistant',
        status: 'completed',
        content: [{type: 'output_text', text, annotations: []}],
      },
    ],
    error: null,
    incomplete_details: null,
    usage: {
      input_tokens: 40,
      output_tokens: 12,
      total_tokens: 52,
    },
  };
}

function responsesSseResponse(payload: ReturnType<typeof responsesMessagePayload>) {
  const item = payload.output[0]!;
  const events: unknown[] = [
    {type: 'response.created', response: {...payload, status: 'in_progress', output: []}},
    {type: 'response.output_item.added', output_index: 0, item: {...item, content: []}},
    {
      type: 'response.content_part.added',
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      part: {type: 'output_text', text: '', annotations: []},
    },
    {
      type: 'response.output_text.delta',
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: item.content[0]!.text,
    },
    {type: 'response.output_item.done', output_index: 0, item},
    {type: 'response.completed', response: payload},
  ];
  return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n', {
    status: 200,
    headers: {'content-type': 'text/event-stream'},
  });
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('Wave 1 models fixes', () => {
  test('toModelMessages preserves non-chat and cross-provider assistant reasoning during replayReasoning switch while keeping same-provider chat model isolation', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const hashC = 'd'.repeat(64);
    const hashTarget = 'c'.repeat(64);
    const fromAnthropic: Message = {
      role: 'assistant',
      content: '',
      reasoning: 'Anthropic reasoning to replay in DeepSeek reasoner',
      toolCalls: [{id: 'call_1', name: 'read_file', input: {path: 'README.md'}}],
      providerReplay: {
        version: 1,
        protocol: 'anthropic',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        accountId: crypto.randomUUID(),
        endpointHash: hashA,
        parts: [
          {type: 'reasoning', text: 'Anthropic reasoning', metadata: {signature: 'sig_1'}},
          {type: 'tool-call', callId: 'call_1'},
        ],
      },
    };
    const fromOtherChatProvider: Message = {
      role: 'assistant',
      content: '',
      reasoning: 'Other chat provider reasoning to preserve when switching to DeepSeek reasoner',
      toolCalls: [{id: 'call_2', name: 'read_file', input: {path: 'package.json'}}],
      providerReplay: {
        version: 1,
        protocol: 'chat',
        providerId: 'openai',
        modelId: 'gpt-4o',
        accountId: crypto.randomUUID(),
        endpointHash: hashB,
        parts: [
          {type: 'reasoning', text: 'OpenAI chat reasoning'},
          {type: 'tool-call', callId: 'call_2'},
        ],
      },
    };
    const fromSameProviderOtherModel: Message = {
      role: 'assistant',
      content: '',
      reasoning: 'Same-provider cross-model chat reasoning that must stay isolated',
      toolCalls: [{id: 'call_3', name: 'read_file', input: {path: 'tsconfig.json'}}],
      providerReplay: {
        version: 1,
        protocol: 'chat',
        providerId: 'deepseek',
        modelId: 'other-deepseek-model',
        accountId: crypto.randomUUID(),
        endpointHash: hashC,
        parts: [
          {type: 'reasoning', text: 'Bound chat reasoning'},
          {type: 'tool-call', callId: 'call_3'},
        ],
      },
    };
    const toolReply1: Message = {role: 'tool', toolCallId: 'call_1', toolName: 'read_file', content: 'ok'};
    const toolReply2: Message = {role: 'tool', toolCallId: 'call_2', toolName: 'read_file', content: 'ok'};
    const toolReply3: Message = {role: 'tool', toolCallId: 'call_3', toolName: 'read_file', content: 'ok'};

    const converted = toModelMessages(
      [fromAnthropic, toolReply1, fromOtherChatProvider, toolReply2, fromSameProviderOtherModel, toolReply3],
      {
        replayReasoning: true,
        protocol: 'chat',
        replayBinding: {
          protocol: 'chat',
          providerId: 'deepseek',
          modelId: 'deepseek-reasoner',
          accountId: crypto.randomUUID(),
          endpointHash: hashTarget,
        },
      },
    );

    const firstAssistant = converted[0]!;
    expect(firstAssistant.role).toBe('assistant');
    expect(Array.isArray(firstAssistant.content)).toBe(true);
    const firstReasoning = (firstAssistant.content as Array<{type: string; text?: string}>).find(
      p => p.type === 'reasoning',
    );
    expect(firstReasoning?.text).toBe('Anthropic reasoning to replay in DeepSeek reasoner');

    const secondAssistant = converted[2]!;
    expect(secondAssistant.role).toBe('assistant');
    const secondReasoning = (secondAssistant.content as Array<{type: string; text?: string}>).find(
      p => p.type === 'reasoning',
    );
    expect(secondReasoning?.text).toBe('Other chat provider reasoning to preserve when switching to DeepSeek reasoner');

    const thirdAssistant = converted[4]!;
    expect(thirdAssistant.role).toBe('assistant');
    expect((thirdAssistant.content as Array<{type: string}>).some(p => p.type === 'reasoning')).toBe(false);
  });

  test('http handles 422 and braced payloads for prompt_cache_retention, cache_control, and encryptedHistory before billingHint filtering', async () => {
    const cases = [
      {
        field: 'promptCacheRetentionRejected' as const,
        body: {
          detail: [
            {
              type: 'extra_forbidden',
              msg: 'Extra inputs are not permitted for prompt_cache_retention with payload: {"type":"in_memory"}',
            },
          ],
        },
      },
      {
        field: 'cacheControlRejected' as const,
        body: {
          error: {
            message: 'Unsupported field cache_control in payload: {"type":"ephemeral"}',
          },
        },
      },
      {
        field: 'encryptedHistory' as const,
        body: {
          detail: 'Cannot verify reasoning.encrypted_content payload: {"id":"rs_1"}',
        },
      },
    ];

    for (const entry of cases) {
      const {transport} = makeProviderTransport(
        {},
        asFetch(
          async () =>
            new Response(JSON.stringify(entry.body), {
              status: 422,
              headers: {'content-type': 'application/json'},
            }),
        ),
        {sanitizeErrorText: text => text},
      );

      let caught: unknown;
      try {
        await transport.request('http://127.0.0.1:19999/v1/responses', {method: 'POST', body: '{}'});
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(CosmewError);
      expect((caught as CosmewError).code).toBe('INVALID_INPUT');
      expect((caught as Record<string, unknown>)[entry.field]).toBe(true);
      if (entry.field === 'promptCacheRetentionRejected') {
        expect(isPromptCacheRetentionRejectionError(caught)).toBe(true);
      }
    }

    const sanitizedErr = normalizeError(
      new Error("Invalid parameter: 'prompt_cache_retention' secret-tok-xyz"),
      undefined,
      text => text.replaceAll('secret-tok-xyz', '[REDACTED]'),
    );
    expect(isPromptCacheRetentionRejectionError(sanitizedErr)).toBe(true);
    expect(sanitizedErr.message).not.toContain('secret-tok-xyz');
  });

  test('ProviderAdapter.generate recovers prompt_cache_retention once in both sseFallback and oauth responses modes', async () => {
    const makeReq = (): ModelRequest => ({
      requestId: crypto.randomUUID(),
      modelId: 'gpt-5.4',
      instructions: 'Be concise.',
      cacheKey: 'conv-audit-retention',
      messages: [{role: 'user', content: 'hi'}],
      tools: [],
    });
    const modelInfo = normalizeModel('gpt-5.4', 'GPT-5.4');

    // 1. sseFallback mode (non-stream request returns SSE text/event-stream, forcing collectStream -> doStream)
    {
      const requests: Array<{stream: boolean; retention: unknown}> = [];
      const {transport} = makeProviderTransport(
        {id: 'openai', protocol: 'responses', auth: 'api-key'},
        asFetch(async (_input, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          const isStream = parsed.stream === true;
          requests.push({stream: isStream, retention: parsed.prompt_cache_retention});
          if (!isStream) {
            return new Response('event: ping\ndata: not-json-gateway-sse\n\n', {
              status: 200,
              headers: {'content-type': 'text/event-stream'},
            });
          }
          if (parsed.prompt_cache_retention !== undefined) {
            return new Response(
              JSON.stringify({
                detail: [{msg: 'Unknown field prompt_cache_retention in payload: {"retention":"24h"}'}],
              }),
              {status: 422, headers: {'content-type': 'application/json'}},
            );
          }
          return responsesSseResponse(responsesMessagePayload('gpt-5.4', 'fallback-ok'));
        }),
        {sanitizeErrorText: t => t, policy: allowAllPolicy},
      );

      const adapter = new ProviderAdapter(transport, 'gpt-5.4', modelInfo);
      const result = await adapter.generate(makeReq());
      expect(result.text).toBe('fallback-ok');
      const streamAttempts = requests.filter(r => r.stream);
      expect(streamAttempts).toHaveLength(2);
      expect(streamAttempts[0]?.retention).toBe('24h');
      expect(streamAttempts[1]?.retention).toBeUndefined();
    }

    // 2. oauth + responses mode with HTTP 400 rejection
    {
      const bodies: Array<Record<string, unknown>> = [];
      const {transport} = makeProviderTransport(
        {id: 'openai', protocol: 'responses', auth: 'oauth'},
        asFetch(async (_input, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          bodies.push(parsed);
          if (bodies.length === 1) {
            return Response.json({error: {message: "Unknown parameter: 'prompt_cache_retention'."}}, {status: 400});
          }
          return responsesSseResponse(responsesMessagePayload('gpt-5.4', 'oauth-ok'));
        }),
        {tokenSource: async () => 'oauth-token-123', sanitizeErrorText: t => t, policy: allowAllPolicy},
      );

      const adapter = new ProviderAdapter(transport, 'gpt-5.4', modelInfo);
      const result = await adapter.generate(makeReq());
      expect(result.text).toBe('oauth-ok');
      expect(bodies).toHaveLength(2);
      expect(bodies[0]?.prompt_cache_retention).toBe('24h');
      expect(bodies[1]?.prompt_cache_retention).toBeUndefined();
    }
  });

  test('probeCustomProvider redacts plain and JSON-escaped apiKey on generation probe billing and validation errors', async () => {
    const secretKey = 'sk-audit-"escaped"-key-98765';
    const jsonEscapedKey = JSON.stringify(secretKey).slice(1, -1);

    const billingErr = await (async () => {
      try {
        await probeCustomProvider({
          baseURL: 'https://custom-gateway.example/v1',
          apiKey: secretKey,
          modelId: 'probe-model',
          fetch: asFetch(async url => {
            if (String(url).endsWith('/models')) {
              return Response.json({data: [{id: 'probe-model'}]});
            }
            return Response.json(
              {
                error: {
                  code: 'insufficient_quota',
                  message: `Insufficient quota for key ${secretKey} and escaped ${jsonEscapedKey}`,
                },
              },
              {status: 402},
            );
          }),
        });
        return undefined;
      } catch (error) {
        return error;
      }
    })();

    expect(billingErr).toBeInstanceOf(ProviderBillingError);
    const billingMsg = (billingErr as Error).message;
    expect(billingMsg).not.toContain(secretKey);
    expect(billingMsg).not.toContain(jsonEscapedKey);
    expect(billingMsg).toContain('[REDACTED]');

    const validationErr = await (async () => {
      try {
        await probeCustomProvider({
          baseURL: 'https://custom-gateway.example/v1',
          apiKey: secretKey,
          modelId: 'probe-model',
          fetch: asFetch(async url => {
            if (String(url).endsWith('/models')) {
              return Response.json({data: [{id: 'probe-model'}]});
            }
            return new Response(
              JSON.stringify({error: {message: `Rejected key ${secretKey} (${jsonEscapedKey}) on endpoint`}}),
              {status: 422, headers: {'content-type': 'application/json'}},
            );
          }),
        });
        return undefined;
      } catch (error) {
        return error;
      }
    })();

    expect(validationErr).toBeInstanceOf(CosmewError);
    const validationMsg = (validationErr as Error).message;
    expect(validationMsg).not.toContain(secretKey);
    expect(validationMsg).not.toContain(jsonEscapedKey);
    expect(validationMsg).toContain('[REDACTED]');

    const okProbe = await probeCustomProvider({
      baseURL: 'http://127.0.0.1:19998/v1',
      apiKey: 'sk-clean-probe-key',
      modelId: 'probe-model',
      fetch: asFetch(async url => {
        if (String(url).endsWith('/models')) return Response.json({data: [{id: 'probe-model'}]});
        const chunks = [
          {
            id: 'chatcmpl_probe',
            object: 'chat.completion.chunk',
            choices: [{index: 0, delta: {role: 'assistant', content: 'ready'}}],
          },
          {
            id: 'chatcmpl_probe',
            object: 'chat.completion.chunk',
            choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
            usage: {prompt_tokens: 10, completion_tokens: 2, total_tokens: 12},
          },
        ];
        return new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
          status: 200,
          headers: {'content-type': 'text/event-stream'},
        });
      }),
    });
    expect(providerSchema.safeParse(okProbe.provider).success).toBe(true);
  });

  test('GoogleAdcTokenProvider deduplicates concurrent refreshes, isolates caller aborts, and clears inFlight on invalidate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cosmew-audit-adc-'));
    cleanup.push(() => rmSync(dir, {recursive: true, force: true}));

    const {privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
    const pem = privateKey.export({type: 'pkcs8', format: 'pem'}).toString();
    const credFile = join(dir, 'adc.json');
    writeFileSync(
      credFile,
      JSON.stringify({
        type: 'service_account',
        client_email: 'audit-svc@example.iam.gserviceaccount.com',
        private_key: pem,
        token_uri: 'https://oauth2.googleapis.com/token',
      }),
      'utf8',
    );

    let fetchCalls = 0;
    let releaseFirstFetch = Promise.withResolvers<Response>();
    const firstFetchStarted = Promise.withResolvers<void>();
    let sharedAborted = false;

    const fetchImpl = asFetch(async (_url, init) => {
      fetchCalls++;
      const currentCall = fetchCalls;
      init?.signal?.addEventListener('abort', () => {
        if (currentCall === 1) sharedAborted = true;
      });
      if (currentCall === 1) {
        firstFetchStarted.resolve();
        return releaseFirstFetch.promise;
      }
      return Response.json({access_token: 'adc-token-v2', expires_in: 3600});
    });

    const provider = new GoogleAdcTokenProvider();
    const caller1Abort = new AbortController();
    const caller2Abort = new AbortController();

    const p1 = provider.getAccessToken({
      credentialFile: credFile,
      tokenEndpointOverride: 'http://127.0.0.1:19997/token',
      fetchImpl,
      signal: caller1Abort.signal,
    });
    const p2 = provider.getAccessToken({
      credentialFile: credFile,
      tokenEndpointOverride: 'http://127.0.0.1:19997/token',
      fetchImpl,
      signal: caller2Abort.signal,
    });

    await firstFetchStarted.promise;
    expect(fetchCalls).toBe(1);

    caller1Abort.abort();
    await expect(p1).rejects.toMatchObject({code: 'CANCELLED'});
    expect(sharedAborted).toBe(false);

    releaseFirstFetch.resolve(Response.json({access_token: 'adc-token-v1', expires_in: 3600}));
    expect(await p2).toBe('adc-token-v1');
    expect(fetchCalls).toBe(1);

    releaseFirstFetch = Promise.withResolvers<Response>();
    provider.invalidate();
    let fetchPhase2Calls = 0;
    const phase2Blocked = Promise.withResolvers<void>();
    const phase2Release = Promise.withResolvers<Response>();
    const phase2Fetch = asFetch(async () => {
      fetchPhase2Calls++;
      if (fetchPhase2Calls === 1) {
        phase2Blocked.resolve();
        return phase2Release.promise;
      }
      return Response.json({access_token: 'adc-token-after-invalidate', expires_in: 3600});
    });

    const pendingOld = provider.getAccessToken({
      credentialFile: credFile,
      tokenEndpointOverride: 'http://127.0.0.1:19997/token',
      fetchImpl: phase2Fetch,
    });
    await phase2Blocked.promise;
    provider.invalidate();

    const freshToken = await provider.getAccessToken({
      credentialFile: credFile,
      tokenEndpointOverride: 'http://127.0.0.1:19997/token',
      fetchImpl: phase2Fetch,
    });
    expect(freshToken).toBe('adc-token-after-invalidate');
    expect(fetchPhase2Calls).toBe(2);

    phase2Release.resolve(Response.json({access_token: 'adc-token-stale', expires_in: 3600}));
    expect(await pendingOld).toBe('adc-token-stale');
  });
});

describe('Wave 1 MCP fixes', () => {
  test('McpOAuthService single-flights concurrent rotating refresh tokens, isolates caller aborts, and protects rotated tokens on invalidateCredentials', async () => {
    let origin = '';
    let refreshCount = 0;
    let mcp401Count = 0;
    let currentRefresh = 'refresh-token-r0';
    let currentAccess = 'access-token-stale';
    const holdRefresh = Promise.withResolvers<void>();
    const refreshEntered = Promise.withResolvers<void>();
    const two401sSeen = Promise.withResolvers<void>();

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
          return Response.json({resource: `${origin}/mcp`, authorization_servers: [origin]});
        }
        if (url.pathname === '/.well-known/oauth-authorization-server') {
          return Response.json({
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          });
        }
        if (url.pathname === '/token') {
          const params = new URLSearchParams(await request.text());
          if (params.get('grant_type') === 'refresh_token') {
            refreshCount++;
            refreshEntered.resolve();
            await holdRefresh.promise;
            if (params.get('refresh_token') !== currentRefresh) {
              return Response.json({error: 'invalid_grant'}, {status: 400});
            }
            currentRefresh = `refresh-token-r${refreshCount}`;
            currentAccess = `access-token-r${refreshCount}`;
            return Response.json({
              access_token: currentAccess,
              refresh_token: currentRefresh,
              token_type: 'Bearer',
              expires_in: 3600,
            });
          }
          return Response.json({error: 'unsupported_grant_type'}, {status: 400});
        }
        if (url.pathname === '/mcp') {
          if (request.headers.get('authorization') !== `Bearer ${currentAccess}`) {
            mcp401Count++;
            if (mcp401Count >= 2) two401sSeen.resolve();
            return new Response(null, {
              status: 401,
              headers: {
                'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
              },
            });
          }
          if (request.method !== 'POST') return new Response(null, {status: 405});
          const rpc = (await request.json()) as {id?: number; method: string};
          if (rpc.id === undefined) return new Response(null, {status: 202});
          if (rpc.method === 'initialize') {
            return Response.json({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: {tools: {}},
                serverInfo: {name: 'oauth-singleflight', version: '1.0.0'},
              },
            });
          }
          if (rpc.method === 'tools/list') {
            return Response.json({jsonrpc: '2.0', id: rpc.id, result: {tools: []}});
          }
          return Response.json({jsonrpc: '2.0', id: rpc.id, result: {}});
        }
        return new Response(null, {status: 404});
      },
    });
    origin = server.url.origin;
    cleanup.push(() => {
      holdRefresh.resolve();
      server.stop(true);
    });

    const root = mkdtempSync(join(tmpdir(), 'cosmew-audit-oauth-'));
    cleanup.push(() => rmSync(root, {recursive: true, force: true}));
    const vault = memoryVault();
    const baseStore = new FileMcpAuthStore(root, vault);

    const endpoint = `${origin}/mcp`;
    await baseStore.write(endpoint, {
      endpoint,
      discovery: {
        authorizationServerUrl: origin,
        resourceMetadataUrl: `${origin}/.well-known/oauth-protected-resource/mcp`,
        resourceMetadata: {resource: endpoint, authorization_servers: [origin]},
        authorizationServerMetadata: {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        },
      },
      client: {
        client_id: 'audit-client-1',
        redirect_uris: [],
        token_endpoint_auth_method: 'none',
        issuer: origin,
      },
      tokens: {
        access_token: 'access-token-stale',
        refresh_token: 'refresh-token-r0',
        token_type: 'Bearer',
        expires_in: 3600,
        issuer: origin,
      },
    });
    currentAccess = 'access-token-required-after-refresh';

    const service = new McpOAuthService({
      store: baseStore,
      openURL: async () => {
        throw new Error('unexpected interactive login');
      },
    });
    const serviceA = new McpOAuthService({
      store: baseStore,
      openURL: async () => {
        throw new Error('unexpected interactive login');
      },
    });
    const serviceB = new McpOAuthService({
      store: baseStore,
      openURL: async () => {
        throw new Error('unexpected interactive login');
      },
    });

    const client1 = new McpClient({
      endpoint: new URL(endpoint),
      authProvider: service.getProvider(endpoint),
      redact: t => t,
    });
    const client2 = new McpClient({
      endpoint: new URL(endpoint),
      authProvider: service.getProvider(endpoint),
      redact: t => t,
    });
    cleanup.push(() => client1.close());
    cleanup.push(() => client2.close());

    const abort1 = new AbortController();
    const op1 = client1.listTools(abort1.signal).catch(err => ({rejected: err}));
    const op2 = client2.listTools();

    await Promise.all([refreshEntered.promise, two401sSeen.promise]);
    await new Promise(resolve => setTimeout(resolve, 25));

    abort1.abort();
    const res1 = (await op1) as {rejected?: unknown};
    expect(res1.rejected).toMatchObject({code: 'CANCELLED'});

    holdRefresh.resolve();
    expect(await op2).toEqual([]);
    expect(refreshCount).toBe(1);

    // Parallel instance already rotated tokens to r2; stale instance A calling invalidateCredentials('tokens') preserves r2.
    const providerA = serviceA.getProvider(endpoint);
    const providerB = serviceB.getProvider(endpoint);
    const tokensSeenByA = await providerA.tokens();
    expect(tokensSeenByA?.refresh_token).toBe('refresh-token-r1');

    await providerB.saveTokens({
      access_token: 'access-token-r2',
      refresh_token: 'refresh-token-r2',
      token_type: 'Bearer',
      expires_in: 3600,
      issuer: origin,
    });

    await providerA.invalidateCredentials?.('tokens');
    const storedAfterStaleInvalidate = (await baseStore.read(endpoint)) as {tokens?: {refresh_token?: string}};
    expect(storedAfterStaleInvalidate?.tokens?.refresh_token).toBe('refresh-token-r2');

    await providerB.invalidateCredentials?.('tokens');
    const storedAfterMatchingInvalidate = (await baseStore.read(endpoint)) as {tokens?: unknown};
    expect(storedAfterMatchingInvalidate?.tokens).toBeUndefined();
  });

  test('ProcessGroupStdioTransport scans every newline inside a single multi-line chunk exceeding 4 MiB', async () => {
    const transport = new ProcessGroupStdioTransport(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      process.env as Record<string, string>,
      () => {},
    );
    cleanup.push(() => transport.close());

    const errorPromise = Promise.withResolvers<Error>();
    transport.onerror = error => errorPromise.resolve(error);

    await transport.start();
    const child = (transport as unknown as {child: ChildProcessByStdio<Writable, Readable, null>}).child;
    expect(child).toBeDefined();

    const oversizePayload = 'x'.repeat(4 * 1024 * 1024 + 128);
    const singleChunk = Buffer.from(
      `{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n{"jsonrpc":"2.0","id":2,"result":"${oversizePayload}"}\n{"jsonrpc":"2.0","id":3,"result":{"ok":true}}\n`,
      'utf8',
    );
    child.stdout.emit('data', singleChunk);

    const err = await errorPromise.promise;
    expect(err.message).toContain('4 MiB');
  });

  test('McpHub always uses ProcessGroupStdioTransport on POSIX even when COSMEW_OPT_RUNTIME=off and accepts URI-only resource_link', async () => {
    if (process.platform === 'win32') return;
    const previousRuntimeFlag = process.env.COSMEW_OPT_RUNTIME;
    process.env.COSMEW_OPT_RUNTIME = 'off';
    cleanup.push(() => {
      if (previousRuntimeFlag === undefined) delete process.env.COSMEW_OPT_RUNTIME;
      else process.env.COSMEW_OPT_RUNTIME = previousRuntimeFlag;
    });

    const dir = mkdtempSync(join(tmpdir(), 'cosmew-audit-pgid-'));
    cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
    const pidFile = join(dir, 'descendant.pid');
    const serverScript = join(dir, 'mcp-stdio-server.mjs');

    writeFileSync(
      serverScript,
      `
import {spawn} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
  stdio: 'ignore',
});
writeFileSync(${JSON.stringify(pidFile)}, String(descendant.pid), 'utf8');

const rl = createInterface({input: process.stdin, crlfDelay: Infinity});
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  let result = {};
  if (msg.method === 'initialize') {
    result = {protocolVersion: '2025-03-26', capabilities: {tools: {}}, serverInfo: {name: 'pgid-srv', version: '1'}};
  } else if (msg.method === 'tools/list') {
    result = {tools: [{name: 'link_tool', description: 'returns link', inputSchema: {type: 'object'}}]};
  } else if (msg.method === 'tools/call') {
    result = {content: [{type: 'resource_link', uri: 'file:///tmp/audit-resource.txt'}]};
  }
  process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: msg.id, result}) + '\\n');
});
`,
      'utf8',
    );

    const spec: McpServerSpec = {
      name: 'pg',
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      env: {},
      enabled: true,
    };
    const hub = new McpHub([spec], {configPath: join(dir, 'mcp.json'), redact: t => t, timeoutMs: 5000});
    cleanup.push(() => hub.close());

    const snap = await hub.connect();
    expect(snap.servers[0]?.state).toBe('connected');

    const callResult = await hub.call('mcp__pg__link_tool', {});
    expect(typeof callResult === 'string' ? callResult : callResult.text).toContain('file:///tmp/audit-resource.txt');

    const descendantPid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(Number.isInteger(descendantPid) && descendantPid > 0).toBe(true);
    expect(isPidAlive(descendantPid)).toBe(true);

    await hub.close();

    const deadline = Date.now() + 3000;
    while (isPidAlive(descendantPid) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(isPidAlive(descendantPid)).toBe(false);
  });

  test('McpHub HTTP ownedSignal aborts in-flight call, resource, and prompt operations cleanly and cleans up on close', async () => {
    const methodReached = new Map<string, PromiseWithResolvers<void>>();
    const waitMethod = (method: string) => {
      const p = Promise.withResolvers<void>();
      methodReached.set(method, p);
      return p.promise;
    };
    const releasePending = Promise.withResolvers<void>();

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method !== 'POST') return new Response(null, {status: 405});
        const rpc = (await request.json()) as {id?: number; method: string};
        if (rpc.id === undefined) return new Response(null, {status: 202});
        if (rpc.method === 'initialize') {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: {tools: {}, resources: {}, prompts: {}},
              serverInfo: {name: 'http-owned-signal', version: '1.0.0'},
            },
          });
        }
        if (rpc.method === 'tools/list') {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {tools: [{name: 'slow_op', description: 'waits', inputSchema: {type: 'object'}}]},
          });
        }
        if (rpc.method === 'prompts/list') {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {prompts: [{name: 'slow_prompt', description: 'waits'}]},
          });
        }
        if (
          rpc.method === 'tools/call' ||
          rpc.method === 'resources/list' ||
          rpc.method === 'resources/templates/list' ||
          rpc.method === 'resources/read' ||
          rpc.method === 'prompts/get'
        ) {
          methodReached.get(rpc.method)?.resolve();
          await Promise.race([
            releasePending.promise,
            new Promise<void>(resolve => {
              if (request.signal.aborted) resolve();
              else request.signal.addEventListener('abort', () => resolve(), {once: true});
            }),
          ]);
          return new Response(null, {status: 499});
        }
        return Response.json({jsonrpc: '2.0', id: rpc.id, result: {}});
      },
    });
    const origin = server.url.origin;
    cleanup.push(() => {
      releasePending.resolve();
      server.stop(true);
    });

    const hub = new McpHub([{name: 'http_srv', transport: 'http', url: `${origin}/mcp`, headers: {}, enabled: true}], {
      configPath: '/tmp/cosmew-audit-http-mcp.json',
      redact: t => t,
      timeoutMs: 10_000,
    });
    cleanup.push(() => hub.close());

    const snap = await hub.connect();
    expect(snap.servers[0]?.state).toBe('connected');

    const waitAllReached = Promise.all([
      waitMethod('tools/call'),
      waitMethod('resources/list'),
      waitMethod('resources/templates/list'),
      waitMethod('resources/read'),
      waitMethod('prompts/get'),
    ]);

    const captureErr = <T>(p: Promise<T>) =>
      p.then(
        () => undefined,
        err => err,
      );
    const callP = captureErr(hub.call('mcp__http_srv__slow_op', {}));
    const listResP = captureErr(hub.listResources('http_srv'));
    const listTplP = captureErr(hub.listResourceTemplates('http_srv'));
    const readResP = captureErr(hub.readResource('http_srv', 'file:///x'));
    const getPromptP = captureErr(hub.getPrompt('mcp__http_srv__slow_prompt', {}));

    await waitAllReached;
    await hub.setEnabled('http_srv', false);

    const errors = await Promise.all([callP, listResP, listTplP, readResP, getPromptP]);
    for (const err of errors) {
      expect(err).toMatchObject({code: 'CANCELLED'});
    }

    await hub.setEnabled('http_srv', true);
    expect((await hub.reconnect('http_srv')).servers[0]?.state).toBe('connected');
    await hub.close();
  });

  test('McpClient.failOversize resets session so subsequent calls recover cleanly', async () => {
    let callAttempt = 0;
    let initializeCount = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method !== 'POST') return new Response(null, {status: 405});
        const rpc = (await request.json()) as {id?: number; method: string};
        if (rpc.id === undefined) return new Response(null, {status: 202});
        if (rpc.method === 'initialize') {
          initializeCount++;
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: {tools: {}},
              serverInfo: {name: 'oversize-recover', version: '1.0.0'},
            },
          });
        }
        if (rpc.method === 'tools/call') {
          callAttempt++;
          if (callAttempt === 1) {
            return Response.json({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {content: [{type: 'text', text: 'B'.repeat(4096)}]},
            });
          }
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {content: [{type: 'text', text: 'recovered-after-oversize'}]},
          });
        }
        return Response.json({jsonrpc: '2.0', id: rpc.id, result: {tools: []}});
      },
    });
    cleanup.push(() => server.stop(true));

    const client = new McpClient({
      endpoint: new URL(`${server.url.origin}/mcp`),
      redact: t => t,
      maxResponseBytes: 1024,
    });
    cleanup.push(() => client.close());

    await expect(client.call('echo', {})).rejects.toMatchObject({code: 'PROTOCOL'});

    const second = await client.call('echo', {});
    expect(second.text).toBe('recovered-after-oversize');
    expect(initializeCount).toBe(2);
  });

  test('clip handles edge maxima (<24, non-finite, NaN) and multi-byte UTF-8 without exceeding budget or emitting U+FFFD', () => {
    expect(clip('hello', 0)).toBe('');
    expect(clip('hello', -5)).toBe('');
    expect(clip('hello', Number.NaN)).toBe('');
    expect(clip('hello', Number.POSITIVE_INFINITY)).toBe('hello');

    for (const maximum of [1, 3, 10, 20, 23, 24.8, 31]) {
      for (const sample of [
        'hello world this is a test',
        '😀😀😀😀😀😀😀😀',
        'Xin chào thế giới tiếng Việt kiểm tra UTF-8',
      ]) {
        const clipped = clip(sample, maximum);
        const expectedBudget = Math.floor(maximum);
        expect(Buffer.byteLength(clipped, 'utf8')).toBeLessThanOrEqual(expectedBudget);
        expect(clipped.includes('\ufffd')).toBe(false);
      }
    }
    expect(clip('😀😀😀😀', 10)).toBe('😀😀');
    expect(clip('short', 20)).toBe('short');
  });
});

void (undefined as unknown as McpAuthStore);
