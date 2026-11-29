/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import {renderInk, settle} from '../../../ink/testing';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {ContextBlockView as InkContextBlockView} from '../../../ink/features/usage';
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
    expect(view.frame()).toContain('d for summary');
  } finally {
    await view.unmount();
  }
});

describe('ContextBlockView Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = dialogFixture();
      const block = contextBlock(fixture.client);
      const ink = renderInk(createElement(InkContextBlockView, {block, width}), {fixture});
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
      await settle();
      const solid = await renderSolid(() => <ContextBlockView block={block} width={width} />, {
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
