/** @jsxImportSource @opentui/solid */
import {afterEach, expect, jest, test} from 'bun:test';
import {createEffect} from 'solid-js';
import type {Message} from '@cosmew/contracts';
import {dialogFixture} from '../../testing/dialog-fixture';
import {renderSolid} from '../../testing/render-solid';
import {Text} from '../../ui/primitives/primitives';
import {useTranscript} from './use-transcript';

afterEach(() => jest.useRealTimers());

async function setup() {
  const {client} = dialogFixture();
  let transcript!: ReturnType<typeof useTranscript>;
  const commits: string[] = [];
  function Probe() {
    transcript = useTranscript();
    createEffect(() => commits.push(transcript.items.at(-1)?.content ?? ''));
    return <Text>{transcript.items.at(-1)?.content ?? ''}</Text>;
  }
  const view = await renderSolid(() => <Probe />, {client});
  return {transcript, view, commits};
}

test('the Solid transcript publishes one batch and preserves a cancelled tail immediately', async () => {
  const {transcript, view, commits} = await setup();
  try {
    expect(transcript.begin('Question', 'turn', 'model-a')).toBe('turn');
    commits.length = 0;
    jest.useFakeTimers();
    for (let i = 0; i < 25; i++) transcript.applyEvent({type: 'textDelta', text: 'a'});
    expect(commits).toEqual([]);
    jest.advanceTimersByTime(99);
    expect(commits).toEqual([]);
    transcript.applyEvent({type: 'textDelta', text: 'tail'});
    jest.advanceTimersByTime(1);
    expect(commits).toEqual(['a'.repeat(25) + 'tail']);
    transcript.applyEvent({type: 'textDelta', text: ' cancelled'});
    transcript.finish({cancelled: true});
    expect(commits).toEqual(['a'.repeat(25) + 'tail', 'a'.repeat(25) + 'tail cancelled']);
    expect(transcript.items.at(-1)).toMatchObject({streaming: false, interrupted: true, model: 'model-a'});
    jest.advanceTimersByTime(100);
    expect(commits).toHaveLength(2);
  } finally {
    jest.useRealTimers();
    await view.unmount();
  }
});

test('reasoning-to-answer and completion publish immediately in arrival order', async () => {
  const {transcript, view, commits} = await setup();
  try {
    transcript.begin('Question', 'turn');
    commits.length = 0;
    jest.useFakeTimers();
    transcript.applyEvent({type: 'reasoningDelta', text: 'think'});
    transcript.applyEvent({type: 'textDelta', text: 'answer'});
    expect(commits).toEqual(['answer']);
    transcript.applyEvent({
      type: 'completed',
      finishReason: 'stop',
      usage: {inputTokens: null, outputTokens: null, costUSD: null},
    });
    expect(commits).toEqual(['answer', 'answer']);
    expect(transcript.items.at(-1)).toMatchObject({content: 'answer', reasoning: 'think', streaming: false});
    expect(transcript.items.at(-1)?.parts?.map(part => part.kind)).toEqual(['reasoning', 'text']);
    jest.advanceTimersByTime(100);
    expect(commits).toHaveLength(2);
  } finally {
    jest.useRealTimers();
    await view.unmount();
  }
});

test('tools and steering flush buffered text to its owner before advancing the active response', async () => {
  const {transcript, view} = await setup();
  try {
    transcript.begin('Hello', 'turn');
    transcript.applyEvent({type: 'textDelta', text: 'before tool'});
    transcript.applyEvent({type: 'toolCallComplete', call: {id: 'call', name: 'read', input: {}}});
    expect(transcript.items.at(-1)?.parts?.map(part => part.kind)).toEqual(['text', 'tools']);
    transcript.applyEvent({type: 'textDelta', text: 'after tool'});
    transcript.applyEvent({type: 'steered', steerId: 'next', content: 'Continue'});
    transcript.applyEvent({type: 'textDelta', text: 'new answer'});
    transcript.flush();
    expect(transcript.items.map(item => item.content)).toEqual([
      'Hello',
      'before toolafter tool',
      'Continue',
      'new answer',
    ]);
  } finally {
    await view.unmount();
  }
});

test('snapshot flushes for export and cleanup prevents late streaming commits', async () => {
  const {transcript, view, commits} = await setup();
  transcript.begin('Hello', 'turn');
  commits.length = 0;
  jest.useFakeTimers();
  transcript.applyEvent({type: 'textDelta', text: 'export me'});
  expect(transcript.snapshot().at(-1)?.content).toBe('export me');
  expect(commits).toEqual(['export me']);
  transcript.applyEvent({type: 'textDelta', text: 'unmounted'});
  await view.unmount();
  jest.advanceTimersByTime(100);
  transcript.flush();
  transcript.applyEvent({type: 'textDelta', text: 'late'});
  expect(commits).toEqual(['export me']);
});

test('preemption drops provisional text while preserving each observed hook exactly once', async () => {
  const {transcript, view} = await setup();
  try {
    transcript.begin('work', 'turn');
    const hook = {type: 'hook.ran' as const, event: 'PostToolUse' as const, name: 'Check', summary: 'Completed'};
    transcript.applyEvent(hook);
    transcript.applyEvent({type: 'started', requestId: 'r'});
    transcript.applyEvent({type: 'textDelta', text: 'discard me'});
    transcript.applyEvent(hook);
    transcript.applyEvent({type: 'responseDiscarded', reason: 'preempted'});
    expect(transcript.items.at(-1)?.content).toBe('');
    expect(transcript.items.at(-1)?.parts?.map(part => part.kind)).toEqual(['hook', 'hook']);
  } finally {
    await view.unmount();
  }
});

test('background completion deduplicates and cannot redirect active output or cancellation', async () => {
  const {transcript, view} = await setup();
  try {
    transcript.begin('work', 'turn');
    transcript.addNotification('task:1', 'Background command completed');
    transcript.addNotification('task:1', 'Background command completed');
    transcript.applyEvent({type: 'textDelta', text: 'Still working'});
    transcript.finish({cancelled: true});
    expect(transcript.items.filter(item => item.id === 'task:1')).toHaveLength(1);
    expect(transcript.items.at(-1)).toMatchObject({id: 'turn', content: 'Still working', interrupted: true});
  } finally {
    await view.unmount();
  }
});

test('interleaved slash commands do not steal model output or leave a streaming response', async () => {
  const {transcript, view} = await setup();
  try {
    transcript.begin('work', 'turn');
    transcript.addCommand('/mcp', 'Closed mcp');
    transcript.applyEvent({type: 'textDelta', text: 'Final answer'});
    transcript.finish();
    expect(transcript.items.find(item => item.id === 'turn')).toMatchObject({
      content: 'Final answer',
      streaming: false,
    });
    expect(transcript.items.find(item => item.content === '/mcp')?.notices).toEqual(['Closed mcp']);
    expect(transcript.items.some(item => item.streaming)).toBe(false);
  } finally {
    await view.unmount();
  }
});

test('replacement turns settle old activity and steering preserves commands and notifications', async () => {
  const {transcript, view} = await setup();
  try {
    transcript.begin('old request', 'old');
    transcript.begin('new request', 'new');
    transcript.addCommand('/mcp', 'Closed mcp');
    transcript.applyEvent({type: 'steered', steerId: 'steer', content: 'finish now'});
    transcript.applyEvent({type: 'textDelta', text: 'Final response'});
    transcript.addNotification('background-done', 'Background task finished');
    transcript.finish();
    expect(transcript.items.find(item => item.id === 'old')?.content).toBe('');
    expect(transcript.items.find(item => item.id === 'steer')).toMatchObject({
      content: 'Final response',
      streaming: false,
    });
    expect(transcript.items.find(item => item.content === '/mcp')?.notices).toEqual(['Closed mcp']);
    expect(transcript.items.find(item => item.id === 'background-done')?.content).toBe('Background task finished');
    expect(transcript.items.some(item => item.streaming)).toBe(false);
  } finally {
    await view.unmount();
  }
});

test('command lifecycle, notices and reset remain available through the mounted state API', async () => {
  const {transcript, view} = await setup();
  try {
    const id = transcript.beginCommand('/test');
    expect(transcript.items.find(item => item.id === id)?.commandPending).toBe(true);
    transcript.finishCommand(id, ['Done']);
    expect(transcript.items.find(item => item.id === id)?.notices).toEqual(['Done']);
    transcript.begin('work', 'turn');
    transcript.addNotice('Safe notice');
    expect(transcript.items.at(-1)?.notices).toContain('Safe notice');
    const messages: Message[] = [
      {role: 'user', content: 'Restored'},
      {role: 'assistant', content: 'Answer'},
    ];
    transcript.reset(messages, 'restored-session');
    expect(transcript.items.map(item => item.content)).toEqual(['Restored', 'Answer']);
    expect(transcript.items.some(item => item.streaming)).toBe(false);
    transcript.reset([]);
    expect(transcript.items).toEqual([]);
  } finally {
    await view.unmount();
  }
});
