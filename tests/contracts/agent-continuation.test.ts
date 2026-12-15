/**
 * ADR 0030: Codex-style continuation semantics of the Futryn Conversation loop, driven by a
 * deterministic in-process model so each stop condition can be forced exactly. Fixture evidence only.
 */
import {afterEach, expect, spyOn, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  providerSchema,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type ToolCall,
  type ToolPort,
  type TurnBudget,
  type Usage,
} from '@cosmew/contracts';
import {Conversation, SAFETY_LIMITS} from '@cosmew/core';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {runExec} from '../../apps/cli/src/cli/exec/main';
import {hasEnabledTools, memoryVault} from '../fixtures';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

type Step = (request: ModelRequest, attempt: number) => ModelEvent[] | Error;
const usage = (input: number, output: number, costUSD: number | null = null): Usage => ({
  inputTokens: input,
  outputTokens: output,
  costUSD,
});
const answer = (text: string, u = usage(10, 5)): ModelEvent[] => [
  {type: 'textDelta', text},
  {type: 'usage', usage: u},
  {type: 'completed', finishReason: 'stop', usage: u},
];
const callRead = (id: string, path = 'a.txt', u = usage(10, 5)): ModelEvent[] => [
  {type: 'toolCallComplete', call: {id, name: 'read', input: {path}}},
  {type: 'usage', usage: u},
  {type: 'completed', finishReason: 'tool_calls', usage: u},
];

function harness(
  step: Step,
  options: {
    budget?: TurnBudget;
    contextLimit?: number;
    outputLimit?: number;
    modelCompaction?: boolean;
    toolContent?: string;
    tools?: ToolPort;
    streamMaxRetries?: number;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'hannes-continuation-'));
  const app = startup(home, {vault: memoryVault()});
  cleanup.push(() => {
    app.db.close();
    rmSync(home, {recursive: true, force: true});
  });
  const requests: ModelRequest[] = [];
  let attempt = 0;
  const invoked: ToolCall[] = [];
  const sleeps: number[] = [];
  const model: ModelPort = {
    async *stream(request) {
      requests.push(request);
      const out = step(request, attempt++);
      if (out instanceof Error) throw out;
      for (const event of out) {
        if (event instanceof Error) throw event;
        yield event;
      }
    },
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
  };
  const tools: ToolPort = {
    descriptors: () => [
      {
        name: 'read',
        description: 'read a file',
        inputSchema: {type: 'object', properties: {path: {type: 'string'}}},
        capability: 'fs.read',
      },
    ],
    invoke: async call => {
      invoked.push(call);
      return {
        callId: call.id,
        name: call.name,
        status: 'ok',
        content: options.toolContent ?? `content of ${(call.input as {path: string}).path}`,
      };
    },
  };
  const conversation = new Conversation(
    {accountId: crypto.randomUUID(), modelId: 'fixture'},
    model,
    app.conversations,
    undefined,
    options.tools ?? tools,
    undefined,
    undefined,
    {
      budget: () => options.budget,
      contextLimit: () => options.contextLimit ?? null,
      outputLimit: () => options.outputLimit ?? null,
      modelCompaction: options.modelCompaction,
      streamMaxRetries: () => options.streamMaxRetries,
      sleep: async ms => {
        sleeps.push(ms);
      },
    },
  );
  const send = async (text = 'go', signal?: AbortSignal) => {
    const events: ModelEvent[] = [];
    for await (const e of conversation.send(text, signal, 4096)) events.push(e); // window = limit − 4096
    return events;
  };
  const receipt = () =>
    JSON.parse(
      (
        app.db
          .query('select data from turn_receipts where conversation = ? order by revision desc')
          .get(conversation.id) as {data: string}
      ).data,
    );
  const task = () => app.conversations.recover(conversation.id).task!;
  return {send, requests, invoked, sleeps, receipt, conversation, task};
}

test('no default ceiling: 50 rounds and 50 calls run until the model ends with text', async () => {
  const h = harness(request =>
    request.messages.filter(m => m.role === 'tool').length < 50
      ? callRead(`c${request.messages.length}`, `file-${request.messages.length}.txt`)
      : answer('done'),
  );
  const events = await h.send();
  expect(h.invoked).toHaveLength(50);
  expect(h.requests).toHaveLength(51);
  expect(events.at(-1)?.type).toBe('completed');
  expect(h.receipt().stopReason).toBe('completed');
});

test('a failed stream is retried (bounded); partial output is discarded visibly, never committed', async () => {
  const transient = harness((_, attempt) => (attempt < 2 ? new FutrynError('TRANSPORT', true) : answer('recovered')));
  expect((await transient.send()).at(-1)?.type).toBe('completed');
  expect(transient.requests).toHaveLength(3);
  // Codex backoff(): 200 ms, then 400 ms, each with ±10% jitter.
  expect(transient.sleeps[0]).toBeWithin(180, 221);
  expect(transient.sleeps[1]).toBeWithin(360, 441);
  expect(transient.sleeps).toHaveLength(2);
  // Exhausted: 1 attempt + SAFETY_LIMITS.roundRetries retries, then a failed turn with its stop reason.
  const down = harness(() => new FutrynError('TRANSPORT', true));
  await expect(down.send()).rejects.toMatchObject({code: 'TRANSPORT'});
  expect(down.requests).toHaveLength(1 + SAFETY_LIMITS.roundRetries);
  expect(down.receipt()).toMatchObject({outcome: 'failed', stopReason: 'failed'});
  // Terminal (non-retryable) errors are never retried.
  const auth = harness(() => new FutrynError('AUTH'));
  await expect(auth.send()).rejects.toMatchObject({code: 'AUTH'});
  expect(auth.requests).toHaveLength(1);
  // ADR 0033 (Codex responses_retry): partial text does not block the retry, but it is discarded
  // visibly and never committed as an answer.
  const partial = harness((_, attempt) =>
    attempt === 0
      ? [{type: 'textDelta', text: 'half'}, new FutrynError('TRANSPORT', true) as unknown as ModelEvent]
      : answer('whole'),
  );
  const events = await partial.send();
  expect(partial.requests).toHaveLength(2);
  expect(events.some(e => e.type === 'responseDiscarded' && e.reason === 'retry')).toBe(true);
  expect(partial.conversation.history().map(m => m.content)).toEqual(['go', 'whole']);
});

test('cancellation while waiting to retry ends the turn as cancelled', async () => {
  const controller = new AbortController();
  const h = harness(() => {
    controller.abort();
    return new FutrynError('TRANSPORT', true);
  });
  await expect(h.send('go', controller.signal)).rejects.toMatchObject({code: 'CANCELLED'});
  expect(h.receipt()).toMatchObject({outcome: 'cancelled', stopReason: 'cancelled'});
});

test('output limit continuation preserves partial text and completed tool results', async () => {
  const u = usage(10, 5);
  const h = harness((_, attempt) =>
    attempt === 0
      ? [
          {type: 'textDelta', text: 'first part'},
          {type: 'toolCallComplete', call: {id: 'once', name: 'read', input: {path: 'a.txt'}}},
          {type: 'completed', finishReason: 'length', usage: u},
        ]
      : answer('remaining part'),
  );
  const events = await h.send();
  expect(h.invoked.map(call => call.id)).toEqual(['once']);
  expect(h.requests[1]!.messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({role: 'assistant', content: 'first part'}),
      expect.objectContaining({role: 'tool', toolCallId: 'once', content: 'content of a.txt'}),
    ]),
  );
  expect(events.filter(event => event.type === 'textDelta').map(event => event.text)).toEqual([
    'first part',
    'remaining part',
  ]);
  expect(
    h.conversation
      .history()
      .filter(message => message.role === 'assistant' && message.content)
      .map(message => message.content),
  ).toEqual(['first part', 'remaining part']);
});

test('output limit recovery stops with OUTPUT_LIMIT after two continuations', async () => {
  const h = harness((_, attempt) => [
    {type: 'textDelta', text: `part ${attempt}`},
    {type: 'completed', finishReason: 'length', usage: usage(10, 5)},
  ]);
  await expect(h.send()).rejects.toMatchObject({code: 'OUTPUT_LIMIT'});
  expect(h.requests).toHaveLength(3);
  expect(h.receipt()).toMatchObject({outcome: 'failed', errorCode: 'OUTPUT_LIMIT'});
  expect(
    h.conversation
      .history()
      .filter(message => message.role === 'assistant')
      .map(message => message.content),
  ).toEqual(['part 0', 'part 1', 'part 2']);
});

async function headlessFixture(
  replies: readonly {text: string; finishReason?: 'length' | 'stop' | 'tool_calls' | 'disconnect'}[],
) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-headless-continuation-'));
  const requests: unknown[] = [];
  const app = startup(join(root, 'state'), {
    vault: memoryVault(),
    fetch: (async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'GET') return Response.json({data: [{id: 'fixture-model'}]});
      const body = (await request.json()) as {stream?: boolean; messages: unknown};
      const base = {id: 'fixture', created: 123, model: 'fixture-model'};
      if (!body.stream)
        return Response.json({
          ...base,
          object: 'chat.completion',
          choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
        });
      const reply = replies[requests.length];
      requests.push(body.messages);
      if (!reply) return Response.json({error: {message: 'Unexpected extra request'}}, {status: 400});
      const delta = {
        role: 'assistant',
        content: reply.text,
        ...(reply.finishReason === 'tool_calls'
          ? {
              tool_calls: [
                {index: 0, id: 'read-once', type: 'function', function: {name: 'read', arguments: '{"path":"."}'}},
              ],
            }
          : {}),
      };
      const packets = [
        {...base, choices: [{index: 0, delta, finish_reason: null}]},
        {
          ...base,
          choices: [{index: 0, delta: {}, finish_reason: reply.finishReason ?? 'stop'}],
          usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15},
        },
      ];
      const headers = {'content-type': 'text/event-stream'};
      const encode = (packet: (typeof packets)[number]) => `data: ${JSON.stringify(packet)}\n\n`;
      if (reply.finishReason === 'disconnect') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(encode(packets[0]!)));
          },
          pull(controller) {
            controller.error(new Error('socket terminated'));
          },
        });
        return new Response(stream, {headers});
      }
      return new Response(packets.map(encode).join('') + 'data: [DONE]\n\n', {headers});
    }) as typeof fetch,
  });
  cleanup.push(() => {
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  });
  app.registry.add(
    providerSchema.parse({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'https://fixture.invalid/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    }),
  );
  await app.accounts.add('fixture', 'fixture', {kind: 'none'});
  const client = app.createFutrynClient(root);
  await client.discoverModels();
  client.selectModel('fixture-model');
  return {app, root, requests};
}

const answerSchema = '{"type":"object","properties":{"answer":{"type":"integer"}},"required":["answer"]}';

function captureStdout() {
  let text = '';
  const output = spyOn(process.stdout, 'write').mockImplementation(chunk => {
    text += String(chunk);
    return true;
  });
  return {text: () => text, restore: () => output.mockRestore()};
}

test.each([undefined, answerSchema])(
  'headless exec joins output-limit text in stdout and -o (schema: %p)',
  async jsonSchema => {
    const {app, root, requests} = await headlessFixture([{text: '{"answer":', finishReason: 'length'}, {text: '42}'}]);
    const stdout = captureStdout();
    try {
      const outputLastMessage = join(root, 'answer.json');
      expect(
        await runExec(app, {workspace: root, prompt: 'Give the answer', json: false, jsonSchema, outputLastMessage}),
      ).toBe(0);
      expect(stdout.text()).toBe('{"answer":42}\n');
      expect(readFileSync(outputLastMessage, 'utf8')).toBe(stdout.text());
      expect(requests).toHaveLength(2);
      expect(requests[1]).toContainEqual(expect.objectContaining({role: 'assistant', content: '{"answer":'}));
    } finally {
      stdout.restore();
    }
  },
);

test('headless JSON repair starts with a fresh answer buffer', async () => {
  const {app, root, requests} = await headlessFixture([{text: '{"answer":"wrong"}'}, {text: '{"answer":42}'}]);
  const stdout = captureStdout();
  try {
    expect(
      await runExec(app, {workspace: root, prompt: 'Give the answer', json: false, jsonSchema: answerSchema}),
    ).toBe(0);
    expect(stdout.text()).toBe('{"answer":42}\n');
    expect(requests).toHaveLength(2);
  } finally {
    stdout.restore();
  }
});

test('headless exec omits tool commentary and discards only provisional text on retry', async () => {
  const {app, root, requests} = await headlessFixture([
    {text: 'Inspecting the project.', finishReason: 'tool_calls'},
    {text: '{"answer":', finishReason: 'length'},
    {text: 'broken', finishReason: 'disconnect'},
    {text: '42}'},
  ]);
  const stdout = captureStdout();
  try {
    expect(await runExec(app, {workspace: root, prompt: 'Give the answer', json: false})).toBe(0);
    expect(stdout.text()).toBe('{"answer":42}\n');
    expect(requests).toHaveLength(4);
    expect(requests[1]).toContainEqual(expect.objectContaining({role: 'tool'}));
    expect(requests[3]).not.toContainEqual(expect.objectContaining({role: 'assistant', content: 'broken'}));
  } finally {
    stdout.restore();
  }
});

test('headless exec retains both text-only responses during artifact correction', async () => {
  const {app, root, requests} = await headlessFixture([
    {text: 'I attempted the work. '},
    {text: 'The requested file was not created.'},
  ]);
  const stdout = captureStdout();
  try {
    expect(await runExec(app, {workspace: root, prompt: 'Create old.html', json: false})).toBe(0);
    expect(stdout.text()).toBe('I attempted the work. The requested file was not created.\n');
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContainEqual(
      expect.objectContaining({
        role: 'user',
        content: expect.stringContaining('Artifact progress correction'),
      }),
    );
  } finally {
    stdout.restore();
  }
});

test.each(['eof', 'empty stop'] as const)('a recoverable %s retries inside the current turn', async failure => {
  const h = harness(
    (_, attempt) => {
      if (attempt > 0) return answer('recovered');
      return failure === 'eof'
        ? [{type: 'toolCallComplete', call: {id: 'once', name: 'read', input: {path: 'a.txt'}}}]
        : [{type: 'completed', finishReason: 'stop', usage: usage(10, 5)}];
    },
    {streamMaxRetries: 1},
  );
  const events = await h.send();
  expect(h.requests).toHaveLength(2);
  expect(h.invoked).toHaveLength(failure === 'eof' ? 1 : 0);
  if (failure === 'eof')
    expect(h.requests[1]!.messages).toContainEqual(expect.objectContaining({role: 'tool', toolCallId: 'once'}));
  expect(events).toContainEqual(expect.objectContaining({type: 'responseDiscarded', reason: 'retry', attempt: 1}));
});

test.each([false, true])('provider context overflow compacts before retry (second rejection: %s)', async twice => {
  const h = harness(
    (request, index) => {
      if (index === 0) return answer('earlier investigation '.repeat(500));
      if (index === 1 || (twice && index === 3)) return new FutrynError('CONTEXT_LIMIT');
      if (request.messages.at(-1)?.content.startsWith('CONTEXT CHECKPOINT.')) return answer('earlier evidence');
      return answer('continued from checkpoint');
    },
    {contextLimit: 30_000},
  );
  await h.send('Find the source');
  if (twice) await expect(h.send('Continue finding the source')).rejects.toMatchObject({code: 'CONTEXT_LIMIT'});
  else {
    const events = await h.send('Continue finding the source');
    expect(events).toContainEqual(expect.objectContaining({type: 'context.compacted', strategy: 'model'}));
    expect(events.at(-1)?.type).toBe('completed');
  }
  expect(h.requests).toHaveLength(4);
  expect(h.requests[2]!.tools).toEqual([]);
  expect(JSON.stringify(h.requests[3]!.messages).length).toBeLessThan(JSON.stringify(h.requests[1]!.messages).length);
});

test('provider context rejection after visible output does not restart the response', async () => {
  const h = harness(() => [
    {type: 'textDelta', text: 'partial'},
    new FutrynError('CONTEXT_LIMIT') as unknown as ModelEvent,
  ]);
  await expect(h.send()).rejects.toMatchObject({code: 'CONTEXT_LIMIT'});
  expect(h.requests).toHaveLength(1);
});

test('forced overflow truncation keeps the reduced prefix on subsequent tool rounds', async () => {
  const original = 'first large result: ' + 'e'.repeat(21_580);
  const h = harness(
    (request, attempt) => {
      if (attempt === 0) return callRead('large');
      if (request.messages.some(m => m.toolCallId === 'large' && m.content === original))
        return new FutrynError('CONTEXT_LIMIT');
      if (attempt === 2) return callRead('follow-up', 'b.txt');
      return answer('done');
    },
    {contextLimit: 30_000, modelCompaction: false, toolContent: original},
  );
  const events = await h.send();
  expect(h.requests).toHaveLength(4);
  const rejected = h.requests[1]!.messages;
  const reduced = h.requests[2]!.messages;
  const followUp = h.requests[3]!.messages;
  expect(original).toHaveLength(21_600);
  expect(rejected.find(m => m.toolCallId === 'large')?.content).toBe(original);
  expect(reduced.find(m => m.toolCallId === 'large')?.content).toContain('context truncation');
  expect(followUp.slice(0, reduced.length)).toEqual(reduced);
  expect(followUp.find(m => m.toolCallId === 'follow-up')?.content).toBe(original);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'toolResult',
      result: expect.objectContaining({callId: 'large', content: original}),
    }),
  );
  expect(h.conversation.history().find(m => m.toolCallId === 'large')?.content).toBe(original);
});

test('steering away from an artifact keeps pending command collection', async () => {
  const steering = 'Cancel that request. Do not create or modify anything. Only explain the design.';
  const sessionId = crypto.randomUUID();
  const h = harness(
    (_, attempt) =>
      attempt === 0
        ? [
            {type: 'toolCallComplete', call: {id: 'partial', name: 'write', input: {path: 'old.html'}}},
            {type: 'toolCallComplete', call: {id: 'check', name: 'exec_command', input: {cmd: 'check design'}}},
            {type: 'completed', finishReason: 'tool_calls', usage: usage(10, 5)},
          ]
        : answer('The design separates layout from content.'),
    {
      tools: {
        descriptors: () => [
          {
            name: 'exec_command',
            description: 'start a check',
            capability: 'process.execute',
            inputSchema: {type: 'object'},
          },
          {name: 'write', description: 'write a file', capability: 'fs.write', inputSchema: {type: 'object'}},
        ],
        invoke: async call => ({
          callId: call.id,
          name: call.name,
          status: 'ok',
          ...(call.name === 'write'
            ? {content: JSON.stringify({changes: [{path: 'old.html', action: 'create'}]})}
            : {sessionId, content: 'Running'}),
        }),
      },
    },
  );
  for await (const event of h.conversation.send('Create old.html')) {
    if (event.type === 'toolResult' && event.result.name === 'exec_command')
      expect(h.conversation.steer(steering).accepted).toBe(true);
  }
  expect(h.requests).toHaveLength(2);
  expect(h.requests[1]!.messages).toContainEqual(expect.objectContaining({role: 'user', content: steering}));
  expect(h.task()).toMatchObject({
    objective: steering,
    latestRequest: steering,
    artifactTargets: [],
    state: 'unfinished',
    verifiedActions: expect.arrayContaining([
      expect.objectContaining({callId: 'partial', status: 'changed:old.html'}),
      expect.objectContaining({callId: 'check', status: 'running:' + sessionId}),
    ]),
    pending: [
      expect.stringContaining('Resolve command check '),
      expect.stringContaining('Collect command session ' + sessionId),
    ],
  });
});

test.each([
  ['Actually, just explain the design of old.html.', []],
  ['Cancel that request to create old.html.', []],
  ['Cancel that request. Write new.html instead.', ['new.html']],
  ['Create new.html instead of old.html.', ['new.html']],
  ['Also create new.html.', ['old.html', 'new.html']],
  ['Do not modify the layout. Use blue buttons.', ['old.html']],
] as const)('steering %p updates only superseded artifact obligations', async (steering, wanted) => {
  const h = harness(() => answer('Here is the result.'), {
    tools: {
      descriptors: () => [
        {name: 'write', description: 'write a file', capability: 'fs.write', inputSchema: {type: 'object'}},
      ],
      invoke: async () => {
        throw new Error('No write was requested by the fixture model');
      },
    },
  });
  for await (const event of h.conversation.send('Create old.html')) {
    if (event.type === 'textDelta' && h.requests.length === 2)
      expect(h.conversation.steer(steering).accepted).toBe(true);
  }
  const lastRequest = h.requests.at(-1)!;
  const correction = lastRequest.messages.find(m => m.content.includes('Artifact progress correction'));
  expect(h.task().artifactTargets).toEqual([...wanted]);
  if (wanted.length) expect(correction?.content).toContain(JSON.stringify(wanted));
  else expect(correction).toBeUndefined();
});

const pause = (text?: string): ModelEvent[] => [
  ...(text === undefined ? [] : [{type: 'textDelta' as const, text}]),
  {type: 'completed', finishReason: 'pause_turn', endTurn: false, usage: usage(10, 5)},
];

test('the third consecutive empty pause fails with PROTOCOL', async () => {
  const h = harness((_, attempt) => (attempt < 3 ? pause(attempt === 1 ? '  ' : undefined) : answer('too late')));
  await expect(h.send()).rejects.toMatchObject({code: 'PROTOCOL'});
  expect(h.requests).toHaveLength(3);
  expect(h.receipt()).toMatchObject({outcome: 'failed', errorCode: 'PROTOCOL'});
});

test('a productive pause resets the empty pause count', async () => {
  const h = harness((_, attempt) => (attempt < 5 ? pause(attempt === 2 ? 'continued' : undefined) : answer('done')));
  await h.send();
  expect(h.requests).toHaveLength(6);
  expect(h.requests[5]!.messages).toContainEqual(expect.objectContaining({role: 'assistant', content: 'continued'}));
});

test('provider context rejection does not resend an irreducible first request', async () => {
  const h = harness(() => new FutrynError('CONTEXT_LIMIT'));
  await expect(h.send()).rejects.toMatchObject({code: 'CONTEXT_LIMIT'});
  expect(h.requests).toHaveLength(1);
});

for (const [budget, reason, rounds] of [
  [{maxSteps: 3}, 'budget_steps', 3],
  [{maxToolCalls: 2}, 'budget_tool_calls', 2],
  [{maxTokens: 45}, 'budget_tokens', 3],
  [{maxCostUSD: 0.03}, 'budget_cost', 3],
] as const)
  test(`user budget ${Object.keys(budget)[0]}: tools are withdrawn, the model answers, stop reason ${reason}`, async () => {
    const h = harness(
      request =>
        hasEnabledTools(request)
          ? callRead(`c${request.messages.length}`, 'a.txt', usage(10, 5, 0.01))
          : answer('final without tools'),
      {budget},
    );
    const events = await h.send();
    expect(events.at(-1)?.type).toBe('completed');
    expect(h.invoked).toHaveLength(rounds);
    const final = h.requests.at(-1)!;
    expect(hasEnabledTools(final)).toBe(false);
    if (final.toolChoice === 'none') expect(final.instructions).toBe(h.requests.at(-2)?.instructions);
    else expect(final.instructions).toContain('used up');
    expect(h.receipt().stopReason).toBe(reason);
  });

test('context pressure: near the window the model answers without tools; over it the turn fails honestly', async () => {
  // Window = limit − max output (4096). Each tool result adds ~1 KB of history.
  const big = 'x'.repeat(600);
  const pressure = harness(
    request =>
      hasEnabledTools(request)
        ? callRead(`c${request.messages.length}`, big + request.messages.length)
        : answer('summary before the window fills'),
    // This test covers the no-compaction path (ADR 0054 tests the model summary separately).
    {contextLimit: 4096 + 4000, modelCompaction: false},
  );
  const events = await pressure.send();
  expect(events.at(-1)?.type).toBe('completed');
  const final = pressure.requests.at(-1)!;
  expect(hasEnabledTools(final)).toBe(false);
  if (final.toolChoice === 'none') expect(final.instructions).toBe(pressure.requests.at(-2)?.instructions);
  else expect(final.instructions).toContain('context window is nearly full');
  expect(pressure.receipt().stopReason).toBe('context_window');
  // Nothing was dropped from history to make room: every tool result is still in the last request.
  expect(pressure.requests.at(-1)!.messages.filter(m => m.role === 'tool')).toHaveLength(pressure.invoked.length);
  // A request that cannot fit at all is refused, not truncated.
  const overflow = harness(() => answer('never'), {contextLimit: 4096 + 50});
  await expect(overflow.send('y'.repeat(2000))).rejects.toMatchObject({code: 'CONTEXT_LIMIT'});
  expect(overflow.requests).toHaveLength(0);
  expect(overflow.receipt()).toMatchObject({outcome: 'failed', stopReason: 'context_window'});
});

test('measured provider usage counts toward the window even when the local estimate is small', async () => {
  const h = harness(
    request =>
      hasEnabledTools(request)
        ? callRead(`c${request.messages.length}`, 'a.txt', usage(7000, 10))
        : answer('stopped by measured usage'),
    {contextLimit: 4096 + 8000},
  );
  await h.send();
  expect(h.invoked).toHaveLength(1);
  expect(h.receipt().stopReason).toBe('context_window');
});

test('a smaller request after tool truncation does not inherit measured context from the larger request', async () => {
  const h = harness((_, index) => (index === 0 ? callRead('large', 'a.txt', usage(8100, 0)) : answer('done')), {
    contextLimit: 4096 + 8000,
    modelCompaction: false,
    toolContent: 'observation '.repeat(1600),
  });
  await h.send();
  expect(h.requests).toHaveLength(2);
  expect(h.requests[1]!.messages.find(message => message.role === 'tool')?.content).toContain('context truncation');
});

test('like Codex no output cap is sent unless asked for, and an asked cap is clamped to the model limit', async () => {
  const sent = async (options: {contextLimit?: number; outputLimit?: number}, cap?: number) => {
    const h = harness(() => answer('ok'), options);
    for await (const _ of h.conversation.send('go', undefined, cap)) void _;
    return h.requests[0]!.maxOutputTokens;
  };
  expect(await sent({contextLimit: 400_000, outputLimit: 128_000})).toBeUndefined();
  expect(await sent({contextLimit: 400_000})).toBeUndefined();
  expect(await sent({contextLimit: 400_000, outputLimit: 8_000}, 50_000)).toBe(8_000);
  expect(await sent({contextLimit: 400_000}, 2_000)).toBe(2_000);
});

const replayAccountId = crypto.randomUUID();
const responsesReplay = (text: string, phase: 'commentary' | 'final_answer', u = usage(10, 5)): ModelEvent[] => [
  {type: 'textDelta', text},
  {
    type: 'providerReplay',
    replay: {
      version: 1,
      providerId: 'openai',
      accountId: replayAccountId,
      protocol: 'responses',
      modelId: 'fixture',
      endpointHash: 'a'.repeat(64),
      parts: [{type: 'text', text, metadata: {phase}}],
    },
  },
  {type: 'usage', usage: u},
  {type: 'completed', finishReason: 'stop', usage: u},
];

test('commentary-only stop response continues with a runtime notice until tool execution and final answer', async () => {
  const h = harness((_, attempt) => {
    if (attempt === 0) return responsesReplay('Checking the repository files first.', 'commentary');
    if (attempt === 1) return callRead('c-read', 'a.txt');
    return responsesReplay('Completed the inspection cleanly.', 'final_answer');
  });

  const events = await h.send();
  expect(h.requests).toHaveLength(3);
  expect(h.invoked.map(c => c.id)).toEqual(['c-read']);
  expect(h.requests[1]!.messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({role: 'assistant', content: 'Checking the repository files first.'}),
      expect.objectContaining({role: 'user', content: expect.stringContaining('Continuation reminder')}),
    ]),
  );
  expect(events.at(-1)?.type).toBe('completed');
  expect(h.receipt()).toMatchObject({outcome: 'completed', stopReason: 'completed'});
});

test('commentary-only stop responses stop safely after three continuations without throwing PROTOCOL', async () => {
  const h = harness((_, attempt) => responsesReplay(`Still working update ${attempt}.`, 'commentary'));

  const events = await h.send();
  expect(h.requests).toHaveLength(4);
  expect(h.invoked).toHaveLength(0);
  for (let i = 1; i < 4; i++) {
    expect(h.requests[i]!.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({role: 'user', content: expect.stringContaining('Continuation reminder')}),
      ]),
    );
  }
  expect(events.at(-1)?.type).toBe('completed');
  expect(h.receipt()).toMatchObject({outcome: 'completed', stopReason: 'completed'});
});

test('a real tool call resets the commentary-only continuation budget', async () => {
  const h = harness((_, attempt) => {
    if (attempt < 3) return responsesReplay(`Pre-tool commentary ${attempt}.`, 'commentary');
    if (attempt === 3) return callRead('r-reset', 'a.txt');
    if (attempt < 7) return responsesReplay(`Post-tool commentary ${attempt}.`, 'commentary');
    return responsesReplay('Final answer after reset.', 'final_answer');
  });

  const events = await h.send();
  expect(h.invoked.map(c => c.id)).toEqual(['r-reset']);
  expect(h.requests).toHaveLength(8);
  expect(events.at(-1)?.type).toBe('completed');
  expect(h.receipt()).toMatchObject({outcome: 'completed', stopReason: 'completed'});
});

test('non-pause endTurn=false responses are bounded and complete safely without looping forever', async () => {
  const h = harness((_, attempt) => [
    {type: 'textDelta', text: `Chunk ${attempt}.`},
    {type: 'completed', finishReason: 'stop', endTurn: false, usage: usage(10, 5)},
  ]);

  const events = await h.send();
  expect(h.requests).toHaveLength(6);
  expect(events.at(-1)?.type).toBe('completed');
  expect(h.receipt()).toMatchObject({outcome: 'completed', stopReason: 'completed'});
});
