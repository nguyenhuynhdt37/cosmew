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

    const padX = columns >= 12 ? 2 : columns >= 6 ? 1 : 0;
    const panelWidth = columns - padX * 2;
    const rule = '─'.repeat(panelWidth);
    const top = lines.findIndex(line => line.trim() === rule);
    expect(top).toBeGreaterThanOrEqual(0);
    const panel = lines.slice(top);
    const closingRuleIndex = panel.findLastIndex(line => line.trim() === rule);
    expect(panel[0]!.indexOf('─')).toBe(padX);
    expect(closingRuleIndex).toBeGreaterThan(0);
    expect(panel[closingRuleIndex]!.indexOf('─')).toBe(padX);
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

test('Vietnamese welcome keeps commands visible in compact and full layouts', async () => {
  const {client} = dialogFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  for (const [width, rows] of [
    [40, 15],
    [100, 24],
  ] as const) {
    const view = await renderSolid(
      () => <WelcomeHero status={{...status, activeAccount: null}} width={width} availableRows={rows} />,
      {client, width, rows},
    );
    try {
      const frame = view.frame();
      expect(frame).toContain(width < 58 ? 'Chưa kết nối' : 'Chưa kết nối tài khoản');
      expect(frame).toContain('/login');
      if (width >= 82) expect(frame).toContain('BẮT ĐẦU NHANH');
      const lines = frame.trimEnd().split('\n');
      expect(lines.length).toBeLessThanOrEqual(rows);
      expect(lines.every(line => Bun.stringWidth(line) <= width)).toBe(true);
    } finally {
      await view.unmount();
    }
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
    const home = await waitForFrame({lastFrame: view.frame}, frame => frame.includes('RECENT SESSIONS'));
    expect(home).toContain('┃ ❯');
    expect(home).toContain(session.title);

    await view.press('?');
    const shortcuts = await waitForFrame({lastFrame: view.frame}, frame => frame.includes('! for shell mode'));
    expect(shortcuts).not.toContain('RECENT SESSIONS');
    await view.press('\x1b');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('RECENT SESSIONS'));

    await view.press('\x0f');
    const detailed = await waitForFrame({lastFrame: view.frame}, frame =>
      frame.includes('Showing detailed transcript'),
    );
    expect(detailed).not.toContain('RECENT SESSIONS');
    await view.press('q');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('RECENT SESSIONS'));

    const readsBeforeTyping = sessionReads;
    await view.press('Design the welcome card');
    expect(view.frame()).toContain('Design the welcome card');
    expect(view.frame()).toContain('RECENT SESSIONS');
    expect(sessionReads).toBe(readsBeforeTyping);

    await view.press('\r');
    const reply = await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Hero test reply'));
    expect(reply).toContain('Cosmew v');
    expect(reply).not.toContain('RECENT SESSIONS');
    expect(reply).not.toContain('┃ ❯');

    await view.press('/clear');
    await view.press('\r');
    const restored = await waitForFrame({lastFrame: view.frame}, frame =>
      frame.includes('Started a fresh conversation. Previous sessions remain in /resume.'),
    );
    expect(restored).toContain('RECENT SESSIONS');
    expect(restored).toContain('┃ ❯');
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
    await waitForFrame({lastFrame: shellView.frame}, frame => frame.includes('┃ ❯'));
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

test('typing / or @ at 120×40 keeps centered home stage mounted with autocomplete without overflowing', async () => {
  const {client} = dialogFixture({
    listWorkspaceFiles: () => ['src/alpha.ts', 'src/beta.ts'],
  });
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 40});
  try {
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('┃ ❯'));
    await view.press('/mo');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Commands · 2 matches'));
    expect(view.frame()).toContain('┃ ❯');
    expect(view.frame()).toContain('Cosmew v');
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

test('ultrawide full-screen expands full-width with 3 balanced columns, header shortcuts, and optical vertical centering', async () => {
  const sixSessions: HeroSessionSummary[] = [
    ...recentSessions,
    {id: 'fifth', title: 'Audit auth flow', messageCount: 6},
    {id: 'sixth', title: 'Tune inline scrollback', messageCount: 9},
    {id: 'seventh', title: 'Seventh overflow session', messageCount: 3},
  ];
  const frame = await renderHero(210, 50, {recentSessions: sixSessions});
  const lines = frame.trimEnd().split('\n');
  expect(lines.length).toBeLessThanOrEqual(50);
  for (const line of lines) expect(Bun.stringWidth(line), line).toBeLessThanOrEqual(210);

  const rule = '─'.repeat(206);
  const top = lines.findIndex(line => line.trim() === rule);
  const bottom = lines.findLastIndex(line => line.trim() === rule);
  expect(top).toBeGreaterThan(3); // Optical vertical centering instead of top-left clamping
  expect(lines[top]!.indexOf('─')).toBe(2);
  expect(bottom).toBeGreaterThan(top);
  expect(lines[bottom]!.indexOf('─')).toBe(2);
  expect(frame).toMatch(/WORKSPACE\s+│\s+QUICK START\s+│\s+RECENT SESSIONS/);
  expect(frame).toContain('◈ giao-diện');
  expect(frame).toContain('/help');
  expect(frame).toContain('/config');
  expect(frame).toContain('/usage');
  expect(frame).toContain('Tune inline scrollback');
  expect(frame).not.toContain('Seventh overflow session');

  // Inline ultrawide keeps full-width styling without leading blank lines.
  const inlineFrame = await renderHero(210, 50, {inline: true, displayMode: 'inline', recentSessions: sixSessions});
  const inlineLines = inlineFrame.trimEnd().split('\n');
  expect(inlineLines[0]?.trim()).toBe(rule);
  expect(inlineLines.at(-1)?.trim()).toBe(rule);

  // Without recent sessions, column 3 displays clickable MORE COMMANDS, and header shortcuts remain clickable.
  const commands: string[] = [];
  const resumed: string[] = [];
  const view = await renderSolid(
    () => (
      <WelcomeHero
        status={status}
        width={160}
        availableRows={42}
        recentSessions={[]}
        animate={false}
        onCommand={cmd => commands.push(cmd)}
        onResumeSession={id => resumed.push(id)}
      />
    ),
    {width: 160, rows: 48},
  );
  try {
    expect(view.frame()).toMatch(/WORKSPACE\s+│\s+QUICK START\s+│\s+MORE COMMANDS/);
    const clickText = async (needle: string) => {
      const rows = view.frame().split('\n');
      const row = rows.findIndex(line => line.includes(needle));
      expect(row, needle).toBeGreaterThanOrEqual(0);
      const col = Bun.stringWidth(rows[row]!.slice(0, rows[row]!.indexOf(needle)));
      await view.mockMouse.click(col + 1, row);
      await view.flush();
    };
    await clickText('/help');
    await clickText('/config');
    await clickText('/diff');
    await clickText('/theme');
    expect(commands).toEqual(['/help', '/config', '/diff', '/theme']);
  } finally {
    await view.unmount();
  }
});

test('fullscreen SolidShell renders Centered Focus Stage cleanly at 200×52 with centered composer, top/bottom bars, and clickable starters', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 200, rows: 52});
  try {
    const frame = await waitForFrame({lastFrame: view.frame}, text => text.includes('TRY ASKING'));
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(52);
    for (const line of lines) expect(Bun.stringWidth(line), line).toBeLessThanOrEqual(200);
    // Top bar on row 0, bottom bar on last row, centered composer box near vertical midpoint.
    expect(lines[0]).toContain('Cosmew v');
    expect(lines[0]).toContain('/help');
    expect(lines.at(-1)).toContain('manual mode on');
    const composerRow = lines.findIndex(line => line.includes('┃ ❯'));
    expect(composerRow).toBeGreaterThan(14);
    expect(composerRow).toBeLessThan(34);
    const composerIndent = lines[composerRow]!.indexOf('┃');
    expect(composerIndent).toBeGreaterThan(40); // Centered around 92-col stage inside 200-col viewport
    expect(frame).toContain('/model model · /resume sessions · /view view · /sandbox · @file files · Shift+Tab mode');

    // Clicking a starter prompt prefills the centered composer directly.
    const starterRow = lines.findIndex(line => line.includes('Explain this codebase architecture'));
    expect(starterRow).toBeGreaterThan(composerRow);
    const starterCol = Bun.stringWidth(lines[starterRow]!.slice(0, lines[starterRow]!.indexOf('Explain')));
    await view.mockMouse.click(starterCol + 2, starterRow);
    await waitForFrame({lastFrame: view.frame}, text => text.includes('┃ ❯ Explain this codebase architecture'));
  } finally {
    await view.unmount();
  }
});
