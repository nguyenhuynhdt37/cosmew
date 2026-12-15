/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {RGBA, TextAttributes} from '@opentui/core';
import type {Tokens} from 'marked';
import {renderSolid} from '../testing/render-solid';
import {settle} from '../testing/wait';
import {ThemeEngine} from '../theme/engine';
import {Spinner, SPINNER_FRAMES} from './feedback/spinner';
import {Markdown} from './content/markdown/main';
import {computeTableColumnWidths} from './content/markdown/table';
import {CodeBlock} from './content/code-block';

const hex = (color: RGBA) =>
  '#' +
  color
    .toInts()
    .slice(0, 3)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');

const cell = (text: string, header = false): Tokens.TableCell => ({
  text,
  tokens: [{type: 'text', raw: text, text}],
  header,
  align: null,
});

describe('Spinner UX enhancements', () => {
  test('120 columns displays full tokens, thinking effort, and tip without truncation', async () => {
    const view = await renderSolid(
      () => (
        <Spinner
          verb="Crafting"
          elapsedMs={7200}
          tokens={1279}
          thinking
          effort="high"
          tip="Send another message"
          animate={false}
          width={120}
        />
      ),
      {width: 120},
    );
    try {
      await settle();
      const line = view.frame();
      expect(line).toContain('✻ Crafting… (7s · ↓ 1.3k tokens · thinking with high effort)');
      expect(line).toContain('· Tip: Send another message');
      expect(line).not.toContain('to...');
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(120);
    } finally {
      await view.unmount();
    }
  });

  test('80 columns preserves tokens and tip for both crafting with effort and responding without tokens', async () => {
    const crafting = await renderSolid(
      () => (
        <Spinner
          verb="Crafting"
          elapsedMs={7200}
          tokens={1279}
          thinking
          effort="high"
          tip="Send another message"
          animate={false}
          width={80}
        />
      ),
      {width: 80},
    );
    try {
      await settle();
      const line = crafting.frame();
      expect(line).toContain('↓ 1.3k tokens');
      expect(line).toContain('high effort');
      expect(line).toContain('· Tip: Send another message');
      expect(line).not.toContain('to...');
    } finally {
      await crafting.unmount();
    }

    const responding = await renderSolid(
      () => <Spinner verb="Responding" elapsedMs={500} tip="Type @ to mention a file" animate={false} width={80} />,
      {width: 80},
    );
    try {
      await settle();
      const line = responding.frame();
      expect(line).toStartWith('✻ Responding…');
      expect(line).toContain('· Tip: Type @ to mention a file');
    } finally {
      await responding.unmount();
    }
  });

  test('40 columns hides tip so activity and tokens remain intact', async () => {
    const view = await renderSolid(
      () => (
        <Spinner
          verb="Crafting"
          elapsedMs={7200}
          tokens={1279}
          thinking
          effort="high"
          tip="Send another message"
          animate={false}
          width={40}
        />
      ),
      {width: 40},
    );
    try {
      await settle();
      const line = view.frame();
      expect(line).toBe('✻ Crafting… (7s · ↓ 1.3k tokens)');
      expect(line).not.toContain('Tip:');
    } finally {
      await view.unmount();
    }
  });

  test('tip is trimmed when >= 18 cols remain and hidden when < 18 cols remain', async () => {
    // Activity `✻ Crafting… (7s · ↓ 1.3k tokens · high effort)` is 46 cols.
    // At width 60 (60 - 46 = 14 < 18), tip is hidden so activity is never clipped.
    const hidden = await renderSolid(
      () => (
        <Spinner
          verb="Crafting"
          elapsedMs={7200}
          tokens={1279}
          thinking
          effort="high"
          tip="Send another message to steer"
          animate={false}
          width={60}
        />
      ),
      {width: 60},
    );
    try {
      await settle();
      expect(hidden.frame()).toBe('✻ Crafting… (7s · ↓ 1.3k tokens · thinking with high effort)');
      expect(hidden.frame()).not.toContain('Tip:');
    } finally {
      await hidden.unmount();
    }

    // At width 70 with compact effort (70 - 46 = 24 >= 18) and a long tip,
    // activity stays intact and the tip truncates cleanly to fit the remainder.
    const trimmed = await renderSolid(
      () => (
        <Spinner
          verb="Crafting"
          elapsedMs={7200}
          tokens={1279}
          thinking
          effort="high"
          tip="A very long tip explaining keyboard shortcuts in detail"
          animate={false}
          width={70}
        />
      ),
      {width: 70},
    );
    try {
      await settle();
      const line = trimmed.frame();
      expect(line).toContain('✻ Crafting… (7s · ↓ 1.3k tokens · high effort)');
      expect(line).toContain('· Tip:');
      expect(line).toEndWith('…');
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(70);
    } finally {
      await trimmed.unmount();
    }
  });

  test('waitingLabel pauses animation with static pause symbol and warning color', async () => {
    const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await engine.initialize();
    const tokens = engine.getActiveTokens();
    const [tick, setTick] = createSignal(4000);
    const view = await renderSolid(
      () => (
        <Spinner
          verb="Working"
          startedAt={0}
          animationTime={tick}
          waitingLabel={'Waiting\x1b[31m for approval'}
          tip="Press Esc to cancel"
          animate
          width={80}
        />
      ),
      {width: 80, themeEngine: engine},
    );
    try {
      for (const ms of [4000, 4125, 4250, 4375]) {
        setTick(ms);
        await view.flush();
        const line = view.frame();
        expect(line).toStartWith('⏸ Waiting for approval (4s)');
        expect(line).toContain('· Tip: Press Esc to cancel');
        for (const glyph of SPINNER_FRAMES) {
          expect(line.startsWith(glyph)).toBe(false);
        }
      }
      const spans = view.captureSpans().lines[0]!.spans;
      const waitingSpan = spans.find(span => span.text.includes('⏸ Waiting for approval'));
      expect(waitingSpan).toBeDefined();
      expect(hex(waitingSpan!.fg)).toBe(tokens.warning.toLowerCase());
    } finally {
      await view.unmount();
    }
  });
});

describe('Markdown heading hierarchy and proportional tables', () => {
  test('distinguishes H1, H2, and H3 via bold, underline, and semantic colors', async () => {
    const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await engine.initialize();
    const tokens = engine.getActiveTokens();
    const view = await renderSolid(
      () => <Markdown text={'# Title One\n\n## Section Two\n\n### Subsection Three'} width={80} />,
      {width: 80, themeEngine: engine},
    );
    try {
      await settle();
      const lines = view.captureSpans().lines;
      const findSpan = (needle: string) => lines.flatMap(line => line.spans).find(span => span.text.includes(needle));
      const h1 = findSpan('Title One')!;
      const h2 = findSpan('Section Two')!;
      const h3 = findSpan('Subsection Three')!;
      expect(h1).toBeDefined();
      expect(h2).toBeDefined();
      expect(h3).toBeDefined();

      expect(Boolean(h1.attributes & TextAttributes.BOLD)).toBe(true);
      expect(Boolean(h1.attributes & TextAttributes.UNDERLINE)).toBe(true);
      expect(hex(h1.fg)).toBe(tokens.markdownHeading.toLowerCase());

      expect(Boolean(h2.attributes & TextAttributes.BOLD)).toBe(true);
      expect(Boolean(h2.attributes & TextAttributes.UNDERLINE)).toBe(false);
      expect(hex(h2.fg)).toBe(tokens.markdownHeading.toLowerCase());

      expect(Boolean(h3.attributes & TextAttributes.BOLD)).toBe(true);
      expect(Boolean(h3.attributes & TextAttributes.UNDERLINE)).toBe(false);
      expect(hex(h3.fg)).toBe(tokens.info.toLowerCase());
    } finally {
      await view.unmount();
    }

    const thinking = await renderSolid(() => <Markdown text={'### Thinking Subheading'} width={80} tone="thinking" />, {
      width: 80,
      themeEngine: engine,
    });
    try {
      await settle();
      const span = thinking
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(entry => entry.text.includes('Thinking Subheading'))!;
      expect(Boolean(span.attributes & TextAttributes.BOLD)).toBe(true);
      expect(hex(span.fg)).toBe(tokens.foregroundMuted.toLowerCase());
    } finally {
      await thinking.unmount();
    }
  });

  test('computeTableColumnWidths distributes space proportionally and handles edge cases', () => {
    expect(computeTableColumnWidths([], [], 80)).toEqual([]);

    const asymmetric = computeTableColumnWidths(
      [cell('Status'), cell('Description')],
      [[cell('OK'), cell('Detailed explanation that easily exceeds the old half-screen split width of 39 cells')]],
      80,
    );
    expect(asymmetric).toHaveLength(2);
    expect(asymmetric[0]).toBe(6);
    expect(asymmetric[1]).toBe(73);
    expect(asymmetric[0]! + asymmetric[1]! + 1).toBe(80);

    // Fits comfortably within available width: stays compact instead of stretching across all 80 cols.
    const compact = computeTableColumnWidths([cell('A'), cell('B')], [[cell('x'), cell('y')]], 80);
    expect(compact).toEqual([2, 2]);

    // Very narrow totalWidth below floor sum degrades gracefully without exceeding available columns.
    const crowded = computeTableColumnWidths(
      [cell('Col123456'), cell('Col234567'), cell('Col345678'), cell('Col456789')],
      [[cell('aaaaaaaaa'), cell('bbbbbbbbb'), cell('ccccccccc'), cell('ddddddddd')]],
      24,
    );
    expect(crowded.every(w => w >= 1)).toBe(true);
    expect(crowded.reduce((sum, w) => sum + w, 0) + 3).toBeLessThanOrEqual(24);

    // Measures at most the first 50 data rows for natural width.
    const rows55 = Array.from({length: 55}, (_, index) => [cell('OK'), cell(index === 54 ? 'X'.repeat(120) : 'short')]);
    const sampled = computeTableColumnWidths([cell('Status'), cell('Description')], rows55, 80);
    expect(sampled[1]).toBeLessThan(20);
  });

  test('asymmetric table keeps long description in fewer lines than equal-width split and sizes rule to table width', async () => {
    const desc = 'This description is sixty-four characters long to stay one line!';
    const fitsMd = ['| Status | Description |', '| --- | --- |', `| OK | ${desc} |`].join('\n');
    const fitsView = await renderSolid(() => <Markdown text={fitsMd} width={80} />, {width: 80});
    try {
      await settle();
      const lines = fitsView.frame().split('\n').filter(Boolean);
      // Equal split (39 cols) would wrap the 64-char description into 4 total lines; proportional keeps 3 lines.
      expect(lines).toHaveLength(3);
      // Natural width (6 + 64) + 1 pad/col + 1 gap = 73 cols, matching actual table width rather than stretching to 80.
      expect(lines[1]).toBe('─'.repeat(73));
      expect(lines[2]).toContain('OK');
      expect(lines[2]).toContain(desc);
    } finally {
      await fitsView.unmount();
    }

    // Over-budget asymmetric table (90-char description at width 80) gives Status=6 and Description=73 (2 lines vs 3 lines if 39 cols).
    const longDesc = 'Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar';
    const overflowMd = ['| Status | Description |', '| --- | --- |', `| OK | ${longDesc} |`].join('\n');
    const overflowView = await renderSolid(() => <Markdown text={overflowMd} width={80} />, {width: 80});
    try {
      await settle();
      const lines = overflowView.frame().split('\n').filter(Boolean);
      expect(lines).toHaveLength(4);
      expect(lines[1]).toBe('─'.repeat(80));
      expect(lines[2]).toStartWith('OK');
    } finally {
      await overflowView.unmount();
    }

    const compactView = await renderSolid(() => <Markdown text={'| A | B |\n| - | - |\n| x | y |'} width={80} />, {
      width: 80,
    });
    try {
      await settle();
      const lines = compactView.frame().split('\n').filter(Boolean);
      expect(lines).toHaveLength(3);
      expect(lines[1]).toBe('─'.repeat(5));
    } finally {
      await compactView.unmount();
    }
  });
});

describe('CodeBlock UX guards', () => {
  test('trims padded language labels, protects line-number gutters, and handles empty input', async () => {
    const padded = await renderSolid(
      () => <CodeBlock code={'const a = 1;'} language={'  ts  '} lineNumbers width={40} />,
      {
        width: 40,
      },
    );
    try {
      await settle();
      expect(padded.frame()).toBe('ts\n1 │ const a = 1;');
    } finally {
      await padded.unmount();
    }

    const unbreakable = await renderSolid(
      () => <CodeBlock code={'x'.repeat(50)} language="txt" lineNumbers width={24} />,
      {width: 24},
    );
    try {
      await settle();
      const lines = unbreakable.frame().split('\n');
      expect(lines[0]).toBe('txt');
      expect(lines[1]).toStartWith('1 │ ');
      for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(24);
    } finally {
      await unbreakable.unmount();
    }

    const empty = await renderSolid(() => <CodeBlock code="" language="ts" width={40} />, {width: 40});
    try {
      await settle();
      expect(empty.frame()).toBe('ts');
    } finally {
      await empty.unmount();
    }
  });
});
