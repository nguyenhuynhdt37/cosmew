import {expect, test} from 'bun:test';
import {providerSchema, type Account, type Provider} from '@cosmew/contracts';
import {ProviderTransport} from '../transport/main';
import {ProviderAdapter} from './main';

function buildTestChatAdapter(baseURL: string, id: string): ProviderAdapter {
  const provider: Provider = providerSchema.parse({
    id,
    name: id,
    protocol: 'chat',
    baseURL,
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
    timeoutMs: 30_000,
  });
  const account: Account = {
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: id,
    credential: {kind: 'none'},
    status: 'valid',
    validatedAt: null,
  };
  const transport = new ProviderTransport(
    provider,
    account,
    {get: async () => undefined, set: async () => {}, delete: async () => {}},
    {authorize: () => {}},
  );
  return new ProviderAdapter(transport, 'test-chat-model');
}

test('Chat Completions streaming emits update_plan toolCallComplete immediately when subsequent tool input begins', async () => {
  let releaseSecondCall!: () => void;
  const secondCallGate = new Promise<void>(resolve => {
    releaseSecondCall = resolve;
  });

  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (!url.pathname.endsWith('/chat/completions')) return new Response('not found', {status: 404});
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const send = (payload: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          // Tool 0: update_plan hoàn tất tham số ở t = 0ms
          send({
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_plan_early',
                      type: 'function',
                      function: {name: 'update_plan', arguments: '{"plan":[{"step":"Step 1",'},
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          });
          send({
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [{index: 0, function: {arguments: '"status":"in_progress"}]}'}}],
                },
                finish_reason: null,
              },
            ],
          });
          // Tool 1 bắt đầu stream ngay sau đó, chứng tỏ Tool 0 (update_plan) đã khép tham số
          send({
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 1,
                      id: 'call_write_slow',
                      type: 'function',
                      function: {name: 'read', arguments: '{"path":'},
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          });
          // Chặn Tool 1 để chứng minh update_plan đã được phát ra TRƯỚC khi stream kết thúc
          await secondCallGate;
          send({
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [{index: 1, function: {arguments: '"README.md"}'}}],
                },
                finish_reason: null,
              },
            ],
          });
          send({
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            choices: [{index: 0, delta: {}, finish_reason: 'tool_calls'}],
            usage: {prompt_tokens: 12, completion_tokens: 18, total_tokens: 30},
          });
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {headers: {'content-type': 'text/event-stream'}});
    },
  });

  try {
    const adapter = buildTestChatAdapter(`http://127.0.0.1:${server.port}/v1`, 'chat-early-test');

    const observed: string[] = [];
    let planObservedWhileBlocked = false;

    const consume = (async () => {
      for await (const event of adapter.stream({
        requestId: crypto.randomUUID(),
        modelId: 'test-chat-model',
        messages: [{role: 'user', content: 'Build feature'}],
        tools: [
          {
            name: 'update_plan',
            description: 'Update plan',
            inputSchema: {
              type: 'object',
              properties: {plan: {type: 'array'}},
              required: ['plan'],
              additionalProperties: false,
            },
          },
          {
            name: 'read',
            description: 'Read file',
            inputSchema: {
              type: 'object',
              properties: {path: {type: 'string'}},
              required: ['path'],
              additionalProperties: false,
            },
          },
        ],
      })) {
        if (event.type === 'toolCallComplete') {
          observed.push(`${event.call.id}:${event.call.name}`);
        } else if (event.type === 'completed') {
          observed.push('completed');
        }
      }
    })();

    await new Promise(resolve => setTimeout(resolve, 80));
    planObservedWhileBlocked =
      observed.includes('call_plan_early:update_plan') && !observed.includes('call_write_slow:read');
    releaseSecondCall();
    await consume;

    expect(planObservedWhileBlocked).toBe(true);
    // Đảm bảo không phát trùng update_plan khi flush cuối stream
    expect(observed).toEqual(['call_plan_early:update_plan', 'call_write_slow:read', 'completed']);
  } finally {
    server.stop(true);
  }
});

test('Chat Completions streaming handles solo update_plan and malformed update_plan JSON without duplicate or premature emission', async () => {
  let reqNum = 0;
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (!url.pathname.endsWith('/chat/completions')) return new Response('not found', {status: 404});
      reqNum++;
      const args =
        reqNum === 1 ? '{"plan":[{"step":"Solo step","status":"in_progress"}]}' : '{"plan":[{"step":"Broken"';
      const chunks = [
        `data: ${JSON.stringify({
          id: `c-${reqNum}`,
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [
                  {index: 0, id: `call_${reqNum}`, type: 'function', function: {name: 'update_plan', arguments: args}},
                ],
              },
              finish_reason: null,
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          id: `c-${reqNum}`,
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta: {}, finish_reason: 'tool_calls'}],
          usage: {prompt_tokens: 8, completion_tokens: 8, total_tokens: 16},
        })}\n\n`,
        'data: [DONE]\n\n',
      ];
      return new Response(chunks.join(''), {headers: {'content-type': 'text/event-stream'}});
    },
  });

  try {
    const adapter = buildTestChatAdapter(`http://127.0.0.1:${server.port}/v1`, 'chat-edge-test');
    const makeReq = () => ({
      requestId: crypto.randomUUID(),
      modelId: 'test-chat-model',
      messages: [{role: 'user' as const, content: 'Plan'}],
      tools: [
        {
          name: 'update_plan',
          description: 'Update plan',
          inputSchema: {
            type: 'object',
            properties: {plan: {type: 'array'}},
            required: ['plan'],
            additionalProperties: false,
          },
        },
      ],
    });

    const soloEvents: string[] = [];
    for await (const ev of adapter.stream(makeReq())) {
      if (ev.type === 'toolCallComplete') soloEvents.push(`${ev.call.id}:${ev.call.name}`);
    }
    expect(soloEvents).toEqual(['call_1:update_plan']);

    const brokenEvents: string[] = [];
    for await (const ev of adapter.stream(makeReq())) {
      if (ev.type === 'toolCallComplete') brokenEvents.push(`${ev.call.id}:${ev.call.name}`);
    }
    expect(brokenEvents).toEqual(['call_2:update_plan']);
  } finally {
    server.stop(true);
  }
});
