/** @jsxImportSource @opentui/solid */
import {describe, expect, setSystemTime, spyOn, test} from 'bun:test';

import type {BackgroundTask, BackgroundTaskEvent} from '@cosmew/sdk';
import {FutrynError} from '@cosmew/contracts';
import {ThemeEngine} from '../../theme/engine';
import {settle} from '../../testing/wait';
import {dialogFixture, selection, session} from '../../testing/dialog-fixture';

import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {renderSolid} from '../../testing/render-solid';
import {BackgroundTasksDialog} from './main';
import {AgentConversation} from './conversation/main';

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

const locate = (frame: string, needle: string) => {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
};

test('TaskOutput dialog exposes clickable BreadcrumbBar Stop/Back and ClickableFooterBar Follow/Stop/Back', async () => {
  const stopped: string[] = [];
  const item: BackgroundTask = {
    id: 'shell-1',
    kind: 'shell',
    status: 'running',
    description: 'Run test suite',
    startedAt: '2026-11-29T00:00:00.000Z',
    outputTail: Array.from({length: 18}, (_, i) => `log-line-${i}`).join('\n'),
  };
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [item],
    stopBackgroundTask: async id => {
      stopped.push(id);
      return true;
    },
  });
  fixture.client.createSession();

  const view = await renderSolid(() => <BackgroundTasksDialog width={80} visibleRows={4} />, {
    client: fixture.client,
    width: 80,
    rows: 24,
  });
  try {
    await view.press('\r');
    expect(view.frame()).toContain('← Tasks / Run test suite');
    expect(view.frame()).toContain('[■ Stop]');
    expect(view.frame()).toContain('log-line-17');

    // Scroll to top using [↑ Top], then resume tail by clicking footer Follow action
    const topPos = locate(view.frame(), '[↑ Top]');
    await view.mockMouse.click(topPos.column + 2, topPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('log-line-0');

    const followFooterPos = locate(view.frame(), 'follow latest');
    await view.mockMouse.click(followFooterPos.column + 2, followFooterPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('log-line-17');
    expect(view.frame()).toContain('following');

    // Click [■ Stop] pill on BreadcrumbBar
    const stopPos = locate(view.frame(), '[■ Stop]');
    await view.mockMouse.click(stopPos.column + 2, stopPos.row, 0);
    await view.flush();
    expect(stopped).toEqual(['shell-1']);
    expect(view.frame()).toContain('Stopping task');

    // Click ← Tasks on BreadcrumbBar to return to list
    const backPos = locate(view.frame(), '← Tasks');
    await view.mockMouse.click(backPos.column + 2, backPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Background tasks & agents');
  } finally {
    await view.unmount();
  }
});

test('AgentConversation toolbar clicks trigger Back, Switch, Stop, Message, Detailed, Follow and stay bounded at 40x15', async () => {
  const switches: number[] = [];
  let backs = 0;
  let stops = 0;
  const messages = [
    {
      role: 'assistant' as const,
      content: 'FIRST_ENTRY',
      toolCalls: [{id: 't1', name: 'read', input: {path: 'src/app.ts'}}],
      revision: 1,
      state: 'committed' as const,
    },
    {
      role: 'tool' as const,
      toolName: 'read',
      toolCallId: 't1',
      content: 'DETAILED_TOOL_BODY',
      revision: 1,
      state: 'committed' as const,
    },
    ...Array.from({length: 18}, (_, idx) => ({
      role: 'assistant' as const,
      content: `MSG_${idx}`,
      revision: 1,
      state: 'committed' as const,
    })),
  ];
  const fixture = dialogFixture({
    startSession: () => ({id: 'parent', selection, messages: []}),
    subagents: () => [
      {
        id: 'agent-1',
        parentConversationId: 'parent',
        parentTurnId: null,
        callId: 'c1',
        depth: 1,
        agentType: 'explore',
        description: 'Inspect layout',
        selection,
        forkContext: false,
        background: true,
        status: 'running',
        toolCount: 1,
        usage: null,
        createdAt: '2026-11-29T00:00:00.000Z',
        finishedAt: null,
        steps: [],
        summary: '',
      },
    ],
    getSession: id => ({...session, id, messages}),
  });
  fixture.client.createSession();

  const view = await renderSolid(
    () => (
      <AgentConversation
        task={{
          id: 'agent-1',
          kind: 'agent',
          status: 'running',
          description: 'Inspect layout',
          outputTail: '',
          startedAt: '2026-11-29T00:00:00.000Z',
        }}
        width={100}
        onBack={() => {
          backs++;
        }}
        onStop={() => {
          stops++;
        }}
        onSwitch={delta => {
          switches.push(delta);
        }}
        agentPosition="1/2"
      />
    ),
    {client: fixture.client, width: 100, rows: 24},
  );
  try {
    expect(view.frame()).toContain('[← Back]');
    expect(view.frame()).toContain('[◀]');
    expect(view.frame()).toContain('[▶]');
    expect(view.frame()).toContain('[■ Stop]');
    expect(view.frame()).toContain('[✎ Message]');
    expect(view.frame()).toContain('[☷ Detailed]');

    // Click [◀] and [▶]
    const prevPos = locate(view.frame(), '[◀]');
    await view.mockMouse.click(prevPos.column + 1, prevPos.row, 0);
    await view.flush();
    const nextPos = locate(view.frame(), '[▶]');
    await view.mockMouse.click(nextPos.column + 1, nextPos.row, 0);
    await view.flush();
    expect(switches).toEqual([-1, 1]);

    // Scroll to top -> [⇣ Follow] appears; click [☷ Detailed] reveals tool body; click [⇣ Follow] jumps to tail
    await view.press('\x1b[H');
    expect(view.frame()).toContain('FIRST_ENTRY');
    expect(view.frame()).toContain('[⇣ Follow]');
    expect(view.frame()).not.toContain('DETAILED_TOOL_BODY');

    const detailedPos = locate(view.frame(), '[☷ Detailed]');
    await view.mockMouse.click(detailedPos.column + 2, detailedPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('DETAILED_TOOL_BODY');

    const followPos = locate(view.frame(), '[⇣ Follow]');
    await view.mockMouse.click(followPos.column + 2, followPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('MSG_17');
    expect(view.frame()).toContain('following');

    // Click [✎ Message] enters compose mode; clicking [■ Stop] while composing is ignored
    const msgPos = locate(view.frame(), '[✎ Message]');
    await view.mockMouse.click(msgPos.column + 2, msgPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Message: ▏');
    const stopWhileCompose = locate(view.frame(), '[■ Stop]');
    await view.mockMouse.click(stopWhileCompose.column + 2, stopWhileCompose.row, 0);
    await view.flush();
    expect(stops).toBe(0);
    await view.press('\x1b');

    // Click [■ Stop] and [← Back] outside compose mode
    const stopPos = locate(view.frame(), '[■ Stop]');
    await view.mockMouse.click(stopPos.column + 2, stopPos.row, 0);
    await view.flush();
    expect(stops).toBe(1);

    const backPos = locate(view.frame(), '[← Back]');
    await view.mockMouse.click(backPos.column + 2, backPos.row, 0);
    await view.flush();
    expect(backs).toBe(1);
  } finally {
    await view.unmount();
  }

  // Narrow 40x15 check: no line overflows 40 columns and height fits
  const narrow = await renderSolid(
    () => (
      <AgentConversation
        task={{
          id: 'agent-1',
          kind: 'agent',
          status: 'running',
          description: 'Inspect layout in narrow terminal viewport',
          outputTail: '',
          startedAt: '2026-11-29T00:00:00.000Z',
        }}
        width={40}
        onBack={() => {}}
        onStop={() => {}}
        onSwitch={() => {}}
        agentPosition="1/2"
      />
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const lines = narrow.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrow.unmount();
  }
});

test('BackgroundTasksDialog supports StudioTabs (1–3, Tab/Shift+Tab, mouse click), StudioOverview semantic colors, and 0 idle timers', async () => {
  const intervalSpy = spyOn(globalThis, 'setInterval');
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await themeEngine.setTheme('dark');
  const tokens = themeEngine.getActiveTokens();
  const hex = (c: {toInts(): number[]}) =>
    '#' +
    c
      .toInts()
      .slice(0, 3)
      .map(v => v.toString(16).padStart(2, '0'))
      .join('');

  const tasks: BackgroundTask[] = [
    {
      id: 'done-1',
      kind: 'shell',
      status: 'done',
      description: 'Lint passed',
      startedAt: '2026-11-29T00:00:00.000Z',
      outputTail: 'all clean',
      exitCode: 0,
    },
    {
      id: 'fail-1',
      kind: 'shell',
      status: 'failed',
      description: 'Typecheck failed',
      startedAt: '2026-11-29T00:00:00.000Z',
      outputTail: 'TS2322',
      exitCode: 2,
    },
    {
      id: 'stop-1',
      kind: 'shell',
      status: 'stopped',
      description: 'Stopped server',
      startedAt: '2026-11-29T00:00:00.000Z',
      outputTail: 'stopped',
    },
  ];
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => tasks,
  });
  fixture.client.createSession();

  const view = await renderSolid(() => <BackgroundTasksDialog />, {
    client: fixture.client,
    themeEngine,
    width: 120,
    rows: 30,
  });
  try {
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(view.frame()).toContain('All (3) !');
    expect(view.frame()).toContain('Running (0)');
    expect(view.frame()).toContain('Completed (3)');
    expect(view.frame()).toContain('3 tasks · 1 done · 1 failed · 1 stopped');

    const spans = view.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('1 done') && hex(s.fg) === tokens.success.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('1 failed') && hex(s.fg) === tokens.error.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('1 stopped') && hex(s.fg) === tokens.foregroundMuted.toLowerCase())).toBe(
      true,
    );

    // Press 2 -> Running tab shows empty state and x is a no-op
    await view.press('2');
    expect(view.frame()).toContain('No running tasks');
    await view.press('x');
    expect(view.frame()).not.toContain('Stopping task');

    // Press 3 -> Completed tab lists finished tasks
    await view.press('3');
    expect(view.frame()).toContain('Lint passed');
    expect(view.frame()).toContain('Typecheck failed');

    // Click All tab with mouse
    const allPos = locate(view.frame(), 'All (3) !');
    await view.mockMouse.click(allPos.column + 1, allPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Stopped server');

    // Tab and Shift+Tab rotate tabs
    await view.press('\t');
    expect(view.frame()).toContain('No running tasks');
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('Lint passed');
  } finally {
    intervalSpy.mockRestore();
    await view.unmount();
  }
});

test('BackgroundTasksDialog renders StudioProblemCard for failed/waiting tasks and full-width ClickableFooterBar in split mode', async () => {
  const stopped: string[] = [];
  const tasks: BackgroundTask[] = [
    {
      id: 'shell-run',
      kind: 'shell',
      status: 'running',
      description: 'Watch server',
      startedAt: '2026-11-29T00:00:00.000Z',
      outputTail: 'listening on 3000',
    },
    {
      id: 'shell-fail',
      kind: 'shell',
      status: 'failed',
      description: 'Typecheck failed',
      startedAt: '2026-11-29T00:00:00.000Z',
      outputTail: 'TS2322 type mismatch',
      exitCode: 2,
    },
  ];
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => tasks,
    subagents: () => [
      {
        id: 'agent-wait',
        parentConversationId: 'owner',
        parentTurnId: null,
        callId: 'c1',
        depth: 1,
        agentType: 'worker',
        description: 'Needs approval',
        selection,
        forkContext: false,
        background: true,
        status: 'running',
        toolCount: 1,
        usage: null,
        createdAt: '2026-11-29T00:00:00.000Z',
        finishedAt: null,
        steps: [],
        summary: '',
      },
    ],
    stopBackgroundTask: async id => {
      stopped.push(id);
      return true;
    },
  });
  fixture.client.createSession();
  fixture.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command',
    target: 'bun test',
    reason: 'Run suite',
    subagent: {agentId: 'agent-wait', agentType: 'worker', description: 'Needs approval'},
  });

  const view = await renderSolid(() => <BackgroundTasksDialog />, {client: fixture.client, width: 120, rows: 30});
  try {
    // Single-line full-width ClickableFooterBar outside the master column
    const footerLine = view
      .frame()
      .split('\n')
      .find(line => line.includes('Enter output'));
    expect(footerLine).toBeDefined();
    expect(footerLine).toContain('x stop');
    expect(footerLine).toContain('→ actions');
    expect(footerLine).toContain('esc close');
    expect(footerLine).not.toContain('│');

    // Agents are listed first: the waiting agent is highlighted and shows its warning card.
    expect(view.frame()).toContain('⚠ Waiting for permission approval');
    await view.press('\x1b[B');

    // Click x stop and Enter output directly on footer
    const stopPos = locate(view.frame(), 'x stop');
    await view.mockMouse.click(stopPos.column + 1, stopPos.row, 0);
    await view.flush();
    expect(stopped).toEqual(['shell-run']);

    const openPos = locate(view.frame(), 'Enter output');
    await view.mockMouse.click(openPos.column + 1, openPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('listening on 3000');
    await view.press('\x1b');

    // Failed task shows StudioProblemCard with Exit code and clickable quick fix
    await view.press('\x1b[B');
    expect(view.frame()).toContain('⚠ Task failed (Exit 2)');
    const fixPos = locate(view.frame(), 'Quick fix: press Enter (Open full output)');
    await view.mockMouse.click(fixPos.column + 2, fixPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('TS2322 type mismatch');
    await view.press('\x1b');
  } finally {
    await view.unmount();
  }

  // Narrow 40x15 + NO_COLOR stays bounded and uses compact tab labels
  const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await noColorEngine.initialize();
  const narrow = await renderSolid(() => <BackgroundTasksDialog width={40} visibleRows={4} />, {
    client: fixture.client,
    themeEngine: noColorEngine,
    width: 40,
    rows: 15,
  });
  try {
    expect(narrow.frame()).toContain('[All(3)] Running(2) Done(1)');
    for (const line of narrow.frame().split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrow.unmount();
  }
});

test('BackgroundTasksDialog renders Full-Height 40-row layout with close button, footerDivider, Rich Inspector StudioMetaGrid, expanded output preview, 0 idle timers, and 40x15 safety', async () => {
  const intervalSpy = spyOn(globalThis, 'setInterval');
  let closed = 0;
  const tasks: BackgroundTask[] = [
    {
      id: 'shell-full-1',
      kind: 'shell',
      status: 'done',
      description: 'bun run test:suite',
      exitCode: 0,
      startedAt: '2026-11-29T00:00:00.000Z',
      outputTail: Array.from({length: 20}, (_, idx) => `preview-line-${idx + 1}`).join('\n'),
    },
    ...Array.from({length: 16}, (_, idx) => ({
      id: `shell-extra-${idx + 2}`,
      kind: 'shell' as const,
      status: 'done' as const,
      description: `Background job ${idx + 2}`,
      exitCode: 0,
      startedAt: '2026-11-29T00:00:00.000Z',
      outputTail: `done-${idx + 2}`,
    })),
  ];
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => tasks,
  });
  fixture.client.createSession();

  const full = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <BackgroundTasksDialog
          width={120}
          onClose={() => {
            closed++;
          }}
        />
      </LiveDialog>
    ),
    {client: fixture.client, width: 120, rows: 40},
  );
  try {
    expect(intervalSpy).not.toHaveBeenCalled();
    const lines = full.frame().split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Background tasks & agents');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Enter output');
    expect(lines[39]).toContain('esc close');
    // Inspector frame stretches down to right above footerDivider
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Rich Inspector: Task details + StudioMetaGrid + expanded Output preview (14 trailing lines)
    expect(full.frame()).toContain('Task details');
    expect(full.frame()).toContain('Exit code');
    expect(full.frame()).toContain('shell-full-1');
    expect(full.frame()).toContain('Command');
    expect(full.frame()).toContain('Output preview');
    expect(full.frame()).toContain('preview-line-7');
    expect(full.frame()).toContain('preview-line-20');

    // Expanded visibleRows renders > 12 tasks simultaneously at 40 rows
    expect(full.frame()).toContain('Background job 15');

    // Clicking ✕ Esc triggers onClose
    const closePos = locate(full.frame(), '✕ Esc');
    await full.mockMouse.click(closePos.column + 1, closePos.row, 0);
    await full.flush();
    expect(closed).toBe(1);

    // TaskOutput sub-view stays 40 rows tall with ✕ Esc, footerDivider, pinned footer, and tall output viewport
    await full.press('\r');
    const outputLines = full.frame().split('\n');
    expect(outputLines).toHaveLength(40);
    expect(outputLines[1]).toContain('bun run test:suite');
    expect(outputLines[1]).toContain('✕ Esc');
    expect(outputLines[38]).toContain('─'.repeat(116));
    expect(outputLines[39]).toContain('follow latest');
    expect(full.frame()).toContain('preview-line-1');
    expect(full.frame()).toContain('preview-line-20');
  } finally {
    intervalSpy.mockRestore();
    await full.unmount();
  }

  // Empty Full-Height view still renders ✕ Esc, footerDivider, and pinned footer
  let emptyClosed = 0;
  const emptyFixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [],
  });
  emptyFixture.client.createSession();
  const emptyFull = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <BackgroundTasksDialog
          width={120}
          onClose={() => {
            emptyClosed++;
          }}
        />
      </LiveDialog>
    ),
    {client: emptyFixture.client, width: 120, rows: 40},
  );
  try {
    const lines = emptyFull.frame().split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('esc close');
    const closePos = locate(emptyFull.frame(), '✕ Esc');
    await emptyFull.mockMouse.click(closePos.column + 1, closePos.row, 0);
    await emptyFull.flush();
    expect(emptyClosed).toBe(1);
  } finally {
    await emptyFull.unmount();
  }

  // Narrow 40x15 fullScreen hides ✕ Esc and footerDivider and fits cleanly
  const narrowFull = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <BackgroundTasksDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const lines = narrowFull.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(narrowFull.frame()).not.toContain('✕ Esc');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
    expect(lines[14]).toContain('esc close');
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrowFull.unmount();
  }
});

describe('Agents and Shell & dev servers are separate sections', () => {
  const child = {
    id: 'agent-1',
    parentConversationId: 'owner',
    parentTurnId: null,
    callId: 'c1',
    depth: 1,
    agentType: 'explore',
    description: 'Review the parser',
    selection,
    forkContext: false,
    background: true,
    status: 'running' as const,
    toolCount: 0,
    usage: null,
    createdAt: '2026-11-29T00:00:00.000Z',
    finishedAt: null,
    steps: [],
    summary: '',
  };
  const shells = (): BackgroundTask[] => [
    {
      id: 'dev',
      kind: 'shell',
      status: 'running',
      description: 'npm run dev',
      outputTail: 'VITE ready\n  Local: http://localhost:5173/',
      startedAt: new Date().toISOString(),
    },
    {
      id: 'lint',
      kind: 'shell',
      status: 'running',
      description: 'bun run lint',
      outputTail: 'checking',
      startedAt: new Date().toISOString(),
    },
  ];

  async function open(width = 120) {
    const fixture = dialogFixture({
      startSession: () => ({id: 'owner', selection, messages: []}),
      backgroundTasks: () => shells(),
      subagents: () => [child],
    });
    fixture.client.createSession();
    const view = await renderSolid(() => <BackgroundTasksDialog width={width} />, {
      client: fixture.client,
      width,
      rows: 40,
    });
    return view;
  }

  test('the mixed list gets section headings, kind icons and a dev server flagged with its URL', async () => {
    const view = await open();
    try {
      const frame = view.frame();
      expect(frame).toContain('Agents · 1 (1 running)');
      expect(frame).toContain('Shell & dev servers · 2 (2 running)');
      expect(frame).toContain('◆ ● running · Review the parser');
      expect(frame).toContain('⇄ ● running · npm run dev · http://localhost:5173');
      expect(frame).toContain('$ ● running · bun run lint');
      expect(frame.indexOf('Review the parser')).toBeLessThan(frame.indexOf('npm run dev'));
      expect(frame).toContain('Agents (1)');
      expect(frame).toContain('Shell & servers (2)');
    } finally {
      await view.unmount();
    }
  });

  test('digit 4 shows only agents and 5 only shell tasks and servers; Enter still opens output', async () => {
    const view = await open();
    try {
      await view.press('4');
      expect(view.frame()).toContain('Review the parser');
      expect(view.frame()).not.toContain('npm run dev');
      await view.press('5');
      expect(view.frame()).toContain('npm run dev');
      expect(view.frame()).not.toContain('Review the parser');
      await view.press('\r');
      expect(view.frame()).toContain('Local: http://localhost:5173/');
    } finally {
      await view.unmount();
    }
  });

  test('narrow dialogs keep the three status tabs and ignore the kind shortcuts', async () => {
    const view = await open(50);
    try {
      expect(view.frame()).not.toContain('Shell & servers');
      await view.press('4');
      expect(view.frame()).toContain('npm run');
      expect(view.frame()).toContain('Review the');
    } finally {
      await view.unmount();
    }
  });
});
