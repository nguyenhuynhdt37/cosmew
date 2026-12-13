import {expect, test} from 'bun:test';
import type {ModelEvent, SubagentSummaryView} from '@cosmew/contracts';
import {child, dialogFixture, selection} from '../../core/features/picker/test-fixture';
import {openSolid} from './solid-session';

test('shell task controls keep command arguments out of the composer even at wide widths', async () => {
  let taskReads = 0;
  const {client} = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => {
      taskReads++;
      return [
        {
          id: 'shell-task',
          kind: 'shell',
          status: 'running',
          description: 'export FIXTURE=COMMAND_ARGUMENT_MARKER && bun test',
          outputTail: '',
          startedAt: '',
        },
      ];
    },
  });
  client.createSession();
  const ui = await openSolid(client, {width: 160});
  try {
    expect(ui.frame()).toContain('Tasks');
    expect(ui.frame()).not.toContain('COMMAND_ARGUMENT_MARKER');
    const initialReads = taskReads;
    client.emitReactiveEvent('streaming');
    await Bun.sleep(75);
    expect(taskReads).toBe(initialReads);
    await ui.handleKey('ArrowDown');
    expect(ui.frame()).toContain('enter to open');
    expect(ui.frame()).not.toContain('export FIXTURE');
  } finally {
    await ui.close();
  }
});

test('short narrow task area keeps the selected child visible and opens that child', async () => {
  const children = Array.from({length: 4}, (_, i) => ({
    ...child,
    id: `child-${i}`,
    background: false,
    description: `JOB_${i}`,
    steps: [{kind: 'text' as const, text: `OUTPUT_${i}`}],
  }));
  const {client} = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    subagents: () => children,
  });
  client.createSession();
  const ui = await openSolid(client, {width: 40, rows: 16});
  try {
    await ui.handleKey('ArrowDown');
    for (let i = 0; i < 3; i++) await ui.handleKey('ArrowRight');
    expect(ui.frame()).toContain('JOB_3');
    expect(ui.frame().split('\n')).toHaveLength(16);
    await ui.handleKey('Enter');
    await ui.waitFor('OUTPUT_3');
    expect(ui.frame()).not.toContain('OUTPUT_0');
    await ui.handleKey('Escape');
    await ui.type('draft');
    expect(ui.frame()).toContain('draft');
  } finally {
    await ui.close();
  }
});

test('Down discovers a foreground child while chatting, opens its output and stops through the agent port', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {
    finish = resolve;
  });
  const stopped: string[] = [];
  const live: SubagentSummaryView = {
    ...child,
    parentConversationId: 'owner',
    background: false,
    description: 'Inspect live module',
    steps: [{kind: 'text', text: 'PRIVATE_CHILD_OUTPUT'}],
  };
  let calls = 0;
  const {client} = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'fixture'}),
    startSession: () => ({id: 'owner', selection, messages: []}),
    subagents: () => [live],
    stopSubagent: id => {
      stopped.push(id);
      return true;
    },
    async *sendTurn(): AsyncIterable<ModelEvent> {
      calls++;
      yield {type: 'textDelta', text: 'Main response continues.'};
      await pending;
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 1, outputTokens: 1, costUSD: null}};
    },
  });
  client.createSession();
  const ui = await openSolid(client, {width: 80});
  try {
    await ui.submit('work');
    await ui.waitFor('Main response continues.');
    expect(ui.frame()).toContain('Inspect live module');
    expect(ui.frame().match(/Inspect live module/g)).toHaveLength(1);
    expect(ui.frame()).toContain('Tasks · ↓/ctrl+n to manage');
    expect(ui.frame()).not.toContain('PRIVATE_CHILD_OUTPUT');
    await ui.handleKey('ArrowDown');
    expect(ui.frame()).toContain('agent 1/1');
    await ui.handleKey('Enter');
    await ui.waitFor('Inspect live module');
    expect(ui.frame()).toContain('Main chat / Agent');
    await ui.waitFor('PRIVATE_CHILD_OUTPUT');
    live.steps.push({kind: 'text', text: 'LATEST_CHILD_OUTPUT'});
    client.emitReactiveEvent('subagent.progress');
    await ui.waitFor('LATEST_CHILD_OUTPUT');
    await ui.handleKey('Escape');
    expect(stopped).toEqual([]);
    expect(ui.frame()).toContain('esc to leave');
    await ui.handleKey('ArrowDown');
    await ui.handleKey('Enter');
    await ui.waitFor('LATEST_CHILD_OUTPUT');
    await ui.type('x');
    expect(stopped).toEqual([child.id]);
    expect(calls).toBe(1);
  } finally {
    finish();
    await ui.idle();
    await ui.close();
  }
});

test('/tasks can inspect an agent while the main response is still running', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {
    finish = resolve;
  });
  let calls = 0;
  const {client} = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'fixture'}),
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [
      {
        id: 'child',
        kind: 'agent',
        status: 'running',
        description: 'Inspect module',
        outputTail: 'AGENT_OUTPUT',
        startedAt: '',
      },
    ],
    async *sendTurn(): AsyncIterable<ModelEvent> {
      calls++;
      yield {type: 'textDelta', text: 'Main task is running.'};
      await pending;
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 1, outputTokens: 1, costUSD: null}};
    },
  });
  client.createSession();
  const ui = await openSolid(client, {width: 80});
  try {
    await ui.submit('work');
    await ui.waitFor('Main task is running.');
    await ui.executeSlashCommand('/tasks');
    expect(ui.frame()).toContain('Inspect module');
    await ui.handleKey('Enter');
    await ui.waitFor('AGENT_OUTPUT');
    expect(calls).toBe(1);
    finish();
    await ui.idle();
  } finally {
    finish();
    await ui.close();
  }
});

for (const width of [40, 80])
  test(`/tasks opens real background output and returns to the prompt at ${width} columns`, async () => {
    let calls = 0;
    const {client} = dialogFixture({
      startSession: () => ({id: 'task-owner', selection, messages: []}),
      backgroundTasks: () => [
        {
          id: 'finished',
          kind: 'shell',
          status: 'done',
          description: 'Build project',
          outputTail: 'BUILD_OUTPUT',
          exitCode: 0,
          startedAt: '',
        },
      ],
      async *sendTurn() {
        calls++;
      },
    });
    client.createSession();
    const ui = await openSolid(client, {width, rows: 16});
    try {
      await ui.executeSlashCommand('/tasks');
      expect(ui.frame()).toContain('Background tasks');
      expect(ui.frame()).toContain('Build project');
      await ui.handleKey('Enter');
      await ui.waitFor('BUILD_OUTPUT');
      expect(ui.frame()).toContain('Exit 0');
      expect(ui.frame().split('\n')).toHaveLength(16);
      for (const line of ui.frame().split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
      await ui.handleKey('Escape');
      await ui.handleKey('Escape');
      await ui.type('draft after tasks');
      expect(ui.frame()).toContain('draft after tasks');
      expect(calls).toBe(0);
    } finally {
      await ui.close();
    }
  });

test('/tasks shell output and AgentConversation respond to mouse clicks on BreadcrumbBar, Follow, Stop, and Back', async () => {
  const clickText = async (ui: Awaited<ReturnType<typeof openSolid>>, needle: string) => {
    const lines = ui.frame().split('\n');
    for (let row = 0; row < lines.length; row++) {
      const index = lines[row]!.indexOf(needle);
      if (index >= 0) {
        const col = Bun.stringWidth(lines[row]!.slice(0, index)) + 1;
        await ui.press(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`);
        return;
      }
    }
    throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${ui.frame()}`);
  };

  const stoppedTasks: string[] = [];
  const stoppedAgents: string[] = [];
  const {client} = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [
      {
        id: 'shell-run',
        kind: 'shell',
        status: 'running',
        description: 'Watch logs',
        outputTail: Array.from({length: 20}, (_, i) => `tail-row-${i}`).join('\n'),
        startedAt: '2026-11-29T00:00:00.000Z',
      },
    ],
    subagents: () => [
      {
        ...child,
        id: 'agent-run',
        parentConversationId: 'owner',
        description: 'Inspect worker',
        status: 'running',
        steps: [{kind: 'text', text: 'WORKER_STREAM_LINE'}],
      },
    ],
    stopBackgroundTask: async id => {
      stoppedTasks.push(id);
      return true;
    },
    stopSubagent: id => {
      stoppedAgents.push(id);
      return true;
    },
  });
  client.createSession();

  const ui = await openSolid(client, {width: 100, rows: 24});
  try {
    await ui.executeSlashCommand('/tasks');
    expect(ui.frame()).toContain('Watch logs');
    // Agents are listed before shell tasks, so the shell is the second row.
    await ui.handleKey('ArrowDown');
    await ui.handleKey('Enter');
    await ui.waitFor('tail-row-19');
    expect(ui.frame()).toContain('← Tasks / Watch logs');

    // Click [↑ Top] then [⇣ Follow] on TaskOutput status bar
    await clickText(ui, '[↑ Top]');
    expect(ui.frame()).toContain('tail-row-0');
    expect(ui.frame()).toContain('[⇣ Follow]');
    await clickText(ui, '[⇣ Follow]');
    expect(ui.frame()).toContain('tail-row-19');

    // Click [■ Stop] pill on BreadcrumbBar and ← Tasks to return
    await clickText(ui, '[■ Stop]');
    expect(stoppedTasks).toEqual(['shell-run']);
    await clickText(ui, '← Tasks');
    expect(ui.frame()).toContain('Background tasks & agents');

    // Open AgentConversation (first row, in the Agents section) and test [■ Stop] and [← Back] clicks
    await ui.handleKey('ArrowUp');
    await ui.handleKey('Enter');
    await ui.waitFor('WORKER_STREAM_LINE');
    await clickText(ui, '[■ Stop]');
    expect(stoppedAgents).toEqual(['agent-run']);
    await clickText(ui, '[← Back]');
    expect(ui.frame()).toContain('Background tasks & agents');
  } finally {
    await ui.close();
  }
});

test('/tasks StudioTabs, StudioProblemCard, and full-width ClickableFooterBar respond to clicks at 120x40', async () => {
  const clickText = async (ui: Awaited<ReturnType<typeof openSolid>>, needle: string) => {
    const lines = ui.frame().split('\n');
    for (let row = 0; row < lines.length; row++) {
      const index = lines[row]!.indexOf(needle);
      if (index >= 0) {
        const col = Bun.stringWidth(lines[row]!.slice(0, index)) + 1;
        await ui.press(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`);
        return;
      }
    }
    throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${ui.frame()}`);
  };

  const {client} = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    backgroundTasks: () => [
      {
        id: 'shell-run',
        kind: 'shell',
        status: 'running',
        description: 'Dev watcher',
        outputTail: 'watching files',
        startedAt: '2026-11-29T00:00:00.000Z',
      },
      {
        id: 'shell-fail',
        kind: 'shell',
        status: 'failed',
        description: 'Broken build',
        outputTail: 'BUILD_ERR_LINE',
        exitCode: 1,
        startedAt: '2026-11-29T00:00:00.000Z',
      },
    ],
  });
  client.createSession();

  const ui = await openSolid(client, {width: 120, rows: 40});
  try {
    await ui.executeSlashCommand('/tasks');
    const lines = ui.frame().split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Enter output');
    expect(ui.frame()).toContain('2 tasks · 1 running · 1 failed');
    expect(ui.frame()).toContain('Task details');
    expect(ui.frame()).toContain('Output preview');
    const footerLine = lines.find(line => line.includes('Enter output'));
    expect(footerLine).toBeDefined();
    expect(footerLine).toContain('x stop');
    expect(footerLine).toContain('esc close');
    expect(footerLine).not.toContain('│');

    // Click Running tab -> only running task visible
    await clickText(ui, 'Running (1) !');
    expect(ui.frame()).toContain('Dev watcher');
    expect(ui.frame()).not.toContain('Broken build');

    // Click Completed tab -> failed task visible with StudioProblemCard
    await clickText(ui, 'Completed (1)');
    expect(ui.frame()).toContain('Broken build');
    expect(ui.frame()).toContain('⚠ Task failed (Exit 1)');

    // Click Enter output on full-width footer -> opens failed output
    await clickText(ui, 'Enter output');
    await ui.waitFor('BUILD_ERR_LINE');

    // Return to list and click esc close on full-width footer -> closes overlay back to composer
    await ui.handleKey('Escape');
    expect(ui.frame()).toContain('Background tasks & agents');
    await clickText(ui, 'esc close');
    await ui.type('after studio close');
    expect(ui.frame()).toContain('after studio close');
  } finally {
    await ui.close();
  }
});
