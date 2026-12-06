/** @jsxImportSource @opentui/solid */
import {describe, expect, setSystemTime, spyOn, test} from 'bun:test';

import type {BackgroundTask, BackgroundTaskEvent} from '@cosmew/sdk';
import {FutrynError} from '@cosmew/contracts';
import {ThemeEngine} from '../../../theme/theme';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture, selection, session} from '../../../core/features/picker/test-fixture';

import {renderSolid} from '../../testing/render-solid';
import {BackgroundTasksDialog} from '.';
import {AgentConversation} from './conversation';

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
    expect(view.frame()).toContain('Done');
    expect(view.frame()).toContain('Exit 0');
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
    expect(view.frame()).toContain('● running · Compile');
    expect(view.frame()).toContain('✔ done · Finished job');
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

      await settle();
      setSystemTime(new Date('2026-11-29T00:00:05.000Z'));
      const solid = await renderSolid(() => <BackgroundTasksDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        setSystemTime();
        await solid.unmount();
      }
    });
  }
});

test('BackgroundTasksDialog creates 0 timers when idle and paints semantic task colors', async () => {
  const intervalSpy = spyOn(globalThis, 'setInterval');
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.initialize();
  const tokens = themeEngine.getActiveTokens();
  const doneTask: BackgroundTask = {
    id: 'done-1',
    kind: 'shell',
    status: 'done',
    description: 'Tests passed',
    startedAt: '2026-11-29T00:00:00.000Z',
    outputTail: 'ok',
    exitCode: 0,
  };
  const failedTask: BackgroundTask = {
    id: 'fail-1',
    kind: 'shell',
    status: 'failed',
    description: 'Build failed',
    startedAt: '2026-11-29T00:00:00.000Z',
    outputTail: 'err',
    exitCode: 1,
  };
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [doneTask, failedTask],
  });
  fixture.client.createSession();
  const view = await renderSolid(() => <BackgroundTasksDialog width={90} />, {
    client: fixture.client,
    themeEngine,
    width: 90,
    rows: 24,
  });
  try {
    expect(intervalSpy).not.toHaveBeenCalled();
    const hex = (c: {toInts(): number[]}) =>
      '#' +
      c
        .toInts()
        .slice(0, 3)
        .map(v => v.toString(16).padStart(2, '0'))
        .join('');
    const spans = view.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('✘ failed') && hex(s.fg) === tokens.error.toLowerCase())).toBe(true);
  } finally {
    intervalSpy.mockRestore();
    await view.unmount();
  }
});

test('AgentConversation live-refreshes remote session transcript while subagent status stays running', async () => {
  let stepCount = 1;
  let getSessionCalls = 0;
  let listener: (() => void) | undefined;
  const fixture = dialogFixture({
    startSession: () => ({id: 'parent', selection, messages: []}),
    subagents: () => [
      {
        id: 'remote-child-1',
        parentConversationId: 'parent',
        parentTurnId: null,
        callId: 'c1',
        depth: 1,
        agentType: 'explore',
        description: 'Remote run',
        selection,
        forkContext: false,
        background: true,
        status: 'running',
        toolCount: stepCount,
        usage: null,
        createdAt: '2026-11-29T00:00:00.000Z',
        finishedAt: null,
        steps: Array.from({length: stepCount}, (_, idx) => ({kind: 'text' as const, text: `Step ${idx + 1}`})),
        summary: '',
      },
    ],
  });
  fixture.client.createSession();
  // Simulate a remote client exposing `.call(...)`
  const remoteClient = Object.assign(fixture.client, {
    call: async (method: string, id: string) => {
      if (method === 'getSession') {
        getSessionCalls++;
        return {
          ...session,
          id,
          messages: [
            {
              role: 'assistant' as const,
              content: `Remote message ${getSessionCalls}`,
              revision: getSessionCalls,
              state: 'committed' as const,
            },
          ],
        };
      }
      return undefined;
    },
    onBackgroundTaskEvent: (cb: () => void) => {
      listener = cb;
      return () => {
        listener = undefined;
      };
    },
  });

  const view = await renderSolid(
    () => (
      <AgentConversation
        task={{
          id: 'remote-child-1',
          kind: 'agent',
          status: 'running',
          description: 'Remote run',
          outputTail: '',
          startedAt: '2026-11-29T00:00:00.000Z',
        }}
        width={80}
        onBack={() => {}}
        onStop={() => {}}
      />
    ),
    {client: remoteClient, width: 80, rows: 24},
  );
  try {
    await Bun.sleep(10);
    await view.flush();
    expect(getSessionCalls).toBe(1);
    expect(view.frame()).toContain('Remote message 1');

    // Status remains 'running', but toolCount/steps change + event arrives -> must re-fetch getSession
    stepCount = 2;
    listener?.();
    await Bun.sleep(10);
    await view.flush();
    expect(getSessionCalls).toBeGreaterThanOrEqual(2);
    expect(view.frame()).toContain('Remote message 2');
  } finally {
    await view.unmount();
  }
});
