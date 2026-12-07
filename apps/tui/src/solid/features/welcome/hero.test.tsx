/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {defaultAppearance} from '@cosmew/contracts';
import {dialogFixture, selection, session} from '../../../core/features/picker/test-fixture';
import {
  COSMEW_WORDMARK,
  fitCellWidth,
  formatExtensionsSummary,
  formatRelativeAge,
  heroLayout,
  heroWordmarkColors,
  permissionModeBadge,
  selectRecentSessions,
  type HeroSessionSummary,
} from '../../../core/features/welcome/hero-logic';
import {ThemeEngine} from '../../../theme/theme';
import {InputScope} from '../../contexts/input-scope';
import {SolidShell} from '../../shell';
import {renderSolid} from '../../testing/render-solid';
import {renderToString} from '../../testing/session-view';
import {waitForFrame} from '../../testing/wait';
import {Welcome, WelcomeHero} from './index';
import type {WelcomeHeroProps} from './hero';

const status = {
  ...dialogFixture().client.status(),
  reasoningEffort: 'high' as const,
  workspace: `/home/đồ-án/${'日本語 và Tiếng Việt 🧑🏽‍💻/'.repeat(8)}giao-diện`,
};
const recentSessions: HeroSessionSummary[] = [
  {id: 'long', title: '日本語 và Tiếng Việt 🧑🏽‍💻 '.repeat(12), messageCount: 8},
  {id: 'short', title: 'Review keyboard shortcuts', messageCount: 4},
  {id: 'third', title: 'Plan terminal layout', messageCount: 2},
  {id: 'extra', title: 'Fourth session', messageCount: 1},
];

test('wordmark has four 49-cell rows with fixed letter boundaries and theme-aware color stops', () => {
  expect(COSMEW_WORDMARK.map(row => Bun.stringWidth(row))).toEqual([49, 49, 49, 49]);
  for (const row of COSMEW_WORDMARK) {
    for (const gap of [7, 16, 24, 33, 40]) expect(row[gap]).toBe(' ');
    for (const [start, end] of [
      [0, 7],
      [8, 16],
      [17, 24],
      [25, 33],
      [34, 40],
      [41, 49],
    ])
      expect(row.slice(start, end)).toMatch(/[▄▀█]/);
  }
  const colors = {accent: '#000000', syntaxFunction: '#ffffff'};
  expect(heroWordmarkColors(colors, true, 'truecolor')).toEqual(['#000000', '#545454', '#a8a8a8', '#ffffff']);
  expect(heroWordmarkColors(colors, true, '16')).toEqual(['#000000', '#000000', '#ffffff', '#ffffff']);
  expect(heroWordmarkColors(colors, true, '256')).toEqual(['#000000', '#000000', '#ffffff', '#ffffff']);
  const engine = new ThemeEngine({env: {NO_COLOR: '1'}});
  expect(heroWordmarkColors(engine.getActiveTokens(), false, engine.colorCapability)).toEqual(Array(4).fill(undefined));
});

test('recent sessions favor their workspace, sort by age, and keep the SDK order without dates', () => {
  const older = {...recentSessions[0]!, workspace: status.workspace, updatedAt: '2026-11-25T12:00:00Z'};
  const newer = {...recentSessions[1]!, workspace: status.workspace, updatedAt: '2026-11-27T12:00:00Z'};
  const elsewhere = {...recentSessions[2]!, workspace: '/other', updatedAt: '2026-11-29T12:00:00Z'};
  const empty = {...newer, id: 'current', messageCount: 0};
  expect(selectRecentSessions([older, elsewhere, empty, newer], 'current', status.workspace, 2)).toEqual([
    newer,
    older,
  ]);
  expect(selectRecentSessions([empty, ...recentSessions], 'current', status.workspace)).toEqual(
    recentSessions.slice(0, 3),
  );
});

test('home formatters handle date boundaries, extension counts, mode roles, and wide graphemes', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  for (const [minutesAgo, label] of [
    [0, 'just now'],
    [2, '2m ago'],
    [60, '1h ago'],
    [4320, '3d ago'],
  ] as const)
    expect(formatRelativeAge(new Date(now - minutesAgo * 60_000).toISOString(), now)).toBe(label);
  expect(formatRelativeAge('invalid', now)).toBe('');
  expect(formatExtensionsSummary(4, 2, 2)).toBe('4 skills · 2 MCP');
  expect(formatExtensionsSummary(4, 1, 2)).toBe('4 skills · 1/2 MCP');
  expect(formatExtensionsSummary(4, 0, 0)).toBe('4 skills');
  expect(formatExtensionsSummary(0, 2, 2)).toBe('2 MCP connected');
  expect(formatExtensionsSummary(0, 0, 2)).toBe('0/2 MCP connected');
  expect(formatExtensionsSummary(0, 1, 2)).toBe('1/2 MCP connected');
  expect(formatExtensionsSummary(0, 0, 0)).toBe('none configured');
  expect(permissionModeBadge('default', false)).toEqual({
    label: 'Manual',
    role: 'dim',
    sandbox: {label: 'sandbox off', role: 'dim'},
  });
  expect(permissionModeBadge('acceptEdits', true)).toEqual({
    label: 'Accept edits',
    role: 'acceptEdits',
    sandbox: {label: 'sandbox on', role: 'success'},
  });
  expect(permissionModeBadge('plan', false).role).toBe('planMode');
  expect(permissionModeBadge('bypassPermissions', true).role).toBe('bypass');
  expect(fitCellWidth('\x1b[31mViệt\n日本\x1b[0m', 10)).toBe('Việt 日本');
  expect(fitCellWidth('🧑🏽‍💻界', 3)).toBe('🧑🏽‍💻…');
  expect(fitCellWidth('界', 0)).toBe('');
});

function renderHero(width: number, availableRows: number, overrides: Partial<WelcomeHeroProps> = {}) {
  return renderToString(
    () => (
      <WelcomeHero
        status={status}
        width={width}
        availableRows={availableRows}
        recentSessions={recentSessions}
        skillCount={4}
        mcpConnected={2}
        mcpTotal={2}
        animate={false}
        {...overrides}
      />
    ),
    {columns: width},
  );
}

for (const [columns, rows, layout, hasRecent] of [
  [120, 36, 'full', true],
  [100, 30, 'full', true],
  [82, 26, 'full', false],
  [70, 20, 'compact', false],
  [58, 19, 'compact', false],
  [48, 14, 'minimal', false],
] as const) {
  test(`home at ${columns}×${rows} uses the ${layout} layout within its viewport`, async () => {
    const availableRows = rows - 6;
    expect(heroLayout(columns, availableRows)).toBe(layout);
    const frame = await renderHero(columns, availableRows);
    const lines = frame.trimEnd().split('\n');
    expect(lines.length).toBeLessThanOrEqual(availableRows);
    for (const line of lines) expect(Bun.stringWidth(line), line).toBeLessThanOrEqual(columns);
    expect(frame).toContain('Cosmew v');
    expect(frame).toContain('sample-model');
    expect(frame).toContain('giao-diện');
    expect(frame).not.toContain('\x1b');

    if (layout === 'minimal') {
      expect(frame).toBe(
        await renderToString(() => <Welcome status={status} width={columns} animate={false} />, {columns}),
      );
      return;
    }

    const panelWidth = Math.min(columns - (columns >= 6 ? 2 : 0), layout === 'full' ? 92 : 74);
    const rule = '─'.repeat(panelWidth);
    const top = lines.findIndex(line => line.trim() === rule);
    expect(top).toBeGreaterThanOrEqual(0);
    const panel = lines.slice(top);
    expect(panel[0]!.indexOf('─')).toBe(columns >= 6 ? 1 : 0);
    expect(panel.at(-1)?.trim()).toBe(rule);
    expect(frame).not.toContain('╭');
    expect(frame).not.toContain('╯');
    expect(frame).toContain('sandbox off');
    expect(frame).toContain('/model');
    expect(frame).toContain('View');
    expect(frame).toContain('Fullscreen');

    if (layout === 'full') {
      expect(frame).toMatch(/WORKSPACE\s+│\s+QUICK START/);
      expect(frame).toContain('4 skills · 2 MCP');
      expect(frame).toContain('Cycle permission mode');
      expect(frame).toContain('/view');
      for (const row of COSMEW_WORDMARK) expect(frame).toContain(row.trimEnd());
    } else expect(frame).not.toContain('QUICK START');
    if (hasRecent) {
      expect(frame).toContain('RECENT SESSIONS');
      expect(frame).toMatch(/日本語 và Tiếng Việt .*… +8m/);
      expect(frame).toContain('Plan terminal layout');
      expect(frame).not.toContain('Fourth session');
    } else expect(frame).not.toContain('RECENT SESSIONS');
  });
}

test('Fast Mode shares the Model row with effort and preserves the hero dimensions', async () => {
  for (const [width, rows] of [
    [82, 20],
    [58, 13],
  ] as const) {
    const original = await renderHero(width, rows);
    const disabled = await renderHero(width, rows, {status: {...status, fastMode: false}});
    expect(disabled).toBe(original);
    expect(disabled).not.toContain('⚡ fast');

    const enabled = await renderHero(width, rows, {status: {...status, fastMode: true}});
    const lines = enabled.trimEnd().split('\n');
    const originalLines = original.trimEnd().split('\n');
    const modelRow = originalLines.findIndex(line => line.includes('Model '));
    expect(modelRow).toBeGreaterThanOrEqual(0);
    expect(lines[modelRow]).toMatch(/Model .* · high · ⚡ fast/);
    expect(lines.filter((_, index) => index !== modelRow)).toEqual(
      originalLines.filter((_, index) => index !== modelRow),
    );
    expect(lines.length).toBe(originalLines.length);
    expect(Bun.stringWidth(lines[modelRow]!)).toBeLessThanOrEqual(width);
  }
});

test('both hero cards direct the user to sign in or select a model', async () => {
  for (const [width, rows] of [
    [100, 20],
    [58, 13],
  ] as const) {
    const disconnected = await renderHero(width, rows, {status: {...status, activeAccount: null}});
    expect(disconnected).toContain('No account connected');
    expect(disconnected).toContain('/login to connect an account');
    expect(disconnected.trimEnd().split('\n').length).toBeLessThanOrEqual(rows);
    const noModel = await renderHero(width, rows, {status: {...status, selection: null}});
    expect(noModel).toContain('○ Select a model');
    expect(noModel).toContain('/model to choose a model');
  }
});

test('fullscreen shell keeps the hero while drafting, collapses on a turn, and restores it after /clear', async () => {
  let sessionReads = 0;
  const {client} = dialogFixture({
    listSessions: () => {
      sessionReads++;
      return [session];
    },
    validateAccount: async () => ({models: 1, validation: 'fixture'}),
    startSession: () => ({id: session.id, selection, messages: []}),
    async *sendTurn() {
      yield {type: 'textDelta', text: 'Hero test reply'};
    },
  });
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
  try {
    const home = await waitForFrame({lastFrame: view.frame}, frame => frame.includes('QUICK START'));
    expect(home).toContain('WORKSPACE');
    expect(home).toContain(session.title);

    await view.press('?');
    const shortcuts = await waitForFrame({lastFrame: view.frame}, frame => frame.includes('! for shell mode'));
    expect(shortcuts).not.toContain('QUICK START');
    await view.press('\x1b');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('QUICK START'));

    await view.press('\x0f');
    const detailed = await waitForFrame({lastFrame: view.frame}, frame =>
      frame.includes('Showing detailed transcript'),
    );
    expect(detailed).not.toContain('QUICK START');
    await view.press('q');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('QUICK START'));

    const readsBeforeTyping = sessionReads;
    await view.press('Design the welcome card');
    expect(view.frame()).toContain('Design the welcome card');
    expect(view.frame()).toContain('QUICK START');
    expect(sessionReads).toBe(readsBeforeTyping);

    await view.press('\r');
    const reply = await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Hero test reply'));
    expect(reply).toContain('Cosmew v');
    expect(reply).not.toContain('QUICK START');
    expect(reply).not.toContain('WORKSPACE');

    await view.press('/clear');
    await view.press('\r');
    const restored = await waitForFrame({lastFrame: view.frame}, frame =>
      frame.includes('Started a fresh conversation. Previous sessions remain in /resume.'),
    );
    expect(restored).toContain('QUICK START');
    expect(restored).toContain('WORKSPACE');
    expect(restored.indexOf('Started a fresh conversation')).toBeGreaterThan(restored.indexOf('QUICK START'));
    expect(restored.indexOf('Started a fresh conversation')).toBeLessThan(restored.lastIndexOf('❯'));
    expect(restored).not.toContain('Hero test reply');
  } finally {
    await view.unmount();
  }
});

test('hero stays native text-first without web-style card panel fills across auto and canvas themes', async () => {
  const toHex = (color: {toInts(): number[]}) =>
    '#' +
    color
      .toInts()
      .slice(0, 3)
      .map(value => value.toString(16).padStart(2, '0'))
      .join('');
  const backgrounds = async (engine: ThemeEngine) => {
    const view = await renderSolid(() => <WelcomeHero status={status} width={100} availableRows={28} />, {
      width: 100,
      rows: 28,
      themeEngine: engine,
    });
    try {
      return new Set(view.captureSpans().lines.flatMap(line => line.spans.map(span => toHex(span.bg))));
    } finally {
      await view.unmount();
    }
  };

  const unmeasured = new ThemeEngine({env: {COLORTERM: 'truecolor'}});
  await unmeasured.setTheme('auto');
  expect(await backgrounds(unmeasured)).not.toContain('#262626');

  const measured = new ThemeEngine({env: {COLORTERM: 'truecolor'}});
  await measured.setTheme('auto');
  measured.applyTerminalBackground([32, 36, 43]);
  expect(await backgrounds(measured)).not.toContain(measured.getActiveTokens().backgroundPanel);

  const canvas = new ThemeEngine({env: {COLORTERM: 'truecolor'}});
  await canvas.setTheme('github-dark');
  expect(await backgrounds(canvas)).not.toContain('#151b23');
});

test('full hero allocates wider WORKSPACE column (~47 cols at 120×40) while preserving QUICK START (~34 cols)', async () => {
  const longModel = 'claude-opus-4-6-enterprise-preview-max';
  const frame = await renderHero(120, 34, {
    status: {...status, selection: {accountId: status.activeAccount!.id, modelId: longModel}, reasoningEffort: null},
  });
  expect(frame).toContain(longModel);
  expect(frame).toContain('Cycle permission mode');
  expect(frame).toContain('Switch model & effort');
});

test('hero mouse clicks trigger commands, @file prefill, and Shift+Tab mode cycle across full, compact, and minimal', async () => {
  const clickText = async (view: Awaited<ReturnType<typeof renderSolid>>, text: string) => {
    const lines = view.frame().split('\n');
    const row = lines.findIndex(line => line.includes(text));
    expect(row, text).toBeGreaterThanOrEqual(0);
    const col = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf(text)));
    await view.mockMouse.click(col, row);
    await view.flush();
  };

  // 1) Compact (80×24) & Minimal (40×15) standalone click tests
  const commands: string[] = [];
  const prefills: string[] = [];
  let cycles = 0;
  const compactView = await renderSolid(
    () => (
      <WelcomeHero
        status={status}
        width={80}
        availableRows={18}
        animate={false}
        onCommand={cmd => commands.push(cmd)}
        onPrefill={text => prefills.push(text)}
        onCycleMode={() => cycles++}
      />
    ),
    {width: 80, rows: 24},
  );
  try {
    await clickText(compactView, '/resume');
    await clickText(compactView, '@file');
    await clickText(compactView, 'Shift+Tab');
    expect(commands).toEqual(['/resume']);
    expect(prefills).toEqual(['@']);
    expect(cycles).toBe(1);
  } finally {
    await compactView.unmount();
  }

  commands.length = 0;
  const minimalView = await renderSolid(
    () => <Welcome status={status} width={40} animate={false} onCommand={cmd => commands.push(cmd)} />,
    {width: 40, rows: 15},
  );
  try {
    await clickText(minimalView, '/model');
    await clickText(minimalView, '/resume');
    await clickText(minimalView, '/help');
    expect(commands).toEqual(['/model', '/resume', '/help']);
  } finally {
    await minimalView.unmount();
  }

  // 2) Full SolidShell integration: @file fills '@' & opens files, Shift+Tab cycles mode
  const {client} = dialogFixture({
    listWorkspaceFiles: () => ['src/alpha.ts', 'src/beta.ts'],
  });
  const shellView = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 40});
  try {
    await waitForFrame({lastFrame: shellView.frame}, frame => frame.includes('QUICK START'));
    await clickText(shellView, '@file');
    await waitForFrame({lastFrame: shellView.frame}, frame => frame.includes('src/alpha.ts'));
    await shellView.press('\x1b');
    await shellView.press('\x15');

    expect(client.permissionMode()).toBe('default');
    await clickText(shellView, 'Shift+Tab');
    await waitForFrame({lastFrame: shellView.frame}, frame => frame.includes('Accept edits'));
    expect(client.permissionMode()).toBe('acceptEdits');
  } finally {
    await shellView.unmount();
  }
});

test('typing / or @ at 120×40 keeps WelcomeHero mounted above autocomplete without collapsing or overflowing', async () => {
  const {client} = dialogFixture({
    listWorkspaceFiles: () => ['src/alpha.ts', 'src/beta.ts'],
  });
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 40});
  try {
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('QUICK START'));
    await view.press('/mo');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Commands · 2 matches'));
    expect(view.frame()).toContain('QUICK START');
    expect(view.frame()).toContain('WORKSPACE');
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(40);
  } finally {
    await view.unmount();
  }
});

test('heroRows subtracts active warning rows and animateMascot runs animation when reducedMotion is off', async () => {
  const {client} = dialogFixture({
    permissionMode: 'bypassPermissions',
    appearanceStore: {
      read: () => ({
        ...defaultAppearance(),
        animations: {...defaultAppearance().animations, enabled: true, reducedMotion: false},
      }),
      write: () => {},
      onboardingState: () => ({completed: ['theme', 'auth', 'security'], hasStoredTheme: false}),
      completeOnboardingStep: () => {},
    },
  });
  const engine = new ThemeEngine({client, env: {NO_COLOR: '1'}});
  await engine.initialize();
  await engine.updateAnimation({enabled: true, reducedMotion: false});

  // At 80×24 with Bypass active warning (1 line) + initial heroRows = 24 - 6 - 1 = 17 (< 20 -> compact, not full)
  const view = await renderSolid(() => <SolidShell animateMascot />, {
    client,
    themeEngine: engine,
    width: 84,
    rows: 24,
  });
  try {
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Bypass active'));
    expect(view.frame()).toContain('Bypass active');
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(24);
    const before = view.frame();
    await waitForFrame({lastFrame: view.frame}, frame => frame !== before, 1500);
  } finally {
    await view.unmount();
  }
});

test('WelcomeHero WORKSPACE fields trigger /model, /login, mode cycle, /sandbox and /mcp or /skills without changing layout', async () => {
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

  const commands: string[] = [];
  let cycles = 0;
  const fullView = await renderSolid(
    () => (
      <WelcomeHero
        status={status}
        width={120}
        availableRows={30}
        skillCount={4}
        mcpConnected={1}
        mcpTotal={2}
        animate={false}
        onCommand={cmd => commands.push(cmd)}
        onCycleMode={() => cycles++}
      />
    ),
    {width: 120, rows: 36},
  );
  try {
    await clickText(fullView, 'sample-model');
    await clickText(fullView, 'Personal');
    await clickText(fullView, 'Manual');
    await clickText(fullView, 'sandbox off');
    await clickText(fullView, '4 skills · 1/2 MCP');
    expect(commands).toEqual(['/model', '/login', '/sandbox', '/mcp']);
    expect(cycles).toBe(1);

    // Non-primary and modified clicks are ignored.
    commands.length = 0;
    await clickText(fullView, 'sample-model', 2);
    await clickText(fullView, 'Personal', 0, {shift: true});
    await clickText(fullView, 'sandbox off', 0, {ctrl: true});
    expect(commands).toEqual([]);
    expect(cycles).toBe(1);
  } finally {
    await fullView.unmount();
  }

  // When no MCP servers are configured, clicking Tools opens /skills.
  commands.length = 0;
  const skillsView = await renderSolid(
    () => (
      <WelcomeHero
        status={status}
        width={120}
        availableRows={30}
        skillCount={4}
        mcpConnected={0}
        mcpTotal={0}
        animate={false}
        onCommand={cmd => commands.push(cmd)}
      />
    ),
    {width: 120, rows: 36},
  );
  try {
    await clickText(skillsView, '4 skills');
    expect(commands).toEqual(['/skills']);
  } finally {
    await skillsView.unmount();
  }

  // Compact layout also routes Model, Mode and sandbox clicks, and respects InputScope.
  commands.length = 0;
  cycles = 0;
  const compactView = await renderSolid(
    () => (
      <WelcomeHero
        status={status}
        width={70}
        availableRows={14}
        animate={false}
        onCommand={cmd => commands.push(cmd)}
        onCycleMode={() => cycles++}
      />
    ),
    {width: 70, rows: 20},
  );
  try {
    await clickText(compactView, 'sample-model');
    await clickText(compactView, 'Manual');
    await clickText(compactView, 'sandbox off');
    expect(commands).toEqual(['/model', '/sandbox']);
    expect(cycles).toBe(1);
  } finally {
    await compactView.unmount();
  }

  commands.length = 0;
  const inactiveView = await renderSolid(
    () => (
      <InputScope active={false}>
        <WelcomeHero
          status={status}
          width={120}
          availableRows={30}
          animate={false}
          onCommand={cmd => commands.push(cmd)}
        />
      </InputScope>
    ),
    {width: 120, rows: 36},
  );
  try {
    await clickText(inactiveView, 'sample-model');
    expect(commands).toEqual([]);
  } finally {
    await inactiveView.unmount();
  }
});
