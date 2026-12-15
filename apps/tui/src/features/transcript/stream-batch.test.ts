import {afterEach, expect, jest, spyOn, test} from 'bun:test';
import {createTranscriptBatcher} from './stream-batch';
import type {TranscriptState} from './model';
import * as layout from '../../ui/primitives/text-layout';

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
test('many in-line deltas in 100 ms publish one streaming commit, without resetting the deadline', () => {
  const {batch, commits, delta} = setup();
  for (let i = 0; i < 40; i++) delta('a');
  jest.advanceTimersByTime(99);
  delta('tail');
  expect(commits).toHaveLength(0);
  jest.advanceTimersByTime(1);
  expect(commits).toHaveLength(1);
  expect(commits[0]!.items.at(-1)!.content).toBe('a'.repeat(40) + 'tail');
  delta('next');
  jest.advanceTimersByTime(99);
  expect(commits).toHaveLength(1);
  jest.advanceTimersByTime(1);
  expect(commits).toHaveLength(2);
  batch.dispose();
});
test('forty evenly spaced in-line deltas publish ten times per second', () => {
  const {batch, commits, delta} = setup();
  for (let n = 0; n < 40; n++) {
    delta('x');
    jest.advanceTimersByTime(25);
  }
  console.info(`P5 transcript clock / 1 s: 40 in-line deltas, ${commits.length} publications`);
  expect(commits).toHaveLength(10);
  expect(commits.at(-1)?.items.at(-1)?.content).toBe('x'.repeat(40));
  batch.dispose();
});
test('streaming usage and chrome refreshes share the existing ten in-line publications per second', () => {
  const {batch, commits, delta} = setup();
  for (let n = 1; n <= 40; n++) {
    delta('x');
    batch.apply({
      type: 'event',
      event: {type: 'usage', usage: {inputTokens: 12000, outputTokens: n, costUSD: null}},
      now: n * 25,
    });
    batch.requestPublish();
    jest.advanceTimersByTime(25);
  }
  expect(commits).toHaveLength(10);
  expect(commits.at(-1)?.items.at(-1)).toMatchObject({
    content: 'x'.repeat(40),
    usage: {inputTokens: 12000, outputTokens: 40, costUSD: null},
  });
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
  expect(commits).toHaveLength(2);
  expect(commits[0]!.items.at(-1)?.streaming).toBe(true);
  expect(commits[1]!.items.at(-1)).toMatchObject({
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

test('soft wrapping starts a paint and a subsequent newline waits for the next paced paint', () => {
  jest.useFakeTimers();
  const commits: TranscriptState[] = [];
  const batch = createTranscriptBatcher(
    {items: []},
    state => commits.push(state),
    () => 8,
  );
  batch.apply({type: 'begin', id: 'turn', prompt: 'Hello', now: 0});
  const delta = (text: string) => batch.apply({type: 'event', event: {type: 'textDelta', text}, now: 1});
  delta('abcd ef');
  expect(commits).toHaveLength(1);
  delta('gh');
  expect(commits.at(-1)!.items.at(-1)?.content).toBe('abcd efgh');
  delta('\nsecond');
  expect(commits).toHaveLength(2);
  jest.advanceTimersByTime(82);
  expect(commits).toHaveLength(2);
  jest.advanceTimersByTime(1);
  expect(commits).toHaveLength(3);
  expect(commits.at(-1)!.items.at(-1)?.content).toBe('abcd efgh\nsecond');
  batch.dispose();
});
test('a 25 ms line-driven replay publishes at most 15 times per second, and input flushes immediately', () => {
  const {batch, commits, delta} = setup();
  for (let i = 0; i < 1_246; i++) {
    delta(`line ${i}\n`);
    jest.advanceTimersByTime(25);
  }
  console.info(`P7 line replay: ${commits.length} publications for 1,246 deltas in 31.15 s`);
  expect(commits.length / (1_246 * 0.025)).toBeLessThanOrEqual(15);
  delta('pending keystroke');
  batch.flush();
  expect(commits.at(-1)?.items.at(-1)?.content).toBe(
    Array.from({length: 1_246}, (_, i) => `line ${i}\n`).join('') + 'pending keystroke',
  );
  batch.dispose();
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

test('pacing wraps only the pending visual row plus the new suffix', () => {
  const wrap = spyOn(layout, 'wrapText');
  const {batch, delta} = setup();
  try {
    const history = 'old line\n'.repeat(2000);
    delta(history);
    wrap.mockClear();
    for (let i = 0; i < 100; i++) delta('abc ');
    batch.flush();
    expect(wrap.mock.calls.length).toBeGreaterThan(0);
    expect(Math.max(...wrap.mock.calls.map(([source]) => source.length))).toBeLessThanOrEqual(84);
    expect(batch.snapshot().items.at(-1)?.content).toBe(history + 'abc '.repeat(100));
  } finally {
    wrap.mockRestore();
    batch.dispose();
  }
});
