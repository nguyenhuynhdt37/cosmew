/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import type {Lesson, MemoryInfo} from '@cosmew/contracts';
import {settle} from '../../../solid/testing/wait';
import {dialogFixture} from '../../../core/features/picker/test-fixture';

import {renderSolid} from '../../testing/render-solid';
import {MemoryDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

const memory: MemoryInfo = {
  name: 'layout',
  description: 'Layout notes',
  type: 'project',
  usage_count: 0,
  last_usage: null,
  updated_at: new Date().toISOString(),
  unused: true,
};

test('memory lists stale metadata, reads and shows denied delete honestly', async () => {
  const calls: string[] = [];
  const fixture = dialogFixture({
    memories: () => [memory],
    memoryDirectory: () => '/fixture-memory',
    memoryAction: async action => {
      calls.push(action);
      return {
        callId: 'm',
        name: 'memory',
        status: action === 'delete' ? 'denied' : 'ok',
        content: action === 'delete' ? 'Read Only denies delete' : '# Layout notes',
      };
    },
  });
  const view = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    expect(view.frame()).toContain('unused');
    await view.press('\r');
    await view.press('\r');
    expect(view.frame()).toContain('# Layout notes');
    expect(calls).toEqual(['read']);
  } finally {
    await view.unmount();
  }
  const deletion = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await deletion.press('layout');
    await deletion.press('\r');
    await deletion.press('\x1b[B');
    await deletion.press('\r');
    await deletion.press('\x1b[B');
    await deletion.press('\r');
    expect(deletion.frame()).toContain('Read Only denies delete');
    expect(fixture.client.memories()).toHaveLength(1);
  } finally {
    await deletion.unmount();
  }
});

test('Lessons shows a learned scope and evidence and disables it through the SDK', async () => {
  const at = new Date().toISOString();
  const lesson: Lesson = {
    id: crypto.randomUUID(),
    kind: 'freshReadBeforeEdit',
    scope: {kind: 'path', glob: 'cart/**'},
    level: 'reminder',
    stats: {detections: 2, triggers: 0, complied: 0, violated: 0, lastSeen: at},
    evidenceRefs: ['session:15'],
    createdAt: at,
    updatedAt: at,
  };
  const actions: string[] = [];
  const fixture = dialogFixture({
    memories: () => [],
    memoryDirectory: () => '/fixture-memory',
    lessons: () => [lesson],
    lessonAction: (id, action) => {
      expect(id).toBe(lesson.id);
      actions.push(action);
      lesson.level = 'dormant';
    },
  });
  const view = await renderSolid(() => <MemoryDialog />, {client: fixture.client, width: 110, rows: 40});
  try {
    await view.press('Lessons');
    await view.press('\r');
    expect(view.frame()).toContain('reminder · cart/**');
    expect(view.frame()).toContain('Read the current file contents');
    await view.press('\r');
    await view.press('\r');
    expect(view.frame()).toContain('session:15');
    await view.press('\r');
    await view.press('\x1b[B');
    await view.press('\r');
    expect(actions).toEqual(['disable']);
    expect(view.frame()).toContain('dormant · cart/**');
  } finally {
    await view.unmount();
  }
});

describe('MemoryDialog frame snapshots', () => {
  for (const width of [40, 80, 120]) {
    test(`matches the frame at ${width} columns`, async () => {
      const fixture = dialogFixture({
        memories: () => [memory],
        memoryDirectory: () => '/fixture-memory',
      });

      await settle();
      const solid = await renderSolid(() => <MemoryDialog width={width} visibleRows={8} />, {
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

test('Delete memory confirmation previews note content and defaults selection to Keep memory', async () => {
  const calls: string[] = [];
  const fixture = dialogFixture({
    memories: () => [memory],
    memoryDirectory: () => '/fixture-memory',
    memoryAction: async action => {
      calls.push(action);
      return {
        callId: 'm',
        name: 'memory',
        status: 'ok',
        content: 'Important parser invariant note\nLine 2 of memory',
      };
    },
  });
  const view = await renderSolid(() => <MemoryDialog width={90} />, {client: fixture.client, width: 90, rows: 30});
  try {
    await view.press('\r');
    await view.press('\x1b[B'); // Delete memory
    await view.press('\r');
    await Bun.sleep(10);
    await view.flush();
    expect(view.frame()).toContain('Delete memory?');
    expect(view.frame()).toContain('Layout notes');
    expect(view.frame()).toContain('Important parser invariant note');
    expect(view.frame()).toContain('❯ Keep memory');

    // Pressing Enter defaults to Keep memory (does not delete)
    await view.press('\r');
    expect(calls).toEqual(['read']);
    expect(view.frame()).toContain('Open memory folder');
  } finally {
    await view.unmount();
  }
});
