import {afterEach, expect, jest, test} from 'bun:test';
import {createTranscriptBatcher} from './stream-batch';
import type {TranscriptState} from './logic';

afterEach(() => jest.useRealTimers());
function setup() {
  jest.useFakeTimers();
  const commits: TranscriptState[] = [];
  const batch = createTranscriptBatcher({items: []}, state => commits.push(state));
  batch.apply({type: 'begin', id: 'turn', prompt: 'Hello', now: 0});
  commits.length = 0;
  const delta = (text: string) => batch.apply({type: 'event', event: {type: 'textDelta', text}, now: 1});
  return {batch, commits, delta};
}
test('many deltas in 50 ms publish one streaming commit, without resetting the deadline', () => {
  const {batch, commits, delta} = setup();
  for (let i = 0; i < 40; i++) delta('a');
  jest.advanceTimersByTime(49);
  delta('tail');
  expect(commits).toHaveLength(0);
  jest.advanceTimersByTime(1);
  expect(commits).toHaveLength(1);
  expect(commits[0]!.items.at(-1)!.content).toBe('a'.repeat(40) + 'tail');
  delta('next');
  jest.advanceTimersByTime(49);
  expect(commits).toHaveLength(1);
  jest.advanceTimersByTime(1);
  expect(commits).toHaveLength(2);
  batch.dispose();
});
test('completion flushes the tail immediately in the same commit', () => {
  const {batch, commits, delta} = setup();
  delta('answer');
  batch.apply({
    type: 'event',
    event: {type: 'completed', finishReason: 'stop', usage: {inputTokens: null, outputTokens: null, costUSD: null}},
    now: 2,
  });
  expect(commits).toHaveLength(1);
  expect(commits[0]!.items.at(-1)).toMatchObject({content: 'answer', streaming: false});
  jest.advanceTimersByTime(100);
  expect(commits).toHaveLength(1);
});
test('cancellation retains already received text and reasoning in arrival order', () => {
  const {batch, commits, delta} = setup();
  batch.apply({type: 'event', event: {type: 'reasoningDelta', text: 'think'}, now: 1});
  delta('partial');
  batch.apply({type: 'finish', cancelled: true, now: 2});
  expect(commits).toHaveLength(1);
  expect(commits[0]!.items.at(-1)).toMatchObject({
    content: 'partial',
    reasoning: 'think',
    streaming: false,
    interrupted: true,
    parts: [
      {kind: 'reasoning', text: 'think', at: 1},
      {kind: 'text', text: 'partial', at: 1},
    ],
  });
});
test('tool and steering transitions flush text to the correct item before advancing', () => {
  const {batch, commits, delta} = setup();
  delta('before tool');
  batch.apply({type: 'event', event: {type: 'toolCallComplete', call: {id: 'call', name: 'read', input: {}}}, now: 2});
  delta('after tool');
  batch.apply({type: 'event', event: {type: 'steered', steerId: 'next', content: 'Continue'}, now: 3});
  delta('new answer');
  batch.flush();
  expect(commits.at(-1)!.items.map(item => item.content)).toEqual([
    'Hello',
    'before toolafter tool',
    'Continue',
    'new answer',
  ]);
  expect(commits[0]!.items.at(-1)!.parts?.map(part => part.kind)).toEqual(['text', 'tools']);
});
test('snapshot flushes received text for export and disposal prevents late commits', () => {
  const {batch, commits, delta} = setup();
  delta('export me');
  expect(batch.snapshot().items.at(-1)!.content).toBe('export me');
  expect(commits).toHaveLength(1);
  delta('unmounted');
  batch.dispose();
  jest.advanceTimersByTime(100);
  expect(commits).toHaveLength(1);
});
