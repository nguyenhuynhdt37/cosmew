/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import type {SubagentSummaryView} from '@cosmew/contracts';
import {renderInk, settle} from '../../../ink/testing';
import {Subagents as InkSubagents} from '../../../ink/features/subagents';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {renderSolid} from '../../testing/render-solid';
import {Text} from '../../ui';
import {Subagents, tokenTotal, useSubagents} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

const child: SubagentSummaryView = {
  id: 'child',
  parentConversationId: 'parent',
  parentTurnId: null,
  callId: 'call',
  depth: 1,
  agentType: 'worker',
  description: 'Implement feature',
  selection: {accountId: '00000000-0000-4000-8000-000000000001', modelId: 'm'},
  forkContext: false,
  background: true,
  status: 'running',
  toolCount: 2,
  usage: null,
  createdAt: '2026-11-18T00:00:00Z',
  finishedAt: null,
  summary: '',
  steps: [
    {kind: 'tool', toolName: 'edit', target: 'a.ts', status: 'running', output: 'a\nb\nc\nd\nHIDDEN'},
    {kind: 'text', text: '**child answer**'},
  ],
};

test('unknown tokens remain unknown rather than fake zero', () => {
  expect(tokenTotal(null)).toBeUndefined();
  expect(tokenTotal({inputTokens: 5, outputTokens: 7, costUSD: null})).toBe(12);
});

test('tree renders truthful progress; Enter opens child; expansion is scoped to selected child', async () => {
  let inspected = '';
  const view = await renderSolid(
    () => (
      <Subagents
        agents={[child, {...child, id: 'second', depth: 2, status: 'failed', errorCode: 'CANCELLED'}]}
        isActive
        width={90}
        onInspect={id => {
          inspected = id;
          return undefined;
        }}
      />
    ),
    {width: 90, rows: 40},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('❯ worker(Implement feature)');
    expect(frame).toContain('⎿  Running in the background (2 tool uses');
    expect(frame).toContain('Failed: CANCELLED');
    expect(frame).not.toContain('tokens');
    await view.press('\r');
    expect(inspected).toBe('child');
    expect(view.frame()).toContain('child answer');
    expect(view.frame()).not.toContain('HIDDEN');
    await view.press('\u000f');
    expect(view.frame()).toContain('HIDDEN');
    await view.press('\u001b[B');
    await view.press('\r');
    expect(inspected).toBe('second');
  } finally {
    await view.unmount();
  }
});

test('subagent hook reads SDK and unsupported inspect stays undefined', async () => {
  const {client} = dialogFixture();
  let state: ReturnType<typeof useSubagents> | undefined;
  function Harness() {
    state = useSubagents();
    return <Text>{`${state.agents.length} children`}</Text>;
  }
  const view = await renderSolid(() => <Harness />, {client, width: 80, rows: 20});
  try {
    expect(view.frame()).toContain('0 children');
    expect(state!.inspect('missing')).toBeUndefined();
    await expect(state!.stop('missing')).rejects.toThrow();
  } finally {
    await view.unmount();
  }
});

test('opened child transcript hides raw memory block and retains provenance line', async () => {
  const view = await renderSolid(
    () => (
      <Subagents
        agents={[
          {
            ...child,
            summary:
              'Done\n<oai-mem-citation>\n<citation_entries>\nchild-notes.md\n</citation_entries>\n</oai-mem-citation>',
          },
        ]}
        isActive
        width={90}
      />
    ),
    {width: 90, rows: 40},
  );
  try {
    await view.press('\r');
    expect(view.frame()).toContain('Ký ức đã dùng: child-notes.md');
    expect(view.frame()).not.toContain('<oai-mem-citation>');
  } finally {
    await view.unmount();
  }
});

test('finished children read like the reference: Done with real tool count, tokens and duration', async () => {
  const view = await renderSolid(
    () => (
      <Subagents
        agents={[
          {
            ...child,
            background: false,
            status: 'completed',
            toolCount: 1,
            usage: {inputTokens: 1000, outputTokens: 2300, costUSD: null},
            finishedAt: '2026-11-18T00:00:08Z',
          },
        ]}
        width={90}
      />
    ),
    {width: 90, rows: 20},
  );
  try {
    expect(view.frame()).toContain('⏺ worker(Implement feature)');
    expect(view.frame()).toContain('⎿  Done (1 tool use · 3.3k tokens · 8s)');
  } finally {
    await view.unmount();
  }
});

describe('Subagents Ink/Solid frame equivalence', () => {
  const finishedChild: SubagentSummaryView = {
    ...child,
    background: false,
    status: 'completed',
    toolCount: 1,
    usage: {inputTokens: 1000, outputTokens: 2300, costUSD: null},
    finishedAt: '2026-11-18T00:00:08Z',
  };
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const ink = renderInk(createElement(InkSubagents, {agents: [finishedChild], isActive: true, width}));
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
      await settle();
      const solid = await renderSolid(() => <Subagents agents={[finishedChild]} isActive width={width} />, {
        width,
        rows: 40,
      });
      try {
        if (width === 40) {
          // Ink overflows the 41-col ResultLine by 1 col then emits a blank line; OpenTUI wraps at 40 cols cleanly.
          const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
          expect(collapse(solid.frame())).toBe(collapse(ink.lastFrame() ?? ''));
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
