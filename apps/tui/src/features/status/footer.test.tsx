/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import type {GoalEvent, GoalView} from '@cosmew/contracts';
import {createSignal} from 'solid-js';
import {shortcutColumns} from '../../keymap/help';
import {keymapStore} from '../../keymap/store';
import {createClientFixture} from '../../testing/client-fixture';
import {ESC, openSolid} from '../../testing/solid-session';
import {dialogFixture} from '../../testing/dialog-fixture';
import {InputScope} from '../../contexts/input-scope';
import {SolidShell} from '../../shell/shell';
import {renderSolid} from '../../testing/render-solid';
import {waitForFrame} from '../../testing/wait';
import {Box} from '../../ui/primitives/primitives';
import {SandboxBanner, SessionModeBanner} from '../composer/status/banners';
import {ComposerFooter} from '../composer/status/footer';
import type {ComposerFooterAction, ComposerFooterProps} from '../composer/status/types';
import {contextLeft, footerSuffix, modeLine, shortcutWidths} from './logic';

test('footer responds to mode, notice, shell and context changes while keeping status visible under idle notice', async () => {
  const [props, setProps] = createSignal<ComposerFooterProps>({mode: 'default', width: 100});
  const view = await renderSolid(() => <ComposerFooter {...props()} />, {width: 100});
  const change = async (next: ComposerFooterProps) => {
    setProps(next);
    await view.flush();
  };
  try {
    const labels = {
      default: '⏸ manual mode on',
      acceptEdits: '⏵⏵ accept edits on',
      plan: '⏸ plan mode on',
      bypassPermissions: '⏵⏵ bypass permissions on',
    } as const;
    for (const mode of Object.keys(labels) as (keyof typeof labels)[]) {
      expect(modeLine(mode)).toStartWith(labels[mode]);
      await change({mode, width: 100});
      expect(view.frame()).toStartWith('  ' + labels[mode]);
    }
    await change({mode: 'plan', width: 100, message: 'Esc again to clear'});
    expect(view.frame()).toContain('  ℹ Esc again to clear');
    expect(view.frame()).toContain('  ⏸ plan mode on');
    await change({mode: 'default', width: 100, remaining: 10});
    expect(view.frame().trim()).toBe('Context left until auto-compact: 10%');
    await change({mode: 'plan', width: 100, busy: true, agents: 1});
    expect(view.frame()).toContain('Esc to interrupt · ← 1 agent · ↓ to manage');
    await change({mode: 'plan', width: 100, bash: true, busy: true, agents: 1});
    expect(view.frame()).toContain('Esc to interrupt · ! for shell mode');
    const context = {usedTokens: 42000, modelLimitTokens: 500000};
    await change({mode: 'default', width: 100, context});
    expect(view.frame()).toContain('42K  8%');
    await change({mode: 'default', width: 36, context});
    expect(view.frame()).toMatch(/manual mode on · 42K  8%$/);
    await change({mode: 'default', width: 24, context});
    expect(view.frame()).toContain('42K');
    await change({mode: 'default', width: 100, context: {...context, modelLimitTokens: null}});
    expect(view.frame()).toContain('42K');
    expect(view.frame()).not.toContain('%');
  } finally {
    await view.unmount();
  }
});

for (const [width, rows] of [
  [40, 15],
  [80, 24],
  [120, 40],
] as const) {
  test(`status at ${width}x${rows} reserves permission mode and the full interrupt hint`, async () => {
    const view = await renderSolid(
      () => (
        <ComposerFooter
          mode="bypassPermissions"
          width={width}
          busy
          model="example-model-with-a-long-version-界"
          effort="high"
          costUSD={0.012345}
          context={{usedTokens: 42000, modelLimitTokens: 500000}}
        />
      ),
      {width, rows},
    );
    try {
      const footer = view.frame();
      expect(footer).toMatch(/bypass/i);
      expect(footer).toContain('Esc to interrupt');
      expect(footer).toContain('example');
      expect(footer.split('\n')).toHaveLength(1);
      expect(Bun.stringWidth(footer)).toBeLessThanOrEqual(width);
      if (width === 120) expect(footer).toMatch(/example.*high.*42K  8%  \$0\.01.*Esc to interrupt/);
    } finally {
      await view.unmount();
    }
  });
}

test('Fast Mode adds a footer badge only when enabled and there is room', async () => {
  const base: ComposerFooterProps = {
    mode: 'default',
    width: 80,
    model: 'gpt-5.4',
    effort: 'high',
    context: {usedTokens: 42000, modelLimitTokens: 500000},
    showHelp: true,
  };
  const [props, setProps] = createSignal(base);
  const view = await renderSolid(() => <ComposerFooter {...props()} />, {width: base.width});
  const change = async (next: ComposerFooterProps) => {
    setProps(next);
    await view.flush();
    return view.frame();
  };
  try {
    const original = view.frame();
    const enabled = await change({...base, fastMode: true});
    expect(enabled).toContain('◐ high · ⚡ fast');
    expect(enabled.split('\n')).toHaveLength(1);
    expect(Bun.stringWidth(enabled)).toBeLessThanOrEqual(base.width);
    expect(await change({...base, fastMode: false})).toBe(original);

    for (const narrow of [
      {...base, width: 48},
      {...base, width: 40, busy: true},
    ]) {
      const withoutBadge = await change(narrow);
      expect(withoutBadge).toContain(narrow.busy ? 'Esc to interrupt' : '? help');
      expect(await change({...narrow, fastMode: true})).toBe(withoutBadge);
    }
  } finally {
    await view.unmount();
  }
});

test('goal chip fits on one footer row and removing it restores the baseline', async () => {
  const base: ComposerFooterProps = {
    mode: 'default',
    width: 80,
    fastMode: true,
    context: {usedTokens: 42000, modelLimitTokens: 500000},
  };
  const [props, setProps] = createSignal(base);
  const view = await renderSolid(() => <ComposerFooter {...props()} />, {width: base.width});
  try {
    const baseline = view.frame();
    for (const goalChip of [
      {label: '◎ goal 2/12', active: true},
      {label: '◎ goal paused 2/12', active: false},
    ]) {
      setProps({...base, goalChip});
      await view.flush();
      const frame = view.frame();
      expect(frame).toContain(`⚡ fast · ${goalChip.label} · 42K  8%`);
      expect(frame.split('\n')).toHaveLength(1);
      expect(Bun.stringWidth(frame)).toBeLessThanOrEqual(base.width);
    }
    setProps(base);
    await view.flush();
    expect(view.frame()).toBe(baseline);
  } finally {
    await view.unmount();
  }
});

test('the shell updates goal progress from events and pauses the active goal on Esc', async () => {
  const sessionId = 'goal-session';
  const timestamp = '2026-12-01T00:00:00Z';
  let goal: GoalView = {
    id: 'goal',
    sessionId,
    objective: 'Fix auth tests',
    status: 'active',
    turnsCompleted: 0,
    maxTurns: 12,
    maxDurationMs: 30 * 60_000,
    startedAt: timestamp,
    updatedAt: timestamp,
    elapsedMs: 0,
    spentCostUSD: 0,
    stagnationCount: 0,
  };
  const listeners = new Set<(event: GoalEvent) => void>();
  const emit = (type: GoalEvent['type']) => {
    for (const listener of listeners) listener({type, goal});
  };
  const {client} = createClientFixture({
    startSession: () => ({id: sessionId, selection: {accountId: 'account', modelId: 'model'}, messages: []}),
    goal: () => goal,
    observeGoal: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pauseGoal: (_id, stopReason) => {
      goal = {...goal, status: 'paused', stopReason};
      emit('goal.paused');
      return goal;
    },
  });
  client.createSession();
  const view = await openSolid(client, {width: 120, rows: 40});
  try {
    await view.waitFor('◎ goal 0/12');
    goal = {...goal, turnsCompleted: 1};
    emit('goal.evaluated');
    await view.waitFor('◎ goal 1/12');
    await view.press(ESC);
    await view.waitFor('◎ goal paused 1/12');
    expect(goal).toMatchObject({status: 'paused', stopReason: 'Paused on Esc; run /goal resume to continue.'});
    await view.waitFor(goal.stopReason!);
  } finally {
    await view.close();
  }
});

test('context warning requires current measured usage, ignores estimates/stale/invalid limits, and starts below 20 percent', () => {
  const base = createClientFixture().client.context();
  const context = {
    ...base,
    outputReserve: 0,
    measuredCurrentHistory: true,
    lastMeasured: {
      source: 'provider' as const,
      usedTokens: 7200,
      limitTokens: 10000,
      measuredAt: '2026-11-19T00:00:00.000Z',
    },
  };
  expect(contextLeft(context)).toBe(10);
  const fixture = createClientFixture();
  fixture.client.updateUserPreferences({autoCompact: false});
  expect(contextLeft({...context, autoCompact: fixture.client.context().autoCompact})).toBeNull();
  expect(contextLeft({...context, measuredCurrentHistory: false})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, source: 'estimate'}})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, usedTokens: 6400}})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, usedTokens: 10000}})).toBe(0);
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, limitTokens: null}})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, usedTokens: NaN}})).toBeNull();
  expect(contextLeft({...context, outputReserve: 10000})).toBeNull();
});

test('footer suffix order, pluralisation and shortcut widths stay shared with Ink', () => {
  expect(footerSuffix({})).toEqual([]);
  expect(footerSuffix({busy: true, agents: 1})).toEqual(['esc to interrupt', '← 1 agent', '↓ to manage']);
  expect(footerSuffix({agents: 3, shells: 1})).toEqual(['1 shell', '← 3 agents', '↓ to manage']);
  expect(footerSuffix({shells: 2})).toEqual(['2 shells', '↓ to manage']);
  expect(shortcutWidths(98)).toEqual([24, 35, 39]);
  expect(shortcutWidths(60)).toEqual([20, 20, 20]);
});

test('ComposerFooter shows warning auto-compact countdown with live context and balances 2-col (80) / 3-col (120) shortcuts', async () => {
  const columns = shortcutColumns(keymapStore.get(), {efforts: true, mac: process.platform === 'darwin'});
  const view80 = await renderSolid(() => <ComposerFooter mode="default" shortcuts={columns} width={80} />, {
    width: 80,
    rows: 24,
  });
  try {
    const frame80 = view80.frame();
    expect(frame80).toContain('Shortcuts · Esc close');
    expect(frame80).not.toMatch(/toctrl|inputctrl/);
    expect(frame80).not.toContain('ctrl+s to stash pro…');
    expect(frame80.split('\n').every(line => Bun.stringWidth(line) <= 80)).toBe(true);
  } finally {
    await view80.unmount();
  }

  const view120 = await renderSolid(() => <ComposerFooter mode="default" shortcuts={columns} width={120} />, {
    width: 120,
    rows: 40,
  });
  try {
    const frame120 = view120.frame();
    expect(frame120).toContain('! for shell mode');
    expect(frame120).toContain('ctrl+r to search history');
    expect(frame120).toContain('ctrl+j for newline');
    expect(frame120).toContain('ctrl+enter to send now');
    expect(frame120).not.toMatch(/toctrl|inputctrl/);
    expect(frame120.split('\n').every(line => Bun.stringWidth(line) <= 120)).toBe(true);
  } finally {
    await view120.unmount();
  }

  const [footerProps, setFooterProps] = createSignal<ComposerFooterProps>({
    mode: 'default',
    width: 100,
    context: {usedTokens: 450000, modelLimitTokens: 500000, remainingUntilAutoCompact: 15},
  });
  const compactView = await renderSolid(() => <ComposerFooter {...footerProps()} />, {width: 100});
  try {
    expect(compactView.frame()).toContain('compact in 15%');
    expect(compactView.frame()).toContain('450K  90%');
    expect(compactView.frame()).not.toContain('Context left until auto-compact');
    setFooterProps({
      mode: 'default',
      width: 38,
      busy: true,
      shells: 1,
    });
    await compactView.flush();
    expect(compactView.frame()).toStartWith('  Manual');
  } finally {
    await compactView.unmount();
  }
});

test('ComposerFooter chips, SandboxBanner and SessionModeBanner dispatch primary left clicks only when active', async () => {
  const clickText = async (
    view: Awaited<ReturnType<typeof renderSolid>>,
    text: string,
    button: 0 | 1 | 2 = 0,
    modifiers?: {shift?: boolean; alt?: boolean; ctrl?: boolean},
  ) => {
    const lines = view.frame().split('\n');
    const row = lines.findIndex(line => line.includes(text));
    expect(row, text).toBeGreaterThanOrEqual(0);
    const col = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf(text)));
    await view.mockMouse.click(col, row, button, modifiers ? {modifiers} : {});
    await view.flush();
  };

  const actions: ComposerFooterAction[] = [];
  let sandboxClicks = 0;
  let sessionModeClicks = 0;
  const [scopeActive, setScopeActive] = createSignal(true);
  const [footerProps, setFooterProps] = createSignal<ComposerFooterProps>({
    mode: 'acceptEdits',
    width: 220,
    model: 'gpt-5.4',
    effort: 'high',
    fastMode: true,
    goalChip: {label: '◎ goal 1/5', active: true},
    context: {usedTokens: 450000, modelLimitTokens: 500000, remainingUntilAutoCompact: 12},
    costUSD: 0.05,
    showHelp: true,
    shells: 2,
    transcriptHint: '↑/↓ focus',
    onAction: action => actions.push(action),
  });

  const view = await renderSolid(
    () => (
      <InputScope active={scopeActive()}>
        <Box flexDirection="column">
          <SandboxBanner enabled count={2} onClick={() => sandboxClicks++} />
          <SessionModeBanner mode="plan" width={220} onClick={() => sessionModeClicks++} />
          <ComposerFooter {...footerProps()} />
        </Box>
      </InputScope>
    ),
    {width: 220, rows: 10},
  );
  try {
    await clickText(view, 'accept edits on');
    await clickText(view, 'gpt-5.4');
    await clickText(view, '◐ high');
    await clickText(view, '⚡ fast');
    await clickText(view, '◎ goal 1/5');
    await clickText(view, '450K  90%');
    await clickText(view, 'compact in 12%');
    await clickText(view, '/effort');
    await clickText(view, '? help');
    await clickText(view, '2 shells');
    await clickText(view, '↑/↓ focus');
    await clickText(view, 'shift+tab to cycle');
    expect(actions).toEqual([
      'mode',
      'model',
      'effort',
      'fast',
      'goal',
      'usage',
      'compact',
      'effortCommand',
      'help',
      'tasks',
      'transcript',
      'cycleMode',
    ]);

    await clickText(view, 'Sandbox blocked 2 operations');
    await clickText(view, 'Plan · read-only');
    expect(sandboxClicks).toBe(1);
    expect(sessionModeClicks).toBe(1);

    // Non-primary buttons, modified clicks and inactive InputScope must not fire actions.
    actions.length = 0;
    await clickText(view, 'gpt-5.4', 2);
    await clickText(view, 'gpt-5.4', 0, {shift: true});
    await clickText(view, 'gpt-5.4', 0, {ctrl: true});
    await clickText(view, 'gpt-5.4', 0, {alt: true});
    setScopeActive(false);
    await view.flush();
    await clickText(view, 'gpt-5.4');
    await clickText(view, 'Sandbox blocked 2 operations');
    await clickText(view, 'Plan · read-only');
    expect(actions).toEqual([]);
    expect(sandboxClicks).toBe(1);
    expect(sessionModeClicks).toBe(1);

    // Busy interrupt chip dispatches 'interrupt'.
    setScopeActive(true);
    setFooterProps({
      mode: 'default',
      width: 80,
      busy: true,
      onAction: action => actions.push(action),
    });
    await view.flush();
    await clickText(view, 'Esc to interrupt');
    expect(actions).toEqual(['interrupt']);
  } finally {
    await view.unmount();
  }
});

test('SolidShell wires status bar chip clicks and bypass warning banner to shell actions', async () => {
  const clickLastOccurrence = async (view: Awaited<ReturnType<typeof renderSolid>>, text: string) => {
    const lines = view.frame().split('\n');
    const row = lines.findLastIndex(line => line.includes(text));
    expect(row, text).toBeGreaterThanOrEqual(0);
    const col = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.lastIndexOf(text)));
    await view.mockMouse.click(col, row);
    await view.flush();
  };

  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
  try {
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('manual mode on'));
    expect(client.permissionMode()).toBe('default');

    await clickLastOccurrence(view, 'manual mode on');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('accept edits on'));
    expect(client.permissionMode()).toBe('acceptEdits');

    await clickLastOccurrence(view, '? help');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Help'));
    await view.press(ESC);
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('accept edits on'));

    await clickLastOccurrence(view, 'sample-model');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Select model'));
    await view.press(ESC);
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('accept edits on'));
  } finally {
    await view.unmount();
  }

  // Bypass warning banner and bypass status chip both open /permissions on click.
  const bypass = dialogFixture({permissionMode: 'bypassPermissions'});
  const bypassView = await renderSolid(() => <SolidShell />, {client: bypass.client, width: 120, rows: 36});
  try {
    await waitForFrame({lastFrame: bypassView.frame}, frame => frame.includes('Bypass active'));
    await clickLastOccurrence(bypassView, 'Bypass active');
    await waitForFrame({lastFrame: bypassView.frame}, frame => frame.includes('Permissions'));
    await bypassView.press(ESC);
    await waitForFrame({lastFrame: bypassView.frame}, frame => frame.includes('bypass permissions on'));
    await clickLastOccurrence(bypassView, 'bypass permissions on');
    await waitForFrame({lastFrame: bypassView.frame}, frame => frame.includes('Permissions'));
  } finally {
    await bypassView.unmount();
  }
});
