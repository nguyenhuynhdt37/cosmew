/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {dialogFixture} from '../../../testing/dialog-fixture';
import {ThemeEngine} from '../../../theme/engine';
import {renderSolid, type SolidRenderOptions} from '../../../testing/render-solid';
import {LiveDialog} from '../dialog-layout';
import {OpenDialogConfirm} from '../open-dialog-confirm';
import {OpenDialogErrorDetails} from '../open-dialog-error';
import {OpenDialogPrompt} from '../open-dialog-prompt';
import {OpenDialogSelect} from './main';
import {scoreOpenDialogOption} from './scoring';
import type {OpenDialogSelectOption} from './types';

async function mountFull(tree: () => JSX.Element, options: SolidRenderOptions & {colored?: boolean} = {}) {
  const width = options.width ?? 100;
  const rows = options.rows ?? 24;
  let themeEngine = options.themeEngine;
  if (!themeEngine && options.colored !== false) {
    themeEngine = new ThemeEngine({env: {COLORTERM: 'truecolor'}, systemDarkPreference: true});
    await themeEngine.initialize();
  }
  const view = await renderSolid(
    () => (
      <LiveDialog rows={rows} fullScreen>
        {tree()}
      </LiveDialog>
    ),
    {
      width,
      rows,
      ...options,
      themeEngine,
    },
  );
  return {
    ...view,
    async type(text: string) {
      await view.mockInput.typeText(text);
      await view.flush();
    },
    async pressKey(seq: string) {
      await view.press(seq);
    },
    locate(needle: string) {
      const lines = view.frame().split('\n');
      for (let row = 0; row < lines.length; row++) {
        const index = lines[row]!.indexOf(needle);
        if (index >= 0) {
          return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
        }
      }
      throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${view.frame()}`);
    },
    async click(needle: string) {
      const pos = this.locate(needle);
      await view.mockMouse.click(pos.column + 1, pos.row);
      await view.flush();
    },
  };
}

test('Vietnamese shared dialog controls translate default search, empty state, and confirmation labels', async () => {
  const {client} = dialogFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  const [confirm, setConfirm] = createSignal(false);
  const view = await mountFull(
    () =>
      confirm() ? (
        <OpenDialogConfirm
          title="Gỡ máy chủ MCP"
          message="Gỡ máy chủ này?"
          width={40}
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      ) : (
        <OpenDialogSelect title="Máy chủ MCP" options={[]} width={40} />
      ),
    {width: 40, rows: 15, client},
  );
  try {
    expect(view.frame()).toContain('Tìm kiếm…');
    expect(view.frame()).toContain('Chưa có mục nào');
    await view.press('demo');
    expect(view.frame()).toContain('Không có kết quả cho "demo"');
    expect(view.frame()).toContain('esc xóa');
    setConfirm(true);
    await view.flush();
    expect(view.frame()).toContain('Xác nhận');
    expect(view.frame()).toContain('Hủy');
  } finally {
    await view.unmount();
  }
});

describe('OpenDialogSelect & OpenCode full-viewport primitives', () => {
  test('scores exact, prefix, boundary, and fuzzy matches with title priority', () => {
    const exact = scoreOpenDialogOption({value: 'a', title: 'chrome'}, 'chrome');
    const prefix = scoreOpenDialogOption({value: 'b', title: 'chrome-devtools-mcp'}, 'chrome');
    const descOnly = scoreOpenDialogOption(
      {value: 'c', title: 'browser-tool', description: 'Inspect live chrome tabs'},
      'chrome',
    );
    const fuzzy = scoreOpenDialogOption({value: 'd', title: 'chrome-devtools-mcp'}, 'cdm');
    const none = scoreOpenDialogOption({value: 'e', title: 'postgres'}, 'chrome');

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(descOnly);
    expect(fuzzy).toBeGreaterThan(0);
    expect(none).toBe(0);
  });

  test('supports always-on live search + simultaneous ↑/↓ navigation + 1-step Enter without / or →', async () => {
    const selected: string[] = [];
    const options: OpenDialogSelectOption<string>[] = [
      {value: 'figma', title: 'figma', category: 'Design', description: 'Design tokens & frames', footer: 'Available'},
      {
        value: 'chrome-devtools-mcp',
        title: 'chrome-devtools-mcp',
        category: 'Development',
        description: 'Inspect live Chrome browser',
        footer: 'Available',
        detail: ['chrome-devtools-mcp · claude-plugins-official', 'SHA-256 verified on approval'],
      },
      {
        value: 'github',
        title: 'github',
        category: 'Development',
        description: 'Issues & PRs',
        footer: 'Installed ✓',
        footerTone: 'success',
      },
    ];

    const view = await mountFull(() => (
      <OpenDialogSelect
        title="Plugins"
        placeholder="Search plugins & apps…"
        options={options}
        width={100}
        selectLabel="install"
        onSelect={opt => selected.push(opt.value)}
      />
    ));

    // Initial full-viewport frame shows category headers, ┃ active bar, and raised footer.
    expect(view.frame()).toContain('┃');
    expect(view.frame()).toContain('DESIGN');
    expect(view.frame()).toContain('DEVELOPMENT');
    expect(view.frame()).toContain('install');

    // Type directly without pressing '/' — fuzzy filters immediately and flattens categories.
    await view.type('chrome');
    expect(view.frame()).toContain('chrome▏');
    expect(view.frame()).toContain('chrome-devtools-mcp');
    expect(view.frame()).not.toContain('figma');
    expect(view.frame()).toContain('SHA-256 verified on approval');

    // Enter triggers direct selection immediately with zero focus-trap hops.
    await view.pressKey('\r');
    expect(selected).toEqual(['chrome-devtools-mcp']);
    await view.unmount();
  });

  test('handles Esc 2-step (clear query first, close second), Space toggle modes, and custom Ctrl keybinds', async () => {
    const events: string[] = [];
    const [tab, setTab] = createSignal<'installed' | 'browse'>('installed');

    const view = await mountFull(() => (
      <OpenDialogSelect
        title="MCP servers"
        placeholder="Search MCP servers"
        width={100}
        tabs={[
          {id: 'installed', label: 'Installed', count: 2},
          {id: 'browse', label: 'Browse', count: 20},
        ]}
        selectedTab={tab()}
        onSelectTab={setTab}
        options={[
          {value: 'github', title: 'github', description: 'Local stdio', footer: 'Connected ✓', footerTone: 'success'},
          {
            value: 'linear',
            title: 'linear',
            description: 'Remote HTTP',
            footer: 'Sign in required →',
            footerTone: 'warning',
          },
        ]}
        spaceMode="always"
        spaceLabel={active => (active?.value === 'github' ? 'disconnect' : 'sign in')}
        onSpace={opt => events.push(`space:${opt.value}`)}
        onSelect={opt => events.push(`enter:${opt.value}`)}
        onClose={() => events.push('close')}
        keybinds={[
          {id: 'add', chord: 'ctrl+a', title: 'add', onTrigger: () => events.push('add')},
          {id: 'browse', chord: 'ctrl+b', title: 'browse', onTrigger: () => events.push('browse')},
        ]}
      />
    ));

    // Space toggles highlighted item directly even with search active in 'always' mode.
    await view.pressKey(' ');
    expect(events).toEqual(['space:github']);

    // Down arrow moves to linear and footer primary label updates dynamically.
    await view.pressKey('\x1b[B');
    expect(view.frame()).toContain('sign in');
    await view.pressKey(' ');
    expect(events).toEqual(['space:github', 'space:linear']);

    // Ctrl+A runs dialog keybind instead of being swallowed by readline start-of-line.
    await view.pressKey('\x01');
    expect(events).toContain('add');

    // Tab cycles view tabs cleanly.
    await view.pressKey('\t');
    expect(tab()).toBe('browse');

    // Type query → first Escape clears query; second Escape calls onClose.
    await view.type('lin');
    expect(view.frame()).toContain('esc clear');
    await view.pressKey('\x1b');
    expect(events).not.toContain('close');
    await view.pressKey('\x1b');
    expect(events).toContain('close');
    await view.unmount();
  });

  test('supports 1-click mouse row select, footer action click, and header esc click', async () => {
    const events: string[] = [];
    const view = await mountFull(() => (
      <OpenDialogSelect
        title="Plugins"
        width={100}
        options={[
          {value: 'alpha', title: 'alpha-plugin', description: 'Alpha tool', footer: 'Available'},
          {value: 'beta', title: 'beta-plugin', description: 'Beta tool', footer: 'Available'},
        ]}
        keybinds={[{id: 'github', chord: 'ctrl+g', title: 'github', onTrigger: () => events.push('github')}]}
        onSelect={opt => events.push(`select:${opt.value}`)}
        onClose={() => events.push('close')}
      />
    ));

    await view.click('beta-plugin');
    expect(events).toEqual(['select:beta']);

    await view.click('github');
    expect(events).toEqual(['select:beta', 'github']);

    await view.click('esc');
    expect(events).toEqual(['select:beta', 'github', 'close']);
    view.unmount();
  });

  test('windows 500+ items cleanly within frame budget and degrades gracefully under NO_COLOR & 40x15', async () => {
    const many: OpenDialogSelectOption<string>[] = Array.from({length: 500}, (_, i) => ({
      value: `plugin-${i}`,
      title: `plugin-${String(i).padStart(3, '0')}`,
      category: i < 250 ? 'Development' : 'Productivity',
      description: `Automated capability #${i}`,
      footer: 'Available',
    }));

    const start = performance.now();
    const view = await mountFull(() => <OpenDialogSelect title="Plugins" options={many} width={100} />, {
      width: 100,
      rows: 24,
    });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(400);
    expect(view.frame()).toContain('plugin-000');
    expect(view.frame()).toContain('more');
    view.unmount();

    const noColorTheme = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await noColorTheme.initialize();
    const narrow = await mountFull(() => <OpenDialogSelect title="Plugins" options={many.slice(0, 10)} width={40} />, {
      width: 40,
      rows: 15,
      themeEngine: noColorTheme,
      colored: false,
    });
    expect(narrow.frame()).toContain('> ');
    await narrow.unmount();
  });

  test('OpenDialogPrompt, OpenDialogConfirm, and OpenDialogErrorDetails handle typing, confirmation, and scrolling', async () => {
    let submitted = '';
    const prompt = await mountFull(() => (
      <OpenDialogPrompt
        title="Install plugin"
        placeholder="owner/repo or npm:pkg"
        width={80}
        onConfirm={value => {
          submitted = value;
        }}
        onCancel={() => {}}
      />
    ));
    await prompt.type('ChromeDevTools/chrome-devtools-mcp');
    expect(prompt.frame()).toContain('ChromeDevTools/chrome-devtools-mcp▏');
    await prompt.pressKey('\r');
    expect(submitted).toBe('ChromeDevTools/chrome-devtools-mcp');
    await prompt.unmount();

    let confirmed: boolean | undefined;
    const confirm = await mountFull(() => (
      <OpenDialogConfirm
        title="Approve SHA-256 Trust"
        message="Review executables before enabling."
        details={['SHA-256: abcdef123456', 'MCP: chrome-devtools']}
        confirmLabel="Approve"
        width={80}
        onConfirm={() => {
          confirmed = true;
        }}
        onCancel={() => {
          confirmed = false;
        }}
      />
    ));
    expect(confirm.frame()).toContain('SHA-256: abcdef123456');
    await confirm.pressKey('\r');
    expect(confirmed).toBe(true);
    await confirm.unmount();

    let retried = false;
    const errView = await mountFull(() => (
      <OpenDialogErrorDetails
        title="MCP connection failed"
        summary="Server exited with code 1"
        lines={Array.from({length: 30}, (_, i) => `log line ${i + 1}`)}
        actions={[
          {
            id: 'retry',
            title: 'retry',
            keybind: 'ctrl+r',
            chord: 'ctrl+r',
            onTrigger: () => {
              retried = true;
            },
          },
        ]}
        width={80}
        onClose={() => {}}
      />
    ));
    expect(errView.frame()).toContain('Server exited with code 1');
    expect(errView.frame()).toContain('log line 1');
    await errView.pressKey('\x12');
    expect(retried).toBe(true);
    await errView.unmount();
  });

  test('OpenDialogConfirm defaults focus safely to Cancel for warning, error, and bypass tones unless overridden', async () => {
    for (const confirmTone of ['warning', 'error', 'bypass'] as const) {
      let confirmed = 0;
      let cancelled = 0;
      const view = await mountFull(() => (
        <OpenDialogConfirm
          title="Dangerous action"
          message="Confirm before proceeding."
          confirmLabel="Proceed"
          cancelLabel="Keep Safe"
          confirmTone={confirmTone}
          width={80}
          onConfirm={() => {
            confirmed++;
          }}
          onCancel={() => {
            cancelled++;
          }}
        />
      ));
      try {
        // Pressing Enter immediately chooses Cancel safely instead of confirming.
        await view.pressKey('\r');
        expect(confirmed).toBe(0);
        expect(cancelled).toBe(1);

        // Moving focus with → then pressing Enter explicitly confirms.
        await view.pressKey('\x1b[C');
        await view.pressKey('\r');
        expect(confirmed).toBe(1);
        expect(cancelled).toBe(1);
      } finally {
        await view.unmount();
      }
    }

    // Explicit defaultFocus="confirm" is still honored when requested by a caller.
    let explicitConfirmed = 0;
    let explicitCancelled = 0;
    const explicitView = await mountFull(() => (
      <OpenDialogConfirm
        title="Explicit focus"
        message="Caller requested confirm focus."
        confirmTone="warning"
        defaultFocus="confirm"
        width={80}
        onConfirm={() => {
          explicitConfirmed++;
        }}
        onCancel={() => {
          explicitCancelled++;
        }}
      />
    ));
    try {
      await explicitView.pressKey('\r');
      expect(explicitConfirmed).toBe(1);
      expect(explicitCancelled).toBe(0);
    } finally {
      await explicitView.unmount();
    }
  });
});
