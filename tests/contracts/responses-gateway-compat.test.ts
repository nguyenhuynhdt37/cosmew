import {afterEach, beforeEach, expect, test} from 'bun:test';
import {FutrynError, type Account, type ModelEvent, type ModelRequest, type Provider} from '@cosmew/contracts';
import {ProviderAdapter, ProviderTransport, promptCacheKey} from '@cosmew/models';
import {memoryVault} from '../fixtures';

const ROUTER9_MODEL = 'gpt-5.4';
const OPENAI_DIRECT_BASE_URL = 'https://api.openai.com/v1';
const ROUTER9_BASE_URL = 'http://127.0.0.1:20128/v1';
const AZURE_RESPONSES_BASE_URL = 'https://contoso.openai.azure.com/openai/v1';

let originalOptMode: string | undefined;
let originalProviderCache: string | undefined;

beforeEach(() => {
  originalOptMode = process.env.COSMEW_OPT_MODE;
  originalProviderCache = process.env.COSMEW_OPT_PROVIDER_CACHE;
});

afterEach(() => {
  if (originalOptMode === undefined) delete process.env.COSMEW_OPT_MODE;
  else process.env.COSMEW_OPT_MODE = originalOptMode;
  if (originalProviderCache === undefined) delete process.env.COSMEW_OPT_PROVIDER_CACHE;
  else process.env.COSMEW_OPT_PROVIDER_CACHE = originalProviderCache;
});

type FetchStub = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

function makeAdapter(providerOverrides: Partial<Provider>, modelId: string, fetchImpl: FetchStub) {
  const provider: Provider = {
    id: 'router9',
    name: '9Router Responses Gateway',
    protocol: 'responses',
    baseURL: ROUTER9_BASE_URL,
    auth: 'api-key',
    catalog: 'openai',
    metadataVersion: 1,
    timeoutMs: 5000,
    ...providerOverrides,
  };
  const vault = memoryVault();
  const key = crypto.randomUUID();
  vault.values.set(key, 'fixture-api-key');
  const account: Account = {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: 'compat-test',
    credential: {kind: 'keyring', key},
    status: 'valid',
    validatedAt: new Date().toISOString(),
  };
  const transport = new ProviderTransport(
    provider,
    account,
    vault,
    {authorize() {}},
    fetchImpl as unknown as typeof fetch,
  );
  return {provider, account, transport, adapter: new ProviderAdapter(transport, modelId)};
}

function makeRequest(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    requestId: crypto.randomUUID(),
    modelId: ROUTER9_MODEL,
    instructions: 'You are Cosmew.',
    messages: [{role: 'user', content: 'Say hello'}],
    tools: [],
    ...overrides,
  };
}

function formatSseEvents(events: readonly Record<string, unknown>[], includeDone = true): string {
  const body = events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  return includeDone ? `${body}data: [DONE]\n\n` : body;
}

function sseResponse(
  events: readonly Record<string, unknown>[],
  options: {headers?: Record<string, string>; includeDone?: boolean} = {},
): Response {
  return new Response(formatSseEvents(events, options.includeDone ?? true), {
    status: 200,
    headers: {'content-type': 'text/event-stream; charset=utf-8', ...options.headers},
  });
}

/** 9 SSE events thực tế từ 9Router `/v1/responses` cho text response (`response.created` & `response.in_progress` thiếu `model`). */
function router9TextEvents(
  options: {
    text?: string;
    model?: string;
    omitIdAndCreatedAt?: boolean;
    usage?: {
      input_tokens: number;
      output_tokens: number;
      cached_tokens: number;
      reasoning_tokens: number;
    };
  } = {},
): Record<string, unknown>[] {
  const text = options.text ?? 'Hello from 9Router Responses';
  const usage = options.usage ?? {
    input_tokens: 1200,
    output_tokens: 180,
    cached_tokens: 960,
    reasoning_tokens: 64,
  };
  const baseResponse: Record<string, unknown> = {
    object: 'response',
    ...(options.omitIdAndCreatedAt ? {} : {id: 'resp_9r_text_1', created_at: 1735000000}),
    ...(options.model !== undefined ? {model: options.model} : {}),
  };
  const completedMessage = {
    type: 'message',
    id: 'msg_9r_1',
    role: 'assistant',
    status: 'completed',
    content: [{type: 'output_text', text, annotations: []}],
  };
  return [
    {type: 'response.created', response: {...baseResponse, status: 'in_progress', output: []}},
    {type: 'response.in_progress', response: {...baseResponse, status: 'in_progress', output: []}},
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {type: 'message', id: 'msg_9r_1', role: 'assistant', status: 'in_progress', content: []},
    },
    {
      type: 'response.content_part.added',
      item_id: 'msg_9r_1',
      output_index: 0,
      content_index: 0,
      part: {type: 'output_text', text: '', annotations: []},
    },
    {
      type: 'response.output_text.delta',
      item_id: 'msg_9r_1',
      output_index: 0,
      content_index: 0,
      delta: text,
    },
    {
      type: 'response.output_text.done',
      item_id: 'msg_9r_1',
      output_index: 0,
      content_index: 0,
      text,
    },
    {
      type: 'response.content_part.done',
      item_id: 'msg_9r_1',
      output_index: 0,
      content_index: 0,
      part: {type: 'output_text', text, annotations: []},
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: completedMessage,
    },
    {
      type: 'response.completed',
      response: {
        ...baseResponse,
        id: 'resp_9r_text_1',
        created_at: 1735000000,
        status: 'completed',
        output: [completedMessage],
        error: null,
        incomplete_details: null,
        usage: {
          input_tokens: usage.input_tokens,
          output_tokens: usage.output_tokens,
          total_tokens: usage.input_tokens + usage.output_tokens,
          input_tokens_details: {cached_tokens: usage.cached_tokens},
          output_tokens_details: {reasoning_tokens: usage.reasoning_tokens},
        },
      },
    },
  ];
}

/** 7 SSE events thực tế từ 9Router `/v1/responses` cho function tool call (`response.created`/`in_progress` thiếu `model`, `output_item.done` thiếu `status`). */
function router9FunctionCallEvents(
  options: {
    model?: string;
    includeStatus?: boolean;
    callId?: string;
    name?: string;
    args?: string;
  } = {},
): Record<string, unknown>[] {
  const callId = options.callId ?? 'call_9r_read_1';
  const name = options.name ?? 'read';
  const args = options.args ?? '{"path":"packages/models/src/wire/responses-stream-compat.ts"}';
  const baseResponse: Record<string, unknown> = {
    id: 'resp_9r_fn_1',
    object: 'response',
    created_at: 1735000010,
    ...(options.model !== undefined ? {model: options.model} : {}),
  };
  const doneItem: Record<string, unknown> = {
    type: 'function_call',
    id: 'fc_9r_1',
    call_id: callId,
    name,
    arguments: args,
    ...(options.includeStatus ? {status: 'completed'} : {}),
  };
  return [
    {type: 'response.created', response: {...baseResponse, status: 'in_progress', output: []}},
    {type: 'response.in_progress', response: {...baseResponse, status: 'in_progress', output: []}},
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {type: 'function_call', id: 'fc_9r_1', call_id: callId, name, arguments: ''},
    },
    {
      type: 'response.function_call_arguments.delta',
      item_id: 'fc_9r_1',
      output_index: 0,
      delta: args,
    },
    {
      type: 'response.function_call_arguments.done',
      item_id: 'fc_9r_1',
      output_index: 0,
      arguments: args,
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: doneItem,
    },
    {
      type: 'response.completed',
      response: {
        ...baseResponse,
        status: 'completed',
        output: [doneItem],
        error: null,
        incomplete_details: null,
        usage: {
          input_tokens: 420,
          output_tokens: 45,
          total_tokens: 465,
          input_tokens_details: {cached_tokens: 300},
          output_tokens_details: {reasoning_tokens: 12},
        },
      },
    },
  ];
}

function customToolCallEvents(
  options: {
    model?: string;
    status?: string;
  } = {},
): Record<string, unknown>[] {
  const input = '*** Begin Patch\n*** Update File: demo.ts\n*** End Patch';
  const baseResponse: Record<string, unknown> = {
    id: 'resp_9r_custom_1',
    object: 'response',
    created_at: 1735000020,
    ...(options.model !== undefined ? {model: options.model} : {}),
  };
  const doneItem: Record<string, unknown> = {
    type: 'custom_tool_call',
    id: 'ctc_9r_1',
    call_id: 'call_custom_9r_1',
    name: 'apply_patch',
    input,
    ...(options.status !== undefined ? {status: options.status} : {}),
  };
  return [
    {type: 'response.created', response: {...baseResponse, status: 'in_progress', output: []}},
    {type: 'response.in_progress', response: {...baseResponse, status: 'in_progress', output: []}},
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        type: 'custom_tool_call',
        id: 'ctc_9r_1',
        call_id: 'call_custom_9r_1',
        name: 'apply_patch',
        input: '',
      },
    },
    {
      type: 'response.custom_tool_call_input.delta',
      item_id: 'ctc_9r_1',
      output_index: 0,
      delta: input,
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: doneItem,
    },
    {
      type: 'response.completed',
      response: {
        ...baseResponse,
        status: 'completed',
        output: [doneItem],
        error: null,
        incomplete_details: null,
        usage: {input_tokens: 200, output_tokens: 30, total_tokens: 230},
      },
    },
  ];
}

async function expectProtocolError(operation: Promise<unknown>): Promise<void> {
  try {
    await operation;
    throw new Error('Expected operation to fail with FutrynError(PROTOCOL)');
  } catch (error) {
    expect(error).toBeInstanceOf(FutrynError);
    expect((error as FutrynError).code).toBe('PROTOCOL');
  }
}

function collectText(events: readonly ModelEvent[]): string {
  return events
    .filter((event): event is Extract<ModelEvent, {type: 'textDelta'}> => event.type === 'textDelta')
    .map(event => event.text)
    .join('');
}

test('custom Responses gateway (router9) handles 9-event text SSE missing response.model in stream() and generate() SSE fallback', async () => {
  const events9 = router9TextEvents();
  expect(events9).toHaveLength(9);

  const wireBodies: Record<string, unknown>[] = [];
  const {adapter} = makeAdapter(
    {id: 'router9', protocol: 'responses', baseURL: ROUTER9_BASE_URL},
    ROUTER9_MODEL,
    async (_url, init) => {
      wireBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      // 9Router luôn trả text/event-stream kể cả khi caller không bật stream.
      return sseResponse(events9);
    },
  );

  // 1. Streaming path
  const streamed = await Array.fromAsync(adapter.stream(makeRequest()));
  expect(collectText(streamed)).toBe('Hello from 9Router Responses');
  const completed = streamed.find(
    (event): event is Extract<ModelEvent, {type: 'completed'}> => event.type === 'completed',
  );
  expect(completed?.finishReason).toBe('stop');
  expect(completed?.usage).toMatchObject({
    inputTokens: 1200,
    outputTokens: 180,
    cacheReadTokens: 960,
    reasoningTokens: 64,
  });

  // 2. generate() SSE fallback path (non-streaming request receives text/event-stream -> falls back to stream)
  const generated = await adapter.generate(makeRequest());
  expect(generated.text).toBe('Hello from 9Router Responses');
  expect(generated.finishReason).toBe('stop');
  expect(generated.usage).toMatchObject({
    inputTokens: 1200,
    outputTokens: 180,
    cacheReadTokens: 960,
    reasoningTokens: 64,
  });
  expect(wireBodies).toHaveLength(3);
  expect(wireBodies[0]?.stream).toBe(true);
  expect(wireBodies[1]?.stream).toBeUndefined();
  expect(wireBodies[2]?.stream).toBe(true);

  // 3. Also recovers when response.created & response.in_progress omit id, created_at, and model.
  const {adapter: minimalAdapter} = makeAdapter(
    {id: 'router9', protocol: 'responses', baseURL: ROUTER9_BASE_URL},
    ROUTER9_MODEL,
    async () => sseResponse(router9TextEvents({omitIdAndCreatedAt: true, text: 'Minimal envelope ok'})),
  );
  const minimalEvents = await Array.fromAsync(minimalAdapter.stream(makeRequest()));
  expect(collectText(minimalEvents)).toBe('Minimal envelope ok');
  expect(minimalEvents.at(-1)?.type).toBe('completed');
});

test('custom Responses gateway (router9) handles 7-event function_call SSE missing response.model and item.status', async () => {
  const events7 = router9FunctionCallEvents();
  expect(events7).toHaveLength(7);

  const {adapter} = makeAdapter(
    {id: 'router9', protocol: 'responses', baseURL: ROUTER9_BASE_URL},
    ROUTER9_MODEL,
    async () => sseResponse(events7),
  );
  const req = makeRequest({
    messages: [{role: 'user', content: 'Read responses-stream-compat.ts'}],
    tools: [
      {
        name: 'read',
        description: 'Read a file',
        inputSchema: {type: 'object', properties: {path: {type: 'string'}}, required: ['path']},
      },
    ],
  });

  // 1. stream() emits toolCallComplete cleanly without PROTOCOL error.
  const streamed = await Array.fromAsync(adapter.stream(req));
  const toolCalls = streamed.filter(
    (event): event is Extract<ModelEvent, {type: 'toolCallComplete'}> => event.type === 'toolCallComplete',
  );
  expect(toolCalls).toEqual([
    {
      type: 'toolCallComplete',
      call: {
        id: 'call_9r_read_1',
        name: 'read',
        input: {path: 'packages/models/src/wire/responses-stream-compat.ts'},
      },
    },
  ]);
  const completed = streamed.find(
    (event): event is Extract<ModelEvent, {type: 'completed'}> => event.type === 'completed',
  );
  expect(completed?.finishReason).toBe('tool_calls');
  expect(completed?.usage).toMatchObject({
    inputTokens: 420,
    outputTokens: 45,
    cacheReadTokens: 300,
    reasoningTokens: 12,
  });

  // 2. generate() SSE fallback preserves the same function call.
  const generated = await adapter.generate({...req, requestId: crypto.randomUUID()});
  expect(generated.finishReason).toBe('tool_calls');
  expect(generated.calls).toEqual([
    {
      id: 'call_9r_read_1',
      name: 'read',
      input: {path: 'packages/models/src/wire/responses-stream-compat.ts'},
    },
  ]);
});

test('custom Responses gateway (router9) backfills status="completed" on custom_tool_call output_item.done', async () => {
  const tools = [
    {
      name: 'apply_patch',
      description: 'Apply a patch',
      inputSchema: {type: 'object', properties: {patch: {type: 'string'}}},
    },
  ];
  const req = () => makeRequest({messages: [{role: 'user', content: 'Patch demo.ts'}], tools});

  // Missing status and non-completed status are both normalized to 'completed' on custom gateways.
  for (const status of [undefined, 'in_progress'] as const) {
    const {adapter} = makeAdapter(
      {id: 'router9', protocol: 'responses', baseURL: ROUTER9_BASE_URL},
      ROUTER9_MODEL,
      async () => sseResponse(customToolCallEvents({status})),
    );
    const events = await Array.fromAsync(adapter.stream(req()));
    const toolCalls = events.filter(
      (event): event is Extract<ModelEvent, {type: 'toolCallComplete'}> => event.type === 'toolCallComplete',
    );
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]?.call.id).toBe('call_custom_9r_1');
    expect(toolCalls[0]?.call.name).toBe('apply_patch');
    expect(events.at(-1)).toMatchObject({type: 'completed', finishReason: 'tool_calls'});
  }

  // Control check: direct OpenAI rejects custom_tool_call missing status with PROTOCOL.
  const {adapter: directOpenAI} = makeAdapter(
    {id: 'openai', protocol: 'responses', baseURL: OPENAI_DIRECT_BASE_URL},
    ROUTER9_MODEL,
    async () => sseResponse(customToolCallEvents({model: ROUTER9_MODEL})),
  );
  await expectProtocolError(Array.fromAsync(directOpenAI.stream(req())));
});

test('custom Responses compat TransformStream preserves split multi-byte UTF-8 chunks and mixed CRLF/LF framing', async () => {
  const expectedText = 'Xin chào thế giới 🚀 kiểm thử tiếng Việt giữ nguyên dữ liệu 🧪!';
  const events9 = router9TextEvents({text: expectedText});
  // Trộn lẫn \r\n và \n, có cả `data:{...}` không khoảng trắng và kết thúc không có newline cuối để thử nhánh flush().
  const rawSse =
    events9
      .map((event, index) => {
        const sep = index % 2 === 0 ? '\r\n' : '\n';
        const dataPrefix = index % 3 === 0 ? 'data:' : 'data: ';
        return `event: ${String(event.type)}${sep}${dataPrefix}${JSON.stringify(event)}${sep}${sep}`;
      })
      .join('') + 'data: [DONE]';
  const encoded = new TextEncoder().encode(rawSse);

  // Cắt thành mảnh 3 byte: chắc chắn chia cắt giữa các ký tự tiếng Việt 3-byte, emoji 4-byte, và cặp \r\n.
  const chunkSize = 3;
  const slices: Uint8Array[] = [];
  for (let offset = 0; offset < encoded.byteLength; offset += chunkSize) {
    slices.push(encoded.subarray(offset, Math.min(offset + chunkSize, encoded.byteLength)));
  }
  expect(slices.length).toBeGreaterThan(20);

  const {adapter} = makeAdapter(
    {id: 'router9', protocol: 'responses', baseURL: ROUTER9_BASE_URL},
    ROUTER9_MODEL,
    async () => {
      let index = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (index >= slices.length) {
            controller.close();
            return;
          }
          controller.enqueue(slices[index++]!);
        },
      });
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'content-length': '999999',
        },
      });
    },
  );

  const streamed = await Array.fromAsync(adapter.stream(makeRequest()));
  const text = collectText(streamed);
  expect(text).toBe(expectedText);
  expect(text.includes('\uFFFD')).toBe(false);
  expect(streamed.at(-1)).toMatchObject({
    type: 'completed',
    finishReason: 'stop',
    usage: {inputTokens: 1200, outputTokens: 180, cacheReadTokens: 960, reasoningTokens: 64},
  });
});

test('custom Responses compat passes malformed JSON through so adapter surfaces PROTOCOL error', async () => {
  const truncatedStream =
    `event: response.created\ndata: ${JSON.stringify({type: 'response.created', response: {id: 'resp_bad', object: 'response', created_at: 1735000000, status: 'in_progress', output: []}})}\n\n` +
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":\n\n';
  const corruptedFirstChunk = 'event: response.created\ndata: {not-valid-json}\n\n';

  for (const payload of [truncatedStream, corruptedFirstChunk]) {
    const {adapter} = makeAdapter(
      {id: 'router9', protocol: 'responses', baseURL: ROUTER9_BASE_URL},
      ROUTER9_MODEL,
      async () =>
        new Response(payload, {
          status: 200,
          headers: {'content-type': 'text/event-stream'},
        }),
    );
    await expectProtocolError(Array.fromAsync(adapter.stream(makeRequest())));
  }
});

test.each(['on', 'off'])(
  'custom Responses gateway (router9) sticky-session headers and prompt_cache_key with providerCache %s',
  async mode => {
    process.env.COSMEW_OPT_PROVIDER_CACHE = mode;
    const seen: Array<{headers: Headers; body: Record<string, unknown>}> = [];
    const buildRouter9 = (httpHeaders?: Record<string, string>) =>
      makeAdapter(
        {
          id: 'router9',
          protocol: 'responses',
          baseURL: ROUTER9_BASE_URL,
          ...(httpHeaders ? {httpHeaders} : {}),
        },
        ROUTER9_MODEL,
        async (_url, init) => {
          seen.push({
            headers: new Headers(init?.headers),
            body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
          });
          return sseResponse(router9TextEvents());
        },
      ).adapter;

    const gw = buildRouter9();
    const events1 = await Array.fromAsync(gw.stream(makeRequest({cacheKey: 'conv-router9-a'})));
    const events2 = await Array.fromAsync(gw.stream(makeRequest({cacheKey: 'conv-router9-b'})));
    expect(events1.at(-1)?.type).toBe('completed');
    expect(events2.at(-1)?.type).toBe('completed');

    const keyA = promptCacheKey('conv-router9-a');
    const keyB = promptCacheKey('conv-router9-b');
    expect(seen[0]?.body.prompt_cache_key).toBe(keyA);
    expect(seen[1]?.body.prompt_cache_key).toBe(keyB);
    expect(seen[0]?.headers.get('session_id')).toBeNull();
    expect(seen[1]?.headers.get('session_id')).toBeNull();

    if (mode === 'on') {
      expect(seen[0]?.headers.get('x-session-id')).toBe(keyA);
      expect(seen[0]?.headers.get('x-session-affinity')).toBe(keyA);
      expect(seen[1]?.headers.get('x-session-id')).toBe(keyB);
      expect(seen[1]?.headers.get('x-session-affinity')).toBe(keyB);
    } else {
      expect(seen[0]?.headers.get('x-session-id')).toBeNull();
      expect(seen[0]?.headers.get('x-session-affinity')).toBeNull();
      expect(seen[1]?.headers.get('x-session-id')).toBeNull();
      expect(seen[1]?.headers.get('x-session-affinity')).toBeNull();
    }

    // User-configured static httpHeaders (including mixed case) are never overwritten.
    const pinnedIdOnly = buildRouter9({'X-Session-Id': 'user-pinned-session'});
    await Array.fromAsync(pinnedIdOnly.stream(makeRequest({cacheKey: 'conv-router9-a'})));
    expect(seen[2]?.body.prompt_cache_key).toBe(keyA);
    expect(seen[2]?.headers.get('x-session-id')).toBe('user-pinned-session');
    expect(seen[2]?.headers.get('x-session-affinity')).toBe(mode === 'on' ? keyA : null);

    const pinnedAffinityOnly = buildRouter9({'x-session-affinity': 'user-pinned-shard'});
    await Array.fromAsync(pinnedAffinityOnly.stream(makeRequest({cacheKey: 'conv-router9-a'})));
    expect(seen[3]?.headers.get('x-session-id')).toBe(mode === 'on' ? keyA : null);
    expect(seen[3]?.headers.get('x-session-affinity')).toBe('user-pinned-shard');

    const pinnedBoth = buildRouter9({
      'x-session-id': 'user-both-id',
      'X-Session-Affinity': 'user-both-affinity',
    });
    await Array.fromAsync(pinnedBoth.stream(makeRequest({cacheKey: 'conv-router9-a'})));
    expect(seen[4]?.headers.get('x-session-id')).toBe('user-both-id');
    expect(seen[4]?.headers.get('x-session-affinity')).toBe('user-both-affinity');
  },
);

test('direct OpenAI Responses stays strictly isolated (no compat wrapper, no x-session-* headers, keeps session_id)', async () => {
  process.env.COSMEW_OPT_PROVIDER_CACHE = 'on';

  // 1. Missing response.model fails strict schema validation with PROTOCOL (no compat wrapper).
  const {adapter: strictText} = makeAdapter(
    {id: 'openai', name: 'OpenAI', protocol: 'responses', baseURL: OPENAI_DIRECT_BASE_URL},
    ROUTER9_MODEL,
    async () => sseResponse(router9TextEvents()),
  );
  await expectProtocolError(Array.fromAsync(strictText.stream(makeRequest({cacheKey: 'conv-direct-openai'}))));

  // 2. Missing function_call item.status also fails strict schema validation with PROTOCOL.
  const {adapter: strictTool} = makeAdapter(
    {id: 'openai', name: 'OpenAI', protocol: 'responses', baseURL: OPENAI_DIRECT_BASE_URL},
    ROUTER9_MODEL,
    async () => sseResponse(router9FunctionCallEvents({model: ROUTER9_MODEL})),
  );
  await expectProtocolError(
    Array.fromAsync(
      strictTool.stream(
        makeRequest({
          tools: [
            {
              name: 'read',
              description: 'Read a file',
              inputSchema: {type: 'object', properties: {path: {type: 'string'}}, required: ['path']},
            },
          ],
        }),
      ),
    ),
  );

  // 3. Valid OpenAI Responses SSE completes and sends session_id + prompt_cache_key, never x-session-*.
  const seen: Array<{headers: Headers; body: Record<string, unknown>}> = [];
  const {adapter: validDirect} = makeAdapter(
    {id: 'openai', name: 'OpenAI', protocol: 'responses', baseURL: OPENAI_DIRECT_BASE_URL},
    ROUTER9_MODEL,
    async (_url, init) => {
      seen.push({
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return sseResponse(router9TextEvents({model: ROUTER9_MODEL, text: 'Direct OpenAI ok'}));
    },
  );
  const events = await Array.fromAsync(validDirect.stream(makeRequest({cacheKey: 'conv-direct-openai'})));
  expect(collectText(events)).toBe('Direct OpenAI ok');
  expect(events.at(-1)?.type).toBe('completed');

  const expectedKey = promptCacheKey('conv-direct-openai');
  expect(seen).toHaveLength(1);
  expect(seen[0]?.body.prompt_cache_key).toBe(expectedKey);
  expect(seen[0]?.headers.get('session_id')).toBe(expectedKey);
  expect(seen[0]?.headers.get('x-session-id')).toBeNull();
  expect(seen[0]?.headers.get('x-session-affinity')).toBeNull();
});

test('Azure Responses stays strictly isolated (no compat wrapper, no x-session-* or session_id headers)', async () => {
  process.env.COSMEW_OPT_PROVIDER_CACHE = 'on';
  const azureProvider: Partial<Provider> = {
    id: 'azure-responses',
    name: 'Azure Responses',
    protocol: 'azure',
    baseURL: AZURE_RESPONSES_BASE_URL,
    auth: 'api-key',
    catalog: 'manual',
    azure: {apiMode: 'responses', useDeploymentBasedUrls: false},
  };

  // 1. Missing response.model fails strict schema validation with PROTOCOL.
  const {adapter: strictText} = makeAdapter(azureProvider, ROUTER9_MODEL, async () => sseResponse(router9TextEvents()));
  await expectProtocolError(Array.fromAsync(strictText.stream(makeRequest({cacheKey: 'conv-azure-resp'}))));

  // 2. Missing function_call item.status fails strict schema validation with PROTOCOL.
  const {adapter: strictTool} = makeAdapter(azureProvider, ROUTER9_MODEL, async () =>
    sseResponse(router9FunctionCallEvents({model: ROUTER9_MODEL})),
  );
  await expectProtocolError(
    Array.fromAsync(
      strictTool.stream(
        makeRequest({
          tools: [
            {
              name: 'read',
              description: 'Read a file',
              inputSchema: {type: 'object', properties: {path: {type: 'string'}}, required: ['path']},
            },
          ],
        }),
      ),
    ),
  );

  // 3. Valid Azure Responses SSE completes with prompt_cache_key, without x-session-* or session_id headers.
  const seen: Array<{headers: Headers; body: Record<string, unknown>}> = [];
  const {adapter: validAzure} = makeAdapter(azureProvider, ROUTER9_MODEL, async (_url, init) => {
    seen.push({
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return sseResponse(router9TextEvents({model: ROUTER9_MODEL, text: 'Azure Responses ok'}));
  });
  const events = await Array.fromAsync(validAzure.stream(makeRequest({cacheKey: 'conv-azure-resp'})));
  expect(collectText(events)).toBe('Azure Responses ok');
  expect(events.at(-1)?.type).toBe('completed');

  expect(seen).toHaveLength(1);
  expect(seen[0]?.body.prompt_cache_key).toBe(promptCacheKey('conv-azure-resp'));
  expect(seen[0]?.headers.get('api-key')).toBe('fixture-api-key');
  expect(seen[0]?.headers.get('session_id')).toBeNull();
  expect(seen[0]?.headers.get('x-session-id')).toBeNull();
  expect(seen[0]?.headers.get('x-session-affinity')).toBeNull();
});
