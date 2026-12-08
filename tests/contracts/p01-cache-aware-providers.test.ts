import {afterEach, beforeEach, expect, test} from 'bun:test';
import {type Account, type ModelRequest, type Provider} from '@cosmew/contracts';
import {ProviderAdapter, ProviderTransport, promptCacheKey} from '@cosmew/models';
import {memoryVault} from '../fixtures';

let originalProviderCache: string | undefined;
let originalTtl: string | undefined;
beforeEach(() => {
  originalProviderCache = process.env.COSMEW_OPT_PROVIDER_CACHE;
  originalTtl = process.env.COSMEW_ANTHROPIC_CACHE_TTL;
});
afterEach(() => {
  if (originalProviderCache === undefined) delete process.env.COSMEW_OPT_PROVIDER_CACHE;
  else process.env.COSMEW_OPT_PROVIDER_CACHE = originalProviderCache;
  if (originalTtl === undefined) delete process.env.COSMEW_ANTHROPIC_CACHE_TTL;
  else process.env.COSMEW_ANTHROPIC_CACHE_TTL = originalTtl;
});

function adapter(protocol: 'anthropic' | 'chat', respond: (body: string) => Response) {
  const isAnthropic = protocol === 'anthropic';
  const provider: Provider = {
    id: isAnthropic ? 'anthropic' : 'openai',
    name: 'Provider fixture',
    protocol,
    baseURL: isAnthropic ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1',
    auth: 'api-key',
    catalog: protocol === 'chat' ? 'openai' : 'anthropic',
    metadataVersion: 1,
    timeoutMs: 5000,
  };
  const vault = memoryVault();
  vault.values.set('key', 'dummy-api-key');
  const account: Account = {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: 'fixture',
    status: 'valid',
    credential: {kind: 'keyring', key: 'key'},
    validatedAt: null,
  };
  const transport = new ProviderTransport(provider, account, vault, {authorize() {}}, (async (_url, init) =>
    respond(String(init?.body))) as typeof fetch);
  return new ProviderAdapter(transport, isAnthropic ? 'claude-sonnet-4-6' : 'gpt-4.1-mini');
}

const anthropicResponse = () =>
  Response.json({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-6',
    content: [{type: 'text', text: 'Done'}],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {input_tokens: 1200, output_tokens: 2},
  });
const mainRequest: ModelRequest = {
  requestId: crypto.randomUUID(),
  modelId: 'claude-sonnet-4-6',
  instructions: 'System prompt',
  cacheKey: 'test-session',
  maxOutputTokens: 64,
  messages: [
    {role: 'user', content: 'Stable prefix'},
    {role: 'assistant', content: '', toolCalls: [{id: 'toolu_read', name: 'read', input: {}}]},
    {role: 'tool', toolName: 'read', toolCallId: 'toolu_read', content: 'Observed file'},
    ...Array.from({length: 21}, (_, index) => ({role: 'user' as const, content: `Appended block ${index}`})),
  ],
  tools: [{name: 'read', description: 'Read file', inputSchema: {type: 'object'}}],
};
type ClaudeWire = {
  tools: Array<{cache_control?: {type: string; ttl?: string}}>;
  system: Array<{cache_control?: {type: string; ttl?: string}}>;
  messages: Array<{content: Array<{text?: string; cache_control?: {type: string; ttl?: string}}>}>;
};

test.each(['on', 'off'])('Anthropic keeps the previous tool-round anchor across a long suffix, mode %s', async mode => {
  process.env.COSMEW_OPT_PROVIDER_CACHE = mode;
  process.env.COSMEW_ANTHROPIC_CACHE_TTL = '1h';
  const bodies: ClaudeWire[] = [];
  const client = adapter('anthropic', body => {
    bodies.push(JSON.parse(body));
    return anthropicResponse();
  });
  await client.generate(mainRequest);
  expect(bodies).toHaveLength(1);
  const body = bodies[0]!;
  const tagged = body.messages.flatMap(message => message.content).filter(block => block.cache_control);
  expect(tagged.map(block => block.text)).toEqual(
    mode === 'on' ? ['Stable prefix', 'Appended block 20'] : ['Appended block 19', 'Appended block 20'],
  );
  const directives = [...body.tools, ...body.system, ...tagged].map(block => block.cache_control);
  expect(directives).toHaveLength(4);
  for (const directive of directives)
    expect(directive).toEqual(mode === 'on' ? {type: 'ephemeral', ttl: '1h'} : {type: 'ephemeral'});
});

test('extended Anthropic TTL rejection falls back to 5m before removing cache controls', async () => {
  process.env.COSMEW_OPT_PROVIDER_CACHE = 'on';
  process.env.COSMEW_ANTHROPIC_CACHE_TTL = '1h';
  const bodies: ClaudeWire[] = [];
  const client = adapter('anthropic', body => {
    bodies.push(JSON.parse(body));
    return body.includes('"ttl":"1h"')
      ? Response.json(
          {type: 'error', error: {type: 'invalid_request_error', message: 'Unsupported cache_control.ttl'}},
          {status: 400},
        )
      : anthropicResponse();
  });
  await client.generate(mainRequest);
  await client.generate(mainRequest);
  expect(bodies.map(body => body.tools[0]?.cache_control)).toEqual([
    {type: 'ephemeral', ttl: '1h'},
    {type: 'ephemeral'},
    {type: 'ephemeral'},
  ]);
});

test.each(['on', 'off'])(
  'direct Chat uses a stable hashed key without changing stateless history, mode %s',
  async mode => {
    process.env.COSMEW_OPT_PROVIDER_CACHE = mode;
    const bodies: Array<{prompt_cache_key?: string; previous_response_id?: string; messages: unknown[]}> = [];
    const client = adapter('chat', body => {
      bodies.push(JSON.parse(body));
      return Response.json({
        id: 'chatcmpl_fixture',
        model: 'gpt-4.1-mini',
        created: 1,
        choices: [{index: 0, message: {role: 'assistant', content: 'Done'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 1200, completion_tokens: 2, total_tokens: 1202},
      });
    });
    const request: ModelRequest = {
      ...mainRequest,
      modelId: 'gpt-4.1-mini',
      messages: [{role: 'user', content: 'Stable prefix'}],
      tools: [],
    };
    const history = [
      ...request.messages,
      {role: 'assistant' as const, content: 'Done'},
      {role: 'user' as const, content: 'Next'},
    ];
    await client.generate(request);
    await client.generate({...request, messages: history});
    await client.generate({...request, cacheKey: 'different-session'});
    expect(bodies.map(body => body.prompt_cache_key)).toEqual(
      mode === 'on'
        ? [promptCacheKey('test-session'), promptCacheKey('test-session'), promptCacheKey('different-session')]
        : [undefined, undefined, undefined],
    );
    expect(bodies[1]?.messages.slice(1)).toEqual(history);
    expect(bodies.every(body => body.previous_response_id === undefined)).toBe(true);
  },
);

test.each(['on', 'off'])(
  'custom chat gateways receive hashed x-session-id and x-session-affinity headers without body prompt_cache_key, mode %s',
  async mode => {
    process.env.COSMEW_OPT_PROVIDER_CACHE = mode;
    const seen: Array<{headers: Headers; body: Record<string, unknown>}> = [];
    const customGateway = (httpHeaders?: Record<string, string>) => {
      const provider: Provider = {
        id: 'localhost-20128',
        name: 'Local 9Router Gateway',
        protocol: 'chat',
        baseURL: 'http://127.0.0.1:20128/v1',
        auth: 'api-key',
        catalog: 'openai',
        metadataVersion: 1,
        timeoutMs: 5000,
        ...(httpHeaders ? {httpHeaders} : {}),
      };
      const vault = memoryVault();
      vault.values.set('key', 'dummy-api-key');
      const account: Account = {
        id: crypto.randomUUID(),
        providerId: provider.id,
        alias: 'gateway',
        status: 'valid',
        credential: {kind: 'keyring', key: 'key'},
        validatedAt: null,
      };
      const transport = new ProviderTransport(provider, account, vault, {authorize() {}}, (async (_url, init) => {
        seen.push({headers: new Headers(init?.headers), body: JSON.parse(String(init?.body))});
        return Response.json({
          id: 'chatcmpl_gw',
          model: 'ag/gemini-4-neon-high',
          created: 1,
          choices: [{index: 0, message: {role: 'assistant', content: 'Done'}, finish_reason: 'stop'}],
          usage: {prompt_tokens: 1200, completion_tokens: 2, total_tokens: 1202},
        });
      }) as typeof fetch);
      return new ProviderAdapter(transport, 'ag/gemini-4-neon-high');
    };

    const req: ModelRequest = {
      ...mainRequest,
      modelId: 'ag/gemini-4-neon-high',
      messages: [{role: 'user', content: 'Stable gateway prefix'}],
      tools: [],
    };
    const gw = customGateway();
    await gw.generate(req);
    await gw.generate({...req, cacheKey: 'other-session'});
    const expectedFirst = mode === 'on' ? promptCacheKey('test-session') : null;
    const expectedSecond = mode === 'on' ? promptCacheKey('other-session') : null;
    expect(seen[0]?.headers.get('x-session-id')).toBe(expectedFirst);
    expect(seen[0]?.headers.get('x-session-affinity')).toBe(expectedFirst);
    expect(seen[1]?.headers.get('x-session-id')).toBe(expectedSecond);
    expect(seen[1]?.headers.get('x-session-affinity')).toBe(expectedSecond);
    expect(seen.every(item => item.body.prompt_cache_key === undefined)).toBe(true);

    // Caller-configured static headers take precedence and are never overwritten.
    const pinned = customGateway({'x-session-id': 'caller-pinned-id'});
    await pinned.generate(req);
    expect(seen[2]?.headers.get('x-session-id')).toBe('caller-pinned-id');
    expect(seen[2]?.headers.get('x-session-affinity')).toBe(expectedFirst);
  },
);
