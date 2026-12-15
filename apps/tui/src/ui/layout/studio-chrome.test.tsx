/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {TextAttributes} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {createSignal} from 'solid-js';
import {resolveReadableRuleColor} from '../../theme/presets';
import {ThemeEngine} from '../../theme/engine';
import {InputScope} from '../../contexts/input-scope';
import {renderSolid, type SolidRenderOptions} from '../../testing/render-solid';
import {Box, Text} from '../primitives/primitives';
import {DialogFrame, LiveDialog} from '../dialog/dialog-layout';
import {MasterDetailPane} from './master-detail';
import {Panel} from './panel';
import {Dialog} from '../dialog/picker-dialog';
import {
  StudioCloseButton,
  StudioEmptyState,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  type StudioTabItem,
} from './studio-chrome';

const hex = (color: {toInts(): number[]}) =>
  '#' +
  color
    .toInts()
    .slice(0, 3)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');

async function mount(tree: () => JSX.Element, options: SolidRenderOptions = {}) {
  const view = await renderSolid(tree, {width: 80, rows: 15, ...options});
  return {
    ...view,
    locate(needle: string) {
      const lines = view.frame().split('\n');
      for (let row = 0; row < lines.length; row++) {
        const index = lines[row]!.indexOf(needle);
        if (index >= 0) {
          const column = Bun.stringWidth(lines[row]!.slice(0, index));
          return {row, column};
        }
      }
      throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${view.frame()}`);
    },
    async click(column: number, row: number, button = 0, modifiers?: {shift?: boolean; alt?: boolean; ctrl?: boolean}) {
      await view.mockMouse.click(column, row, button as 0 | 1 | 2, modifiers ? {modifiers} : {});
      await view.flush();
    },
    spanFor(needle: string) {
      for (const line of view.captureSpans().lines) {
        const match = line.spans.find(span => span.text.includes(needle));
        if (match) return match;
      }
      throw new Error(`Expected span containing ${JSON.stringify(needle)} in frame:\n${view.frame()}`);
    },
  };
}

test('StudioTabs selects tabs on primary click, stops propagation, and guards inactive/modified clicks', async () => {
  type TabId = 'installed' | 'browse' | 'add';
  const [selected, setSelected] = createSignal<TabId>('installed');
  const [active, setActive] = createSignal(true);
  const [scoped, setScoped] = createSignal(true);
  const selections: TabId[] = [];
  let parentClicks = 0;

  const tabs: readonly StudioTabItem<TabId>[] = [
    {id: 'installed', label: 'Installed', compactLabel: 'Mine', count: 2, attention: true},
    {id: 'browse', label: 'Browse'},
    {id: 'add', label: 'Add Server', compactLabel: 'Add'},
  ];

  const view = await mount(() => (
    <InputScope active={scoped()}>
      <Box
        width={80}
        onMouseDown={() => {
          parentClicks++;
        }}
      >
        <StudioTabs
          tabs={tabs}
          selected={selected()}
          onSelect={tab => {
            setSelected(tab);
            selections.push(tab);
          }}
          width={80}
          isActive={active()}
        />
      </Box>
    </InputScope>
  ));

  try {
    expect(view.frame()).toContain('[Installed (2) !]');
    expect(view.frame()).toContain('Tab/Shift+Tab switch · 1–3 jump · Click any tab');

    const browsePos = view.locate('Browse');
    await view.click(browsePos.column, browsePos.row);
    expect(selections).toEqual(['browse']);
    expect(selected()).toBe('browse');
    expect(parentClicks).toBe(0);

    // Non-primary and modified clicks are ignored.
    const addPos = view.locate('Add Server');
    await view.click(addPos.column, addPos.row, 2);
    await view.click(addPos.column, addPos.row, 0, {shift: true});
    await view.click(addPos.column, addPos.row, 0, {alt: true});
    await view.click(addPos.column, addPos.row, 0, {ctrl: true});
    expect(selections).toEqual(['browse']);

    // isActive={false} hides default hint and blocks selection.
    setActive(false);
    await view.flush();
    expect(view.frame()).not.toContain('Click any tab');
    await view.click(addPos.column, addPos.row);
    expect(selections).toEqual(['browse']);

    // InputScope active={false} also blocks selection.
    setActive(true);
    setScoped(false);
    await view.flush();
    await view.click(addPos.column, addPos.row);
    expect(selections).toEqual(['browse']);
  } finally {
    await view.unmount();
  }
});

test('StudioTabs renders color active/attention/tone styles, NO_COLOR brackets, compact/tight labels, and embedded hints', async () => {
  const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await colorEngine.setTheme('dark');
  const tokens = colorEngine.getActiveTokens();
  const expectedBg = resolveReadableRuleColor(tokens).toLowerCase();

  const items: readonly StudioTabItem[] = [
    {id: 'installed', label: 'Installed', compactLabel: 'Mine', count: 1, attention: true},
    {id: 'browse', label: 'Browse'},
    {id: 'failed', label: 'Errors', count: 3, tone: 'error'},
    {id: 'add', label: 'Add Server', compactLabel: 'Add'},
  ];

  // Wide color mode with Browse active so Installed shows warning attention and Errors shows error tone.
  const colored = await mount(
    () => <StudioTabs tabs={items} selected="browse" onSelect={() => {}} width={80} embedded />,
    {themeEngine: colorEngine, width: 80},
  );
  try {
    expect(colored.frame()).toContain('Installed (1) !');
    expect(colored.frame()).toContain(' Browse ');
    expect(colored.frame()).toContain('Click tab or press 1–4');

    const activeSpan = colored.spanFor('Browse');
    expect(hex(activeSpan.fg)).toBe(tokens.background.toLowerCase());
    expect(hex(activeSpan.bg)).toBe(expectedBg);
    expect(Boolean(activeSpan.attributes & TextAttributes.BOLD)).toBe(true);
    expect(Boolean(activeSpan.attributes & TextAttributes.INVERSE)).toBe(false);

    const attentionSpan = colored.spanFor('Installed (1) !');
    expect(hex(attentionSpan.fg)).toBe(tokens.warning.toLowerCase());

    const errorSpan = colored.spanFor('Errors (3)');
    expect(hex(errorSpan.fg)).toBe(tokens.error.toLowerCase());
  } finally {
    await colored.unmount();
  }

  // Compact (< 68, >= 52): brackets active tab, omits extra side spaces, keeps full labels and hint when >= 56.
  const compact = await mount(
    () => <StudioTabs tabs={items} selected="installed" onSelect={() => {}} width={60} showHint={false} />,
    {themeEngine: colorEngine, width: 60},
  );
  try {
    expect(compact.frame()).toBe('[Installed (1) !] Browse Errors (3) Add Server');
  } finally {
    await compact.unmount();
  }

  // Tight (< 52): uses compactLabel, tight count, omits '!' and hides hint line.
  const tight = await mount(() => <StudioTabs tabs={items} selected="installed" onSelect={() => {}} width={40} />, {
    themeEngine: colorEngine,
    width: 40,
    rows: 15,
  });
  try {
    expect(tight.frame()).toBe('[Mine(1)] Browse Errors(3) Add');
    expect(
      tight
        .frame()
        .split('\n')
        .every(line => Bun.stringWidth(line) <= 40),
    ).toBe(true);
  } finally {
    await tight.unmount();
  }

  // NO_COLOR uses brackets and inverse on the active tab.
  const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await noColorEngine.initialize();
  const noColor = await mount(() => <StudioTabs tabs={items} selected="installed" onSelect={() => {}} width={80} />, {
    themeEngine: noColorEngine,
    width: 80,
  });
  try {
    expect(noColor.frame()).toContain('[Installed (1) !]');
    const activeSpan = noColor.spanFor('[Installed (1) !]');
    expect(Boolean(activeSpan.attributes & TextAttributes.BOLD)).toBe(true);
    expect(Boolean(activeSpan.attributes & TextAttributes.INVERSE)).toBe(true);
    const inactiveSpan = noColor.spanFor('Browse');
    expect(Boolean(inactiveSpan.attributes & TextAttributes.INVERSE)).toBe(false);
  } finally {
    await noColor.unmount();
  }
});

test('StudioOverview renders semantic segments in a single line and wraps fallback cleanly', async () => {
  const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await colorEngine.setTheme('dark');
  const tokens = colorEngine.getActiveTokens();

  const summary = await mount(
    () => (
      <StudioOverview
        total="3 MCPs"
        segments={[
          {label: '1 connected', tone: 'success'},
          {label: '1 needs sign-in', tone: 'warning'},
          {label: '1 failed', tone: 'error'},
        ]}
      />
    ),
    {themeEngine: colorEngine, width: 80},
  );
  try {
    expect(summary.frame()).toBe('3 MCPs · 1 connected · 1 needs sign-in · 1 failed');
    expect(hex(summary.spanFor('1 connected').fg)).toBe(tokens.success.toLowerCase());
    expect(hex(summary.spanFor('1 needs sign-in').fg)).toBe(tokens.warning.toLowerCase());
    expect(hex(summary.spanFor('1 failed').fg)).toBe(tokens.error.toLowerCase());
    expect(summary.frame().split('\n')).toHaveLength(1);
  } finally {
    await summary.unmount();
  }

  const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1', FORCE_COLOR: '3'}, systemDarkPreference: true});
  await noColorEngine.initialize();
  const noColorSummary = await mount(
    () => (
      <StudioOverview
        total="2 MCPs"
        segments={[
          {label: '1 connected', tone: 'success'},
          {label: '1 failed', tone: 'error'},
        ]}
      />
    ),
    {themeEngine: noColorEngine, width: 80},
  );
  try {
    expect(noColorSummary.frame()).toBe('2 MCPs · 1 connected · 1 failed');
    const colors = noColorSummary
      .captureSpans()
      .lines.flatMap(line => line.spans.filter(span => span.text.trim()).map(span => hex(span.fg)));
    expect(new Set(colors).size).toBe(1);
  } finally {
    await noColorSummary.unmount();
  }

  const fallback = await mount(
    () => (
      <StudioOverview
        total=""
        fallback="Connect extra tools like GitHub, Figma, Playwright, or your database so Cosmew can use them."
        width={40}
      />
    ),
    {width: 40, rows: 15},
  );
  try {
    const lines = fallback.frame().split('\n');
    expect(lines.length).toBeGreaterThan(1);
    expect(fallback.frame()).toContain('GitHub');
    expect(fallback.frame()).toContain('Cosmew');
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(36);
  } finally {
    await fallback.unmount();
  }
});

test('StudioProblemCard displays warning/explanation, triggers clickable Quick fix, and respects inactive guards', async () => {
  const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await colorEngine.setTheme('dark');
  const tokens = colorEngine.getActiveTokens();

  let fixes = 0;
  let parentClicks = 0;
  const [active, setActive] = createSignal(true);
  const [scoped, setScoped] = createSignal(true);

  const view = await mount(
    () => (
      <InputScope active={scoped()}>
        <Box
          width={40}
          onMouseDown={() => {
            parentClicks++;
          }}
        >
          <StudioProblemCard
            title="Sign-in needed"
            explanation="Sign in with your browser or paste an API key to finish connecting."
            quickFixKey="s"
            quickFixLabel="Sign in"
            onQuickFix={() => {
              fixes++;
            }}
            isActive={active()}
            width={36}
          />
        </Box>
      </InputScope>
    ),
    {themeEngine: colorEngine, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('⚠ Sign-in needed');
    expect(frame).toContain('API key');
    expect(frame).toContain('Quick fix: press s (Sign in)');
    for (const line of frame.split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);

    const titleSpan = view.spanFor('⚠ Sign-in needed');
    expect(hex(titleSpan.fg)).toBe(tokens.warning.toLowerCase());
    expect(Boolean(titleSpan.attributes & TextAttributes.BOLD)).toBe(true);

    const fixSpan = view.spanFor('Quick fix: press s (Sign in)');
    expect(hex(fixSpan.fg)).toBe(tokens.accent.toLowerCase());

    const fixPos = view.locate('Quick fix:');
    await view.click(fixPos.column + 2, fixPos.row);
    expect(fixes).toBe(1);
    expect(parentClicks).toBe(0);

    // Non-primary and modified clicks are ignored.
    await view.click(fixPos.column + 2, fixPos.row, 2);
    await view.click(fixPos.column + 2, fixPos.row, 0, {shift: true});
    await view.click(fixPos.column + 2, fixPos.row, 0, {ctrl: true});
    expect(fixes).toBe(1);

    // isActive={false} blocks quick fix.
    setActive(false);
    await view.flush();
    await view.click(fixPos.column + 2, fixPos.row);
    expect(fixes).toBe(1);

    // InputScope active={false} blocks quick fix.
    setActive(true);
    setScoped(false);
    await view.flush();
    await view.click(fixPos.column + 2, fixPos.row);
    expect(fixes).toBe(1);
  } finally {
    await view.unmount();
  }

  // Without quickFixKey or onQuickFix, renders muted text with custom error tone.
  const staticCard = await mount(
    () => (
      <StudioProblemCard
        title="Connection failed"
        explanation="Check network access."
        quickFixLabel="Reconnect"
        tone="error"
      />
    ),
    {themeEngine: colorEngine, width: 60},
  );
  try {
    expect(staticCard.frame()).toContain('⚠ Connection failed');
    expect(staticCard.frame()).toContain('Check network access.');
    expect(staticCard.frame()).toContain('Quick fix: Reconnect');
    expect(hex(staticCard.spanFor('⚠ Connection failed').fg)).toBe(tokens.error.toLowerCase());
    expect(hex(staticCard.spanFor('Quick fix: Reconnect').fg)).toBe(tokens.foregroundMuted.toLowerCase());
  } finally {
    await staticCard.unmount();
  }
});

test('StudioEmptyState wraps friendly intro text cleanly to narrow widths', async () => {
  const view = await mount(
    () => (
      <StudioEmptyState
        intro="Connect extra tools like GitHub, Figma, Playwright, or your database so Cosmew can use them."
        width={40}
      />
    ),
    {width: 40, rows: 15},
  );
  try {
    const lines = view.frame().split('\n');
    expect(lines.length).toBeGreaterThan(1);
    expect(view.frame()).toContain('Playwright');
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(36);
  } finally {
    await view.unmount();
  }
});

test('StudioCloseButton triggers on primary click, stops propagation, and honors disabled/modifier guards', async () => {
  const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await colorEngine.setTheme('dark');
  const tokens = colorEngine.getActiveTokens();

  let closes = 0;
  let parentClicks = 0;
  const [active, setActive] = createSignal(true);
  const [scoped, setScoped] = createSignal(true);

  const view = await mount(
    () => (
      <InputScope active={scoped()}>
        <Box
          width={40}
          onMouseDown={() => {
            parentClicks++;
          }}
        >
          <StudioCloseButton
            isActive={active()}
            onClose={() => {
              closes++;
            }}
          />
        </Box>
      </InputScope>
    ),
    {themeEngine: colorEngine, width: 40, rows: 6},
  );
  try {
    expect(view.frame()).toContain('✕ Esc');
    expect(hex(view.spanFor('✕ Esc').fg)).toBe(tokens.foregroundMuted.toLowerCase());

    const pos = view.locate('✕ Esc');
    await view.click(pos.column + 1, pos.row);
    expect(closes).toBe(1);
    expect(parentClicks).toBe(0);

    // Non-primary and modified clicks are ignored.
    await view.click(pos.column + 1, pos.row, 2);
    await view.click(pos.column + 1, pos.row, 0, {shift: true});
    await view.click(pos.column + 1, pos.row, 0, {alt: true});
    await view.click(pos.column + 1, pos.row, 0, {ctrl: true});
    expect(closes).toBe(1);

    // isActive={false} blocks click.
    setActive(false);
    await view.flush();
    await view.click(pos.column + 1, pos.row);
    expect(closes).toBe(1);

    // InputScope active={false} blocks click.
    setActive(true);
    setScoped(false);
    await view.flush();
    await view.click(pos.column + 1, pos.row);
    expect(closes).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('StudioSection renders titled header with optional divider and mounts children once', async () => {
  const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await colorEngine.setTheme('dark');
  const tokens = colorEngine.getActiveTokens();

  let childMounts = 0;
  function ProbeChild() {
    childMounts++;
    return <Text>Body line</Text>;
  }

  const withDivider = await mount(
    () => (
      <StudioSection title="Details" width={20} divider tone="accent">
        <ProbeChild />
      </StudioSection>
    ),
    {themeEngine: colorEngine, width: 40, rows: 8},
  );
  try {
    expect(childMounts).toBe(1);
    const lines = withDivider.frame().split('\n');
    expect(lines).toEqual(['Details', '─'.repeat(20), 'Body line']);
    const titleSpan = withDivider.spanFor('Details');
    expect(Boolean(titleSpan.attributes & TextAttributes.BOLD)).toBe(true);
    expect(hex(titleSpan.fg)).toBe(tokens.accent.toLowerCase());
    expect(hex(withDivider.spanFor('─'.repeat(20)).fg)).toBe(tokens.foregroundMuted.toLowerCase());
  } finally {
    await withDivider.unmount();
  }

  const withoutDivider = await mount(
    () => (
      <StudioSection title="Overview" width={20}>
        <Text>Summary</Text>
      </StudioSection>
    ),
    {themeEngine: colorEngine, width: 40, rows: 8},
  );
  try {
    expect(withoutDivider.frame().split('\n')).toEqual(['Overview', 'Summary']);
    expect(hex(withoutDivider.spanFor('Overview').fg)).toBe(tokens.foregroundMuted.toLowerCase());
  } finally {
    await withoutDivider.unmount();
  }
});

test('StudioMetaGrid aligns columns, filters blank values, truncates narrowly, and honors tones and NO_COLOR', async () => {
  const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await colorEngine.setTheme('dark');
  const tokens = colorEngine.getActiveTokens();

  const colored = await mount(
    () => (
      <StudioMetaGrid
        width={40}
        rows={[
          {label: 'Status', value: 'Connected', tone: 'success'},
          {label: 'Empty', value: '   '},
          {label: 'Transport', value: 'https://example.com/very/long/mcp/endpoint/path', tone: 'info'},
          {label: 'Trust', value: 'Awaiting SHA-256 review', tone: 'warning'},
        ]}
      />
    ),
    {themeEngine: colorEngine, width: 40, rows: 10},
  );
  try {
    const lines = colored.frame().split('\n');
    expect(lines).toHaveLength(3);
    expect(colored.frame()).not.toContain('Empty');
    // Widest visible label is "Transport" (9 cells) -> value starts at column 11 on every row.
    expect(lines[0]!.indexOf('Connected')).toBe(11);
    expect(lines[1]!.indexOf('https://')).toBe(11);
    expect(lines[2]!.indexOf('Awaiting')).toBe(11);
    expect(lines[1]).toEndWith('…');
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);

    expect(hex(colored.spanFor('Status').fg)).toBe(tokens.foregroundMuted.toLowerCase());
    expect(hex(colored.spanFor('Connected').fg)).toBe(tokens.success.toLowerCase());
    expect(hex(colored.spanFor('https://').fg)).toBe(tokens.info.toLowerCase());
    expect(hex(colored.spanFor('Awaiting').fg)).toBe(tokens.warning.toLowerCase());
  } finally {
    await colored.unmount();
  }

  const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1', FORCE_COLOR: '3'}, systemDarkPreference: true});
  await noColorEngine.initialize();
  const noColor = await mount(
    () => (
      <StudioMetaGrid
        width={36}
        labelWidth={8}
        rows={[
          {label: 'VeryLongLabelName', value: 'Active', tone: 'success'},
          {label: 'ID', value: 'srv-123', tone: 'error'},
        ]}
      />
    ),
    {themeEngine: noColorEngine, width: 36, rows: 8},
  );
  try {
    const lines = noColor.frame().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]!.indexOf('Active')).toBe(10);
    expect(lines[1]!.indexOf('srv-123')).toBe(10);
    const colors = noColor
      .captureSpans()
      .lines.flatMap(line => line.spans.filter(span => span.text.trim()).map(span => hex(span.fg)));
    expect(new Set(colors).size).toBe(1);
  } finally {
    await noColor.unmount();
  }

  // All blank rows render nothing (no empty 1-row box between siblings).
  const blank = await mount(
    () => (
      <Box flexDirection="column" width={40}>
        <Text>Before</Text>
        <StudioMetaGrid width={40} rows={[{label: 'A', value: '  '}]} />
        <Text>After</Text>
      </Box>
    ),
    {width: 40, rows: 6},
  );
  try {
    expect(blank.frame()).toBe('Before\nAfter');
  } finally {
    await blank.unmount();
  }
});

test('Full-screen Panel and MasterDetailPane stretch inspector border to pinned footer divider and hide chrome on 40x15', async () => {
  let closed = 0;
  const full = await mount(
    () => (
      <LiveDialog rows={24} fullScreen>
        <Panel
          title="Demo Studio"
          width={96}
          onClose={() => {
            closed++;
          }}
          footer={<Text>Esc close</Text>}
        >
          <Text>Summary strip</Text>
          <MasterDetailPane
            width={92}
            rows={24}
            master={() => <Text>Left item</Text>}
            detail={() => <Text>Inspector body</Text>}
          />
        </Panel>
      </LiveDialog>
    ),
    {width: 96, rows: 24},
  );
  try {
    const lines = full.frame().split('\n');
    expect(lines).toHaveLength(24);
    expect(lines[1]).toContain('Demo Studio');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[23]).toContain('Esc close');
    expect(lines[22]).toContain('─'.repeat(92));
    // Inspector frame stretches all the way down to the rows directly above the footer divider.
    expect(lines[20]).toContain('│');
    expect(lines[21]).toMatch(/[│└]/);

    const closePos = full.locate('✕ Esc');
    await full.click(closePos.column + 1, closePos.row);
    expect(closed).toBe(1);
  } finally {
    await full.unmount();
  }

  // Full-screen DialogFrame shows ✕ Esc, footer divider when footer has content, and omits divider for empty footer.
  let frameClosed = 0;
  const [showFrameFooter, setShowFrameFooter] = createSignal(true);
  const fullFrame = await mount(
    () => (
      <LiveDialog rows={24} fullScreen>
        <DialogFrame
          width={80}
          header={{title: 'Full Frame'}}
          onClose={() => {
            frameClosed++;
          }}
          body={<Text>Main content</Text>}
          footer={showFrameFooter() ? <Text>Esc close</Text> : null}
        />
      </LiveDialog>
    ),
    {width: 80, rows: 24},
  );
  try {
    const lines = fullFrame.frame().split('\n');
    expect(lines[1]).toContain('Full Frame');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[23]).toContain('Esc close');
    expect(lines[22]).toContain('─'.repeat(78));

    const closePos = fullFrame.locate('✕ Esc');
    await fullFrame.click(closePos.column + 1, closePos.row);
    expect(frameClosed).toBe(1);

    setShowFrameFooter(false);
    await fullFrame.flush();
    // Only the top border rule remains; no dangling footer divider when footer resolves empty.
    expect(
      fullFrame
        .frame()
        .split('\n')
        .filter(line => line.includes('──────────')),
    ).toHaveLength(1);
  } finally {
    await fullFrame.unmount();
  }

  // Narrow 40x15 full-screen hides ✕ Esc and footer divider to preserve vertical budget.
  const narrow = await mount(
    () => (
      <LiveDialog rows={15} fullScreen>
        <Dialog title="Demo Studio" width={40} footer={<Text>Esc close</Text>}>
          <Text>Compact body</Text>
        </Dialog>
      </LiveDialog>
    ),
    {width: 40, rows: 15},
  );
  try {
    const lines = narrow.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(narrow.frame()).not.toContain('✕ Esc');
    expect(lines[14]).toContain('Esc close');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
  } finally {
    await narrow.unmount();
  }

  // Non-fullscreen DialogFrame (such as permission prompts) adds neither close button nor footer divider.
  const inlineFrame = await mount(
    () => (
      <LiveDialog rows={24}>
        <DialogFrame
          width={80}
          header={{title: 'Permission'}}
          body={<Text>Approve tool</Text>}
          footer={<Text>Esc cancel</Text>}
        />
      </LiveDialog>
    ),
    {width: 80, rows: 24},
  );
  try {
    const lines = inlineFrame.frame().split('\n');
    expect(inlineFrame.frame()).not.toContain('✕ Esc');
    // Only the top rule uses '─'; no extra divider above footer.
    expect(lines.filter(line => line.includes('──────────'))).toHaveLength(1);
  } finally {
    await inlineFrame.unmount();
  }
});
