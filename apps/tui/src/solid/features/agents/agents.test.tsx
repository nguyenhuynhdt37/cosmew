/** @jsxImportSource @opentui/solid */
import {describe, expect, setSystemTime, spyOn, test} from 'bun:test';

import type {SubagentSummaryView} from '@cosmew/contracts';
import {ThemeEngine} from '../../../theme/theme';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';

import {renderSolid} from '../../testing/render-solid';
import {AgentsDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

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
