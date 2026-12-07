/** @jsxImportSource @opentui/solid */
import {describe, expect, setSystemTime, spyOn, test} from 'bun:test';

import type {SubagentSummaryView} from '@cosmew/contracts';
import {ThemeEngine} from '../../../theme/theme';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';

import {LiveDialog} from '../../ui';
import {renderSolid} from '../../testing/render-solid';
import {AgentsDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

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

test('agents expose types, transcript and stopping through SDK', async () => {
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

  const view = await renderSolid(() => <AgentsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    expect(view.frame()).toContain('Built-in');
    await view.press('Inspect rendering');
    await view.press('\r');
    await view.press('Stop');
    await view.press('\r');
    expect(stopped).toBe(child.id);
  } finally {
    await view.unmount();
  }

  const transcript = await renderSolid(() => <AgentsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await transcript.press('Inspect rendering');
    await transcript.press('\r');
    await transcript.press('\r');
    expect(transcript.frame()).toContain('Found layout issue');
  } finally {
    await transcript.unmount();
  }
});

describe('AgentsDialog Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = dialogFixture({
        agentTypes: () => ({
          types: [{name: 'explore', source: 'builtin', description: 'Read files', tools: ['read']}],
          warnings: [],
          errors: [],
        }),
        subagents: () => [child],
      });

      await settle();
      const solid = await renderSolid(() => <AgentsDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
  }
});

test('AgentsDialog runs live elapsed timer only when running, supports Left/Right sibling switching, and views completed transcript when tools are disabled', async () => {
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
  const idleView = await renderSolid(() => <AgentsDialog />, {client: idleFixture.client, width: 100, rows: 30});
  try {
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(idleView.frame()).toContain('✔ completed · First worker');
    await idleView.press('\r'); // Open siblingA details
    expect(idleView.frame()).toContain('Agent · child-aaaa1111');
    expect(idleView.frame()).toContain('←/→ sibling (1/2)');
    await idleView.press('\x1b[C'); // Right arrow -> switch to siblingB
    expect(idleView.frame()).toContain('Agent · child-bbbb2222');
    expect(idleView.frame()).toContain('←/→ sibling (2/2)');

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

  // 2. Live timer ticks when a running agent is present and paints semantic status colors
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
  const runningView = await renderSolid(() => <AgentsDialog />, {
    client: runningFixture.client,
    themeEngine,
    width: 100,
    rows: 30,
  });
  try {
    expect(runningView.frame()).toContain('● running · Inspect rendering');
    expect(runningView.frame()).toContain('2s');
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

test('AgentsDialog supports quick t/x hotkeys on root list and ignores them on types or non-empty queries', async () => {
  const stopped: string[] = [];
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
    subagents: () => [runningChild, doneChild],
    inspectSubagent: id => [runningChild, doneChild].find(item => item.id === id),
    stopSubagent: id => {
      stopped.push(id);
      return true;
    },
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const view = await renderSolid(() => <AgentsDialog />, {client: fixture.client, width: 100, rows: 30});
  try {
    // x stops highlighted running child directly from root list
    await view.press('x');
    expect(stopped).toEqual([runningChild.id]);
    expect(view.frame()).toContain('Stopping agent');

    // Move to completed child: x must NOT stop it, t opens transcript directly
    await view.press('\x1b[B');
    await view.press('x');
    expect(stopped).toEqual([runningChild.id]);
    await view.press('t');
    expect(view.frame()).toContain('Completed beta output');
    await view.press('\x1b');
    expect(view.frame()).toContain('Agent · child-done2222');

    // Return to root list, highlight Agent type: t filters instead of opening transcript
    await view.press('\x1b');
    await view.press('\x1b[B');
    await view.press('\x1b[B');
    await view.press('t');
    expect(view.frame()).toContain('tester');
    expect(view.frame()).not.toContain('Completed beta output');
  } finally {
    await view.unmount();
  }
});

test('AgentsDialog renders 2-column child detail and type profile with clickable BreadcrumbBar and sibling PillBar, and fits 40x15', async () => {
  const siblingA: SubagentSummaryView = {
    ...child,
    id: 'child-aaaa1111',
    description: 'First worker',
    status: 'running',
    usage: {inputTokens: 120, outputTokens: 80, costUSD: null},
    summary: 'Inspecting core modules',
    steps: Array.from({length: 10}, (_, idx) => ({kind: 'text' as const, text: `Step detail ${idx + 1}`})),
  };
  const siblingB: SubagentSummaryView = {
    ...child,
    id: 'child-bbbb2222',
    description: 'Second worker',
    status: 'completed',
    usage: {inputTokens: 50, outputTokens: 25, costUSD: null},
    summary: 'Verified all checks',
    steps: [{kind: 'text', text: 'Verified all checks'}],
  };
  const fixture = dialogFixture({
    agentTypes: () => ({
      types: [
        {
          name: 'explore',
          source: 'builtin',
          description: 'Read-only codebase exploration agent with thorough search capabilities across the repository.',
          tools: ['read', 'grep'],
        },
      ],
      warnings: [],
      errors: [],
    }),
    subagents: () => [siblingA, siblingB],
    inspectSubagent: id => [siblingA, siblingB].find(item => item.id === id),
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const wide = await renderSolid(() => <AgentsDialog />, {client: fixture.client, width: 100, rows: 30});
  try {
    // Open Child Run detail (2-column studio layout)
    await wide.press('\r');
    expect(wide.frame()).toContain('Agent · child-aaaa1111');
    expect(wide.frame()).toContain('← Agents / First worker');
    expect(wide.frame()).toContain('◀ Prev');
    expect(wide.frame()).toContain('Next ▶');
    expect(wide.frame()).toContain('running · bg');
    expect(wide.frame()).toContain('Tokens: 200 (120 in / 80 out)');
    expect(wide.frame()).toContain('Step detail 8');

    // Click Next ▶ pill to switch to sibling B
    const nextPos = locate(wide.frame(), 'Next ▶');
    await wide.mockMouse.click(nextPos.column + 1, nextPos.row, 0);
    await wide.flush();
    expect(wide.frame()).toContain('Agent · child-bbbb2222');
    expect(wide.frame()).toContain('2/2');
    expect(wide.frame()).toContain('Verified all checks');

    // Click ◀ Prev pill to switch back to sibling A
    const prevPos = locate(wide.frame(), '◀ Prev');
    await wide.mockMouse.click(prevPos.column + 1, prevPos.row, 0);
    await wide.flush();
    expect(wide.frame()).toContain('Agent · child-aaaa1111');
    expect(wide.frame()).toContain('1/2');

    // Click ← Agents on BreadcrumbBar to return to root list
    const backPos = locate(wide.frame(), '← Agents');
    await wide.mockMouse.click(backPos.column + 2, backPos.row, 0);
    await wide.flush();
    expect(wide.frame()).toContain('Child runs');

    // Open Agent Type profile (2-column layout) and click ← Agents back
    await wide.press('\x1b[B');
    await wide.press('\x1b[B');
    await wide.press('\r');
    expect(wide.frame()).toContain('Agent type · explore');
    expect(wide.frame()).toContain('← Agents / explore');
    expect(wide.frame()).toContain('Read-only codebase exploration agent');
    const typeBackPos = locate(wide.frame(), '← Agents');
    await wide.mockMouse.click(typeBackPos.column + 2, typeBackPos.row, 0);
    await wide.flush();
    expect(wide.frame()).toContain('Child runs');
  } finally {
    await wide.unmount();
  }

  // Narrow 40x15 fallback stays single-column and within width bounds
  const narrow = await renderSolid(() => <AgentsDialog width={40} visibleRows={4} />, {
    client: fixture.client,
    width: 40,
    rows: 15,
  });
  try {
    await narrow.press('\r');
    expect(narrow.frame()).toContain('← Agents');
    expect(narrow.frame()).toContain('View transcript');
    for (const line of narrow.frame().split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrow.unmount();
  }
});

test('AgentsDialog supports StudioTabs (1–3, Tab/Shift+Tab, mouse click), protects active filter queries, and respects embedded Tab ownership', async () => {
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

  const runningRun: SubagentSummaryView = {
    ...child,
    id: 'child-1111aaaa',
    description: 'Scan layout',
    status: 'running',
    finishedAt: null,
  };
  const completedRun: SubagentSummaryView = {
    ...child,
    id: 'child-2222bbbb',
    description: 'Check parser',
    status: 'completed',
    finishedAt: '2026-11-29T00:00:06.000Z',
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
      errors: [],
    }),
    subagents: () => [runningRun, completedRun, failedRun],
    inspectSubagent: id => [runningRun, completedRun, failedRun].find(item => item.id === id),
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const view = await renderSolid(() => <AgentsDialog />, {
    client: fixture.client,
    themeEngine,
    width: 120,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('All (5) !');
    expect(view.frame()).toContain('Runs (3) !');
    expect(view.frame()).toContain('Agent Types (2)');
    expect(view.frame()).toContain('3 runs · 2 types · 1 running · 1 completed · 1 failed');

    const spans = view.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('1 running') && hex(s.fg) === tokens.warning.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('1 completed') && hex(s.fg) === tokens.success.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('1 failed') && hex(s.fg) === tokens.error.toLowerCase())).toBe(true);

    // Keys 2 and 3 switch tabs when query is empty
    await view.press('2');
    expect(view.frame()).toContain('Scan layout');
    expect(view.frame()).not.toContain('reviewer · project');

    await view.press('3');
    expect(view.frame()).toContain('Agent type · explore');
    expect(view.frame()).toContain('reviewer · project');
    expect(view.frame()).not.toContain('Scan layout');

    // Mouse click switches back to All
    const allPos = locate(view.frame(), 'All (5) !');
    await view.mockMouse.click(allPos.column + 1, allPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Child runs');
    expect(view.frame()).toContain('Types');

    // Standalone Tab / Shift+Tab cycle tabs
    await view.press('\t');
    expect(view.frame()).not.toContain('reviewer · project');
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('Child runs');

    // Non-empty filter query accepts digits 1–3 instead of switching tabs
    await view.press('child-1');
    expect(view.frame()).toContain('Scan layout');
    expect(view.frame()).not.toContain('Check parser');
    expect(view.frame()).toContain('child-1');
    await view.press('\x1b');
    expect(view.frame()).toContain('Check parser');
  } finally {
    await view.unmount();
  }

  // Embedded mode yields Tab to parent ExtensionsDialog while keeping 1–3 and click
  const embedded = await renderSolid(() => <AgentsDialog embedded width={100} />, {
    client: fixture.client,
    width: 100,
    rows: 30,
  });
  try {
    expect(embedded.frame()).toContain('Click tab or press 1–3');
    expect(embedded.frame()).not.toContain('Tab/Shift+Tab switch');
    await embedded.press('\t');
    expect(embedded.frame()).toContain('Child runs');
    expect(embedded.frame()).toContain('Types');
    await embedded.press('3');
    expect(embedded.frame()).toContain('Agent type · explore');
  } finally {
    await embedded.unmount();
  }
});

test('AgentsDialog renders StudioProblemCard diagnostics and full-width ClickableFooterBar without wrapping in master column', async () => {
  const stopped: string[] = [];
  let subagentReads = 0;
  const runningRun: SubagentSummaryView = {
    ...child,
    id: 'child-run00001',
    description: 'Live scan',
    status: 'running',
    finishedAt: null,
    summary: 'Scanning workspace files',
    steps: [{kind: 'text', text: 'Scanning workspace files'}],
  };
  const failedRun: SubagentSummaryView = {
    ...child,
    id: 'child-fail0002',
    description: 'Failing worker',
    status: 'failed',
    errorCode: 'EXEC_FAILED',
    summary: 'Command exited with status 1',
    steps: [{kind: 'text', text: 'Command exited with status 1'}],
  };

  const fixture = dialogFixture({
    agentTypes: () => ({
      types: [{name: 'explore', source: 'builtin', description: 'Read files', tools: ['read']}],
      warnings: [],
      errors: [{code: 'INVALID_FRONTMATTER', path: '.cosmew/agents/broken.md'}],
    }),
    subagents: () => {
      subagentReads++;
      return [runningRun, failedRun];
    },
    inspectSubagent: id => [runningRun, failedRun].find(item => item.id === id),
    stopSubagent: id => {
      stopped.push(id);
      return true;
    },
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('sess-1');

  const view = await renderSolid(() => <AgentsDialog />, {client: fixture.client, width: 120, rows: 30});
  try {
    // Full-width single-line footer below MasterDetailPane (not wrapped inside master column)
    const footerLine = view
      .frame()
      .split('\n')
      .find(line => line.includes('Enter details'));
    expect(footerLine).toBeDefined();
    expect(footerLine).toContain('t transcript');
    expect(footerLine).toContain('x stop');
    expect(footerLine).toContain('→ actions');
    expect(footerLine).toContain('r refresh');
    expect(footerLine).toContain('Esc close');
    expect(footerLine).not.toContain('│');

    // Click x stop, r refresh, and t transcript directly on ClickableFooterBar
    const stopPos = locate(view.frame(), 'x stop');
    await view.mockMouse.click(stopPos.column + 1, stopPos.row, 0);
    await view.flush();
    expect(stopped).toEqual([runningRun.id]);

    const readsBeforeRefresh = subagentReads;
    const refreshPos = locate(view.frame(), 'r refresh');
    await view.mockMouse.click(refreshPos.column + 1, refreshPos.row, 0);
    await view.flush();
    expect(subagentReads).toBeGreaterThan(readsBeforeRefresh);

    const transcriptPos = locate(view.frame(), 't transcript');
    await view.mockMouse.click(transcriptPos.column + 1, transcriptPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Scanning workspace files');
    await view.press('\x1b');
    await view.press('\x1b');

    // Highlight failed run -> StudioProblemCard shows failed error + agent definition error + clickable quick fix
    await view.press('\x1b[B');
    expect(view.frame()).toContain('⚠ Agent failed (EXEC_FAILED)');
    expect(view.frame()).toContain('⚠ 1 agent definition error');
    expect(view.frame()).toContain('INVALID_FRONTMATTER');
    const quickFixPos = locate(view.frame(), 'Quick fix: press t (View transcript)');
    await view.mockMouse.click(quickFixPos.column + 2, quickFixPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Command exited with status 1');
    await view.press('\x1b');
    await view.press('\x1b');

    // Disabling tools surfaces StudioProblemCard warning in Inspector
    fixture.client.setToolsEnabled(false);
    await view.flush();
    expect(view.frame()).toContain('⚠ Tools disabled for current model');
  } finally {
    await view.unmount();
  }

  // Narrow 40x15 + NO_COLOR stays bounded and uses compact labels
  fixture.client.setToolsEnabled(true);
  const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await noColorEngine.initialize();
  const narrow = await renderSolid(() => <AgentsDialog width={40} visibleRows={4} />, {
    client: fixture.client,
    themeEngine: noColorEngine,
    width: 40,
    rows: 15,
  });
  try {
    expect(narrow.frame()).toContain('[All(3)] Runs(2) Types(1)');
    for (const line of narrow.frame().split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrow.unmount();
  }
});

test('AgentsDialog renders Full-Height 40-row layout with close button, footerDivider, Rich Inspector StudioMetaGrid, expanded preview, 0 idle timers, and 40x15 safety', async () => {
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
    const lines = full.frame().split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Agents');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Enter details');
    expect(lines[39]).toContain('Esc close');
    // Inspector border stretches all the way down to directly above footerDivider
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Contract string preserved + Rich Inspector StudioSection & StudioMetaGrid + expanded preview
    expect(full.frame()).toContain('explore · child-fu · 4 tool calls');
    expect(full.frame()).toContain('Run details');
    expect(full.frame()).toContain('Agent type');
    expect(full.frame()).toContain('child-full0001');
    expect(full.frame()).toContain('worktree');
    expect(full.frame()).toContain('.worktrees/audit-1');
    expect(full.frame()).toContain('Summary & output');
    expect(full.frame()).toContain('Audit line 1');
    expect(full.frame()).toContain('Audit line 9');

    // Expanded visibleRows shows far more than the old 8-row cap at 40 rows
    expect(full.frame()).toContain('Worker task 12');

    // Click ✕ Esc invokes onClose
    const closePos = locate(full.frame(), '✕ Esc');
    await full.mockMouse.click(closePos.column + 1, closePos.row, 0);
    await full.flush();
    expect(closed).toBe(1);

    // Child detail sub-view stays full-height with ✕ Esc + footerDivider + pinned footer
    await full.press('\r');
    const detailLines = full.frame().split('\n');
    expect(detailLines).toHaveLength(40);
    expect(detailLines[1]).toContain('Agent · child-full0001');
    expect(detailLines[1]).toContain('✕ Esc');
    expect(detailLines[38]).toContain('─'.repeat(116));
    expect(detailLines[39]).toContain('←/→ sibling (1/15)');
    expect(detailLines[37]).toMatch(/[│└]/);
    await full.press('\x1b');

    // Switch to Agent Types tab (3) -> Rich Profile StudioMetaGrid + full wrapped Description
    await full.press('3');
    expect(full.frame()).toContain('Profile');
    expect(full.frame()).toContain('claude-sonnet-4 (medium)');
    expect(full.frame()).toContain('Read-only');
    expect(full.frame()).toContain('Description');
    expect(full.frame()).toContain('fast multi-file searches across deep trees without');
    expect(full.frame()).toContain('mutating files.');

    // Agent Type detail sub-view also keeps full-height chrome
    await full.press('\r');
    const typeDetailLines = full.frame().split('\n');
    expect(typeDetailLines).toHaveLength(40);
    expect(typeDetailLines[1]).toContain('Agent type · explore');
    expect(typeDetailLines[1]).toContain('✕ Esc');
    expect(typeDetailLines[38]).toContain('─'.repeat(116));
    expect(typeDetailLines[39]).toContain('Enter/Esc back to agents');
  } finally {
    intervalSpy.mockRestore();
    await full.unmount();
  }

  // Narrow 40x15 fullScreen hides ✕ Esc and footerDivider, stays within 40x15 bounds
  const narrowFull = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <AgentsDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const lines = narrowFull.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(narrowFull.frame()).not.toContain('✕ Esc');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
    expect(lines[14]).toContain('Esc close');
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    await narrowFull.unmount();
  }
});
