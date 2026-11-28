/** @jsxImportSource react */
import {afterEach, expect, jest, test} from 'bun:test';
import {useLayoutEffect} from 'react';
import {cleanup} from 'ink-testing-library';
import {Text} from '../../render';
import {renderInk, settle} from '../../testing';
import {useTranscript} from './use-transcript';

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

test('the transcript hook commits one batch and immediately preserves a cancelled tail', async () => {
  let transcript!: ReturnType<typeof useTranscript>;
  const commits: string[] = [];
  function Probe() {
    transcript = useTranscript();
    useLayoutEffect(() => {
      commits.push(transcript.items.at(-1)?.content ?? '');
    }, [transcript.items]);
    return <Text>{transcript.items.at(-1)?.content ?? ''}</Text>;
  }
  const view = renderInk(<Probe />);
  await settle();
  transcript.begin('Question', 'turn');
  await settle();
  commits.length = 0;
  jest.useFakeTimers();
  for (let i = 0; i < 25; i++) transcript.applyEvent({type: 'textDelta', text: 'a'});
  await settle();
  expect(commits).toEqual([]);
  jest.advanceTimersByTime(49);
  await settle();
  expect(commits).toEqual([]);
  jest.advanceTimersByTime(1);
  await settle();
  expect(commits).toEqual(['a'.repeat(25)]);
  transcript.applyEvent({type: 'textDelta', text: ' tail'});
  transcript.finish({cancelled: true});
  await settle();
  expect(commits).toEqual(['a'.repeat(25), 'a'.repeat(25) + ' tail']);
  expect(transcript.items.at(-1)).toMatchObject({streaming: false, interrupted: true});
  expect(view.lastFrame()).toContain('a'.repeat(25) + ' tail');
  view.unmount();
  jest.advanceTimersByTime(100);
  expect(commits).toHaveLength(2);
});
