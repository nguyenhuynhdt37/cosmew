/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {render, routed, key} from '../../testing/feature-harnesses/models-testing';
import {settle, waitForFrame} from '../../testing/wait';
import {dialogFixture} from '../../testing/dialog-fixture';
import {SettingsDialog} from './main';
const up = '\x1b[A',
  down = '\x1b[B',
  right = '\x1b[C',
  left = '\x1b[D',
  tab = '\t',
  shiftTab = '\x1b[Z',
  ctrlG = '\x07',
  enter = '\r',
  esc = '\x1b';
test('settings edits user budget and keeps unavailable controls honest', async () => {
  const fixture = dialogFixture();
  const view = await render(() => <SettingsDialog initialSection="Agent" onNavigate={() => {}} />, fixture);
  await settle();
  await key(view, 'Token budget');

  await key(view, enter);
  expect(fixture.client.defaultTurnBudget().value?.maxTokens).toBe(10000);
  await view.unmount();
  const appearance = await render(() => <SettingsDialog initialSection="Appearance" onNavigate={() => {}} />, fixture);
  await settle();
  await key(appearance, 'Wallpaper');
  await key(appearance, enter);
  expect(appearance.lastFrame()).toContain('unavailable');
});

test('Config preferences toggle immediately through the public SDK', async () => {
  const fixture = dialogFixture();
  const view = await render(() => <SettingsDialog />, fixture);
  await key(view, enter);
  expect(view.frame()).toMatch(/Auto-compact +OFF/);
  await key(view, down);
  await key(view, enter);
  expect(view.frame()).toMatch(/Verbose +ON/);
  await key(view, down);
  await key(view, enter);
  expect(view.frame()).toMatch(/Show turn duration +OFF/);
  expect(fixture.client.userPreferences()).toEqual({
    autoCompact: false,
    autoFormat: true,
    verbose: true,
    showTurnDuration: false,
    learnFromMistakes: true,
    desktopNotifications: true,
    displayMode: 'fullscreen',
  });
  await key(view, down);
  await key(view, down);
  expect(view.frame()).toMatch(/❯ Display mode +FULLSCREEN/);
  await key(view, enter);
  expect(view.frame()).toMatch(/❯ Display mode +INLINE/);
  expect(fixture.client.userPreferences().displayMode).toBe('inline');
  await key(view, left);
  expect(view.frame()).toMatch(/❯ Display mode +FULLSCREEN/);
  expect(fixture.client.userPreferences().displayMode).toBe('fullscreen');
});

test('Theme opens the native picker and Escape returns to Config', async () => {
  const view = await routed(() => <SettingsDialog />);
  await key(view, '/');
  await key(view, 'Theme');
  await key(view, enter);
  expect(view.frame()).toContain('Choose the text style');
  await key(view, esc);
  expect(view.frame()).toContain('Settings');
  expect(view.frame()).toContain('Config');
});

test('Language opens the compact picker, cancels cleanly and switches Config immediately', async () => {
  const fixture = dialogFixture();
  const view = await routed(() => <SettingsDialog />, fixture, {width: 40, rows: 15});
  const openLanguage = async () => {
    await key(view, '/');
    await key(view, 'Language');
    await key(view, enter);
  };
  try {
    await openLanguage();
    expect(view.frame()).toContain('Interface language');
    expect(view.frame()).toContain('Tiếng Việt');
    await key(view, down);
    await key(view, esc);
    expect(view.frame()).toContain('Settings');
    expect(fixture.client.userPreferences().uiLanguage).toBeUndefined();

    await openLanguage();
    await key(view, down);
    await key(view, enter);
    expect(fixture.client.userPreferences().uiLanguage).toBe('vi');
    expect(view.frame()).toContain('Cài đặt');

    await openLanguage();
    expect(view.frame()).toContain('Ngôn ngữ giao diện');
    await key(view, up);
    await key(view, enter);
    expect(fixture.client.userPreferences().uiLanguage).toBe('en');
    expect(view.frame()).toContain('Settings');
  } finally {
    await view.unmount();
  }
});

test('Config explains when a selected language can only apply to this session', async () => {
  const fixture = dialogFixture();
  const notices = spyOn(fixture.client, 'appearanceNotices').mockImplementation(() =>
    fixture.client.userPreferences().uiLanguage === 'vi'
      ? ['Could not save user settings; changes apply for this session only.']
      : [],
  );
  const view = await routed(() => <SettingsDialog />, fixture, {width: 100, rows: 28});
  try {
    await key(view, '/');
    await key(view, 'Language');
    await key(view, enter);
    await key(view, down);
    await key(view, enter);
    await waitForFrame(view, frame => frame.includes('Không lưu được cài đặt. Thay đổi chỉ áp dụng cho phiên này.'));
  } finally {
    await view.unmount();
    notices.mockRestore();
  }
});

test('Color Mode opens theme slots while sync is enabled and cycles when independent', async () => {
  const {ThemeEngine} = await import('../../theme/engine');
  const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await themeEngine.setSync({enabled: true, lightTheme: 'github-light', darkTheme: 'github-dark-dimmed'});
  const view = await routed(() => <SettingsDialog />, dialogFixture(), {themeEngine, width: 120});
  await key(view, '/');
  await key(view, 'Theme');
  expect(view.frame().replace(/\s+/g, ' ')).toContain(
    'Sync with system: day github-light / night github-dark-dimmed (Enter to choose)',
  );
  await key(view, esc);
  await key(view, '/');
  await key(view, 'Color Mode');
  expect(view.frame()).toContain('SYNC (resolved: dark, Enter to choose themes)');
  await key(view, enter);
  expect(view.frame()).toContain('Sync with system');
  expect(themeEngine.getCommittedAppearance().syncWithSystem).toBe(true);
  await view.unmount();
  await themeEngine.setSync({enabled: false});
  const independent = await render(() => <SettingsDialog />, dialogFixture(), {themeEngine, width: 120});
  await key(independent, '/');
  await key(independent, 'Color Mode');
  const before = themeEngine.getCommittedAppearance().mode;
  await key(independent, enter);
  expect(themeEngine.getCommittedAppearance().mode).not.toBe(before);
});

test('settings search treats Space as text, Escape clears search, and list navigation remains active', async () => {
  const view = await render(() => <SettingsDialog />);
  await key(view, ' ');
  expect(view.frame()).not.toContain('No matches');
  await key(view, '/');
  await key(view, 'tool calls');
  expect(view.frame()).not.toContain('No matches');
  await key(view, ' ');
  expect(view.frame()).not.toContain('No matches');
  await key(view, esc);
  expect(view.frame()).toContain('Editor mode');
  for (let row = 0; row < 8 && !view.frame().includes('❯ Active directory'); row++) await key(view, down);
  expect(view.frame()).toContain('❯ Active directory');
  await key(view, '\x1b[A');
  expect(view.frame()).toContain('❯ Workspace');
  await key(view, down);
  await key(view, enter);
  expect(view.frame()).toContain('Changing directory requires a new CLI launch');
});

test('Tab and Shift+Tab switch Settings pages, arrows never switch pages, and details retain their footer', async () => {
  const view = await render(() => <SettingsDialog />);
  expect(view.frame()).toMatch(/Status\s+\[Config\]\s+Usage\s+Stats/);
  expect(view.frame()).toContain('⌕ Press / to filter…');
  expect(view.frame()).toContain('↑/↓ move · ←/→/Enter change · / search');
  expect(view.frame()).toContain('Tab/Shift+Tab pages · Ctrl+G appearance scope · Esc to close');
  // Even after Up from the first Config row, ←/→ must never switch tabs.
  await key(view, up);
  await key(view, right);
  expect(view.frame()).toContain('⌕ Press / to filter…');
  expect(view.frame()).toMatch(/Auto-compact +OFF/);
  // Tab switches Config -> Usage -> Stats -> Status -> Config.
  await key(view, tab);
  expect(view.frame()).toContain('Tab/Shift+Tab pages · Esc to close');
  expect(view.frame()).toContain('d details · r refresh quota');
  // Arrows on Usage must not switch tabs.
  await key(view, right);
  await key(view, left);
  expect(view.frame()).toContain('Provider quota');
  await key(view, 'd');
  expect(view.frame()).toContain('SESSION USAGE');
  expect(view.frame()).toContain('d summary');
  // Tab to Stats, then Shift+Tab back to Usage, then Shift+Tab to Config, then Shift+Tab to Status.
  await key(view, tab);
  expect(view.frame()).toContain('API estimate:');
  await key(view, right);
  await key(view, left);
  expect(view.frame()).toContain('API estimate:');
  await key(view, shiftTab);
  expect(view.frame()).toContain('Provider quota');
  await key(view, shiftTab);
  expect(view.frame()).toContain('⌕ Press / to filter…');
  await key(view, shiftTab);
  expect(view.frame()).toContain('Provider:');
  expect(view.frame()).toContain('MCP servers:       None · /mcp');
  await key(view, right);
  await key(view, left);
  expect(view.frame()).toContain('Provider:');
});

test('Format edited files toggles the user preference inline', async () => {
  const fixture = dialogFixture();
  const view = await routed(() => <SettingsDialog />, fixture, {width: 120});
  await key(view, '/');
  await key(view, 'Format edited files');
  expect(view.frame()).toMatch(/Format edited files +ON/);
  await key(view, right);
  expect(fixture.client.userPreferences().autoFormat).toBe(false);
  expect(view.frame()).toMatch(/Format edited files +OFF/);
  await key(view, left);
  expect(fixture.client.userPreferences().autoFormat).toBe(true);
});

test('Notifications toggles the user preference inline', async () => {
  const fixture = dialogFixture();
  const view = await routed(() => <SettingsDialog />, fixture, {width: 120});
  await key(view, '/');
  await key(view, 'Notifications');
  expect(view.frame()).toMatch(/Notifications +ON/);
  await key(view, right);
  expect(fixture.client.userPreferences().desktopNotifications).toBe(false);
  expect(view.frame()).toMatch(/Notifications +OFF/);
  await key(view, left);
  expect(fixture.client.userPreferences().desktopNotifications).toBe(true);
  expect(view.frame()).toMatch(/Notifications +ON/);
});

test('Learn from mistakes toggles the user preference inline', async () => {
  const fixture = dialogFixture();
  const view = await routed(() => <SettingsDialog />, fixture, {width: 120});
  await key(view, '/');
  await key(view, 'Learn from mistakes');
  expect(view.frame()).toMatch(/Learn from mistakes +ON/);
  await key(view, right);
  expect(fixture.client.userPreferences().learnFromMistakes).toBe(false);
  expect(view.frame()).toMatch(/Learn from mistakes +OFF/);
});

test('←/→ change inline setting values in both directions and do nothing on non-toggle rows', async () => {
  const fixture = dialogFixture();
  const opened: string[] = [];
  const {ThemeEngine} = await import('../../theme/engine');
  const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await themeEngine.setSync({enabled: true, lightTheme: 'github-light', darkTheme: 'github-dark-dimmed'});
  const view = await routed(() => <SettingsDialog onNavigate={action => opened.push(action)} />, fixture, {
    themeEngine,
    width: 120,
  });
  // Boolean toggle via → / ←.
  await key(view, right);
  expect(view.frame()).toMatch(/Auto-compact +OFF/);
  await key(view, left);
  expect(view.frame()).toMatch(/Auto-compact +ON/);
  // Filtered search + → changes the highlighted row (Verbose), not row 0.
  await key(view, '/');
  await key(view, 'Verbose');
  await key(view, right);
  expect(view.frame()).toMatch(/Verbose +ON/);
  expect(fixture.client.userPreferences()).toEqual({
    autoCompact: true,
    autoFormat: true,
    verbose: true,
    showTurnDuration: true,
    learnFromMistakes: true,
    desktopNotifications: true,
    displayMode: 'fullscreen',
  });
  await key(view, esc);
  // Enumeration cycling in both directions (Mode: chat -> plan -> review -> plan -> chat).
  await key(view, '/');
  await key(view, 'Mode');
  // Search matches Mode, Color Mode, Motion Mode, Editor mode (and Models & Providers group) — pick exact row by navigating to Mode.
  for (let i = 0; i < 12 && !view.frame().includes('❯ Mode '); i++) await key(view, down);
  expect(view.frame()).toMatch(/❯ Mode +chat/);
  await key(view, right);
  expect(view.frame()).toMatch(/❯ Mode +plan/);
  await key(view, right);
  expect(view.frame()).toMatch(/❯ Mode +review/);
  await key(view, left);
  expect(view.frame()).toMatch(/❯ Mode +plan/);
  expect(fixture.client.mode()).toBe('plan');
  await key(view, esc);
  // Budget enumeration cycles both directions.
  await key(view, '/');
  await key(view, 'Token budget');
  await key(view, right);
  expect(view.frame()).toMatch(/Token budget +10,000/);
  await key(view, right);
  expect(view.frame()).toMatch(/Token budget +50,000/);
  await key(view, left);
  expect(view.frame()).toMatch(/Token budget +10,000/);
  await key(view, esc);
  // Non-toggle rows: read-only (Workspace), disabled (Active directory, Wallpaper), sub-dialog (Theme, Sandbox, synced Color Mode).
  for (const label of ['Workspace', 'Active directory', 'Wallpaper', 'Theme', 'Sandbox', 'Color Mode']) {
    await key(view, '/');
    await key(view, label);
    const before = view.frame();
    await key(view, right);
    await key(view, left);
    expect(view.frame()).toBe(before);
    expect(view.frame()).toContain('⌕');
    expect(view.frame()).not.toContain('Choose the text style');
    expect(opened).toEqual([]);
    await key(view, esc);
  }
  // Ctrl+G appearance scope continues to toggle global <-> project (session only).
  expect(view.frame()).toContain('Appearance scope: global');
  await key(view, ctrlG);
  expect(view.frame()).toContain('Appearance scope: project (session only)');
  await key(view, ctrlG);
  expect(view.frame()).toContain('Appearance scope: global');
});

test('toggling a preference flips optimistically without awaiting a slow port and reverts with an inline error on failure', async () => {
  const {renderSolid} = await import('../../testing/render-solid');
  const fixture = dialogFixture();
  const pending: {
    patch: Record<string, boolean>;
    resolve: (value: ReturnType<typeof fixture.client.userPreferences>) => void;
    reject: (error: Error) => void;
  }[] = [];
  const realUpdate = fixture.client.updateUserPreferences.bind(fixture.client);
  const slowClient = new Proxy(
    fixture.client as typeof fixture.client & {call: (m: string, ...a: unknown[]) => Promise<unknown>},
    {
      get(target, prop) {
        if (prop === 'call') {
          return (method: string, ...args: unknown[]) => {
            if (method === 'updateUserPreferences') {
              const patch = args[0] as Record<string, boolean>;
              return new Promise((resolve, reject) => {
                pending.push({
                  patch,
                  resolve: value => resolve(value),
                  reject,
                });
              });
            }
            try {
              return Promise.resolve(
                Reflect.apply(
                  (target as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!,
                  target,
                  args,
                ),
              );
            } catch (error) {
              return Promise.reject(error);
            }
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    },
  );
  const view = await renderSolid(() => <SettingsDialog />, {client: slowClient, width: 100, rows: 30});
  try {
    await view.press(down);
    expect(view.frame()).toMatch(/❯ Verbose +OFF/);
    // Press Enter: must flip in the same frame while the slow port is still unresolved.
    const start = performance.now();
    await view.press(enter);
    const elapsed = performance.now() - start;
    expect(view.frame()).toMatch(/❯ Verbose +ON/);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.patch).toEqual({verbose: true});
    expect(fixture.client.userPreferences().verbose).toBe(false);
    expect(elapsed).toBeLessThan(200);
    // Rejecting the persistence write reverts the row and shows a redacted inline error.
    pending[0]!.reject(new Error('Disk full writing settings.json'));
    await settle();
    await view.flush();
    expect(view.frame()).toMatch(/❯ Verbose +OFF/);
    expect(view.frame()).toContain('Action failed; review current state and retry.');
    // A subsequent toggle succeeds when the port resolves.
    await view.press(enter);
    expect(view.frame()).toMatch(/❯ Verbose +ON/);
    expect(pending).toHaveLength(2);
    const saved = realUpdate(pending[1]!.patch);
    pending[1]!.resolve(saved);
    await settle();
    await view.flush();
    expect(view.frame()).toMatch(/❯ Verbose +ON/);
    expect(fixture.client.userPreferences().verbose).toBe(true);
    expect(view.frame()).not.toContain('Action failed; review current state and retry.');
  } finally {
    await view.unmount();
  }
});

test('Settings panel clears its entire region over a long-line transcript including ↓ N more and hint rows', async () => {
  const {openSolid} = await import('../../testing/solid-session');
  const {selection} = await import('../../testing/dialog-fixture');
  const {ThemeEngine} = await import('../../theme/engine');
  const messages = Array.from({length: 12}, (_, i) => [
    {
      role: 'user' as const,
      content: `Prompt ${i}: verify sandbox-388, skipping remove and long transcript overflow ${'A'.repeat(60)}`,
    },
    {
      role: 'assistant' as const,
      content: `Turn ${i}: ox-388, skipping remove · cache write (last turn) · ${'Z'.repeat(60)}`,
    },
  ]).flat();
  const fixture = dialogFixture({
    resumeSession: () => ({id: 'paint-session', selection, messages}),
  });
  fixture.client.resumeSession('paint-session');
  const engine = new ThemeEngine({client: fixture.client, env: {COLORTERM: 'truecolor'}});
  await engine.initialize();
  const view = await openSolid(fixture.client, {width: 100, rows: 30, themeEngine: engine});
  try {
    await view.waitFor('Turn 11:');
    await view.submit('/config');
    await view.waitFor(/❯ Auto-compact +ON/);
    const assertCleanConfigPanel = () => {
      const lines = view.frame().split('\n');
      const ruleRow = lines.findIndex(line => line.includes('▔▔▔▔'));
      expect(ruleRow).toBeGreaterThanOrEqual(0);
      const panelLines = lines.slice(ruleRow);
      expect(panelLines.some(line => line.includes('↓') && line.includes('more'))).toBe(true);
      expect(panelLines.some(line => line.includes('Tab/Shift+Tab pages · Ctrl+G appearance scope'))).toBe(true);
      for (const line of panelLines) {
        expect(line).not.toContain('ox-388, skipping remove');
        expect(line).not.toContain('cache write (last turn)');
        expect(line).not.toContain('ZZZZZZ');
      }
      const spans = view.captureSpans();
      for (let row = ruleRow; row < spans.lines.length; row++) {
        const opaqueCells = spans.lines[row]!.spans.reduce(
          (sum, span) => sum + (span.bg.a > 0 ? span.text.length : 0),
          0,
        );
        expect(opaqueCells).toBe(100);
      }
    };
    assertCleanConfigPanel();
    // Switch through Usage -> Stats (which renders "cache write (last turn)") -> Status -> Config and re-verify.
    await view.press(tab);
    await view.waitFor('Provider quota');
    await view.press(tab);
    await view.waitFor('cache write (last turn)');
    await view.press(tab);
    await view.waitFor('MCP servers:');
    await view.press(tab);
    await view.waitFor(/❯ Auto-compact +ON/);
    assertCleanConfigPanel();
  } finally {
    await view.close();
  }
});

test('toggling Verbose in /config on a 120-item transcript flips in-frame without blocking input', async () => {
  const {openSolid, ESC} = await import('../../testing/solid-session');
  const {selection} = await import('../../testing/dialog-fixture');
  const messages = Array.from({length: 60}, (_, i) => {
    const callId = `read-${i}`;
    return [
      {role: 'user' as const, content: `Inspect file ${i}`},
      {
        role: 'assistant' as const,
        content: `Finished turn ${i}`,
        toolCalls: [{id: callId, name: 'read', input: {path: `src/file-${i}.ts`}}],
      },
      {
        role: 'tool' as const,
        toolCallId: callId,
        toolName: 'read',
        status: 'ok' as const,
        content: Array.from({length: 12}, (_, line) => `VERBOSE_SENTINEL_${i}_${line}`).join('\n'),
      },
    ];
  }).flat();
  const fixture = dialogFixture({
    resumeSession: () => ({id: 'long-verbose', selection, messages}),
  });
  fixture.client.resumeSession('long-verbose');
  const view = await openSolid(fixture.client, {width: 120, rows: 40});
  try {
    await view.waitFor('Finished turn 59');
    await view.submit('/config');
    await view.waitFor(/❯ Auto-compact +ON/);
    await view.press(down);
    await view.waitFor(/❯ Verbose +OFF/);
    // Measure keypress + single native flush (UI work on the input path).
    const {KeyEvent} = await import('@opentui/core');
    const start = performance.now();
    view.renderer.keyInput.emit(
      'keypress',
      new KeyEvent({
        name: 'return',
        sequence: '\r',
        ctrl: false,
        meta: false,
        shift: false,
        option: false,
        number: false,
        raw: '\r',
        eventType: 'press',
        source: 'raw',
      }),
    );
    await view.flush();
    const uiWorkMs = performance.now() - start;
    expect(view.frame()).toMatch(/❯ Verbose +ON/);
    expect(uiWorkMs).toBeLessThan(100);
    await settle();
    expect(fixture.client.userPreferences().verbose).toBe(true);
    // Closing /config applies verbose to the transcript in the background.
    await view.press(ESC);
    await view.waitFor('VERBOSE_SENTINEL_59_0');
  } finally {
    await view.close();
  }
});

test('Usage retains historical quota and unknown accounts without rereading quota while scrolling', async () => {
  const grok = crypto.randomUUID(),
    openai = crypto.randomUUID();
  let reads = 0;
  const fixture = dialogFixture({
    listAccounts: () => [
      {id: grok, alias: 'grok', providerId: 'xai', credential: {kind: 'none'}, status: 'valid', validatedAt: null},
      {
        id: openai,
        alias: 'work',
        providerId: 'chatgpt-api',
        credential: {kind: 'none'},
        status: 'valid',
        validatedAt: null,
      },
    ],
    listQuotaSources: () => {
      reads++;
      return [
        {
          accountId: grok,
          providerId: 'xai',
          modelId: 'grok-4.7',
          quota: [
            {name: 'tokens', kind: 'rate-limit', usedPercent: 1.3, observedAt: '2026-11-22T11:53:00Z', resetAt: null},
          ],
        },
      ];
    },
  });
  const view = await render(() => <SettingsDialog initialTab="Usage" />, fixture);
  expect(view.frame()).toContain('1.3% used');
  expect(view.frame()).toContain('Current quota unknown');
  expect(view.frame()).toContain('chatgpt-api / work · Quota not reported');
  const before = reads;
  await key(view, down);
  expect(reads).toBe(before);
});

test('Usage groups quota windows and can reach accounts with no reported quota in a short terminal', async () => {
  const fixture = dialogFixture();
  const usage = fixture.client.usage();
  fixture.client.usage = () => ({
    ...usage,
    turns: 2,
    inputTokens: 24540800,
    outputTokens: 179700,
    estimatedCostUSD: 15.226356,
  });
  const future = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
  const expired = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
  fixture.client.limits = () => [
    {
      accountId: 'other',
      providerId: 'other',
      providerName: 'Other provider',
      alias: 'work',
      source: 'unavailable',
      observedAt: null,
      items: [],
    },
    {
      accountId: 'test',
      providerId: 'test',
      providerName: 'Local gateway',
      alias: 'personal',
      source: 'last-turn',
      observedAt: null,
      items: [
        {label: 'Primary', kind: 'subscription-quota', windowMinutes: 300, unit: '%', usedPercent: 85, resetAt: future},
        {
          label: 'Weekly',
          kind: 'subscription-quota',
          windowMinutes: 10080,
          unit: '%',
          usedPercent: 40,
          resetAt: expired,
        },
      ],
    },
  ];
  const view = await render(() => <SettingsDialog initialTab="Usage" />, fixture, {width: 80, rows: 24});
  const wide = view.frame();
  expect(wide).toMatch(/24\.54M +179\.7k +\$15\.23/);
  expect(wide.match(/Local gateway \/ personal/g)).toHaveLength(1);
  expect(wide).toMatch(/Primary · 5h window +[█░]+ 85% used +Reset /);
  expect(wide).toMatch(/Weekly · 7d window +Last reported 40% used/);
  expect(wide.match(/█+/g)).toHaveLength(1);
  expect(wide).not.toContain(future);
  expect(wide).toContain('Current quota unknown');
  await view.resize(40, 15);
  expect(view.frame()).toContain('Esc to close');
  expect(view.frame()).toContain('PgUp/PgDn');
  const top = view.frame();
  await key(view, down);
  expect(view.frame()).not.toBe(top);
  await key(view, '\x1b[6~');
  await key(view, '\x1b[6~');
  expect(view.frame()).toContain('Other provider / work');
  expect(view.frame()).toContain('Quota not reported');
  expect(view.frame()).toContain('Esc to close');
  await key(view, '\x1b[5~');
  await key(view, '\x1b[5~');
  await key(view, '\x1b[5~');
  expect(view.frame()).toContain('Session usage');
});

test('Config preferences switch the live transcript and persist when the Solid shell reopens', async () => {
  const {openSolid, DOWN, ENTER, ESC} = await import('../../testing/solid-session');
  const {selection} = await import('../../testing/dialog-fixture');
  const fixture = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'fixture'}),
    startSession: () => ({id: 'settings-session', selection, messages: []}),
    async *sendTurn() {
      const call = {id: 'read', name: 'read', input: {path: 'fixture.txt'}};
      yield {type: 'toolCallComplete', call};
      yield {type: 'toolResult', result: {callId: call.id, name: call.name, status: 'ok', content: 'DETAIL_SENTINEL'}};
      yield {type: 'textDelta', text: 'Fixture turn complete'};
    },
  });
  fixture.client.setToolsEnabled(true);
  const view = await openSolid(fixture.client, {width: 100, rows: 30});
  try {
    await view.submitPrompt('Read the fixture');
    await view.waitFor(/· done /);
    expect(view.frame()).not.toContain('DETAIL_SENTINEL');
    await view.submit('/config');
    await view.waitFor(/❯ Auto-compact +ON/);
    await view.press(ENTER);
    await view.waitFor(/❯ Auto-compact +OFF/);
    await view.press(DOWN);
    await view.waitFor(/❯ Verbose +OFF/);
    await view.press(ENTER);
    await view.waitFor(/❯ Verbose +ON/);
    await view.press(DOWN);
    await view.waitFor(/❯ Show turn duration +ON/);
    await view.press(ENTER);
    await view.waitFor(/❯ Show turn duration +OFF/);
    await view.press(ESC);
    await view.waitFor(/DETAIL_SENTINEL/);
    expect(view.frame()).not.toContain('Showing detailed transcript');
    expect(view.frame()).toContain('DETAIL_SENTINEL');
    expect(view.frame()).not.toContain('· done ');
    expect(view.frame()).toContain('manual mode');
    expect(fixture.client.userPreferences()).toEqual({
      autoCompact: false,
      autoFormat: true,
      verbose: true,
      showTurnDuration: false,
      learnFromMistakes: true,
      desktopNotifications: true,
      displayMode: 'fullscreen',
    });
  } finally {
    await view.close();
  }
  fixture.client.setToolsEnabled(true);
  const reopened = await openSolid(fixture.client, {width: 100, rows: 30});
  try {
    await reopened.waitFor('manual mode');
    expect(reopened.frame()).not.toContain('Showing detailed transcript');
    await reopened.press('typed with verbose');
    await reopened.waitFor('typed with verbose');
    await reopened.handleKey('Ctrl+O');
    await reopened.waitFor('Showing detailed transcript');
    await reopened.handleKey('Ctrl+O');
    await reopened.waitFor('manual mode');
  } finally {
    await reopened.close();
  }
});

test('Editor mode toggles directly through the SDK with Enter and ←/→', async () => {
  const fixture = dialogFixture();
  const view = await render(() => <SettingsDialog />, fixture);
  await key(view, '/');
  await key(view, 'Editor mode');
  expect(view.frame()).toMatch(/Editor mode +normal/);
  await key(view, enter);
  expect(view.frame()).toMatch(/Editor mode +vim/);
  expect(fixture.client.editorMode()).toBe('vim');
  await key(view, left);
  expect(view.frame()).toMatch(/Editor mode +normal/);
  expect(fixture.client.editorMode()).toBe('normal');
});

test('Config shows section groups, one-line context descriptions and save scope when rows >= 20, and omits detail line at 40x15', async () => {
  const fixture = dialogFixture();
  const tall = await render(() => <SettingsDialog />, fixture, {width: 80, rows: 24});
  expect(tall.frame()).toContain('Global · Automatically summarize older turns');
  expect(tall.frame()).toMatch(/Display mode +FULLSCREEN/);

  // Scope clarity: Mode is This session; Appearance with Ctrl+G becomes This session (session override)
  await key(tall, '/');
  await key(tall, 'Mode');
  for (let i = 0; i < 12 && !tall.frame().includes('❯ Mode '); i++) await key(tall, down);
  expect(tall.frame()).toContain('This session · Agent interaction mode');
  await key(tall, esc);

  await key(tall, ctrlG);
  await key(tall, '/');
  await key(tall, 'Theme');
  expect(tall.frame()).toContain('This session (session override)');
  await tall.unmount();

  const compact = await render(() => <SettingsDialog />, fixture, {width: 40, rows: 15});
  expect(compact.frame()).toContain('Appearance scope: global');
  expect(compact.frame()).toContain('Auto-compact');
  expect(compact.frame()).toContain('ON');
  expect(compact.frame()).not.toContain('Automatically summarize older turns');
  await compact.unmount();
});

test('Terminal shortcuts navigates directly to keybindings on Enter even while streaming', async () => {
  const fixture = dialogFixture();
  const navigated: string[] = [];
  const view = await render(
    () => <SettingsDialog isStreaming onNavigate={action => navigated.push(action)} />,
    fixture,
    {
      width: 100,
      rows: 30,
    },
  );
  await key(view, '/');
  await key(view, 'Terminal shortcuts');
  expect(view.frame()).toContain('Press Enter to edit ~/.cosmew/keybindings.json');
  await key(view, enter);
  expect(navigated).toEqual(['keybindings']);
});

test('untrusted repository settings warn in both Config and Status and navigate to permissions on Enter', async () => {
  const fixture = dialogFixture();
  const snapshot = fixture.client.permissionSettings();
  const original = fixture.client.permissionSettings.bind(fixture.client);
  fixture.client.permissionSettings = () => ({
    ...snapshot,
    pendingTrust: [
      {
        scope: 'project',
        path: '/fixture/.cosmew/settings.json',
        hash: 'abc123',
        grants: ['Allow Bash(npm test)'],
      },
    ],
    files: snapshot.files.map(file => (file.scope === 'project' ? {...file, exists: true, trusted: false} : file)),
  });

  try {
    const navigated: string[] = [];
    const configView = await render(() => <SettingsDialog onNavigate={action => navigated.push(action)} />, fixture, {
      width: 100,
      rows: 30,
    });
    expect(configView.frame()).toContain('Untrusted shared project settings');
    expect(configView.frame()).toContain('❯ Untrusted repository settings');
    await key(configView, enter);
    expect(navigated).toEqual(['permissions']);
    await configView.unmount();

    const statusView = await render(
      () => <SettingsDialog initialTab="Status" onNavigate={action => navigated.push(action)} />,
      fixture,
      {width: 100, rows: 30},
    );
    expect(statusView.frame()).toContain('Untrusted shared project settings');
    expect(statusView.frame()).toContain('Settings trust:');
    await key(statusView, enter);
    expect(navigated).toEqual(['permissions', 'permissions']);
    await statusView.unmount();
  } finally {
    fixture.client.permissionSettings = original;
  }
});

function locateInFrame(frame: string, needle: string): {row: number; column: number} {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
}

test('clickable controls in Settings toggle Appearance scope, open untrusted /permissions, and operate Status/Usage footer actions', async () => {
  const {renderSolid} = await import('../../testing/render-solid');
  const {InputScope} = await import('../../contexts/input-scope');
  const {useOverlay} = await import('../../contexts/overlay');
  const {createSignal, onMount, Show} = await import('solid-js');
  const fixture = dialogFixture();
  const snapshot = fixture.client.permissionSettings();
  const originalPermissions = fixture.client.permissionSettings.bind(fixture.client);
  let refreshCount = 0;
  const originalRefreshLimits = fixture.client.refreshLimits.bind(fixture.client);
  fixture.client.refreshLimits = async signal => {
    refreshCount++;
    return originalRefreshLimits(signal);
  };
  fixture.client.permissionSettings = () => ({
    ...snapshot,
    pendingTrust: [
      {
        scope: 'project',
        path: '/fixture/.cosmew/settings.json',
        hash: 'abc123',
        grants: ['Allow Bash(npm test)'],
      },
    ],
    files: snapshot.files.map(file => (file.scope === 'project' ? {...file, exists: true, trusted: false} : file)),
  });

  try {
    const navigated: string[] = [];
    const [scoped, setScoped] = createSignal(true);
    const configView = await renderSolid(
      () => (
        <InputScope active={scoped()}>
          <SettingsDialog onNavigate={action => navigated.push(action)} />
        </InputScope>
      ),
      {client: fixture.client, width: 100, rows: 30},
    );
    try {
      expect(configView.frame()).toContain('Appearance scope: global');
      const scopePos = locateInFrame(configView.frame(), 'Appearance scope: global');
      // Non-primary clicks and modifier clicks must be ignored.
      await configView.mockMouse.click(scopePos.column + 2, scopePos.row, 2);
      await configView.mockMouse.click(scopePos.column + 2, scopePos.row, 0, {modifiers: {ctrl: true}});
      await configView.flush();
      expect(configView.frame()).toContain('Appearance scope: global');

      // Primary click toggles global <-> project (session only).
      await configView.mockMouse.click(scopePos.column + 2, scopePos.row, 0);
      await configView.flush();
      expect(configView.frame()).toContain('Appearance scope: project (session only)');

      // Disabled InputScope ignores clicks.
      setScoped(false);
      await configView.flush();
      const projectPos = locateInFrame(configView.frame(), 'Appearance scope: project');
      await configView.mockMouse.click(projectPos.column + 2, projectPos.row, 0);
      await configView.flush();
      expect(configView.frame()).toContain('Appearance scope: project (session only)');

      setScoped(true);
      await configView.flush();
      await configView.mockMouse.click(projectPos.column + 2, projectPos.row, 0);
      await configView.flush();
      expect(configView.frame()).toContain('Appearance scope: global');

      // Clicking the untrusted banner navigates to permissions (primary click only).
      const bannerPos = locateInFrame(configView.frame(), 'Untrusted shared project settings');
      await configView.mockMouse.click(bannerPos.column + 2, bannerPos.row, 2);
      await configView.flush();
      expect(navigated).toEqual([]);
      await configView.mockMouse.click(bannerPos.column + 2, bannerPos.row, 0);
      await configView.flush();
      expect(navigated).toEqual(['permissions']);
    } finally {
      await configView.unmount();
    }

    // Status & Usage ClickableFooterBar controls inside OverlayProvider.
    const statusNavigated: string[] = [];
    function RoutedStatusHarness() {
      const overlay = useOverlay();
      onMount(() => {
        overlay.open('settings', () => (
          <SettingsDialog initialTab="Status" onNavigate={action => statusNavigated.push(action)} />
        ));
      });
      return (
        <Show when={overlay.active}>
          {entry => {
            const content = entry().content;
            return typeof content === 'function' ? content() : content;
          }}
        </Show>
      );
    }

    const overlayView = await renderSolid(() => <RoutedStatusHarness />, {
      client: fixture.client,
      width: 100,
      rows: 30,
    });
    try {
      // Click untrusted footer action on Status tab.
      const untrustedFooterPos = locateInFrame(overlayView.frame(), 'review untrusted settings in /permissions');
      await overlayView.mockMouse.click(untrustedFooterPos.column + 2, untrustedFooterPos.row, 0);
      await overlayView.flush();
      expect(statusNavigated).toEqual(['permissions']);

      // Click `d details` on Status tab to toggle detailed report and back.
      const detailsPos = locateInFrame(overlayView.frame(), 'd details');
      await overlayView.mockMouse.click(detailsPos.column + 1, detailsPos.row, 0);
      await overlayView.flush();
      expect(overlayView.frame()).toContain('d summary');
      const summaryPos = locateInFrame(overlayView.frame(), 'd summary');
      await overlayView.mockMouse.click(summaryPos.column + 1, summaryPos.row, 0);
      await overlayView.flush();
      expect(overlayView.frame()).toContain('d details');

      // Switch to Usage tab and click `r refresh quota` and `d details`.
      await overlayView.press(tab); // Config
      await overlayView.press(tab); // Usage
      await settle();
      await overlayView.flush();
      const beforeRefresh = refreshCount;
      const refreshPos = locateInFrame(overlayView.frame(), 'r refresh quota');
      await overlayView.mockMouse.click(refreshPos.column + 2, refreshPos.row, 0);
      await settle();
      await overlayView.flush();
      expect(refreshCount).toBeGreaterThan(beforeRefresh);

      const usageDetailsPos = locateInFrame(overlayView.frame(), 'd details');
      await overlayView.mockMouse.click(usageDetailsPos.column + 1, usageDetailsPos.row, 0);
      await overlayView.flush();
      expect(overlayView.frame()).toContain('SESSION USAGE');
      expect(overlayView.frame()).toContain('d summary');

      // Click `Esc to close` to close the overlay.
      const closePos = locateInFrame(overlayView.frame(), 'Esc to close');
      await overlayView.mockMouse.click(closePos.column + 1, closePos.row, 0);
      await overlayView.flush();
      expect(overlayView.frame()).not.toContain('Settings');
    } finally {
      await overlayView.unmount();
    }
  } finally {
    fixture.client.permissionSettings = originalPermissions;
    fixture.client.refreshLimits = originalRefreshLimits;
  }
});

test('full-screen Status, Stats, and Usage render 2-column field dashboards and wide quota layouts on wide terminals', async () => {
  const {renderSolid} = await import('../../testing/render-solid');
  const {LiveDialog} = await import('../../ui/dialog/dialog-layout');
  const fixture = dialogFixture();
  const usage = fixture.client.usage();
  fixture.client.usage = () => ({
    ...usage,
    turns: 3,
    inputTokens: 1200000,
    outputTokens: 85000,
    estimatedCostUSD: 4.5,
  });
  const future = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
  fixture.client.limits = () => [
    {
      accountId: 'a1',
      providerId: 'p1',
      providerName: 'Primary Cloud',
      alias: 'work',
      source: 'last-turn',
      observedAt: null,
      items: [
        {label: 'Session', kind: 'subscription-quota', windowMinutes: 300, unit: '%', usedPercent: 50, resetAt: future},
      ],
    },
    {
      accountId: 'a2',
      providerId: 'p2',
      providerName: 'Secondary Cloud',
      alias: 'personal',
      source: 'unavailable',
      observedAt: null,
      items: [],
    },
  ];

  // Full-screen Status at 110x30 renders Workspace & access and Model connection side by side with a divider.
  const statusView = await renderSolid(
    () => (
      <LiveDialog rows={30} fullScreen>
        <SettingsDialog initialTab="Status" />
      </LiveDialog>
    ),
    {client: fixture.client, width: 110, rows: 30},
  );
  try {
    const leftHeading = locateInFrame(statusView.frame(), 'Workspace & access');
    const rightHeading = locateInFrame(statusView.frame(), 'Model connection');
    expect(leftHeading.row).toBe(rightHeading.row);
    expect(rightHeading.column).toBeGreaterThan(leftHeading.column + 30);
    expect(statusView.frame().split('\n')[leftHeading.row]).toContain('│');

    // Switch to Stats (Shift+Tab from Status) -> Session totals & Last turn cache side by side.
    await statusView.press(shiftTab);
    const leftStats = locateInFrame(statusView.frame(), 'Session totals');
    const rightStats = locateInFrame(statusView.frame(), 'Last turn cache');
    expect(leftStats.row).toBe(rightStats.row);
    expect(rightStats.column).toBeGreaterThan(leftStats.column + 30);
    expect(statusView.frame().split('\n')[leftStats.row]).toContain('│');

    // Switch to Usage (Shift+Tab from Stats) -> SessionTotals spans past 92 cols and quota cards show accent bar & 16-cell progress bar.
    await statusView.press(shiftTab);
    const estimatePos = locateInFrame(statusView.frame(), 'API estimate');
    expect(estimatePos.column).toBeGreaterThan(68);
    expect(statusView.frame()).toMatch(/[█░]{16}/);
    expect(statusView.frame()).toContain('Primary Cloud / work');
    expect(statusView.frame()).toContain('Secondary Cloud / personal');
  } finally {
    await statusView.unmount();
  }
});

test('Settings Studio supports StudioTabs click and attention badge, Config split StudioProblemCard quick fix, and clickable Config footer', async () => {
  const {renderSolid} = await import('../../testing/render-solid');
  const {LiveDialog} = await import('../../ui/dialog/dialog-layout');
  const {useOverlay} = await import('../../contexts/overlay');
  const {onMount, Show} = await import('solid-js');
  const fixture = dialogFixture();
  const snapshot = fixture.client.permissionSettings();
  const originalPermissions = fixture.client.permissionSettings.bind(fixture.client);
  fixture.client.permissionSettings = () => ({
    ...snapshot,
    pendingTrust: [
      {
        scope: 'project',
        path: '/fixture/.cosmew/settings.json',
        hash: 'abc123',
        grants: ['Allow Bash(npm test)'],
      },
    ],
    files: snapshot.files.map(file => (file.scope === 'project' ? {...file, exists: true, trusted: false} : file)),
  });

  const navigated: string[] = [];
  function RoutedSettingsHarness() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('settings', () => (
        <LiveDialog rows={30} fullScreen>
          <SettingsDialog onNavigate={action => navigated.push(action)} />
        </LiveDialog>
      ));
    });
    return (
      <Show when={overlay.active}>
        {entry => {
          const content = entry().content;
          return typeof content === 'function' ? content() : content;
        }}
      </Show>
    );
  }

  const view = await renderSolid(() => <RoutedSettingsHarness />, {client: fixture.client, width: 110, rows: 30});
  try {
    const frame = view.frame();
    expect(frame).toContain('Status (1) !');
    expect(frame).toContain('Tab/Shift+Tab switch · Click any tab');
    expect(frame).not.toContain('1–4 jump');
    expect(frame).toContain('⚠ Untrusted shared project settings — press Enter to review in /permissions');
    expect(frame).toContain('⚠ Untrusted repository settings');
    expect(frame).toContain('Quick fix: review in /permissions');

    // Clickable Config footer controls: Ctrl+G appearance scope and Alt+→ actions / Alt+←/Esc back to list.
    const scopeFooterPos = locateInFrame(frame, 'Ctrl+G appearance scope');
    await view.mockMouse.click(scopeFooterPos.column + 2, scopeFooterPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Appearance scope: project (session only)');

    const actionsPos = locateInFrame(view.frame(), 'Alt+→ actions');
    await view.mockMouse.click(actionsPos.column + 2, actionsPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Alt+←/Esc back to list');
    const backPos = locateInFrame(view.frame(), 'Alt+←/Esc back to list');
    await view.mockMouse.click(backPos.column + 2, backPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Alt+→ actions');

    // Non-primary click on StudioProblemCard quick fix is ignored; primary click navigates to permissions.
    const fixPos = locateInFrame(view.frame(), 'Quick fix: review in /permissions');
    await view.mockMouse.click(fixPos.column + 2, fixPos.row, 2);
    await view.flush();
    expect(navigated).toEqual([]);
    await view.mockMouse.click(fixPos.column + 2, fixPos.row, 0);
    await view.flush();
    expect(navigated).toEqual(['permissions']);

    // Click Usage tab on StudioTabs -> switches to Usage; ←/→ still never switch tabs.
    const usageTabPos = locateInFrame(view.frame(), 'Usage');
    await view.mockMouse.click(usageTabPos.column + 1, usageTabPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Provider quota');
    await view.press(right);
    await view.press(left);
    expect(view.frame()).toContain('Provider quota');

    // Click Config tab on StudioTabs -> returns to Config; click Esc to close -> closes overlay.
    const configTabPos = locateInFrame(view.frame(), 'Config');
    await view.mockMouse.click(configTabPos.column + 1, configTabPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('⌕ Press / to filter…');
    const closePos = locateInFrame(view.frame(), 'Esc to close');
    await view.mockMouse.click(closePos.column + 1, closePos.row, 0);
    await view.flush();
    expect(view.frame()).not.toContain('Settings');
  } finally {
    fixture.client.permissionSettings = originalPermissions;
    await view.unmount();
  }
});

test('Settings Studio hides StudioTabs hint at narrow 40x15 and keeps Config footer clickable', async () => {
  const {renderSolid} = await import('../../testing/render-solid');
  const {LiveDialog} = await import('../../ui/dialog/dialog-layout');
  const fixture = dialogFixture();
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15}>
        <SettingsDialog />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('Status [Config] Usage Stats');
    expect(frame).not.toContain('Tab/Shift+Tab switch · Click any tab');
    expect(frame).toContain('Appearance scope: global');
    expect(frame).toContain('Ctrl+G scope');
    expect(frame).toContain('Esc close');

    const scopePos = locateInFrame(frame, 'Ctrl+G scope');
    await view.mockMouse.click(scopePos.column + 1, scopePos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('Appearance scope: project');
  } finally {
    await view.unmount();
  }
});

test('Settings Studio fills full-screen 120x40 viewport with expanded Config list, footerDivider, ✕ Esc close, and Rich Inspector StudioMetaGrid', async () => {
  const {renderSolid} = await import('../../testing/render-solid');
  const {LiveDialog} = await import('../../ui/dialog/dialog-layout');
  const {useOverlay} = await import('../../contexts/overlay');
  const {onMount, Show} = await import('solid-js');
  const fixture = dialogFixture();
  const snapshot = fixture.client.permissionSettings();
  const originalPermissions = fixture.client.permissionSettings.bind(fixture.client);
  fixture.client.permissionSettings = () => ({
    ...snapshot,
    pendingTrust: [
      {
        scope: 'project',
        path: '/fixture/.cosmew/settings.json',
        hash: 'abc123',
        grants: ['Allow Bash(npm test)'],
      },
    ],
    files: snapshot.files.map(file => (file.scope === 'project' ? {...file, exists: true, trusted: false} : file)),
  });

  const navigated: string[] = [];
  function RoutedFullScreenSettings() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('settings', () => (
        <LiveDialog rows={40} fullScreen>
          <SettingsDialog onNavigate={action => navigated.push(action)} />
        </LiveDialog>
      ));
    });
    return (
      <Show when={overlay.active}>
        {entry => {
          const content = entry().content;
          return typeof content === 'function' ? content() : content;
        }}
      </Show>
    );
  }

  const view = await renderSolid(() => <RoutedFullScreenSettings />, {client: fixture.client, width: 120, rows: 40});
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Settings');
    expect(lines[1]).toContain('✕ Esc');
    const dividerRow = lines.findIndex(line => line.includes('─'.repeat(118)));
    expect(dividerRow).toBeGreaterThanOrEqual(36);
    expect(lines[39]).toContain('Esc to close');
    // Inspector border stretches down to the rows immediately above footerDivider.
    expect(lines[dividerRow - 2]).toContain('│');
    expect(lines[dividerRow - 1]).toMatch(/[│└]/);

    // Expanded Config list on 40 rows renders across General, Models & Providers, and Agent sections without clipping ↓ more.
    expect(frame).toContain('General');
    expect(frame).toContain('Models & Providers');
    expect(frame).toContain('Agent');
    expect(frame).toContain('Available tools');
    expect(frame).toMatch(/↓ \d+ more/);

    // Highlighted first row (Untrusted repository settings) shows Rich Inspector with Enter to open + StudioProblemCard.
    expect(frame).toContain('Setting details');
    expect(frame).toMatch(/Value\s+/);
    expect(frame).toMatch(/Section\s+General/);
    expect(frame).toMatch(/Scope\s+/);
    expect(frame).toMatch(/Control\s+Enter to open/);
    expect(frame).toContain('Description');
    expect(frame).toContain('⚠ Untrusted repository settings');
    expect(frame).toContain('Quick fix: review in /permissions');

    // Move to inline toggle setting (Auto-compact) -> Control shows ←/→ or Enter to cycle; → changes value without switching tab.
    await view.press(down);
    const inlineFrame = view.frame();
    expect(inlineFrame).toMatch(/Value\s+ON/);
    expect(inlineFrame).toMatch(/Control\s+←\/→ or Enter to cycle/);
    await view.press(right);
    expect(view.frame()).toMatch(/Value\s+OFF/);
    expect(view.frame()).toContain('Setting details');

    // Click top-right ✕ Esc -> closes overlay cleanly.
    const closePos = locateInFrame(view.frame(), '✕ Esc');
    await view.mockMouse.click(closePos.column + 1, closePos.row, 0);
    await view.flush();
    expect(view.frame()).not.toContain('Settings');
    expect(navigated).toEqual([]);
  } finally {
    fixture.client.permissionSettings = originalPermissions;
    await view.unmount();
  }
});

test('Settings Studio stays safe and hides ✕ Esc and footerDivider in fullScreen 40x15', async () => {
  const {renderSolid} = await import('../../testing/render-solid');
  const {LiveDialog} = await import('../../ui/dialog/dialog-layout');
  const fixture = dialogFixture();
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <SettingsDialog />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(frame).not.toContain('✕ Esc');
    expect(lines.some(line => line.trim() === '─'.repeat(38))).toBe(false);
    expect(frame).toContain('Status [Config] Usage Stats');
    expect(frame).toContain('Appearance scope: global');
    expect(frame).toContain('Esc close');
  } finally {
    await view.unmount();
  }
});

test('Stats and Usage show session interventions in English and Vietnamese while keeping wide Usage metrics aligned', async () => {
  const fixture = dialogFixture();
  const baseUsage = fixture.client.usage();
  let currentUsage = {...baseUsage, turns: 0, historicalTurns: 0};
  let currentInterventions = {rejected: 0, cancelled: 0, reverted: 0};
  fixture.client.usage = () => currentUsage;
  fixture.client.sessionInterventions = () => currentInterventions;

  // Empty session with 0 turns and 0 interventions: Usage omits Interventions line; Stats shows 0 counts.
  const emptyUsage = await render(() => <SettingsDialog initialTab="Usage" />, fixture, {width: 90, rows: 24});
  try {
    expect(emptyUsage.frame()).toContain('No usage yet in this session.');
    expect(emptyUsage.frame()).not.toContain('Interventions:');
  } finally {
    await emptyUsage.unmount();
  }

  // Empty session with 0 turns but >0 interventions: Usage summary shows Interventions line (matches usageReportRows).
  currentInterventions = {rejected: 2, cancelled: 1, reverted: 3};
  const activeInterventionsOnly = await render(() => <SettingsDialog initialTab="Usage" />, fixture, {
    width: 90,
    rows: 24,
  });
  try {
    expect(activeInterventionsOnly.frame()).toContain('No usage yet in this session.');
    expect(activeInterventionsOnly.frame()).toContain('Interventions: 2 rejected · 1 cancelled · 3 reverted');
  } finally {
    await activeInterventionsOnly.unmount();
  }

  // Session with turns: both Usage summary and Stats show Interventions, and Vietnamese translates label only.
  currentUsage = {...baseUsage, turns: 2, inputTokens: 12000, outputTokens: 3400, estimatedCostUSD: 0.42};
  currentInterventions = {rejected: 1200, cancelled: 4, reverted: 5};
  const statsView = await render(() => <SettingsDialog initialTab="Stats" />, fixture, {width: 90, rows: 24});
  try {
    expect(statsView.frame()).toContain('Session totals');
    expect(statsView.frame()).toMatch(/Interventions:\s+1,200 rejected · 4 cancelled · 5 reverted/);
  } finally {
    await statsView.unmount();
  }

  await fixture.client.updateUserPreferences({uiLanguage: 'vi'});
  const viStats = await render(() => <SettingsDialog initialTab="Stats" />, fixture, {width: 90, rows: 24});
  try {
    expect(viStats.frame()).toContain('Tổng của phiên');
    expect(viStats.frame()).toMatch(/Can thiệp:\s+1,200 rejected · 4 cancelled · 5 reverted/);
  } finally {
    await viStats.unmount();
  }

  const viUsage = await render(() => <SettingsDialog initialTab="Usage" />, fixture, {width: 90, rows: 24});
  try {
    expect(viUsage.frame()).toContain('Mức sử dụng của phiên');
    expect(viUsage.frame()).toContain('Can thiệp: 1,200 rejected · 4 cancelled · 5 reverted');
  } finally {
    await viUsage.unmount();
  }
});
