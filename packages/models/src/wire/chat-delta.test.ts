import {expect, spyOn, test} from 'bun:test';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {enableChatDeltaValidation} from './chat-delta';

test('plain Chat deltas bypass the full SDK schema while all other frames retain validation', async () => {
  const fragments = Array.from({length: 1000}, (_, i) => ({
    choices: [{delta: i % 2 ? {content: String(i)} : {reasoning_content: String(i)}, finish_reason: null}],
    usage: null,
  }));
  const nonDeltas = [
    {choices: [{delta: {content: 15}, finish_reason: null}]},
    {choices: [{delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 4, completion_tokens: 8}},
  ];
  const wire = [...fragments, ...nonDeltas].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('');
  const model = createOpenAICompatible({
    name: 'fixture',
    baseURL: 'https://example.invalid/v1',
    fetch: (async () => new Response(wire)) as unknown as typeof fetch,
  }).chatModel('fixture');
  const schema = Reflect.get(model, 'chunkSchema') as {safeParseAsync(value: unknown): Promise<unknown>};
  void schema.safeParseAsync;
  const full = spyOn(schema, 'safeParseAsync');
  try {
    const {stream} = await enableChatDeltaValidation(model).doStream({prompt: []});
    const reader = stream.getReader();
    const deltas: string[] = [];
    let errors = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const {value} = next;
      if (value.type === 'text-delta' || value.type === 'reasoning-delta') deltas.push(value.delta);
      if (value.type === 'error') errors++;
    }
    expect(deltas).toEqual(fragments.map((_, i) => String(i)));
    expect(errors).toBe(1);
    expect(full.mock.calls.map(([value]) => value)).toEqual(nonDeltas);
  } finally {
    full.mockRestore();
  }
});
