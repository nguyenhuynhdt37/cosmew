import {describe, expect, spyOn, test} from 'bun:test';
import {createComponent} from 'solid-js';
import {THEME_TOKEN_KEYS, type ThemeTokens} from '@cosmew/contracts';
import {ALL_BUILTIN_THEMES, BUILTIN_COLOR_THEMES, contrastRatio, resolveReadableRuleColor} from './presets';
import {ThemeEngine} from './theme';
import {createClientFixture} from '../core/testing/client-fixture';
import {renderSolid} from '../solid/testing/render-solid';
import {Panel} from '../solid/ui/panel';
import {PanelTabs} from '../solid/ui/panel-tabs';
import {TextEntry} from '../solid/ui/picker-dialog';
import {ListPicker, type ListPickerProps, type PickerItem} from '../solid/ui/list-picker';
import {Notices, useNotices} from '../solid/ui/notices';

const ANSI_16_HEX = new Set([
  '#000000',
  '#800000',
  '#008000',
  '#808000',
  '#000080',
  '#800080',
  '#008080',
  '#c0c0c0',
  '#808080',
  '#ff0000',
  '#00ff00',
  '#ffff00',
  '#0000ff',
  '#ff00ff',
  '#00ffff',
  '#ffffff',
]);

const toHex = (color: {toInts(): number[]}) =>
  '#' +
  color
    .toInts()
    .slice(0, 3)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');

async function capturePaintedCells(engine: ThemeEngine, renderTree: () => ReturnType<typeof createComponent>) {
  const view = await renderSolid(renderTree, {themeEngine: engine, width: 80, rows: 24});
  try {
    const lines = view.captureSpans().lines;
    const cells = lines.flatMap(line => [
      ...line.spans.flatMap(span => Array.from(span.text, char => ({char, fg: toHex(span.fg), bg: toHex(span.bg)}))),
      {char: '\n', fg: '', bg: ''},
    ]);
    const text = cells.map(cell => cell.char).join('');
    return {
      text,
      findMatchCells(needle: string) {
        const index = text.indexOf(needle);
        expect(index, `${JSON.stringify(needle)} in frame`).toBeGreaterThanOrEqual(0);
        const startCell = Array.from(text.slice(0, index)).length;
        const lengthCells = Array.from(needle).length;
        return cells.slice(startCell, startCell + lengthCells).filter(cell => cell.char.trim());
      },
    };
  } finally {
    await view.unmount();
  }
}

describe('Built-in theme contrast audit & readable rule resolution', () => {
  test('system presets retain exact measured border, selection, and accent colors', () => {
    const auto = BUILTIN_COLOR_THEMES.find(theme => theme.id === 'auto')!;
    expect(auto.dark.border).toBe('#81a2be');
    expect(auto.dark.selection).toBe('#2a2a2a');
    expect(auto.dark.accent).toBe('#d7a38d');
    expect(auto.light.border).toBe('#3465a4');
    expect(auto.light.selection).toBe('#eeeeee');
    expect(auto.light.accent).toBe('#995b49');

    expect(resolveReadableRuleColor(auto.dark)).toBe('#81a2be');
    expect(resolveReadableRuleColor(auto.light)).toBe('#3465a4');

    const oscAdaptedDark: ThemeTokens = {
      ...auto.dark,
      background: '#12151c',
      backgroundPanel: '#20232a',
    };
    expect(contrastRatio(oscAdaptedDark.border, oscAdaptedDark.background)).toBeGreaterThanOrEqual(6.8);
    expect(resolveReadableRuleColor(oscAdaptedDark)).toBe('#81a2be');
  });

  test('dark-ansi and light-ansi stay within the 16-color palette with distinct high-contrast roles', () => {
    for (const id of ['dark-ansi', 'light-ansi'] as const) {
      const manifest = ALL_BUILTIN_THEMES.find(theme => theme.id === id)!;
      const tokens = manifest[manifest.defaultMode];

      for (const key of THEME_TOKEN_KEYS) {
        expect(ANSI_16_HEX.has(tokens[key])).toBe(true);
      }

      const status = [tokens.error, tokens.warning, tokens.success, tokens.info];
      expect(new Set(status).size).toBe(4);
      for (const color of status) {
        expect(contrastRatio(color, tokens.background)).toBeGreaterThanOrEqual(4.5);
      }

      const syntax = [tokens.markdownHeading, tokens.markdownCode, tokens.syntaxKeyword, tokens.syntaxFunction];
      expect(new Set(syntax).size).toBe(4);
      for (const color of syntax) {
        expect(contrastRatio(color, tokens.background)).toBeGreaterThanOrEqual(4.5);
      }

      for (const key of [
        'foreground',
        'accent',
        'border',
        'borderFocused',
        'cursor',
        'diffAdded',
        'diffRemoved',
      ] as const) {
        expect(contrastRatio(tokens[key], tokens.background)).toBeGreaterThanOrEqual(4.5);
      }
      for (const key of ['foregroundMuted', 'foregroundSubtle', 'diffContext'] as const) {
        expect(contrastRatio(tokens[key], tokens.background)).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test('resolveReadableRuleColor promotes low-contrast borders to >= 4.5:1 on every built-in theme', () => {
    for (const manifest of ALL_BUILTIN_THEMES) {
      const tokens = manifest[manifest.defaultMode];
      const resolved = resolveReadableRuleColor(tokens);
      expect(contrastRatio(resolved, tokens.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(resolved, tokens.backgroundPanel)).toBeGreaterThanOrEqual(4.5);
    }

    const base = ALL_BUILTIN_THEMES[0]!.dark;
    const dimAccent: ThemeTokens = {
      ...base,
      background: '#212830',
      backgroundPanel: '#262c36',
      border: '#3d444d',
      accent: '#478be6',
      foreground: '#d1d7e0',
    };
    expect(resolveReadableRuleColor(dimAccent)).toBe('#d1d7e0');
  });

  test('Panel and PanelTabs keep system colors unchanged and elevate low-contrast GitHub theme titles/tabs', async () => {
    for (const id of ['dark', 'light', 'github-dark', 'github-light', 'github-dark-dimmed'] as const) {
      const isLight = id === 'light' || id === 'github-light';
      const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: !isLight});
      await engine.setTheme(id);
      const tokens = engine.getActiveTokens();

      const panelFrame = await capturePaintedCells(engine, () =>
        createComponent(Panel, {
          title: 'Panel Title',
          width: 40,
          children: undefined,
        }),
      );
      const titleCells = panelFrame.findMatchCells('Panel Title');
      const ruleCells = panelFrame.findMatchCells('▔▔▔▔');
      for (const cell of [...titleCells, ...ruleCells]) {
        expect(contrastRatio(cell.fg, cell.bg)).toBeGreaterThanOrEqual(4.5);
      }
      if (id === 'dark' || id === 'light') {
        expect(titleCells.every(cell => cell.fg === tokens.border)).toBe(true);
        expect(ruleCells.every(cell => cell.fg === tokens.border)).toBe(true);
      }

      const tabsFrame = await capturePaintedCells(engine, () =>
        createComponent(Panel, {
          width: 40,
          children: createComponent(PanelTabs, {
            title: 'Settings',
            tabs: ['Status', 'Config'],
            selected: 'Config',
          }),
        }),
      );
      const tabsTitleCells = tabsFrame.findMatchCells('Settings');
      const selectedCells = tabsFrame.findMatchCells('Config');
      for (const cell of [...tabsTitleCells, ...selectedCells]) {
        expect(
          contrastRatio(cell.fg, cell.bg),
          `${id} char=${cell.char} fg=${cell.fg} bg=${cell.bg}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      if (id === 'dark' || id === 'light') {
        expect(tabsTitleCells.every(cell => cell.fg === tokens.border)).toBe(true);
        expect(selectedCells.every(cell => cell.bg === tokens.border)).toBe(true);
      }
    }
  });
});

describe('TextEntry validation, Unicode backspace, and paste reliability', () => {
  test('does not clear input when onSubmit returns false, rejects, throws, fails validate, or sets clearOnSubmit=false', async () => {
    let allowSubmit = false;
    const submitted: string[] = [];
    const view = await renderSolid(() =>
      createComponent(TextEntry, {
        label: 'Endpoint',
        validate: text => (text.startsWith('bad:') ? 'Validation failed' : undefined),
        onSubmit: async text => {
          submitted.push(text);
          if (text === 'reject') throw new Error('async fail');
          return allowSubmit;
        },
      }),
    );
    try {
      await view.press('bad:url');
      await view.press('\r');
      expect(submitted).toEqual([]);
      expect(view.frame()).toContain('Endpoint: bad:url▏');
      expect(view.frame()).toContain('Validation failed');

      for (let i = 0; i < 7; i++) await view.press('\x7f');
      await view.press('reject');
      await view.press('\r');
      await Bun.sleep(0);
      await view.flush();
      expect(submitted).toEqual(['reject']);
      expect(view.frame()).toContain('Endpoint: reject▏');

      for (let i = 0; i < 6; i++) await view.press('\x7f');
      await view.press('draft');
      await view.press('\r');
      await Bun.sleep(0);
      await view.flush();
      expect(submitted).toEqual(['reject', 'draft']);
      expect(view.frame()).toContain('Endpoint: draft▏');

      allowSubmit = true;
      await view.press('-ok');
      await view.press('\r');
      await Bun.sleep(0);
      await view.flush();
      expect(submitted).toEqual(['reject', 'draft', 'draft-ok']);
      expect(view.frame()).toContain('Endpoint: ▏');
    } finally {
      await view.unmount();
    }

    const syncErrorView = await renderSolid(() =>
      createComponent(TextEntry, {
        label: 'Sync',
        onSubmit: () => {
          throw new Error('sync boom');
        },
      }),
    );
    try {
      await syncErrorView.press('keep-me');
      await syncErrorView.press('\r');
      expect(syncErrorView.frame()).toContain('Sync: keep-me▏');
      expect(syncErrorView.frame()).toContain('Action failed');
    } finally {
      await syncErrorView.unmount();
    }

    const persistent: string[] = [];
    const keepView = await renderSolid(() =>
      createComponent(TextEntry, {
        label: 'Keep',
        clearOnSubmit: false,
        onSubmit: value => {
          persistent.push(value);
        },
      }),
    );
    try {
      await keepView.press('hello');
      await keepView.press('\r');
      expect(persistent).toEqual(['hello']);
      expect(keepView.frame()).toContain('Keep: hello▏');
    } finally {
      await keepView.unmount();
    }
  });

  test('supports Unicode grapheme backspace, bracketed paste, Ctrl+V, and Cmd+V', async () => {
    const submitted: string[] = [];
    const view = await renderSolid(() =>
      createComponent(TextEntry, {
        label: 'Input',
        readClipboard: async () => 'clip',
        onSubmit: value => {
          submitted.push(value);
        },
      }),
    );
    try {
      await view.press('cafe\u0301');
      await view.press('\x7f');
      await view.press('\r');
      await view.press('hi👨‍👩‍👧');
      await view.press('\x7f');
      await view.press('\r');
      await view.mockInput.pasteBracketedText('pasted\n');
      await view.flush();
      await view.press('\x16'); // Ctrl+V
      await Bun.sleep(0);
      await view.flush();
      await view.press('\x1b[118;9u'); // Cmd+V
      await Bun.sleep(0);
      await view.flush();
      await view.press('\r');
      expect(submitted).toEqual(['caf', 'hi', 'pastedclipclip']);
    } finally {
      await view.unmount();
    }
  });
});

describe('ListPicker filtering, slash input, Unicode backspace, and paste', () => {
  test('allows typing "/" in settings search after opening search mode and supports Unicode backspace and bracketed paste', async () => {
    const queries: string[] = [];
    const items = [
      {id: 'mcp', label: '/mcp server'},
      {id: 'path', label: '/Users/dev/project'},
      {id: 'emoji', label: 'café 🚀'},
    ];
    const view = await renderSolid(() =>
      createComponent(ListPicker as (props: ListPickerProps<PickerItem>) => ReturnType<typeof ListPicker>, {
        items,
        settingsKeys: true,
        onQueryChange: (q: string) => queries.push(q),
        onSelect: () => {},
      }),
    );
    try {
      await view.press('/');
      expect(queries).toEqual([]);
      expect(view.frame()).toContain('⌕ Search…');

      await view.press('/');
      expect(queries.at(-1)).toBe('/');
      await view.press('Users');
      await view.press('/');
      await view.press('dev');
      expect(queries.at(-1)).toBe('/Users/dev');
      expect(view.frame()).toContain('/Users/dev/project');
      expect(view.frame()).not.toContain('/mcp server');

      await view.press('\x1b');
      expect(queries.at(-1)).toBe('');

      await view.mockInput.pasteBracketedText('/mcp\r\n');
      await view.flush();
      expect(queries.at(-1)).toBe('/mcp');
      expect(view.frame()).toContain('/mcp server');

      await view.press('\x1b');
      await view.press('cafe\u0301');
      await view.press('\x7f');
      expect(queries.at(-1)).toBe('caf');

      await view.press('\x1b');
      await view.press('\x16'); // Ctrl+V must not leak literal "v" into filter
      await view.press('\x1b[118;9u'); // Cmd+V must not leak literal "v" into filter
      expect(view.frame()).not.toContain('⌕ v');
    } finally {
      await view.unmount();
    }
  });
});

describe('Notices timer cleanup behavior', () => {
  test('unrefs auto-dismiss timers while still dismissing notices within an open session', async () => {
    const unrefCalls: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const timeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      const handle = realSetTimeout(fn, delay, ...args);
      const originalUnref = handle.unref?.bind(handle);
      handle.unref = () => {
        unrefCalls.push(delay ?? 0);
        return originalUnref?.() ?? handle;
      };
      return handle;
    }) as typeof setTimeout);

    let state!: ReturnType<typeof useNotices>;
    try {
      const view = await renderSolid(
        () => {
          state = useNotices(3, {durationMs: 40});
          return createComponent(Notices, {
            get notices() {
              return state.notices();
            },
          });
        },
        {client: createClientFixture().client},
      );
      try {
        state.addNotice('Transient alert');
        expect(unrefCalls).toContain(40);
        expect(state.notices()).toHaveLength(1);
        await Bun.sleep(65);
        await view.flush();
        expect(state.notices()).toEqual([]);
      } finally {
        await view.unmount();
      }
    } finally {
      timeoutSpy.mockRestore();
    }
  });
});
