import {expect, spyOn, test} from 'bun:test';
import {ThemeEngine} from './theme';
import {createClientFixture} from '../core/testing/client-fixture';

test('default theme is auto and a saved light/dark choice still wins over the terminal background', async () => {
  const {client} = createClientFixture();
  const engine = new ThemeEngine({client, env: {COLORFGBG: '0;15'}});
  await engine.initialize();
  expect(engine.getActiveAppearance().theme).toBe('auto');
  expect(engine.getActiveAppearance().mode).toBe('system');
  expect(engine.getEffectiveMode()).toBe('light');
  for (const theme of ['dark', 'light'] as const) {
    await engine.setTheme(theme);
    const restarted = new ThemeEngine({client, env: {COLORFGBG: '0;15'}});
    await restarted.initialize();
    expect(restarted.getActiveAppearance().theme).toBe(theme);
    expect(restarted.getEffectiveMode()).toBe(theme);
  }
});

test('auto never queries AppleInterfaceStyle; OSC 11 beats COLORFGBG, then Cosmew theme env, then dark', async () => {
  const spawn = spyOn(Bun, 'spawnSync');
  try {
    for (const [env, mode] of [
      [{}, 'dark'],
      [{COLORFGBG: '15;0'}, 'dark'],
      [{COLORFGBG: '0;15'}, 'light'],
      [{COSMEW_THEME_MODE: 'light'}, 'light'],
      [{COSMEW_THEME_MODE: 'dark', FUTRYN_THEME_MODE: 'light'}, 'dark'],
      [{COLORFGBG: '15;0', COSMEW_THEME_MODE: 'light'}, 'dark'],
      [{COLORFGBG: '0;15', COSMEW_THEME_MODE: 'dark'}, 'light'],
    ] as const) {
      const engine = new ThemeEngine({env});
      await engine.setTheme('auto');
      expect(engine.getEffectiveMode()).toBe(mode);
    }
    const engine = new ThemeEngine({env: {COLORFGBG: '15;0'}});
    await engine.setTheme('auto');
    engine.applyTerminalBackground([250, 250, 250]);
    expect(engine.getEffectiveMode()).toBe('light');
    engine.applyTerminalBackground([10, 10, 10]);
    expect(engine.getEffectiveMode()).toBe('dark');
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    spawn.mockRestore();
  }
});

test('light and dark presets retain reference surfaces and semantic colors', () => {
  const tokens = (mode: 'dark' | 'light') =>
    new ThemeEngine({env: {}, systemDarkPreference: mode === 'dark'}).getActiveTokens();
  const dark = tokens('dark'),
    light = tokens('light');
  expect([light.accent, dark.accent]).toEqual(['#995b49', '#d7a38d']);
  expect([light.foregroundMuted, dark.foregroundMuted]).toEqual(['#6e7171', '#a9abae']);
  expect([light.border, dark.border]).toEqual(['#3465a4', '#81a2be']);
  expect([light.info, dark.info]).toEqual(['#526486', '#afb8d4']);
  expect([light.composerBackground, dark.composerBackground]).toEqual(['#f2f3f3', '#353940']);
  expect([light.backgroundPanel, dark.backgroundPanel]).toEqual(['#f5f5f5', '#262626']);
  expect(light.foreground).toBe('#2e3434');
  expect(dark.foreground).toBe('#ffffff');
  expect(light.warning).toBe('#795e37');
});

test('Auto previews the ANSI palette on terminals limited to 16 colors', () => {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '1'}, systemDarkPreference: true});
  expect(engine.getActiveThemeManifest().id).toBe('auto');
  expect(engine.getActiveTokens()).toEqual(engine.getTheme('dark-ansi')!.dark);
  engine.previewTheme('light');
  expect(engine.getActiveTokens()).toEqual(engine.getTheme('light-ansi')!.light);
  engine.cancelPreview();
  expect(engine.getActiveTokens()).toEqual(engine.getTheme('dark-ansi')!.dark);
});

test('changing another appearance option keeps the auto default', async () => {
  const {client} = createClientFixture();
  const engine = new ThemeEngine({client, env: {}});
  await engine.initialize();
  await engine.updateAppearance({syntaxHighlighting: false});
  expect(engine.getActiveAppearance().theme).toBe('auto');
});

test('auto adapts surface tokens to the measured OSC 11 terminal background without overriding canvas themes', async () => {
  const engine = new ThemeEngine({env: {COLORTERM: 'truecolor'}});
  await engine.setTheme('auto');
  expect(engine.hasTerminalBackground()).toBe(false);
  expect(engine.getActiveTokens().backgroundPanel).toBe('#262626');

  // Slate-blue dark terminal background (e.g. #20242b) derives matching same-hue surfaces.
  engine.applyTerminalBackground([32, 36, 43]);
  expect(engine.hasTerminalBackground()).toBe(true);
  expect(engine.getTerminalBackground()).toBe('#20242b');
  const darkAdapted = engine.getActiveTokens();
  expect(darkAdapted.background).toBe('#20242b');
  expect(darkAdapted.backgroundPanel).not.toBe('#262626');
  expect(darkAdapted.composerBackground).not.toBe('#353940');

  // Light terminal background derives matching light surfaces.
  engine.applyTerminalBackground([245, 247, 250]);
  expect(engine.getEffectiveMode()).toBe('light');
  const lightAdapted = engine.getActiveTokens();
  expect(lightAdapted.background).toBe('#f5f7fa');
  expect(lightAdapted.backgroundPanel).not.toBe('#f5f5f5');

  // Explicit GitHub canvas themes retain their own fixed palettes.
  await engine.setTheme('github-dark');
  expect(engine.getActiveTokens().background).toBe('#0d1117');
  expect(engine.getActiveTokens().backgroundPanel).toBe('#151b23');
});
