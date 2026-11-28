/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import type {BackgroundTask, BackgroundTaskEvent} from '@cosmew/sdk';
import {FutrynError} from '@cosmew/contracts';
import {renderInk, settle} from '../../../ink/testing';
import {dialogFixture, selection} from '../../../ink/features/picker/test-fixture';
import {BackgroundTasksDialog as InkBackgroundTasksDialog} from '../../../ink/features/background-tasks';
import {renderSolid} from '../../testing/render-solid';
import {BackgroundTasksDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

test('task inspection without an account or active session shows an empty list without starting work', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <BackgroundTasksDialog width={40} />, {client, width: 40, rows: 24});
  try {
    expect(view.frame()).toContain('No background tasks');
    await view.press('x');
    await view.press('\r');
    expect(view.frame()).toContain('No background tasks');
    expect(view.frame()).not.toContain('Stopping task');
  } finally {
    await view.unmount();
  }
});

test('live task output starts at its tail, pauses when scrolled and follows again with End', async () => {
  const item: BackgroundTask = {
    id: 'live',
    kind: 'shell',
    status: 'running',
    description: 'Watch build',
    startedAt: '',
    outputTail: Array.from({length: 20}, (_, i) => `output-${i}`).join('\n'),
  };
  let emit!: (event: BackgroundTaskEvent) => void;
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [item],
    observeBackgroundTasks: listener => {
      emit = listener;
      return () => {};
    },
  });
  fixture.client.createSession();
  const view = await renderSolid(() => <BackgroundTasksDialog width={40} visibleRows={3} />, {
    client: fixture.client,
    width: 40,
    rows: 24,
  });
  try {
    await view.press('\r');
    expect(view.frame()).toContain('output-19');
    expect(view.frame()).not.toContain('output-0\n');
    await view.press('\x1b[A');
    expect(view.frame()).toContain('output-18');
    expect(view.frame()).not.toContain('output-19');
    item.outputTail += '\noutput-20';
    emit({type: 'task.updated', parentSessionId: 'owner', task: {...item}});
    await view.flush();
    expect(view.frame()).not.toContain('output-20');
    await view.press('\x1b[F');
    expect(view.frame()).toContain('output-20');
    item.status = 'done';
    item.exitCode = 0;
    item.outputTail += '\nBUILD_FINISHED';
    emit({type: 'task.finished', parentSessionId: 'owner', task: {...item}});
    await view.flush();
    expect(view.frame()).toContain('BUILD_FINISHED');
    expect(view.frame()).toContain('done');
    expect(view.frame()).toContain('exit 0');
  } finally {
    await view.unmount();
  }
});

test('switching sessions hides old output and late stop completion cannot update the new session view', async () => {
  const first: BackgroundTask = {
    id: 'first',
    kind: 'shell',
    status: 'running',
    description: 'Old job',
    startedAt: '',
    outputTail: 'OLD_SESSION_OUTPUT',
  };
  const next: BackgroundTask = {...first, id: 'second', description: 'New job', outputTail: 'NEW_SESSION_OUTPUT'};
  let created = 0;
  let finish!: (stopped: boolean) => void;
  const stops: string[] = [];
  const fixture = dialogFixture({
    startSession: () => ({id: ++created === 1 ? 'first-session' : 'second-session', selection, messages: []}),
    backgroundTasks: owner => [owner === 'first-session' ? first : next],
    stopBackgroundTask: (id, owner) => {
      stops.push(`${owner}:${id}`);
      return new Promise(resolve => {
        finish = resolve;
      });
    },
  });
  fixture.client.createSession();
  const view = await renderSolid(() => <BackgroundTasksDialog width={40} visibleRows={3} />, {
    client: fixture.client,
    width: 40,
    rows: 24,
  });
  try {
    await view.press('\r');
    expect(view.frame()).toContain('OLD_SESSION_OUTPUT');
    await view.press('x');
    expect(stops).toEqual(['first-session:first']);
    fixture.client.createSession();
    await view.flush();
    expect(view.frame()).not.toContain('OLD_SESSION_OUTPUT');
    expect(view.frame()).toContain('New job');
    finish(true);
    await view.flush();
    expect(view.frame()).not.toContain('Stopping task');
    await view.press('\r');
    expect(view.frame()).toContain('NEW_SESSION_OUTPUT');
  } finally {
    await view.unmount();
  }
});

test('task list opens bounded output directly, Esc returns, and x only stops the highlighted running task', async () => {
  const stopped: string[] = [];
  const tasks: BackgroundTask[] = [
    {
      id: 'build',
      kind: 'shell',
      status: 'running',
      description: 'Compile',
      outputTail: 'last output\u001b]52;c;bad\u0007',
      startedAt: new Date().toISOString(),
    },
    {
      id: 'done',
      kind: 'shell',
      status: 'done',
      description: 'Finished job',
      outputTail: 'complete',
      exitCode: 0,
      startedAt: new Date().toISOString(),
    },
  ];
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => tasks,
    stopBackgroundTask: async (id, owner) => {
      stopped.push(`${owner}:${id}`);
      return true;
    },
  });
  fixture.client.createSession();
  const view = await renderSolid(() => <BackgroundTasksDialog width={80} />, {
    client: fixture.client,
    width: 80,
    rows: 24,
  });
  try {
    expect(view.frame()).toContain('● shell · running · Compile');
    expect(view.frame()).toContain('✔ shell · done · Finished job');
    await view.press('\r');
    expect(view.frame()).toContain('last output');
    expect(view.frame()).not.toContain('bad');
    expect(view.frame()).not.toContain('View output');
    await view.press('\x1b');
    expect(view.frame()).toContain('Background tasks');
    await view.press('\x1b[B');
    await view.press('x');
    expect(stopped).toEqual([]);
    await view.press('\x1b[A');
    await view.press('x');
    expect(stopped).toEqual(['owner:build']);
    expect(view.frame()).toContain('Stopping task');
  } finally {
    await view.unmount();
  }
});

test('a backend refusal leaves the selected task running and never reports a successful stop', async () => {
  const task: BackgroundTask = {
    id: 'running',
    kind: 'shell',
    status: 'running',
    description: 'Build',
    outputTail: '',
    startedAt: '',
  };
  let calls = 0;
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [task],
    stopBackgroundTask: async () => {
      calls++;
      throw new FutrynError('POLICY');
    },
  });
  fixture.client.createSession();
  const view = await renderSolid(() => <BackgroundTasksDialog />, {client: fixture.client, width: 80, rows: 24});
  try {
    await view.press('x');
    expect(calls).toBe(1);
    expect(fixture.client.backgroundTasks()[0]?.status).toBe('running');
    expect(view.frame()).not.toContain('Stopping task');
    expect(view.frame()).toContain('POLICY');
  } finally {
    await view.unmount();
  }
});

describe('BackgroundTasksDialog Ink/Solid frame equivalence', () => {
  const tasks: BackgroundTask[] = [
    {
      id: 'build',
      kind: 'shell',
      status: 'running',
      description: 'Compile',
      outputTail: 'compiling...',
      startedAt: '2026-11-29T00:00:00.000Z',
    },
  ];
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = dialogFixture({
        startSession: () => ({id: 'owner', selection, messages: []}),
        backgroundTasks: () => tasks,
      });
      fixture.client.createSession();
      const ink = renderInk(createElement(InkBackgroundTasksDialog, {width, visibleRows: 8}), {fixture});
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
      await settle();
      const solid = await renderSolid(() => <BackgroundTasksDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        if (width === 40) {
          // Ink preserves a trailing space on wrapped hint lines (` · esc close`); OpenTUI trims leading wrap space.
          const trimWrap = (s: string) =>
            s
              .split('\n')
              .map(line => line.trim())
              .join('\n');
          expect(trimWrap(normalize(solid.frame()))).toBe(trimWrap(normalize(ink.lastFrame() ?? '')));
        } else {
          expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
        }
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    });
  }
});
