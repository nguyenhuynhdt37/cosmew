/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import {ThemeEngine} from '../../../theme/theme';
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

test('/context shows toggle details hint, uses distinct NO_COLOR glyphs for instructions vs messages, and paints legend glyphs semantically', async () => {
  const fixture = dialogFixture();
  const block = contextBlock(fixture.client);
  function ContextHarness() {
    return <Usage state={useUsage({kind: 'context', onClose: () => {}})} width={96} />;
  }
  const noColor = await renderSolid(() => <ContextHarness />, {client: fixture.client, width: 96, rows: 24});
  try {
    expect(noColor.frame()).toContain('d toggle details · Esc close');
    expect(noColor.frame()).toContain('⛀ Instructions');
    expect(noColor.frame()).toContain('⛁ Messages');
  } finally {
    await noColor.unmount();
  }

  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.initialize();
  const tokens = themeEngine.getActiveTokens();
  const colored = await renderSolid(() => <ContextBlockView block={block} width={100} showHint />, {
    client: fixture.client,
    themeEngine,
    width: 100,
    rows: 24,
  });
  try {
    const hex = (c: {toInts(): number[]}) =>
      '#' +
      c
        .toInts()
        .slice(0, 3)
        .map(v => v.toString(16).padStart(2, '0'))
        .join('');
    const spans = colored.captureSpans().lines.flatMap(l => l.spans);
    expect(spans.some(s => s.text.includes('⛀') && hex(s.fg) === tokens.info.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('⛁') && hex(s.fg) === tokens.accent.toLowerCase())).toBe(true);
    expect(spans.some(s => s.text.includes('⛶') && hex(s.fg) === tokens.foregroundMuted.toLowerCase())).toBe(true);
  } finally {
    await colored.unmount();
  }
});
