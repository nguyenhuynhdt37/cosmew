/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {ThemeEngine} from '../../../theme/theme';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {renderSolid} from '../../testing/render-solid';
import {SolidShell} from '../../shell';
import {ThemesDialog} from '.';
const DOWN = '\x1b[B';
const TAB = '\t';
const ESC = '\x1b';
const engine = () => new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
async function render(themeEngine = engine(), width = 110, rows = 40, onboarding = false) {
  const {client} = dialogFixture();
  return renderSolid(() => <ThemesDialog width={width} onOnboardingSelect={onboarding ? () => {} : undefined} />, {
    client,
    themeEngine,
    width,
    rows,
  });
}

test('the preview shows transcript, diff, status, markdown and code samples', async () => {
  const view = await render();
  try {
    for (const text of [
      '❯ fix the greeting',
      '⏺ Update(src/app.ts)',
      'Hello, World!',
      'Hello, Cosmew!',
      '✓ Done',
      '! Warning',
      '× Error',
      'i Info',
      '# Release notes',
      'echo "$HOME"',
    ])
      expect(view.frame()).toContain(text);
  } finally {
    await view.unmount();
  }
});

test('browsing never previews globally or notifies the committed theme subscribers', async () => {
  const theme = engine();
  await theme.setTheme('github-dark');
  const view = await render(theme);
  let notified = 0;
  const stop = theme.subscribe(() => notified++);
  try {
    for (let n = 0; n < 5; n++) {
      await view.press(DOWN);
      expect(theme.isPreviewing()).toBe(false);
      expect(theme.getActiveThemeManifest().id).toBe('github-dark');
    }
    await view.press(ESC);
    expect(notified).toBe(0);
    expect(theme.getCommittedAppearance().theme).toBe('github-dark');
  } finally {
    stop();
    await view.unmount();
  }
});

test('Enter commits the highlighted theme exactly once', async () => {
  const theme = engine();
  await theme.setTheme('github-dark');
  const calls: string[] = [];
  const original = theme.setTheme.bind(theme);
  theme.setTheme = (id, scope) => {
    calls.push(id);
    return original(id, scope);
  };
  const view = await render(theme);
  try {
    await view.press(DOWN);
    expect(view.frame()).toContain('Preview · Dark high contrast');
    await view.press('\r');
    await view.flush();
    expect(calls).toEqual(['github-dark-high-contrast']);
    expect(theme.getCommittedAppearance().theme).toBe('github-dark-high-contrast');
  } finally {
    await view.unmount();
  }
});

test('Tab switches Single / Day / Night without touching the engine and filters each slot', async () => {
  const theme = engine();
  await theme.setTheme('github-dark');
  const view = await render(theme);
  let notified = 0;
  const stop = theme.subscribe(() => notified++);
  try {
    expect(view.frame()).toContain('◉ Single theme  ○ Sync with system');
    await view.press(TAB);
    expect(view.frame()).toContain('○ Single theme  ◉ Sync with system');
    expect(view.frame()).toContain('❯ Day theme: Light default');
    expect(view.frame()).toContain('Night theme: Dark default (active)');
    expect(view.frame()).toContain('Light high contrast');
    expect(view.frame()).not.toContain('Dark dimmed');
    expect(view.frame()).not.toContain('Code colors');
    await view.press(TAB);
    expect(view.frame()).toContain('❯ Night theme: Dark default');
    expect(view.frame()).toContain('Dark high contrast');
    expect(view.frame()).not.toContain('Light tritanopia');
    await view.press(TAB);
    expect(view.frame()).toContain('◉ Single theme');
    expect(notified).toBe(0);
  } finally {
    stop();
    await view.unmount();
  }
});

test('Enter in the night slot enables sync and assigns the selected dark theme once', async () => {
  const theme = engine();
  const calls: unknown[] = [];
  const original = theme.setSync.bind(theme);
  theme.setSync = (input, scope) => {
    calls.push(input);
    return original(input, scope);
  };
  const view = await render(theme);
  try {
    await view.press(TAB);
    await view.press(TAB);
    await view.press(DOWN);
    expect(view.frame()).toContain('Preview · Dark high contrast');
    await view.press('\r');
    await view.flush();
    expect(calls).toEqual([{enabled: true, darkTheme: 'github-dark-high-contrast'}]);
    expect(theme.getCommittedAppearance()).toMatchObject({
      syncWithSystem: true,
      darkTheme: 'github-dark-high-contrast',
    });
  } finally {
    await view.unmount();
  }
});

for (const rows of [15, 40])
  test(`40×${rows} sync dialog keeps both slots, list and preview in the terminal`, async () => {
    const theme = engine();
    await theme.setSync({enabled: true});
    const view = await render(theme, 40, rows);
    try {
      for (const text of [
        'Theme',
        'Sync with system',
        'Day theme',
        '❯ Night theme: Dark default',
        '❯ ✔ Dark default',
        'Preview · Dark default',
      ])
        expect(view.frame()).toContain(text);
      for (const line of view.frame().split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
      expect(view.frame().split('\n').length).toBeLessThanOrEqual(rows);
    } finally {
      await view.unmount();
    }
  });

test('onboarding hides the Single / Sync switch', async () => {
  const view = await render(engine(), 110, 40, true);
  try {
    expect(view.frame()).not.toContain('Sync with system');
  } finally {
    await view.unmount();
  }
});

test('the footer names the tab key once and the three choices it cycles', async () => {
  const view = await render();
  try {
    expect(view.frame()).toContain('Tab Single / Day / Night · ↑/↓ preview · Enter select · Esc cancel');
    expect(view.frame()).not.toContain('tab/→');
  } finally {
    await view.unmount();
  }
});

for (const [name, width, sync] of [
  ['wide single', 110, false],
  ['stacked single', 60, false],
  ['narrow sync', 40, true],
] as const)
  test(`theme picker frame: ${name}`, async () => {
    const theme = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    if (sync) await theme.setSync({enabled: true});
    const view = await render(theme, width);
    try {
      expect(view.frame()).toMatchSnapshot();
    } finally {
      await view.unmount();
    }
  });

test('shell overlays replace the composer and Escape restores it without committing', async () => {
  const {client} = dialogFixture();
  const theme = engine();
  const view = await renderSolid(() => <SolidShell initialCommand="/theme" />, {
    client,
    themeEngine: theme,
    width: 110,
    rows: 40,
  });
  try {
    expect(view.frame()).toContain('Preview ·');
    expect(view.frame()).not.toContain('? for shortcuts');
    await view.press(DOWN);
    await view.press(ESC);
    expect(view.frame()).toContain('? for shortcuts');
    expect(theme.isPreviewing()).toBe(false);
  } finally {
    await view.unmount();
  }
});

test('code colors toggle persists without selecting or closing the theme dialog', async () => {
  const theme = engine();
  const view = await render(theme);
  try {
    const selected = theme.getCommittedAppearance().theme;
    await view.press('\x1b[A');
    await view.press('\r');
    await view.flush();
    expect(theme.getCommittedAppearance().syntaxHighlighting).toBe(false);
    expect(theme.getCommittedAppearance().theme).toBe(selected);
    expect(view.frame()).toContain('Code colors Off');
    expect(view.frame()).toContain('Preview ·');
  } finally {
    await view.unmount();
  }
});

test('closing an onboarding dialog aborts late completion callbacks', async () => {
  const theme = engine();
  let complete!: () => void;
  let selected = 0;
  theme.setTheme = () =>
    new Promise(resolve => {
      complete = () => resolve(theme.getCommittedAppearance());
    });
  const {client} = dialogFixture();
  const view = await renderSolid(
    () => (
      <ThemesDialog
        onOnboardingSelect={() => {
          selected++;
        }}
      />
    ),
    {client, themeEngine: theme, width: 110, rows: 40},
  );
  await view.press('\r');
  await view.unmount();
  complete();
  await Bun.sleep(0);
  expect(selected).toBe(0);
});

for (const [width, sync] of [
  [110, false],
  [60, false],
  [40, true],
] as const)
  test(`theme frame matches the React view at ${width} columns`, async () => {
    const {createElement} = await import('react');
    const {spyOn} = await import('bun:test');
    const terminal = await import('../../../ink/hooks/use-terminal-size');
    const {ThemesDialog: InkThemesDialog} = await import('../../../ink/features/themes');
    const {renderInk, settle} = await import('../../../ink/testing');
    const size = spyOn(terminal, 'useTerminalSize').mockReturnValue({columns: width, rows: 40});
    const reactTheme = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    const solidTheme = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    if (sync) {
      await reactTheme.setSync({enabled: true});
      await solidTheme.setSync({enabled: true});
    }
    const {client} = dialogFixture();
    const ink = renderInk(createElement(InkThemesDialog, {width, visibleRows: 8}), {themeEngine: reactTheme});
    const solid = await renderSolid(() => <ThemesDialog width={width} visibleRows={8} />, {
      client,
      themeEngine: solidTheme,
      width,
      rows: 40,
    });
    try {
      await settle();
      const normalize = (value: string) =>
        value
          .split('\n')
          .map(line => line.trimEnd())
          .join('\n')
          .trimEnd();
      expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
    } finally {
      size.mockRestore();
      ink.unmount();
      await solid.unmount();
    }
  });

test('a 40×15 shell keeps transcript header, sync choices and preview visible together', async () => {
  const theme = engine();
  await theme.setSync({enabled: true});
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell initialCommand="/theme" />, {
    client,
    themeEngine: theme,
    width: 40,
    rows: 15,
  });
  try {
    for (const text of ['Cosmew', 'Theme', 'Day theme', 'Night theme', '❯ ✔ Dark default', 'Preview · Dark default'])
      expect(view.frame()).toContain(text);
    expect(view.frame()).not.toContain('? for shortcuts');
  } finally {
    await view.unmount();
  }
});
