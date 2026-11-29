/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {render, routed, key} from '../models/testing';
import {settle} from '../../../solid/testing';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {SettingsDialog} from '.';
const down = '\x1b[B',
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
  expect(fixture.client.userPreferences()).toEqual({autoCompact: false, verbose: true, showTurnDuration: false});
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

test('tabs receive arrows after Up from the first Config row and details retain their footer', async () => {
  const view = await render(() => <SettingsDialog />);
  expect(view.frame()).toContain('Status   Config   Usage   Stats');
  expect(view.frame()).toContain('⌕ Search settings…');
  expect(view.frame()).toContain('↑/↓ move · Esc to go back');
  await key(view, '\x1b[A');
  await key(view, '\x1b[C');
  expect(view.frame()).toContain('←/→ switch · Esc to close · d details');
  await key(view, 'd');
  expect(view.frame()).toContain('SESSION USAGE');
  expect(view.frame()).toContain('d summary');
  await key(view, '\x1b[D');
  await key(view, '\x1b[D');
  expect(view.frame()).toContain('Provider:');
  expect(view.frame()).toContain('MCP servers:       None · /mcp');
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
    expect(fixture.client.userPreferences()).toEqual({autoCompact: false, verbose: true, showTurnDuration: false});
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

test('Editor mode delegates the Config action and reflects the SDK preference', async () => {
  const fixture = dialogFixture();
  const actions: string[] = [];
  const view = await render(
    () => (
      <SettingsDialog
        onNavigate={action => {
          actions.push(action);
          if (action === 'editor-mode') fixture.client.setEditorMode('vim');
        }}
      />
    ),
    fixture,
  );
  await key(view, '/');
  await key(view, 'Editor mode');
  expect(view.frame()).toMatch(/Editor mode +normal/);
  await key(view, enter);
  expect(actions).toEqual(['editor-mode']);
  expect(view.frame()).toMatch(/Editor mode +vim/);
});
