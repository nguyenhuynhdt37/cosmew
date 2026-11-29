/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import {settle} from '../../../solid/testing/wait';
import {dialogFixture} from '../../../core/features/picker/test-fixture';

import {renderSolid} from '../../testing/render-solid';
import {ContextBlockView, Usage, contextBlock, useUsage} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

test('usage hook exposes report rows and Usage delegates to the settings Usage tab', async () => {
  const fixture = dialogFixture();
  let state: ReturnType<typeof useUsage> | undefined;
  function Harness() {
    state = useUsage({kind: 'usage', onClose: () => {}});
    return <Usage state={state} width={80} visibleRows={12} />;
  }
  const view = await renderSolid(() => <Harness />, {client: fixture.client, width: 80, rows: 30});
  try {
    expect(state!.rows.length).toBeGreaterThan(0);
    expect(view.frame()).toContain('Settings');
    expect(view.frame()).toContain('Usage');
    await view.press('d');
    expect(view.frame()).toContain('d summary');
  } finally {
    await view.unmount();
  }
});

describe('ContextBlockView Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = dialogFixture();
      const block = contextBlock(fixture.client);

      await settle();
      const solid = await renderSolid(() => <ContextBlockView block={block} width={width} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        const frame = normalize(solid.frame());
        expect(frame).toMatchSnapshot();
        const lines = frame.split('\n');
        expect(lines[1]).toContain('Used ~0 / 100k tokens (0%)');
        expect(frame).toContain('Free space: 85k');
        expect(frame).toContain('(85%)');
        expect(frame).toContain('Autocompact buffer: 15k');
        expect(frame).toContain('(15%)');
        if (width === 40) {
          expect(lines.length).toBeLessThanOrEqual(10);
          expect(frame).not.toContain('⛶ ⛶ ⛶');
        } else {
          expect(frame).toContain('⛶ ⛶ ⛶');
          expect(frame).toContain('Estimated usage by category');
        }
      } finally {
        await solid.unmount();
      }
    });
  }
});
