/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';

import {ThemeEngine} from '../../theme/engine';
import {settle} from '../../testing/wait';
import {dialogFixture} from '../../testing/dialog-fixture';

import {renderSolid} from '../../testing/render-solid';
import {formatInterventions, hasInterventions, usageReportRows} from './usage-report';
import {ContextBlockView, Usage, contextBlock, useUsage} from './main';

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
        expect(frame).toContain('Free space: 80k');
        expect(frame).toContain('(80%)');
        expect(frame).toContain('Autocompact buffer: 20k');
        expect(frame).toContain('(20%)');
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

test('formatInterventions and usageReportRows render session interventions consistently in summary and detail modes', () => {
  const fixture = dialogFixture();
  const baseUsage = fixture.client.usage();

  expect(hasInterventions(undefined)).toBe(false);
  expect(hasInterventions({rejected: 0, cancelled: 0, reverted: 0})).toBe(false);
  expect(hasInterventions({rejected: 0, cancelled: 1, reverted: 0})).toBe(true);
  expect(formatInterventions({rejected: 1200, cancelled: 3, reverted: 4})).toBe(
    '1,200 rejected · 3 cancelled · 4 reverted',
  );

  // Summary with 0 turns + 0 interventions omits Interventions row.
  const emptySummary = usageReportRows(baseUsage, [], false, {rejected: 0, cancelled: 0, reverted: 0});
  expect(emptySummary.join('\n')).not.toContain('Interventions');

  // Summary with 0 turns + >0 interventions includes Interventions row.
  const nonzeroEmptySummary = usageReportRows(baseUsage, [], false, {rejected: 1, cancelled: 0, reverted: 2});
  expect(nonzeroEmptySummary.join('\n')).toContain('Interventions   1 rejected · 0 cancelled · 2 reverted');

  // Summary with turns always includes Interventions row even when counts are zero.
  const activeSummary = usageReportRows({...baseUsage, turns: 1}, [], false, {rejected: 0, cancelled: 0, reverted: 0});
  expect(activeSummary.join('\n')).toContain('Interventions   0 rejected · 0 cancelled · 0 reverted');

  // Detailed mode renders dedicated USER INTERVENTIONS section.
  const detailed = usageReportRows({...baseUsage, turns: 1}, [], true, {rejected: 2, cancelled: 1, reverted: 3});
  expect(detailed).toContain('USER INTERVENTIONS');
  expect(detailed).toContain('Rejected / cancelled / reverted: 2 rejected · 1 cancelled · 3 reverted');
});
