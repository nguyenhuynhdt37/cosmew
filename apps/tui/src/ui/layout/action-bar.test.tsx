/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {TextAttributes} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {createSignal, onMount} from 'solid-js';
import {resolveReadableRuleColor} from '../../theme/presets';
import {ThemeEngine} from '../../theme/engine';
import {InputScope} from '../../contexts/input-scope';
import {renderSolid, type SolidRenderOptions} from '../../testing/render-solid';
import {BreadcrumbBar, ClickableFooterBar, PillBar, type ActionPill, type FooterActionItem} from './action-bar';
import {LiveDialog} from '../dialog/dialog-layout';
import {Panel} from './panel';
import {Box, Text} from '../primitives/primitives';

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

test('BreadcrumbBar invokes onBack on primary click, renders current and extra once, and ignores non-primary/inactive clicks', async () => {
  let backCount = 0;
  let parentClicks = 0;
  let extraMounts = 0;
  const [active, setActive] = createSignal(true);
  const [scoped, setScoped] = createSignal(true);

  function ExtraBadge() {
    onMount(() => {
      extraMounts++;
    });
    return <Text>3 items</Text>;
  }

  const view = await mount(() => (
    <InputScope active={scoped()}>
      <Box
        width={60}
        onMouseDown={() => {
          parentClicks++;
        }}
      >
        <BreadcrumbBar
          backLabel="Servers"
          current="github-mcp"
          extra={<ExtraBadge />}
          isActive={active()}
          onBack={() => {
            backCount++;
          }}
        />
      </Box>
    </InputScope>
  ));

  expect(extraMounts).toBe(1);
  expect(view.frame()).toContain('← Servers / github-mcp');
  expect(view.frame()).toContain('3 items');
  expect(view.frame().split('\n').length).toBe(1);

  const backPos = view.locate('Servers');
  await view.click(backPos.column, backPos.row);
  expect(backCount).toBe(1);
  expect(parentClicks).toBe(0);

  // Clicking on current segment should not trigger onBack.
  const currentPos = view.locate('github-mcp');
  await view.click(currentPos.column, currentPos.row);
  expect(backCount).toBe(1);

  // Right click and modified clicks are ignored.
  await view.click(backPos.column, backPos.row, 2);
  await view.click(backPos.column, backPos.row, 0, {shift: true});
  await view.click(backPos.column, backPos.row, 0, {alt: true});
  await view.click(backPos.column, backPos.row, 0, {ctrl: true});
  expect(backCount).toBe(1);

  // Inactive prop and inactive InputScope block triggers.
  setActive(false);
  await view.flush();
  await view.click(backPos.column, backPos.row);
  expect(backCount).toBe(1);

  setActive(true);
  setScoped(false);
  await view.flush();
  await view.click(backPos.column, backPos.row);
  expect(backCount).toBe(1);
});

test('BreadcrumbBar stays single-line and truncates long current label on narrow 40x15 viewport', async () => {
  const view = await mount(
    () => (
      <Box width={40}>
        <BreadcrumbBar
          backLabel="Back"
          current="very-long-workspace-server-identifier-that-must-truncate"
          extra={<Text>Esc</Text>}
          compact
          onBack={() => {}}
        />
      </Box>
    ),
    {width: 40, rows: 15},
  );

  const lines = view.frame().split('\n');
  expect(lines.length).toBe(1);
  expect(lines[0]).toContain('← Back');
  expect(lines[0]).toContain('Esc');
  expect(lines[0]).toContain('…');
});

test('PillBar triggers enabled pills, respects disabled/isActive/InputScope, and stops propagation', async () => {
  const triggered: string[] = [];
  let parentClicks = 0;
  const [selected, setSelected] = createSignal('all');
  const [active, setActive] = createSignal(true);
  const [scoped, setScoped] = createSignal(true);

  const items = (): ActionPill[] => [
    {
      id: 'all',
      label: 'All',
      hint: '3',
      active: selected() === 'all',
      onTrigger: () => {
        setSelected('all');
        triggered.push('all');
      },
    },
    {
      id: 'running',
      label: 'Running',
      active: selected() === 'running',
      tone: 'accent',
      onTrigger: () => {
        setSelected('running');
        triggered.push('running');
      },
    },
    {
      id: 'disabled',
      label: 'Locked',
      disabled: true,
      onTrigger: () => {
        triggered.push('disabled');
      },
    },
  ];

  const view = await mount(() => (
    <InputScope active={scoped()}>
      <Box
        width={60}
        onMouseDown={() => {
          parentClicks++;
        }}
      >
        <PillBar items={items()} isActive={active()} />
      </Box>
    </InputScope>
  ));

  expect(view.frame()).toBe('[All (3)] [Running] [Locked]');

  const runningPos = view.locate('Running');
  await view.click(runningPos.column, runningPos.row);
  expect(triggered).toEqual(['running']);
  expect(parentClicks).toBe(0);

  // Disabled pill does not trigger and stops propagation.
  const lockedPos = view.locate('Locked');
  await view.click(lockedPos.column, lockedPos.row);
  expect(triggered).toEqual(['running']);
  expect(parentClicks).toBe(0);

  // Modified and right clicks do not trigger.
  const allPos = view.locate('All (3)');
  await view.click(allPos.column, allPos.row, 2);
  await view.click(allPos.column, allPos.row, 0, {shift: true});
  expect(triggered).toEqual(['running']);

  // isActive={false} ignores clicks.
  setActive(false);
  await view.flush();
  await view.click(allPos.column, allPos.row);
  expect(triggered).toEqual(['running']);

  // InputScope active={false} ignores clicks.
  setActive(true);
  setScoped(false);
  await view.flush();
  await view.click(allPos.column, allPos.row);
  expect(triggered).toEqual(['running']);
});

test('PillBar renders active style cleanly in both color and NO_COLOR modes and supports compact', async () => {
  const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await colorEngine.setTheme('dark');
  const tokens = colorEngine.getActiveTokens();
  const expectedBg = resolveReadableRuleColor(tokens).toLowerCase();

  const colored = await mount(
    () => (
      <PillBar
        items={[
          {id: 'a', label: 'Active', hint: '2', active: true, onTrigger: () => {}},
          {id: 'b', label: 'Warn', tone: 'warning', onTrigger: () => {}},
        ]}
      />
    ),
    {themeEngine: colorEngine},
  );

  expect(colored.frame()).toBe(' Active (2)  [Warn]');
  const activeColorSpan = colored.spanFor('Active (2)');
  expect(hex(activeColorSpan.fg)).toBe(tokens.background.toLowerCase());
  expect(hex(activeColorSpan.bg)).toBe(expectedBg);
  expect(Boolean(activeColorSpan.attributes & TextAttributes.BOLD)).toBe(true);
  expect(Boolean(activeColorSpan.attributes & TextAttributes.INVERSE)).toBe(false);

  const warnSpan = colored.spanFor('[Warn]');
  expect(hex(warnSpan.fg)).toBe(tokens.warning.toLowerCase());

  const compactColored = await mount(
    () => (
      <PillBar
        compact
        items={[
          {id: 'a', label: 'Active', hint: '2', active: true, onTrigger: () => {}},
          {id: 'b', label: 'Idle', hint: '5', onTrigger: () => {}},
        ]}
      />
    ),
    {themeEngine: colorEngine},
  );
  expect(compactColored.frame()).toBe('[Active] Idle');

  const noColorEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await noColorEngine.initialize();
  const noColor = await mount(
    () => (
      <PillBar
        items={[
          {id: 'a', label: 'Active', active: true, onTrigger: () => {}},
          {id: 'b', label: 'Idle', onTrigger: () => {}},
        ]}
      />
    ),
    {themeEngine: noColorEngine},
  );

  expect(noColor.frame()).toBe('[Active] [Idle]');
  const activeNoColorSpan = noColor.spanFor('[Active]');
  expect(Boolean(activeNoColorSpan.attributes & TextAttributes.BOLD)).toBe(true);
  expect(Boolean(activeNoColorSpan.attributes & TextAttributes.INVERSE)).toBe(true);
  const idleNoColorSpan = noColor.spanFor('[Idle]');
  expect(Boolean(idleNoColorSpan.attributes & TextAttributes.INVERSE)).toBe(false);
});

test('ClickableFooterBar renders KeyHint-style items, triggers clickable items, and ignores static/disabled/inactive items', async () => {
  const triggered: string[] = [];
  let parentClicks = 0;
  const [active, setActive] = createSignal(true);

  const items: FooterActionItem[] = [
    {id: 'nav', keys: '↑/↓', label: 'navigate'},
    {id: 'apply', keys: 'Enter', label: 'apply', onTrigger: () => triggered.push('apply')},
    {
      id: 'danger',
      keys: 'd',
      label: 'delete',
      tone: 'error',
      disabled: true,
      onTrigger: () => triggered.push('delete'),
    },
    {id: 'close', label: 'Close', onTrigger: () => triggered.push('close')},
  ];

  const view = await mount(() => (
    <Box
      width={70}
      onMouseDown={() => {
        parentClicks++;
      }}
    >
      <ClickableFooterBar items={items} isActive={active()} />
    </Box>
  ));

  expect(view.frame()).toBe('↑/↓ navigate · Enter apply · d delete · Close');

  // Click on static item (no onTrigger) does not trigger any callback.
  const navPos = view.locate('navigate');
  await view.click(navPos.column, navPos.row);
  expect(triggered).toEqual([]);
  expect(parentClicks).toBe(1);

  // Click on separator between items does not trigger either item.
  const sepPos = view.locate(' · Enter');
  await view.click(sepPos.column + 1, sepPos.row);
  expect(triggered).toEqual([]);

  // Click on enabled clickable items triggers and stops propagation.
  const applyPos = view.locate('Enter apply');
  await view.click(applyPos.column + 2, applyPos.row);
  const closePos = view.locate('Close');
  await view.click(closePos.column, closePos.row);
  expect(triggered).toEqual(['apply', 'close']);
  expect(parentClicks).toBe(2);

  // Disabled item does not trigger and stops propagation.
  const deletePos = view.locate('d delete');
  await view.click(deletePos.column + 1, deletePos.row);
  expect(triggered).toEqual(['apply', 'close']);
  expect(parentClicks).toBe(2);

  // Modified / right click ignored.
  await view.click(closePos.column, closePos.row, 2);
  await view.click(closePos.column, closePos.row, 0, {ctrl: true});
  expect(triggered).toEqual(['apply', 'close']);

  // Inactive state ignores click.
  setActive(false);
  await view.flush();
  await view.click(closePos.column, closePos.row);
  expect(triggered).toEqual(['apply', 'close']);
});

test('ClickableFooterBar registers as a Panel control so Panel keeps it pinned below overflowing body', async () => {
  let closed = false;
  const view = await mount(
    () => (
      <LiveDialog rows={6}>
        <Panel title="Demo" width={40}>
          <Text>Line 1</Text>
          <Text>Line 2</Text>
          <Text>Line 3</Text>
          <Text>Line 4</Text>
          <Text>Line 5</Text>
          <Text>Line 6</Text>
          <ClickableFooterBar
            items={[
              {id: 'enter', keys: 'Enter', label: 'open'},
              {id: 'esc', keys: 'Esc', label: 'close', onTrigger: () => void (closed = true)},
            ]}
          />
        </Panel>
      </LiveDialog>
    ),
    {width: 40, rows: 10},
  );

  expect(view.frame()).toContain('Esc close');
  const closePos = view.locate('Esc close');
  await view.click(closePos.column, closePos.row);
  expect(closed).toBe(true);
});
