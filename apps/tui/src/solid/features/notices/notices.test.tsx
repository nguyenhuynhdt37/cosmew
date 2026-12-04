/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {renderSolid} from '../../testing/render-solid';
import {createClientFixture} from '../../../solid/testing';
import {Notices, useNotices, compactionNotice, subagentNotice, backgroundCommandNotice, hookNotice} from '.';

test('notices describe fallback and actual background delivery', () => {
  expect(
    compactionNotice({
      type: 'context.compacted',
      trigger: 'manual',
      strategy: 'excerpt',
      tokensBefore: 100,
      tokensAfter: 20,
      fallback: true,
    }),
  ).toContain('model summary failed');
  expect(
    subagentNotice({
      agentId: 'c',
      parentSessionId: 'p',
      agentType: 'worker',
      description: 'task',
      status: 'cancelled',
      delivery: 'queued',
    }),
  ).toContain('cancelled · queued');
});
test('bounded notices sanitize controls, clear and enforce at least one slot', async () => {
  let state!: ReturnType<typeof useNotices>;
  const view = await renderSolid(
    () => {
      state = useNotices(2);
      return <Notices notices={state.notices()} width={60} />;
    },
    {client: createClientFixture().client, width: 60},
  );
  try {
    state.addNotice('first');
    state.addNotice('second');
    state.addNotice('\x1b[31mthird');
    await view.flush();
    expect(state.notices()).toHaveLength(2);
    expect(view.frame()).not.toContain('first');
    expect(view.frame()).toContain('third');
    expect(view.frame()).not.toContain('\x1b[');
    state.clearNotices();
    await view.flush();
    expect(state.notices()).toEqual([]);
    expect(view.frame()).toBe('');
  } finally {
    await view.unmount();
  }
});

test('transient notices expire while the same session stays open', async () => {
  let state!: ReturnType<typeof useNotices>;
  const view = await renderSolid(
    () => {
      state = useNotices(3, {durationMs: 100});
      return <Notices notices={state.notices()} />;
    },
    {client: createClientFixture().client},
  );
  try {
    state.addNotice({text: 'Temporary warning', severity: 'warning'});
    expect(state.notices()).toHaveLength(1);
    await Bun.sleep(125);
    await view.flush();
    expect(view.frame()).not.toContain('Temporary warning');
    expect(state.notices()).toEqual([]);
  } finally {
    await view.unmount();
  }
});
test('background completion, failure and hanging hook connectors keep exact text', async () => {
  const done = backgroundCommandNotice('Sleep for 40 seconds', 0),
    failed = backgroundCommandNotice('Run tests', 2);
  expect(done).toMatchObject({kind: 'event', ok: true});
  expect(failed).toMatchObject({kind: 'event', ok: false});
  const view = await renderSolid(
    () => (
      <Notices
        notices={[done, failed, {id: 'n', text: 'Context compacted'}, {id: 'h', text: hookNotice('Setup', 'ready')}]}
        width={100}
      />
    ),
    {width: 100},
  );
  try {
    expect(view.frame().split('\n')).toEqual([
      '✓ Background command "Sleep for 40 seconds" completed (exit code 0)',
      '✕ Background command "Run tests" failed with exit code 2',
      'ℹ Context compacted',
      'ℹ Setup says: ready',
    ]);
    expect(backgroundCommandNotice('x\x1b[31m', 0).text).not.toContain('\x1b');
  } finally {
    await view.unmount();
  }
});

test('subagent observer respects opt-out, minimum bound and disposal', async () => {
  const {client} = createClientFixture();
  let deliver!: Parameters<typeof client.onSubagentNotice>[0];
  let stops = 0;
  client.onSubagentNotice = listener => {
    deliver = listener;
    return () => {
      stops++;
    };
  };
  let state!: ReturnType<typeof useNotices>;
  const view = await renderSolid(
    () => {
      state = useNotices(0);
      return <Notices notices={state.notices()} />;
    },
    {client},
  );
  try {
    const notice = {
      agentId: 'c',
      parentSessionId: 'p',
      agentType: 'worker',
      description: 'task',
      status: 'completed' as const,
      delivery: 'queued' as const,
    };
    deliver(notice);
    deliver({...notice, status: 'failed'});
    await view.flush();
    expect(state.notices()).toHaveLength(1);
    expect(state.notices()[0]).toMatchObject({kind: 'event', ok: false});
    expect(view.frame()).toContain('failed');
  } finally {
    await view.unmount();
  }
  expect(stops).toBe(1);
  const muted = await renderSolid(
    () => {
      state = useNotices(2, {subscribeSubagents: false});
      return <Notices notices={state.notices()} />;
    },
    {client},
  );
  try {
    deliver({
      agentId: 'c',
      parentSessionId: 'p',
      agentType: 'worker',
      description: 'task',
      status: 'completed',
      delivery: 'queued',
    });
    expect(state.notices()).toEqual([]);
  } finally {
    await muted.unmount();
  }
  expect(stops).toBe(2);
});
