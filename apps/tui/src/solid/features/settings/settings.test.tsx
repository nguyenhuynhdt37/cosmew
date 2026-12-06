/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {render, routed, key} from '../models/testing';
import {settle} from '../../../solid/testing';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {SettingsDialog} from '.';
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
  });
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

test('Color Mode opens theme slots while sync is enabled and cycles when independent', async () => {
  const {ThemeEngine} = await import('../../../theme/theme');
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
  expect(view.frame()).toContain('Status [Config] Usage Stats');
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
  const {ThemeEngine} = await import('../../../theme/theme');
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
  const {selection} = await import('../../../core/features/picker/test-fixture');
  const {ThemeEngine} = await import('../../../theme/theme');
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
  const {selection} = await import('../../../core/features/picker/test-fixture');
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
  await key(view, down);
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
  const {selection} = await import('../../../core/features/picker/test-fixture');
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

test('the verification setting cycles through the user modes', async () => {
  const fixture = dialogFixture();
  const view = await routed(() => <SettingsDialog />, fixture, {width: 120});
  await key(view, '/');
  await key(view, 'Verify before finishing');
  expect(view.frame()).toMatch(/Verify before finishing +Off · Finish without an extra verification step/);
  await key(view, right);
  expect(view.frame()).toMatch(/Verify before finishing +Light · Use the evidence already gathered/);
  await key(view, right);
  expect(fixture.client.verification()).toMatchObject({mode: 'strict', settingsMode: 'strict'});
  await key(view, right);
  expect(fixture.client.verification()).toMatchObject({mode: 'adaptive', settingsMode: 'adaptive'});
  await key(view, right);
  expect(fixture.client.verification()).toMatchObject({mode: 'off', settingsMode: 'off'});
});

test('Config shows section groups, one-line context descriptions and save scope when rows >= 20, and omits detail line at 40x15', async () => {
  const fixture = dialogFixture();
  const tall = await render(() => <SettingsDialog />, fixture, {width: 80, rows: 24});
  expect(tall.frame()).toContain('Global · Automatically summarize older turns');
  expect(tall.frame()).toMatch(/Notifications +ON/);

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
