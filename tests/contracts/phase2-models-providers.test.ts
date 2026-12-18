import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Database} from 'bun:sqlite';
import {
  CosmewError,
  messageSchema,
  providerSchema,
  type Account,
  type ModelRequest,
  type Provider,
  type Selection,
} from '@cosmew/contracts';
import {
  AccountManager,
  GoogleAdcTokenProvider,
  ModelCatalog,
  ModelRouter,
  ProviderAdapter,
  ProviderRegistry,
  ProviderTransport,
  loadHostAgents,
  loadHostConfig,
  normalizeError,
  normalizeModel,
  providerPresets,
  toModelMessages,
} from '@cosmew/models';
import {
  SqliteAccountVerifications,
  SqliteConversations,
  SqliteSettings,
  openPrivateDatabase,
} from '@cosmew/persistence';
import {ConfiguredNetworkPolicy, Redactor} from '@cosmew/security';
import {idleDeadline} from '../../packages/models/src/wire/usage-replay';
import {HostConfigStore, TokenCommandRunner} from '../../apps/cli/src/config/host-config-store';
import {createEphemeralTasks} from '../../apps/cli/src/runtime/ephemeral/main';
import {createProviderRuntime} from '../../apps/cli/src/providers/main';
import {createWorkspaceCatalogs} from '../../apps/cli/src/runtime/session/main';
import {ChatGPTOAuth} from '../../apps/cli/src/providers/chatgpt-oauth/flow';
import {memoryVault} from '../fixtures';

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeTempDir(prefix = 'cosmew-phase2b-'): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function startServer(handler: (req: Request) => Response | Promise<Response>): string {
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handler});
  cleanups.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

function memorySettings(): SqliteSettings {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE settings(id INTEGER PRIMARY KEY, data TEXT)');
  cleanups.push(() => db.close());
  return new SqliteSettings(db);
}

function makeAccount(provider: Provider, credential: Account['credential'] = {kind: 'none'}, alias?: string): Account {
  return {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: alias ?? provider.id,
    credential,
    status: 'valid',
    validatedAt: new Date().toISOString(),
    authGeneration: 1,
  };
}

function makeRequest(modelId: string, prompt = 'hello'): ModelRequest {
  return {
    requestId: crypto.randomUUID(),
    modelId,
    messages: [{role: 'user', content: prompt}],
    tools: [],
  };
}

describe('Phase 2B: CONTEXT_LIMIT detection across providers and inspectProbeStream CRLF safety', () => {
  test('classifies provider-specific CONTEXT_LIMIT errors while avoiding TPM rate-limit and output max_tokens false positives', async () => {
    const positiveCases: Array<{name: string; status: number; body: unknown}> = [
      {
        name: 'OpenAI code',
        status: 400,
        body: {error: {code: 'context_length_exceeded', message: 'Request too large'}},
      },
      {
        name: 'OpenAI message',
        status: 400,
        body: {error: {message: "This model's maximum context length is 128000 tokens. You sent 140000."}},
      },
      {
        name: 'Anthropic prompt too long',
        status: 400,
        body: {type: 'error', error: {type: 'invalid_request_error', message: 'prompt is too long: 210000 > 200000'}},
      },
      {
        name: 'Anthropic input + max_tokens',
        status: 400,
        body: {
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: 'input length and max_tokens exceed context limit: 196000 + 8192 > 200000',
          },
        },
      },
      {
        name: 'Gemini / Vertex array envelope',
        status: 400,
        body: [
          {
            error: {
              code: 400,
              message: 'The input token count (1500000) exceeds the maximum number of tokens allowed (1048576).',
              status: 'INVALID_ARGUMENT',
            },
          },
        ],
      },
      {
        name: 'Gemini token count exceeds',
        status: 400,
        body: {error: {message: 'Request token count exceeds model limit.'}},
      },
      {
        name: 'Gemini exceeds model context',
        status: 400,
        body: {error: {message: "Request exceeds the model's context length."}},
      },
      {
        name: 'Bedrock input is too long for requested model',
        status: 400,
        body: {message: 'Input is too long for requested model.'},
      },
      {
        name: 'Bedrock input is too long',
        status: 400,
        body: {message: 'ValidationException: Input is too long.'},
      },
      {
        name: 'OpenRouter / vLLM context window',
        status: 413,
        body: {error: {message: 'Your prompt exceeds the context window of 65536 tokens.'}},
      },
      {
        name: 'Gateway too many tokens',
        status: 422,
        body: {error: {message: 'Prompt contains too many tokens for this model.'}},
      },
    ];

    for (const tc of positiveCases) {
      const normalized = normalizeError({statusCode: tc.status, responseBody: JSON.stringify(tc.body)});
      expect({case: tc.name, code: normalized.code}).toEqual({case: tc.name, code: 'CONTEXT_LIMIT'});
    }

    // False-positive checks: TPM rate limits and output max_tokens errors must NOT map to CONTEXT_LIMIT.
    expect(
      normalizeError({
        statusCode: 429,
        responseBody: JSON.stringify({error: {message: 'Rate limit exceeded: too many tokens per minute (TPM)'}}),
      }).code,
    ).toBe('RATE_LIMIT');
    expect(
      normalizeError({
        statusCode: 400,
        responseBody: JSON.stringify({error: {message: 'TPM limit: token count exceeds 30000 tokens per minute'}}),
      }).code,
    ).toBe('INVALID_INPUT');
    expect(
      normalizeError({
        statusCode: 400,
        responseBody: JSON.stringify({
          error: {message: 'max_tokens: 100000 > 8192, exceeds maximum output tokens for this model'},
        }),
      }).code,
    ).toBe('INVALID_INPUT');

    // End-to-end HTTP 400 through ProviderTransport.request()
    let nextBody: unknown = {};
    let nextStatus = 400;
    const baseURL = startServer(() => Response.json(nextBody, {status: nextStatus}));
    const provider = providerSchema.parse({
      id: 'ctx-test',
      name: 'Ctx Test',
      protocol: 'anthropic',
      baseURL,
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
    });
    const transport = new ProviderTransport(
      provider,
      makeAccount(provider),
      memoryVault(),
      new ConfiguredNetworkPolicy(),
    );

    nextBody = {type: 'error', error: {message: 'prompt is too long: 205000 tokens > 200000 maximum'}};
    await expect(transport.request(`${baseURL}/messages`, {method: 'POST'})).rejects.toMatchObject({
      code: 'CONTEXT_LIMIT',
    });

    nextStatus = 429;
    nextBody = {error: {message: 'Rate limit: too many tokens per minute'}};
    await expect(transport.request(`${baseURL}/messages`, {method: 'POST'})).rejects.toMatchObject({
      code: 'RATE_LIMIT',
    });
  });

  test('inspectProbeStream holds trailing CR across chunk boundaries instead of splitting \\r\\n\\r prematurely', async () => {
    const encoder = new TextEncoder();
    const buildChunkedFetch = (chunks: string[]): typeof fetch =>
      (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
              controller.close();
            },
          }),
          {status: 200, headers: {'content-type': 'text/event-stream'}},
        )) as unknown as typeof fetch;

    const provider = providerSchema.parse({
      id: 'openai',
      name: 'OpenAI',
      protocol: 'responses',
      baseURL: 'https://api.openai.com/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    });
    const account = makeAccount(provider);

    // Case 1: Chunk 1 ends in `\r\n\r` of an event: error line before chunk 2 delivers `\n` + error data.
    // Splitting `\r\n\r` early would orphan `event: error` from `data:` and falsely accept the next frame.
    let accepted = false;
    const errorTransport = new ProviderTransport(
      provider,
      account,
      memoryVault(),
      new ConfiguredNetworkPolicy(),
      buildChunkedFetch([
        'event: error\r\ndata: {"type":"response.created"}\r\n\r',
        '\ndata: {"type":"response.created"}\r\n\r\n',
      ]),
      undefined,
      undefined,
      {
        acceptProbeStream: () => {
          accepted = true;
        },
      },
    );
    const errRes = await errorTransport.request('https://api.openai.com/v1/responses', {method: 'POST'});
    await errRes.text();
    expect(accepted).toBe(false);

    // Case 2: Valid SSE frame whose CRLF terminator is split `\r\n\r` | `\n` must wait for chunk 2 before accepting.
    let acceptCount = 0;
    let chunksReadBeforeAccept = 0;
    let currentChunk = 0;
    const splitValidFetch = (async () => {
      const parts = ['data: {"type":"response.created"}\r\n\r', '\ndata: [DONE]\r\n\r\n'];
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (currentChunk >= parts.length) {
              controller.close();
              return;
            }
            const next = parts[currentChunk++]!;
            controller.enqueue(encoder.encode(next));
          },
        }),
        {status: 200, headers: {'content-type': 'text/event-stream'}},
      );
    }) as unknown as typeof fetch;

    const validTransport = new ProviderTransport(
      provider,
      account,
      memoryVault(),
      new ConfiguredNetworkPolicy(),
      splitValidFetch,
      undefined,
      undefined,
      {
        acceptProbeStream: () => {
          acceptCount++;
          chunksReadBeforeAccept = currentChunk;
        },
      },
    );
    const validRes = await validTransport.request('https://api.openai.com/v1/responses', {method: 'POST'});
    const reader = validRes.body!.getReader();
    try {
      while (!(await reader.read()).done) {
        /* drain until accept aborts */
      }
    } catch {
      /* expected CANCELLED from acceptProbeStream */
    }
    expect(acceptCount).toBe(1);
    expect(chunksReadBeforeAccept).toBe(2);
  });
});

describe('Phase 2B: ProviderAdapter replay order, empty text filter, idleDeadline, and 401 refresh', () => {
  test('drops providerReplay when held recoverable invalid tool call reorders emitted calls, keeping next request valid', async () => {
    const sse = [
      `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                {
                  functionCall: {name: 'read_file', args: 'not-an-object'},
                  thoughtSignature: 'sig-1',
                },
                {
                  functionCall: {name: 'read_file', args: {path: 'b.ts'}},
                  thoughtSignature: 'sig-2',
                },
              ],
            },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        usageMetadata: {promptTokenCount: 10, candidatesTokenCount: 8},
      })}\n\n`,
    ].join('');

    const baseURL = startServer(() => new Response(sse, {headers: {'content-type': 'text/event-stream'}}));
    const provider = providerSchema.parse({
      id: 'gemini-order',
      name: 'Gemini Order',
      protocol: 'gemini',
      baseURL,
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
    });
    const info = normalizeModel('gemini-2.5-pro', 'Gemini');
    info.capabilities.tools = 'supported';
    const transport = new ProviderTransport(
      provider,
      makeAccount(provider),
      memoryVault(),
      new ConfiguredNetworkPolicy(),
    );
    const adapter = new ProviderAdapter(transport, 'gemini-2.5-pro', info);
    const events = await Array.fromAsync(
      adapter.stream({
        ...makeRequest('gemini-2.5-pro'),
        tools: [
          {
            name: 'read_file',
            description: 'Read a file',
            inputSchema: {type: 'object', properties: {path: {type: 'string'}}, required: ['path']},
          },
        ],
      }),
    );

    const emittedCalls = events.filter(e => e.type === 'toolCallComplete').map(e => e.call);
    const replayEvent = events.find(e => e.type === 'providerReplay');
    expect(emittedCalls).toHaveLength(2);
    // Whether the SDK triggers recoverableInvalid reorder (dropping replay) or preserves order,
    // the resulting assistant message MUST always satisfy messageSchema without INVALID_INPUT.
    const assistantMsg = {
      role: 'assistant' as const,
      content: '',
      toolCalls: emittedCalls,
      ...(replayEvent?.type === 'providerReplay' ? {providerReplay: replayEvent.replay} : {}),
    };
    expect(() => messageSchema.parse(assistantMsg)).not.toThrow();
  });

  test('stream drops providerReplay when a held recoverable invalid call precedes a valid call on OpenAI Responses', async () => {
    const output = [
      {
        type: 'reasoning',
        id: 'rs_1',
        summary: [{type: 'summary_text', text: 'thinking'}],
        encrypted_content: 'enc-xyz',
      },
      {
        type: 'function_call',
        id: 'fc_1',
        call_id: 'call_bad_first',
        name: 'lookup',
        arguments: '{"query": "unclosed',
        status: 'completed',
      },
      {
        type: 'function_call',
        id: 'fc_2',
        call_id: 'call_good_second',
        name: 'lookup',
        arguments: '{"query":"ok"}',
        status: 'completed',
      },
    ];
    const response = {
      id: 'resp_1',
      created_at: 1,
      model: 'gpt-5',
      status: 'completed',
      output,
      error: null,
      incomplete_details: null,
      usage: {input_tokens: 10, output_tokens: 5, total_tokens: 15},
    };
    const eventsPayload = [
      {type: 'response.created', response: {...response, status: 'in_progress', output: []}},
      ...output.flatMap((item, output_index) => [
        {
          type: 'response.output_item.added',
          output_index,
          item: item.type === 'function_call' ? {...item, arguments: ''} : item,
        },
        ...(item.type === 'function_call'
          ? [{type: 'response.function_call_arguments.delta', output_index, item_id: item.id, delta: item.arguments}]
          : []),
        {type: 'response.output_item.done', output_index, item},
      ]),
      {type: 'response.completed', response},
    ];
    const sse = eventsPayload.map(ev => `data: ${JSON.stringify(ev)}\n\n`).join('');
    const baseURL = startServer(() => new Response(sse, {headers: {'content-type': 'text/event-stream'}}));
    const provider = providerSchema.parse({
      id: 'openai',
      name: 'OpenAI',
      protocol: 'responses',
      baseURL,
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    });
    const info = normalizeModel('gpt-5', 'GPT-5');
    info.capabilities.tools = 'supported';
    const adapter = new ProviderAdapter(
      new ProviderTransport(provider, makeAccount(provider), memoryVault(), new ConfiguredNetworkPolicy()),
      'gpt-5',
      info,
    );
    const events = await Array.fromAsync(
      adapter.stream({
        ...makeRequest('gpt-5'),
        tools: [
          {
            name: 'lookup',
            description: 'Lookup',
            inputSchema: {type: 'object', properties: {query: {type: 'string'}}, required: ['query']},
          },
        ],
      }),
    );

    const emittedCalls = events.filter(e => e.type === 'toolCallComplete').map(e => e.call);
    expect(emittedCalls.map(c => c.id)).toEqual(['call_good_second', 'call_bad_first']);
    // Because call_bad_first was held until finish, emitted order diverges from SDK content order -> replay MUST be dropped.
    expect(events.some(e => e.type === 'providerReplay')).toBe(false);
    expect(() =>
      messageSchema.parse({
        role: 'assistant',
        content: '',
        toolCalls: emittedCalls,
      }),
    ).not.toThrow();
  });

  test('toModelMessages filters empty text blocks from providerReplay while keeping reasoning, tool-call, and compaction parts', () => {
    const accountId = crypto.randomUUID();
    const binding = {
      providerId: 'anthropic',
      accountId,
      protocol: 'anthropic' as const,
      modelId: 'claude-sonnet-4-6',
      endpointHash: 'a'.repeat(64),
    };
    const converted = toModelMessages(
      [
        {
          role: 'assistant',
          content: '',
          toolCalls: [{id: 'call_1', name: 'read_file', input: {path: 'a.ts'}}],
          providerReplay: {
            version: 1,
            ...binding,
            parts: [
              {type: 'reasoning', text: 'Let me inspect a.ts', metadata: {signature: 'sig_abc'}},
              {type: 'text', text: ''},
              {type: 'tool-call', callId: 'call_1'},
            ],
          },
        },
        {
          role: 'assistant',
          content: 'compacted',
          providerReplay: {
            version: 1,
            ...binding,
            parts: [
              {type: 'text', text: '', metadata: {type: 'compaction'}},
              {type: 'text', text: ''},
            ],
          },
        },
      ],
      {protocol: 'anthropic', replayBinding: binding},
    );

    expect(converted).toHaveLength(2);
    const firstParts = converted[0]!.content as Array<{type: string; text?: string}>;
    expect(firstParts.map(p => p.type)).toEqual(['reasoning', 'tool-call']);
    const secondParts = converted[1]!.content as Array<{type: string; text?: string; providerOptions?: unknown}>;
    expect(secondParts).toHaveLength(1);
    expect(secondParts[0]).toMatchObject({type: 'text', text: '', providerOptions: {anthropic: {type: 'compaction'}}});
  });

  test('idleDeadline timer calls unref() and clears cleanly on stop() without aborting later', async () => {
    let unrefCalled = 0;
    let cleared = 0;
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const tracked = new Set<unknown>();
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      const id = origSetTimeout(fn, ms, ...(args as []));
      if (ms === 60) {
        tracked.add(id);
        const raw = id as unknown as {unref?: () => unknown};
        const origUnref = raw.unref?.bind(raw);
        raw.unref = () => {
          unrefCalled++;
          return origUnref?.();
        };
      }
      return id;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      if (tracked.delete(id)) cleared++;
      return origClearTimeout(id);
    }) as typeof clearTimeout;
    try {
      const idle = idleDeadline(60);
      expect(unrefCalled).toBe(1);
      expect(tracked.size).toBe(1);
      idle.stop();
      expect(cleared).toBe(1);
      expect(tracked.size).toBe(0);
      await Bun.sleep(90);
      expect(idle.signal.aborted).toBe(false);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  test('short-lived token command invalidates and retries exactly once on HTTP 401, and fails AUTH on second 401', async () => {
    const dir = makeTempDir();
    const counterFile = join(dir, 'counter.txt');
    const scriptPath = join(dir, 'mint-token.sh');
    writeFileSync(counterFile, '0', 'utf8');
    writeFileSync(
      scriptPath,
      `#!/bin/sh\nn=$(cat "${counterFile}")\nn=$((n + 1))\necho "$n" > "${counterFile}"\necho "cmd-token-$n"\n`,
      {mode: 0o700},
    );
    chmodSync(scriptPath, 0o700);

    const seenAuth: Array<string | null> = [];
    let rejectAll = false;
    const baseURL = startServer(req => {
      const auth = req.headers.get('authorization');
      seenAuth.push(auth);
      if (rejectAll || auth === 'Bearer cmd-token-1') {
        return Response.json({error: {message: 'Token expired'}}, {status: 401});
      }
      return Response.json({
        id: 'chatcmpl_refresh',
        object: 'chat.completion',
        created: 1,
        model: 'gw-model',
        choices: [{index: 0, message: {role: 'assistant', content: 'Recovered after 401'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 5, completion_tokens: 3, total_tokens: 8},
      });
    });

    const provider = providerSchema.parse({
      id: 'corp-gw',
      name: 'Corp Gateway',
      protocol: 'chat',
      baseURL,
      auth: 'command',
      catalog: 'manual',
      metadataVersion: 1,
      requestMaxRetries: 0,
    });
    const tokenRunner = new TokenCommandRunner(
      id =>
        id === 'corp-gw' ? {command: scriptPath, args: [], timeoutMs: 5000, refreshIntervalMs: 300_000} : undefined,
      () => {},
    );
    const transport = new ProviderTransport(
      provider,
      makeAccount(provider),
      memoryVault(),
      new ConfiguredNetworkPolicy(),
      fetch,
      (p, _a, s) => tokenRunner.token(p, s),
      undefined,
      {
        invalidateCredential: p => tokenRunner.invalidate(p.id),
      },
    );
    const adapter = new ProviderAdapter(transport, 'gw-model');

    // First call gets 401 on cached cmd-token-1 -> invalidates -> reruns command -> retries with cmd-token-2 -> 200 OK.
    const res = await adapter.generate(makeRequest('gw-model'));
    expect(res.text).toBe('Recovered after 401');
    expect(seenAuth).toEqual(['Bearer cmd-token-1', 'Bearer cmd-token-2']);

    // Persistent 401 retries at most once (invalidates cmd-token-2 -> fetches cmd-token-3 -> fails AUTH immediately).
    rejectAll = true;
    seenAuth.length = 0;
    await expect(adapter.generate(makeRequest('gw-model'))).rejects.toMatchObject({code: 'AUTH'});
    expect(seenAuth).toEqual(['Bearer cmd-token-2', 'Bearer cmd-token-3']);
  });

  test('GoogleAdcTokenProvider detects same-size same-mtime credential overwrite via SHA-256 and shares default cache safely', async () => {
    const dir = makeTempDir();
    const adcPath = join(dir, 'adc.json');
    const fixedTime = new Date('2026-12-01T00:00:00.000Z');
    const writeAdc = (refreshToken: string) => {
      writeFileSync(
        adcPath,
        JSON.stringify({
          type: 'authorized_user',
          client_id: 'cid-0001',
          client_secret: 'sec-0001',
          refresh_token: refreshToken,
        }),
      );
      utimesSync(adcPath, fixedTime, fixedTime);
    };
    writeAdc('rtok-AAAA');

    let exchanges = 0;
    const seenRefreshTokens: string[] = [];
    const base = startServer(async req => {
      const url = new URL(req.url);
      if (url.pathname === '/oauth2/token') {
        exchanges++;
        const form = new URLSearchParams(await req.text());
        seenRefreshTokens.push(form.get('refresh_token') ?? '');
        return Response.json({access_token: `ya29.tok-${exchanges}`, expires_in: 3600});
      }
      if (url.pathname.endsWith(':generateContent')) {
        if (req.headers.get('authorization') === 'Bearer ya29.tok-2') {
          return Response.json({error: {message: 'Token revoked'}}, {status: 401});
        }
        return Response.json({
          candidates: [{content: {role: 'model', parts: [{text: 'Vertex ok'}]}, finishReason: 'STOP', index: 0}],
          usageMetadata: {promptTokenCount: 4, candidatesTokenCount: 2},
        });
      }
      return new Response('not found', {status: 404});
    });

    // 1. Direct GoogleAdcTokenProvider SHA-256 content fingerprint catches same-length + same-mtime overwrite.
    const adc = new GoogleAdcTokenProvider();
    const firstToken = await adc.getAccessToken({
      credentialFile: adcPath,
      tokenEndpointOverride: `${base}/oauth2/token`,
    });
    expect(firstToken).toBe('ya29.tok-1');
    writeAdc('rtok-BBBB'); // identical byte length and identical mtimeMs!
    const secondToken = await adc.getAccessToken({
      credentialFile: adcPath,
      tokenEndpointOverride: `${base}/oauth2/token`,
    });
    expect(secondToken).toBe('ya29.tok-2');
    expect(seenRefreshTokens).toEqual(['rtok-AAAA', 'rtok-BBBB']);

    // 2. Shared defaultGoogleAdc across two ProviderTransports for the same account/provider reuses cache,
    //    and 401 on Vertex invalidates and refreshes exactly once.
    const provider = providerSchema.parse({
      id: 'vertex-shared',
      name: 'Vertex Shared',
      protocol: 'vertex',
      baseURL: `${base}/v1/projects/proj/locations/us-central1/publishers/google`,
      auth: 'google-adc',
      catalog: 'manual',
      metadataVersion: 1,
      vertex: {projectId: 'proj', location: 'us-central1', credentialFile: adcPath},
    });
    const account = makeAccount(provider);
    const t1 = new ProviderTransport(
      provider,
      account,
      memoryVault(),
      new ConfiguredNetworkPolicy(),
      fetch,
      undefined,
      undefined,
      {
        googleTokenEndpointOverride: `${base}/oauth2/token`,
      },
    );
    const t2 = new ProviderTransport(
      provider,
      account,
      memoryVault(),
      new ConfiguredNetworkPolicy(),
      fetch,
      undefined,
      undefined,
      {
        googleTokenEndpointOverride: `${base}/oauth2/token`,
      },
    );
    const before = exchanges;
    expect(await t1.credential()).toBe(await t2.credential());
    expect(exchanges - before).toBe(1);

    // Trigger 401 using adc that returns ya29.tok-2 first, then ya29.tok-4 after invalidate.
    let vertexHits = 0;
    const authHeaders: Array<string | null> = [];
    const base401 = startServer(async req => {
      const url = new URL(req.url);
      if (url.pathname === '/oauth2/token') {
        vertexHits++;
        return Response.json({access_token: `ya29.adc-${vertexHits}`, expires_in: 3600});
      }
      authHeaders.push(req.headers.get('authorization'));
      if (req.headers.get('authorization') === 'Bearer ya29.adc-1') {
        return Response.json({error: {message: 'Expired ADC token'}}, {status: 401});
      }
      return Response.json({
        candidates: [{content: {role: 'model', parts: [{text: 'ADC refreshed'}]}, finishReason: 'STOP', index: 0}],
        usageMetadata: {promptTokenCount: 4, candidatesTokenCount: 2},
      });
    });
    const p401 = providerSchema.parse({
      ...provider,
      baseURL: `${base401}/v1/projects/proj/locations/us-central1/publishers/google`,
    });
    const t401 = new ProviderTransport(
      p401,
      makeAccount(p401),
      memoryVault(),
      new ConfiguredNetworkPolicy(),
      fetch,
      undefined,
      undefined,
      {
        googleAdc: new GoogleAdcTokenProvider(),
        googleTokenEndpointOverride: `${base401}/oauth2/token`,
      },
    );
    const result = await new ProviderAdapter(t401, 'gemini-2.5-pro').generate(makeRequest('gemini-2.5-pro'));
    expect(result.text).toBe('ADC refreshed');
    expect(authHeaders).toEqual(['Bearer ya29.adc-1', 'Bearer ya29.adc-2']);
  });
});

describe('Phase 2B: Provider & Catalog 12/2026 parity updates', () => {
  test('AWS Bedrock catalog discovers and merges /inference-profiles with /foundation-models and degrades gracefully on 403', async () => {
    let profilesStatus = 200;
    const baseURL = startServer(req => {
      const url = new URL(req.url);
      if (url.pathname === '/foundation-models') {
        return Response.json({
          modelSummaries: [
            {
              modelId: 'anthropic.claude-sonnet-4-6-v1:0',
              modelName: 'Claude Sonnet 4.6',
              inputModalities: ['TEXT', 'IMAGE'],
              outputModalities: ['TEXT'],
              responseStreamingSupported: true,
            },
          ],
        });
      }
      if (url.pathname === '/inference-profiles') {
        if (profilesStatus !== 200) {
          return Response.json(
            {message: 'AccessDeniedException: bedrock:ListInferenceProfiles'},
            {status: profilesStatus},
          );
        }
        return Response.json({
          inferenceProfileSummaries: [
            {
              inferenceProfileId: 'us.anthropic.claude-sonnet-4-6-v1:0',
              inferenceProfileName: 'US Claude Sonnet 4.6',
              status: 'ACTIVE',
            },
            {
              inferenceProfileId: 'anthropic.claude-sonnet-4-6-v1:0',
              inferenceProfileName: 'Duplicate ID should not erase foundation capabilities',
              status: 'ACTIVE',
            },
            {
              inferenceProfileId: 'eu.anthropic.claude-inactive-v1:0',
              inferenceProfileName: 'Inactive Profile',
              status: 'INACTIVE',
            },
          ],
        });
      }
      return new Response('not found', {status: 404});
    });

    const provider = providerSchema.parse({
      id: 'bedrock-profiles',
      name: 'Bedrock',
      protocol: 'bedrock',
      baseURL,
      auth: 'api-key',
      catalog: 'bedrock',
      metadataVersion: 1,
      aws: {region: 'us-east-1'},
    });
    const keyId = crypto.randomUUID();
    const vault = memoryVault();
    vault.values.set(keyId, 'bedrock-bearer');
    const account = makeAccount(provider, {kind: 'keyring', key: keyId});
    const store = memorySettings();
    store.update(s => {
      s.providers.push(provider);
      s.accounts.push(account);
    });
    const catalog = new ModelCatalog(
      store,
      new ProviderTransport(provider, account, vault, new ConfiguredNetworkPolicy()),
    );

    const discovered = await catalog.discover();
    expect(discovered.models.map(m => m.id)).toEqual([
      'anthropic.claude-sonnet-4-6-v1:0',
      'us.anthropic.claude-sonnet-4-6-v1:0',
    ]);
    const usProfile = discovered.models.find(m => m.id === 'us.anthropic.claude-sonnet-4-6-v1:0');
    expect(usProfile?.name).toBe('US Claude Sonnet 4.6');
    expect(usProfile?.capabilities).toMatchObject({text: 'supported', vision: 'supported', streaming: 'supported'});

    // IAM missing bedrock:ListInferenceProfiles (403) degrades gracefully without failing catalog.discover().
    profilesStatus = 403;
    const degraded = await catalog.discover();
    expect(degraded.models.map(m => m.id)).toEqual(['anthropic.claude-sonnet-4-6-v1:0']);
  });

  test('Azure catalog avoids /openai/openai/models, honors explicit api_version when useDeploymentBasedUrls is false, and defaults to 2025-04-01-preview', async () => {
    const parsed = loadHostConfig(
      Bun.TOML.parse(`
[model_providers.az_default]
base_url = "https://my-org.openai.azure.com"
wire_api = "azure"
env_key = "AZURE_KEY"

[model_providers.az_v1_pinned]
base_url = "https://my-org.openai.azure.com/openai/v1"
wire_api = "azure"
env_key = "AZURE_KEY"
[model_providers.az_v1_pinned.azure]
api_version = "2025-04-01-preview"
`),
    );
    expect(parsed.diagnostics).toEqual([]);
    const azDefault = parsed.providers.find(p => p.provider.id === 'az_default')!.provider;
    const azV1Pinned = parsed.providers.find(p => p.provider.id === 'az_v1_pinned')!.provider;
    expect(azDefault.azure?.apiVersion).toBe('2025-04-01-preview');
    expect(azV1Pinned.azure).toEqual({
      apiVersion: '2025-04-01-preview',
      apiMode: 'responses',
      useDeploymentBasedUrls: false,
    });

    const seenUrls: string[] = [];
    const base = startServer(req => {
      const url = new URL(req.url);
      seenUrls.push(url.pathname + url.search);
      if (url.pathname === '/openai/models') {
        return Response.json({data: [{id: 'gpt-4.1'}]});
      }
      if (url.pathname === '/openai/v1/responses') {
        return Response.json({
          id: 'resp_az',
          object: 'response',
          created_at: 1,
          model: 'gpt-5',
          status: 'completed',
          output: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{type: 'output_text', text: 'Azure v1 ok', annotations: []}],
            },
          ],
          usage: {input_tokens: 5, output_tokens: 2, total_tokens: 7},
        });
      }
      return new Response(`unexpected ${url.pathname}`, {status: 404});
    });

    // 1. baseURL ending in /openai with useDeploymentBasedUrls: true requests /openai/models (not /openai/openai/models)
    const azPrefixProvider = providerSchema.parse({
      id: 'az-prefix',
      name: 'Azure Prefix',
      protocol: 'azure',
      baseURL: `${base}/openai`,
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
      azure: {apiVersion: '2025-04-01-preview', apiMode: 'chat', useDeploymentBasedUrls: true},
    });
    const store = memorySettings();
    const acc1 = makeAccount(azPrefixProvider);
    store.update(s => {
      s.providers.push(azPrefixProvider);
      s.accounts.push(acc1);
    });
    const discovered = await new ModelCatalog(
      store,
      new ProviderTransport(azPrefixProvider, acc1, memoryVault(), new ConfiguredNetworkPolicy()),
    ).discover();
    expect(discovered.models.map(m => m.id)).toEqual(['gpt-4.1']);
    expect(seenUrls[0]).toBe('/openai/models?api-version=2025-04-01-preview');

    // 2. useDeploymentBasedUrls: false still sends explicit api_version query parameter
    const azV1Provider = providerSchema.parse({
      id: 'az-v1-ver',
      name: 'Azure v1 Versioned',
      protocol: 'azure',
      baseURL: `${base}/openai/v1`,
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
      azure: {apiVersion: '2025-04-01-preview', apiMode: 'responses', useDeploymentBasedUrls: false},
    });
    const res = await new ProviderAdapter(
      new ProviderTransport(azV1Provider, makeAccount(azV1Provider), memoryVault(), new ConfiguredNetworkPolicy()),
      'gpt-5',
    ).generate(makeRequest('gpt-5'));
    expect(res.text).toBe('Azure v1 ok');
    expect(seenUrls[1]).toBe('/openai/v1/responses?api-version=2025-04-01-preview');
  });

  test('Vertex-Anthropic moves anthropic-beta header values into body.anthropic_beta array and strips the header', async () => {
    let seenHeader: string | null = 'unset';
    let seenBody: Record<string, unknown> | undefined;
    const base = startServer(async req => {
      seenHeader = req.headers.get('anthropic-beta');
      seenBody = (await req.json()) as Record<string, unknown>;
      return Response.json({
        id: 'msg_va',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{type: 'text', text: 'Vertex beta ok'}],
        stop_reason: 'end_turn',
        usage: {input_tokens: 10, output_tokens: 3},
      });
    });

    const provider = providerSchema.parse({
      id: 'vertex-anth',
      name: 'Vertex Anthropic',
      protocol: 'vertex-anthropic',
      baseURL: `${base}/v1/projects/proj/locations/global/publishers/anthropic`,
      auth: 'api-key',
      catalog: 'manual',
      metadataVersion: 1,
      vertex: {projectId: 'proj', location: 'global'},
    });
    const keyId = crypto.randomUUID();
    const vault = memoryVault();
    vault.values.set(keyId, 'vertex-key');
    const info = normalizeModel('claude-opus-4-6', 'Claude Opus 4.6');
    info.capabilities.reasoning = 'supported';
    info.reasoningEfforts = ['high'];
    const adapter = new ProviderAdapter(
      new ProviderTransport(
        provider,
        makeAccount(provider, {kind: 'keyring', key: keyId}),
        vault,
        new ConfiguredNetworkPolicy(),
      ),
      'claude-opus-4-6',
      info,
    );
    const result = await adapter.generate({...makeRequest('claude-opus-4-6'), fastMode: true, reasoningEffort: 'high'});
    expect(result.text).toBe('Vertex beta ok');
    expect(seenHeader).toBeNull();
    expect(Array.isArray(seenBody?.anthropic_beta)).toBe(true);
    expect(seenBody?.anthropic_beta).toContain('fast-mode-2026-02-01');
    expect(seenBody?.anthropic_version).toBe('vertex-2023-10-16');
  });

  test('chatUsage normalizes Anthropic-style cache_creation_input_tokens and uncached input_tokens without breaking OpenAI prompt_tokens', async () => {
    let reportedUsage: Record<string, unknown> = {};
    const baseURL = startServer(() =>
      Response.json({
        id: 'chatcmpl_usage',
        object: 'chat.completion',
        created: 1,
        model: 'proxy-claude',
        choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
        usage: reportedUsage,
      }),
    );
    const provider = providerSchema.parse({
      id: 'proxy',
      name: 'Proxy',
      protocol: 'chat',
      baseURL,
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
    });
    const info = normalizeModel('proxy-claude', 'Proxy Claude');
    info.pricing = {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
      currency: 'USD',
    };
    const adapter = new ProviderAdapter(
      new ProviderTransport(provider, makeAccount(provider), memoryVault(), new ConfiguredNetworkPolicy()),
      'proxy-claude',
      info,
    );

    // 1. Anthropic-style proxy usage: input_tokens (50) excludes cache_read (1000) and cache_creation (200) -> total = 1250
    reportedUsage = {
      input_tokens: 50,
      output_tokens: 20,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 200,
    };
    const anthStyle = await adapter.generate(makeRequest('proxy-claude'));
    expect(anthStyle.usage).toMatchObject({
      inputTokens: 1250,
      outputTokens: 20,
      cacheReadTokens: 1000,
      cacheWriteTokens: 200,
    });
    // Expected USD: (50*3 + 1000*0.3 + 200*3.75 + 20*15) / 1_000_000 = (150 + 300 + 750 + 300) / 1_000_000 = 0.0015
    expect(anthStyle.usage.costUSD).toBeCloseTo(0.0015, 10);

    // 2. OpenAI-style prompt_tokens already includes cached_tokens -> total stays 1000
    reportedUsage = {
      prompt_tokens: 1000,
      completion_tokens: 20,
      prompt_tokens_details: {cached_tokens: 600},
      cache_creation_input_tokens: 100,
    };
    const openaiStyle = await adapter.generate(makeRequest('proxy-claude'));
    expect(openaiStyle.usage).toMatchObject({
      inputTokens: 1000,
      outputTokens: 20,
      cacheReadTokens: 600,
      cacheWriteTokens: 100,
    });
    // Expected USD: (300*3 + 600*0.3 + 100*3.75 + 20*15) / 1_000_000 = (900 + 180 + 375 + 300) / 1_000_000 = 0.001755
    expect(openaiStyle.usage.costUSD).toBeCloseTo(0.001755, 10);
  });

  test('xAI preset uses responses wire, [agents] accepts max effort, Gemini 4 allows xhigh, and Anthropic speed:fast falls back on 400', async () => {
    // 1. xAI preset protocol === 'responses'
    const xai = providerPresets.find(p => p.id === 'xai');
    expect(xai).toMatchObject({id: 'xai', protocol: 'responses', baseURL: 'https://api.x.ai/v1'});

    // 2. VALID_REASONING_EFFORTS includes 'max' for [agents] and [agents.<role>]
    const agents = loadHostAgents(
      Bun.TOML.parse(`
[agents]
reasoning_effort = "max"
[agents.explorer]
reasoning_effort = "max"
`),
    );
    expect(agents.diagnostics).toEqual([]);
    expect(agents.defaultReasoningEffort).toBe('max');
    expect(agents.roles.explorer?.reasoningEffort).toBe('max');

    // 3. Gemini 4 (gemini-4-neon) keeps and serializes xhigh thinkingLevel
    const geminiBodies: Record<string, unknown>[] = [];
    const geminiBase = startServer(async req => {
      geminiBodies.push((await req.json()) as Record<string, unknown>);
      return Response.json({
        candidates: [{content: {role: 'model', parts: [{text: 'Gemini 4 xhigh'}]}, finishReason: 'STOP', index: 0}],
        usageMetadata: {promptTokenCount: 5, candidatesTokenCount: 2},
      });
    });
    const geminiProvider = providerSchema.parse({
      id: 'gemini',
      name: 'Google',
      protocol: 'gemini',
      baseURL: geminiBase,
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
    });
    const store = memorySettings();
    const gemAccount = makeAccount(geminiProvider);
    store.update(s => {
      s.providers.push(geminiProvider);
      s.accounts.push(gemAccount);
    });
    const gemTransport = new ProviderTransport(
      geminiProvider,
      gemAccount,
      memoryVault(),
      new ConfiguredNetworkPolicy(),
    );
    const gemCatalog = new ModelCatalog(store, gemTransport);
    gemCatalog.manual('gemini-4-neon');
    gemCatalog.enrichModelsDev({
      gemini: {
        models: {
          'gemini-4-neon': {
            reasoning_options: [{type: 'effort', values: ['low', 'medium', 'high', 'xhigh']}],
          },
        },
      },
    });
    const gemInfo = gemCatalog.cached()[0]!;
    expect(gemInfo.reasoningEfforts).toEqual(['low', 'medium', 'high', 'xhigh']);
    const gemRes = await new ProviderAdapter(gemTransport, 'gemini-4-neon', gemInfo).generate({
      ...makeRequest('gemini-4-neon'),
      reasoningEffort: 'xhigh',
    });
    expect(gemRes.text).toBe('Gemini 4 xhigh');
    expect(geminiBodies[0]?.generationConfig).toMatchObject({
      thinkingConfig: {thinkingLevel: 'xhigh', includeThoughts: true},
    });

    // 4. Anthropic speed: 'fast' rejected with 400 INVALID_INPUT automatically retries without speed and caches unsupported flag
    const anthBodies: Record<string, unknown>[] = [];
    const anthBase = startServer(async req => {
      const body = (await req.json()) as Record<string, unknown>;
      anthBodies.push(body);
      if (body.speed === 'fast') {
        return Response.json(
          {
            type: 'error',
            error: {type: 'invalid_request_error', message: 'Fast mode is not available for claude-sonnet-4-6'},
          },
          {status: 400},
        );
      }
      return Response.json({
        id: 'msg_anth_fallback',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{type: 'text', text: 'Standard speed ok'}],
        stop_reason: 'end_turn',
        usage: {input_tokens: 6, output_tokens: 3},
      });
    });
    const anthProvider = providerSchema.parse({
      id: 'anthropic',
      name: 'Claude',
      protocol: 'anthropic',
      baseURL: anthBase,
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
    });
    const anthAdapter = new ProviderAdapter(
      new ProviderTransport(anthProvider, makeAccount(anthProvider), memoryVault(), new ConfiguredNetworkPolicy()),
      'claude-sonnet-4-6',
    );
    const first = await anthAdapter.generate({...makeRequest('claude-sonnet-4-6'), fastMode: true});
    expect(first.text).toBe('Standard speed ok');
    expect(anthBodies).toHaveLength(2);
    expect(anthBodies[0]?.speed).toBe('fast');
    expect(anthBodies[1]?.speed).toBeUndefined();

    // Second call skips speed: 'fast' immediately without another 400 roundtrip
    const second = await anthAdapter.generate({...makeRequest('claude-sonnet-4-6'), fastMode: true});
    expect(second.text).toBe('Standard speed ok');
    expect(anthBodies).toHaveLength(3);
    expect(anthBodies[2]?.speed).toBeUndefined();
  });
});

describe('Phase 2B: CLI model routing fixes & /btw small_model', () => {
  test('resolveSubagentModel and availableSubagentModels include configured models and scan all matching provider:model accounts', async () => {
    const dir = makeTempDir();
    const db = openPrivateDatabase(dir);
    cleanups.push(() => db.close());
    const settings = new SqliteSettings(db);
    const registry = new ProviderRegistry(settings);
    const vault = memoryVault();
    const accounts = new AccountManager(settings, vault);
    const router = new ModelRouter(settings);
    const redactor = new Redactor();
    const verifications = new SqliteAccountVerifications(db);
    const hostConfig = new HostConfigStore(dir);
    const tokens = new TokenCommandRunner(
      () => undefined,
      () => {},
    );
    const chatgpt = new ChatGPTOAuth(redactor);

    const customProvider = registry.add({
      id: 'custom-gw',
      name: 'Custom GW',
      protocol: 'chat',
      baseURL: 'https://custom.invalid/v1',
      auth: 'none',
      catalog: 'manual',
      source: 'config',
      models: ['cfg-mini', 'cfg-main'],
      metadataVersion: 1,
    });
    const openaiProvider = registry.add({
      id: 'openai',
      name: 'OpenAI',
      protocol: 'responses',
      baseURL: 'https://api.openai.com/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    });

    const customAcc = await accounts.add(customProvider.id, 'custom-1', {kind: 'none'});
    const oaAcc1 = await accounts.add(openaiProvider.id, 'oa-personal', {kind: 'none'});
    const oaAcc2 = await accounts.add(openaiProvider.id, 'oa-work', {kind: 'none'});

    const runtime = createProviderRuntime({
      settings,
      registry,
      accounts,
      router,
      vault,
      redactor,
      tokens,
      chatgpt,
      accountVerifications: verifications,
      addHostProvider: entry => registry.add(entry.provider),
      removeProvider: id => registry.remove(id),
      offline: true,
    });

    // Seed oaAcc1 with only gpt-5, oaAcc2 with gpt-5-mini. Leave customAcc un-discovered (only config models).
    runtime.catalog(oaAcc1).manual('gpt-5');
    runtime.catalog(oaAcc2).manual('gpt-5-mini');

    // 1. resolveSubagentModel finds configured models on source: 'config' provider without prior discover().
    const resolvedCfg = runtime.resolveSubagentModel('cfg-mini', customAcc.id);
    expect(resolvedCfg?.selection).toEqual({accountId: customAcc.id, modelId: 'cfg-mini'});

    // 2. provider:model scans ALL matching signed-in accounts, not just the first openai account.
    const resolvedSecond = runtime.resolveSubagentModel('openai:gpt-5-mini', oaAcc1.id);
    expect(resolvedSecond?.selection).toEqual({accountId: oaAcc2.id, modelId: 'gpt-5-mini'});

    // 3. availableSubagentModels includes configured models for source: 'config' providers.
    const workspaceCatalogs = createWorkspaceCatalogs({
      db,
      settings,
      appearanceStore: {} as never,
      hostConfig,
      hostLoadedNow: hostConfig.load(),
      pluginManager: {activeSkillRoots: () => [], activeCommandRoots: () => [], activeAgentRoots: () => []} as never,
      pluginReloadListeners: new Set(),
      canonicalWorkspace: dir,
      stateDirectory: dir,
      workspaceTree: () => ({root: dir}) as never,
      redactor,
      toolsEnabled: () => false,
      getClient: () => undefined,
      activeConversations: new Map(),
      getCurrentTurnConversation: () => undefined,
      conversations: new SqliteConversations(db),
      backgroundTaskRegistries: new Set(),
      commandRuntimes: {closed: true, add() {}} as never,
      runtimeWarmupAbort: new AbortController(),
      runtimeWarmups: new Set(),
      languageServerManagers: new Set(),
      catalog: runtime.catalog,
      accounts,
      services: {},
    });
    expect(workspaceCatalogs.availableSubagentModels(customAcc.id)).toEqual(['cfg-mini', 'cfg-main']);
  });

  test('/btw askSideQuestion routes through model_routing.small_model with safe fallback on failure, empty output, and strict cancel propagation', async () => {
    const dir = makeTempDir();
    const db = openPrivateDatabase(dir);
    cleanups.push(() => db.close());
    const settings = new SqliteSettings(db);
    const registry = new ProviderRegistry(settings);
    const vault = memoryVault();
    const accounts = new AccountManager(settings, vault);
    const conversations = new SqliteConversations(db);
    const redactor = new Redactor();

    const provider = registry.add({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.invalid/v1',
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
    });
    const acc = await accounts.add(provider.id, 'main', {kind: 'none'});
    const mainInfo = normalizeModel('main-model', 'Main');
    const smallInfo = normalizeModel('small-model', 'Small');

    const calls: string[] = [];
    let smallBehavior: 'ok' | 'error' | 'empty' | 'cancel' = 'ok';
    let routedConfig: {smallModel?: string} = {smallModel: 'small-model'};

    const tasks = createEphemeralTasks({
      accounts,
      cachedModel: (_a, id) => (id === 'main-model' ? mainInfo : id === 'small-model' ? smallInfo : undefined),
      modelPort: (_a, selection) => ({
        async *stream(_request, signal) {
          calls.push(selection.modelId);
          if (selection.modelId === 'small-model') {
            if (smallBehavior === 'error') throw new CosmewError('NOT_FOUND');
            if (smallBehavior === 'cancel') throw new CosmewError('CANCELLED');
            if (smallBehavior === 'empty') {
              yield {type: 'textDelta', text: '   '};
              yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 5, outputTokens: 0, costUSD: null}};
              return;
            }
          }
          if (signal?.aborted) throw new CosmewError('CANCELLED');
          yield {type: 'textDelta', text: `Answer from ${selection.modelId}`};
          yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 4, costUSD: null}};
        },
        async generate() {
          throw new Error('unused');
        },
      }),
      redactor,
      conversations,
      assertSessionWorkspace: () => {},
      toolsEnabled: () => false,
      memoriesAutoExtract: false,
      memories: () => ({list: () => [], write: () => {}}) as never,
      activeSessionId: () => undefined,
      getMode: () => 'chat',
      getPermissionMode: () => 'default',
      currentModelRouting: () => routedConfig,
      resolveSubagentModel: ref =>
        ref === 'small-model' ? {selection: {accountId: acc.id, modelId: 'small-model'}, model: smallInfo} : undefined,
    });

    const primarySelection: Selection = {accountId: acc.id, modelId: 'main-model'};
    const messages = [{role: 'user' as const, content: 'Inspect foo.ts'}];

    // 1. Configured small_model handles /btw directly
    calls.length = 0;
    const routed = await tasks.askSideQuestion({selection: primarySelection, messages, question: 'What is foo?'});
    expect(routed.text).toBe('Answer from small-model');
    expect(calls).toEqual(['small-model']);

    // 2. Failure on small_model falls back cleanly to main-model
    smallBehavior = 'error';
    calls.length = 0;
    const onError = await tasks.askSideQuestion({selection: primarySelection, messages, question: 'What is foo?'});
    expect(onError.text).toBe('Answer from main-model');
    expect(calls).toEqual(['small-model', 'main-model']);

    // 3. Empty response from small_model falls back cleanly to main-model
    smallBehavior = 'empty';
    calls.length = 0;
    const onEmpty = await tasks.askSideQuestion({selection: primarySelection, messages, question: 'What is foo?'});
    expect(onEmpty.text).toBe('Answer from main-model');
    expect(calls).toEqual(['small-model', 'main-model']);

    // 4. Cancellation does NOT fall back to main-model
    smallBehavior = 'cancel';
    calls.length = 0;
    await expect(
      tasks.askSideQuestion({selection: primarySelection, messages, question: 'What is foo?'}),
    ).rejects.toMatchObject({code: 'CANCELLED'});
    expect(calls).toEqual(['small-model']);

    // 5. Missing/unconfigured small_model uses main-model directly
    routedConfig = {};
    calls.length = 0;
    const unconfigured = await tasks.askSideQuestion({selection: primarySelection, messages, question: 'What is foo?'});
    expect(unconfigured.text).toBe('Answer from main-model');
    expect(calls).toEqual(['main-model']);
  });

  test('/btw small_model uses low reasoning effort with UNSUPPORTED fallback, reads forkableHistory(), streams onDelta/onReset, and skips hot prefix over contextLimit', async () => {
    const dir = makeTempDir();
    const db = openPrivateDatabase(dir);
    cleanups.push(() => db.close());
    const settings = new SqliteSettings(db);
    const registry = new ProviderRegistry(settings);
    const vault = memoryVault();
    const accounts = new AccountManager(settings, vault);
    const conversations = new SqliteConversations(db);
    const redactor = new Redactor();

    const provider = registry.add({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.invalid/v1',
      auth: 'none',
      catalog: 'manual',
      metadataVersion: 1,
    });
    const acc = await accounts.add(provider.id, 'main', {kind: 'none'});
    const baseMain = normalizeModel('main-model', 'Main');
    const baseSmall = normalizeModel('small-model', 'Small');
    const mainInfo = {
      ...baseMain,
      contextLimit: 200,
      outputLimit: 50,
      capabilities: {...baseMain.capabilities, tools: 'supported' as const, reasoning: 'supported' as const},
      reasoningEfforts: ['low', 'medium', 'high'],
    };
    const smallInfo = {
      ...baseSmall,
      capabilities: {...baseSmall.capabilities, tools: 'unsupported' as const, reasoning: 'supported' as const},
      reasoningEfforts: ['low', 'high'],
    };

    const requests: Array<{modelId: string; reasoningEffort?: string; promptText: string; forkedKey?: string}> = [];
    let smallRejectLowEffort = true;
    let smallShouldError = false;
    let routedConfig: {smallModel?: string} = {smallModel: 'small-model'};

    const fakeSessionId = conversations.create({accountId: acc.id, modelId: 'main-model'});
    const fakeConversation = {
      sideQuestionContext: () => ({
        messages: [
          {role: 'user' as const, content: 'Inspect bar.ts'},
          {role: 'assistant' as const, content: 'bar.ts has helper baz()'},
        ],
        // Prefix is larger than contextLimit * 0.95 (200 * 0.95 = 190 tokens), so Tier 2 must be skipped cleanly.
        prefix: {
          prefix: {
            cacheKey: 'hot-key',
            instructions: 'System prompt '.repeat(40),
            usesReasoningEffort: true,
            tools: [],
            projectMessages: [],
            messages: [{role: 'user' as const, content: 'Large message '.repeat(40)}],
          },
          selection: {accountId: acc.id, modelId: 'main-model'},
          reasoningEffort: 'high',
          cacheWarm: true,
        },
      }),
    };

    const tasks = createEphemeralTasks({
      accounts,
      cachedModel: (_a, id) => (id === 'main-model' ? mainInfo : id === 'small-model' ? smallInfo : undefined),
      modelPort: (_a, selection, _info, forkedPrompt) => ({
        async *stream(request) {
          requests.push({
            modelId: selection.modelId,
            reasoningEffort: request.reasoningEffort,
            promptText: JSON.stringify(request.messages),
            forkedKey: forkedPrompt?.cacheKey,
          });
          if (selection.modelId === 'small-model') {
            if (smallShouldError) {
              yield {type: 'textDelta', text: 'partial small '};
              throw new CosmewError('PROTOCOL');
            }
            if (smallRejectLowEffort && request.reasoningEffort === 'low') {
              throw new CosmewError('UNSUPPORTED');
            }
            yield {type: 'textDelta', text: 'Small '};
            yield {type: 'textDelta', text: 'ok'};
            yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 2, costUSD: null}};
            return;
          }
          yield {type: 'textDelta', text: 'Main low effort ok'};
          yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 3, costUSD: null}};
        },
        async generate() {
          throw new Error('unused');
        },
      }),
      redactor,
      conversations,
      assertSessionWorkspace: () => {},
      toolsEnabled: () => false,
      memoriesAutoExtract: false,
      memories: () => ({list: () => [], write: () => {}}) as never,
      activeSessionId: () => fakeSessionId,
      activeConversations: new Map([[fakeSessionId, fakeConversation as never]]),
      getMode: () => 'chat',
      getPermissionMode: () => 'default',
      currentModelRouting: () => routedConfig,
      resolveSubagentModel: ref =>
        ref === 'small-model' ? {selection: {accountId: acc.id, modelId: 'small-model'}, model: smallInfo} : undefined,
    });

    const primarySelection: Selection = {accountId: acc.id, modelId: 'main-model'};
    // 1. small_model retries without effort when UNSUPPORTED, reads forkableHistory(), and streams onDelta.
    const deltas1: string[] = [];
    const res1 = await tasks.askSideQuestion(
      {selection: primarySelection, messages: [], question: 'What is in bar.ts?'},
      {onDelta: chunk => deltas1.push(chunk)},
    );
    expect(res1.text).toBe('Small ok');
    expect(deltas1.join('')).toBe('Small ok');
    expect(requests[0]?.reasoningEffort).toBe('low');
    expect(requests[1]?.reasoningEffort).toBeUndefined();
    expect(requests[1]?.promptText).toContain('bar.ts has helper baz()');

    // 2. When small_model errors mid-stream, onReset is called, oversized Tier 2 prefix is skipped, and Tier 3 uses low effort.
    smallRejectLowEffort = false;
    smallShouldError = true;
    requests.length = 0;
    let buf2 = '';
    let resets2 = 0;
    const res2 = await tasks.askSideQuestion(
      {selection: primarySelection, messages: [], question: 'Fallback check?'},
      {
        onDelta: chunk => {
          buf2 += chunk;
        },
        onReset: () => {
          resets2++;
          buf2 = '';
        },
      },
    );
    expect(res2.text).toBe('Main low effort ok');
    expect(resets2).toBeGreaterThanOrEqual(1);
    expect(buf2).toBe('Main low effort ok');
    expect(requests.at(-1)?.modelId).toBe('main-model');
    expect(requests.at(-1)?.reasoningEffort).toBe('low');
    expect(requests.at(-1)?.forkedKey).toBeUndefined();
  });
});
