/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import type {SubagentSummaryView} from '@cosmew/contracts';
import {renderInk, settle} from '../../../ink/testing';
import {dialogFixture, selection} from '../../../ink/features/picker/test-fixture';
import {AgentsDialog as InkAgentsDialog} from '../../../ink/features/agents';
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
    expect(view.frame()).toContain('built-in');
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
      const ink = renderInk(createElement(InkAgentsDialog, {width, visibleRows: 8}), {fixture});
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
      await settle();
      const solid = await renderSolid(() => <AgentsDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    });
  }
});
