/** @jsxImportSource @opentui/solid */
import {describe, expect, setSystemTime, spyOn, test} from 'bun:test';

import type {SubagentSummaryView} from '@cosmew/contracts';
import {ThemeEngine} from '../../theme/engine';
import {dialogFixture, selection} from '../../testing/dialog-fixture';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {renderSolid} from '../../testing/render-solid';
import {AgentsDialog} from './main';
import {isReadOnlyAgentType} from './presentation';

const locate = (frame: string, needle: string) => {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
};

const child: SubagentSummaryView = {
  id: 'child-12345678',
  parentConversationId: 'sess-1',
  parentTurnId: null,
  callId: 'call-1',
  depth: 1,
  agentType: 'explore',
  description: 'Inspect rendering',
  selection: {accountId: selection.accountId, modelId: selection.modelId},
  forkContext: false,
  background: true,
  status: 'running',
  toolCount: 1,
  usage: {inputTokens: 10, outputTokens: 20, costUSD: null},
  createdAt: '2026-11-29T00:00:00.000Z',
  finishedAt: '2026-11-29T00:00:05.000Z',
  summary: 'Found layout issue',
  steps: [{kind: 'text', text: 'Found layout issue'}],
};

test('agents expose types, live search, run actions, details viewer, transcript, and stopping through SDK', async () => {
  let stopped = '';
  const fixture = dialogFixture({
    agentTypes: () => ({
      types: [{name: 'explore', source: 'builtin', description: 'Read files', tools: ['read']}],
      warnings: [],
      errors: [],
    }),
    subagents: () => [child],
    inspectSubagent: () => child,
    stopSubagent: id => {
      stopped = id;
      return true;
    },
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const view = await renderSolid(() => <AgentsDialog width={100} />, {client: fixture.client, width: 100, rows: 40});
  try {
    expect(view.frame()).toContain('Search agents…');
    expect(view.frame()).toContain('Built-in');
    expect(view.frame()).not.toContain('┌');
    expect(view.frame()).not.toContain('│');

    // Live filter directly without '/' -> Enter opens Child Run Actions view
    await view.press('Inspect rendering');
    await view.press('\r');
    expect(view.frame()).toContain('Agent · child-12345678');
    expect(view.frame()).toContain('View transcript');
    expect(view.frame()).toContain('Inspect run details & output');
    expect(view.frame()).toContain('Stop agent');

    // Open full scrollable run summary -> Esc steps back 1 level to actions
    await view.press('\x1b[B');
    await view.press('\r');
    expect(view.frame()).toContain('Run details · child-12345678');
    expect(view.frame()).toContain('Found layout issue');
    await view.press('\x1b');
    expect(view.frame()).toContain('Agent · child-12345678');

    // Select Stop agent (3rd option) -> stops child via SDK
    await view.press('\x1b[B');
    await view.press('\x1b[B');
    await view.press('\r');
    expect(stopped).toBe(child.id);
  } finally {
    await view.unmount();
  }

  const transcript = await renderSolid(() => <AgentsDialog width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 40,
  });
  try {
    await transcript.press('Inspect rendering');
    await transcript.press('\r');
    await transcript.press('\r'); // First option: View transcript
    expect(transcript.frame()).toContain('Found layout issue');
  } finally {
    await transcript.unmount();
  }
});

test('AgentsDialog runs live elapsed timer only when running, paints ● current marker, supports Left/Right sibling switching, and views completed transcript when tools are disabled', async () => {
  const siblingA: SubagentSummaryView = {
    ...child,
    id: 'child-aaaa1111',
    description: 'First worker',
    status: 'completed',
    createdAt: '2026-11-29T00:00:00.000Z',
    finishedAt: '2026-11-29T00:00:04.000Z',
    summary: 'Result from sibling A',
    steps: [{kind: 'text', text: 'Result from sibling A'}],
  };
  const siblingB: SubagentSummaryView = {
    ...child,
    id: 'child-bbbb2222',
    description: 'Second worker',
    status: 'completed',
    createdAt: '2026-11-29T00:00:00.000Z',
    finishedAt: '2026-11-29T00:00:09.000Z',
    summary: 'Result from sibling B',
    steps: [{kind: 'text', text: 'Result from sibling B'}],
  };

  // 1. Zero setInterval calls when no subagent is running (idle/completed)
  const intervalSpy = spyOn(globalThis, 'setInterval');
  const idleFixture = dialogFixture({
    subagents: () => [siblingA, siblingB],
    inspectSubagent: id => [siblingA, siblingB].find(s => s.id === id),
  });
  idleFixture.ports.resumeSession = id => ({id, selection, messages: []});
  idleFixture.client.resumeSession('sess-1');
  const idleView = await renderSolid(() => <AgentsDialog width={100} />, {
    client: idleFixture.client,
    width: 100,
    rows: 30,
  });
  try {
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(idleView.frame()).toContain('First worker');
    expect(idleView.frame()).toContain('✔ completed · 4s');
    await idleView.press('\r'); // Open siblingA actions
    expect(idleView.frame()).toContain('Agent · child-aaaa1111');
    expect(idleView.frame()).toContain('sibling (1/2)');
    await idleView.press('\x1b[C'); // Right arrow -> switch to siblingB
    expect(idleView.frame()).toContain('Agent · child-bbbb2222');
    expect(idleView.frame()).toContain('sibling (2/2)');

    // Open transcript for siblingB, then switch back to siblingA with Left arrow
    await idleView.press('\r');
    expect(idleView.frame()).toContain('Result from sibling B');
    await idleView.press('\x1b[D');
    expect(idleView.frame()).toContain('Result from sibling A');

    // Disabling model tools still lets user read the opened completed transcript
    idleFixture.client.setToolsEnabled(false);
    await idleView.flush();
    expect(idleView.frame()).toContain('Result from sibling A');
    await idleView.press('i'); // Attempting to message when tools disabled explains why
    expect(idleView.frame()).toContain('tools are disabled');
  } finally {
    intervalSpy.mockRestore();
    await idleView.unmount();
  }

  // 2. Live timer ticks when a running agent is present and paints ● current marker + semantic warning color
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.initialize();
  const tokens = themeEngine.getActiveTokens();
  const runningChild: SubagentSummaryView = {
    ...child,
    id: 'child-run99999',
    status: 'running',
    createdAt: '2026-11-29T00:00:00.000Z',
    finishedAt: null,
  };
  setSystemTime(new Date('2026-11-29T00:00:02.000Z'));
  const runningFixture = dialogFixture({
    subagents: () => [siblingA, runningChild],
    inspectSubagent: id => [siblingA, runningChild].find(s => s.id === id),
  });
  runningFixture.ports.resumeSession = id => ({id, selection, messages: []});
  runningFixture.client.resumeSession('sess-1');
  const runningView = await renderSolid(() => <AgentsDialog width={100} />, {
    client: runningFixture.client,
    themeEngine,
    width: 100,
    rows: 30,
  });
  try {
    expect(runningView.frame()).toContain('● Inspect rendering');
    expect(runningView.frame()).toContain('● running · 2s');
    const hex = (c: {toInts(): number[]}) =>
      '#' +
      c
        .toInts()
        .slice(0, 3)
        .map(v => v.toString(16).padStart(2, '0'))
        .join('');
    const spans = runningView.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('● running') && hex(s.fg) === tokens.warning.toLowerCase())).toBe(true);
  } finally {
    setSystemTime();
    await runningView.unmount();
  }
});

test('AgentsDialog supports Ctrl+T transcript, Ctrl+X stop, Ctrl+R refresh, and keeps plain typing in live search', async () => {
  const stopped: string[] = [];
  let subagentReads = 0;
  const runningChild: SubagentSummaryView = {
    ...child,
    id: 'child-run11111',
    description: 'Worker alpha',
    status: 'running',
    summary: 'Live worker output',
    steps: [{kind: 'text', text: 'Live worker output'}],
  };
  const doneChild: SubagentSummaryView = {
    ...child,
    id: 'child-done2222',
    description: 'Worker beta',
    status: 'completed',
    summary: 'Completed beta output',
    steps: [{kind: 'text', text: 'Completed beta output'}],
  };
  const fixture = dialogFixture({
    agentTypes: () => ({
      types: [{name: 'tester', source: 'builtin', description: 'Runs test suites', tools: ['bash']}],
      warnings: [],
      errors: [],
    }),
    subagents: () => {
      subagentReads++;
      return [runningChild, doneChild];
    },
    inspectSubagent: id => [runningChild, doneChild].find(item => item.id === id),
    stopSubagent: id => {
      stopped.push(id);
      return true;
    },
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const view = await renderSolid(() => <AgentsDialog width={110} />, {client: fixture.client, width: 110, rows: 30});
  try {
    // Ctrl+X stops highlighted running child directly from root list
    await view.press('\x18');
    expect(stopped).toEqual([runningChild.id]);
    expect(view.frame()).toContain('Stopping agent');

    // Ctrl+R refreshes list
    const readsBefore = subagentReads;
    await view.press('\x12');
    expect(subagentReads).toBeGreaterThan(readsBefore);

    // Move to completed child: Ctrl+X must NOT stop it; Ctrl+T opens transcript directly
    await view.press('\x1b[B');
    await view.press('\x18');
    expect(stopped).toEqual([runningChild.id]);
    await view.press('\x14');
    expect(view.frame()).toContain('Completed beta output');
    await view.press('\x1b');
    expect(view.frame()).toContain('Agent · child-done2222');

    // Return to root list: typing 'tester' searches live without triggering transcript/stop
    await view.press('\x1b');
    await view.press('tester');
    expect(view.frame()).toContain('tester');
    expect(view.frame()).not.toContain('Worker alpha');
    expect(view.frame()).not.toContain('Completed beta output');
  } finally {
    await view.unmount();
  }
});

test('AgentsDialog supports OpenDialogTabs (Tab/Shift+Tab, click), embedded Tab yield, and diagnostic notices', async () => {
  const runningRun: SubagentSummaryView = {
    ...child,
    id: 'child-1111aaaa',
    description: 'Scan layout',
    status: 'running',
    finishedAt: null,
  };
  const failedRun: SubagentSummaryView = {
    ...child,
    id: 'child-3333cccc',
    description: 'Build target',
    status: 'failed',
    errorCode: 'TOOL_TIMEOUT',
    summary: 'Build timed out after 30s',
    steps: [{kind: 'text', text: 'Build timed out after 30s'}],
  };

  const fixture = dialogFixture({
    agentTypes: () => ({
      types: [
        {name: 'explore', source: 'builtin', description: 'Read files', tools: ['read']},
        {name: 'reviewer', source: 'project', description: 'Review pull requests', tools: ['read', 'grep']},
      ],
      warnings: [],
      errors: [{code: 'INVALID_FRONTMATTER', path: '.cosmew/agents/broken.md'}],
    }),
    subagents: () => [runningRun, failedRun],
    inspectSubagent: id => [runningRun, failedRun].find(item => item.id === id),
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const view = await renderSolid(() => <AgentsDialog width={120} />, {
    client: fixture.client,
    width: 120,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('[All (4)]');
    expect(view.frame()).toContain('Runs (2)');
    expect(view.frame()).toContain('Agent Types (2)');
    expect(view.frame()).toContain('INVALID_FRONTMATTER');

    // Highlight failed run -> Detail Strip notice surfaces failure code
    await view.press('\x1b[B');
    expect(view.frame()).toContain('⚠ Agent failed (TOOL_TIMEOUT)');

    // Standalone Tab / Shift+Tab cycle tabs
    await view.press('\t');
    expect(view.frame()).toContain('[Runs (2)]');
    expect(view.frame()).not.toContain('Review pull requests');

    await view.press('\t');
    expect(view.frame()).toContain('[Agent Types (2)]');
    expect(view.frame()).toContain('reviewer');
    expect(view.frame()).not.toContain('Scan layout');

    // Mouse click switches back to All
    const allPos = locate(view.frame(), 'All (4)');
    await view.mockMouse.click(allPos.column + 1, allPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('[All (4)]');
    expect(view.frame()).toContain('CHILD RUNS');
    expect(view.frame()).toContain('AGENT TYPES');

    // Disable tools and move to running item -> global tools-disabled warning surfaces reactively
    fixture.client.setToolsEnabled(false);
    await view.flush();
    await view.press('\x1b[A');
    expect(view.frame()).toContain('⚠ Tools disabled for current model');
  } finally {
    await view.unmount();
  }

  // Embedded mode yields Tab to parent ExtensionsDialog while keeping mouse click on subheader tabs
  fixture.client.setToolsEnabled(true);
  const embedded = await renderSolid(() => <AgentsDialog embedded width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 30,
  });
  try {
    expect(embedded.frame()).toContain('[All (4)]');
    await embedded.press('\t');
    expect(embedded.frame()).toContain('[All (4)]');
    const typesPos = locate(embedded.frame(), 'Agent Types (2)');
    await embedded.mockMouse.click(typesPos.column + 1, typesPos.row, 0);
    await embedded.flush();
    expect(embedded.frame()).toContain('[Agent Types (2)]');
  } finally {
    await embedded.unmount();
  }
});

test('AgentsDialog renders full-viewport 120x40 1-column layout, scrollable Agent Type profile, 0 idle timers, and 40x15 NO_COLOR safety', async () => {
  const intervalSpy = spyOn(globalThis, 'setInterval');
  let closed = 0;
  const detailedRun: SubagentSummaryView & {isolation?: string; worktree?: {path: string; branch: string}} = {
    ...child,
    id: 'child-full0001',
    agentType: 'explore',
    description: 'Audit layout geometry',
    status: 'completed',
    toolCount: 4,
    usage: null,
    createdAt: '2026-11-29T00:00:00.000Z',
    finishedAt: '2026-11-29T00:00:12.000Z',
    summary: 'Audit line 1',
    steps: Array.from({length: 12}, (_, idx) => ({kind: 'text' as const, text: `Audit line ${idx + 2}`})),
    isolation: 'worktree',
    worktree: {path: '.worktrees/audit-1', branch: 'agent/audit-1'},
  };
  const extraRuns: SubagentSummaryView[] = Array.from({length: 14}, (_, idx) => ({
    ...child,
    id: `child-extra-${String(idx + 2).padStart(2, '0')}`,
    description: `Worker task ${idx + 2}`,
    status: 'completed',
    usage: null,
    createdAt: '2026-11-29T00:00:00.000Z',
    finishedAt: '2026-11-29T00:00:03.000Z',
    summary: `Summary ${idx + 2}`,
    steps: [{kind: 'text', text: `Summary ${idx + 2}`}],
  }));
  const allRuns: SubagentSummaryView[] = [detailedRun, ...extraRuns];
  const fixture = dialogFixture({
    agentTypes: () => ({
      types: [
        {
          name: 'explore',
          source: 'builtin',
          description:
            'Read-only codebase exploration specialist built for fast multi-file searches across deep trees without mutating files.',
          tools: ['read', 'grep'],
          model: 'claude-sonnet-4',
          reasoningEffort: 'medium',
        },
      ],
      warnings: [],
      errors: [],
    }),
    subagents: () => allRuns,
    inspectSubagent: id => allRuns.find(item => item.id === id),
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const full = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <AgentsDialog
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
    const frame = full.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(120);
    expect(frame).toContain('Search agents…');
    expect(frame).toContain('Worker task 12');
    expect(frame).toContain('.worktrees/audit-1');
    expect(frame).not.toContain('┌');

    // Click top-right esc invokes onClose
    const closePos = locate(frame, 'esc');
    await full.mockMouse.click(closePos.column + 1, closePos.row, 0);
    await full.flush();
    expect(closed).toBe(1);

    // Switch to Agent Types tab -> Enter opens scrollable full-viewport profile view
    await full.press('\t\t'); // All -> Runs -> Agent Types
    expect(full.frame()).toContain('claude-sonnet-4');
    await full.press('\r');
    const profileFrame = full.frame();
    expect(profileFrame.split('\n')).toHaveLength(40);
    expect(profileFrame).toContain('Agent type · explore');
    expect(profileFrame).toContain('Model: claude-sonnet-4 (medium)');
    expect(profileFrame).toContain('Tools: read, grep');
    expect(profileFrame).toContain('Read-only: Yes');
    expect(profileFrame).toContain('fast multi-file searches across deep trees');
    // Enter returns to root agents list
    await full.press('\r');
    expect(full.frame()).toContain('Search agents…');
  } finally {
    intervalSpy.mockRestore();
    await full.unmount();
  }

  // Narrow 40x15 + NO_COLOR stays bounded and uses compact tab labels
  const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await noColorEngine.initialize();
  const narrowFull = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <AgentsDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, themeEngine: noColorEngine, width: 40, rows: 15},
  );
  try {
    const lines = narrowFull.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(narrowFull.frame()).toContain('[All (16)] Runs (15) Types (1)');
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrowFull.unmount();
  }
});

describe('AgentsDialog responsive bounds across 40, 80, and 120 columns', () => {
  for (const [width, rows] of [
    [40, 15],
    [80, 24],
    [120, 40],
  ] as const) {
    test(`fits cleanly within ${width}x${rows} without overflow`, async () => {
      const fixture = dialogFixture({
        agentTypes: () => ({
          types: [{name: 'explore', source: 'builtin', description: 'Read files', tools: ['read']}],
          warnings: [],
          errors: [],
        }),
        subagents: () => [],
      });
      const view = await renderSolid(
        () => (
          <LiveDialog rows={rows} fullScreen>
            <AgentsDialog width={width} />
          </LiveDialog>
        ),
        {client: fixture.client, width, rows},
      );
      try {
        const frame = view.frame();
        const lines = frame.split('\n');
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
        expect(frame).toContain('explore');
        expect(frame).toContain('esc');
      } finally {
        await view.unmount();
      }
    });
  }
});

test('isReadOnlyAgentType treats generate_image as a mutating tool', () => {
  expect(
    isReadOnlyAgentType({
      name: 'designer',
      source: 'user',
      description: 'Generates visual assets',
      tools: ['read', 'generate_image'],
    }),
  ).toBe(false);
  expect(
    isReadOnlyAgentType({
      name: 'inspector',
      source: 'user',
      description: 'Inspects files only',
      tools: ['read', 'grep'],
    }),
  ).toBe(true);
});
