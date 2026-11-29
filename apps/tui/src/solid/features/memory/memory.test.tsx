/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import type {MemoryInfo} from '@cosmew/contracts';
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
    expect(view.frame()).toContain('lâu không dùng');
    await view.press('layout');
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
    await deletion.press('Delete');
    await deletion.press('\r');
    await deletion.press('\x1b[B');
    await deletion.press('\r');
    expect(deletion.frame()).toContain('Read Only denies delete');
    expect(fixture.client.memories()).toHaveLength(1);
  } finally {
    await deletion.unmount();
  }
});

describe('MemoryDialog Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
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
