import {describe, expect, test} from 'bun:test';
import {createComponent, createComputed, createRoot, createSignal} from 'solid-js';
import {ThemeEngine} from '../../theme/engine';
import {useOverlay} from '../../contexts/overlay';
import {createKeybindings} from '../../contexts/keymap';
import {renderSolid} from '../../testing/render-solid';
import {Box, Text} from '../primitives/primitives';
import {DialogBody, DialogFrame, LiveDialog} from './dialog-layout';
import {ListPicker, type PickerItem} from '../input/list-picker';
import {PanelTabs} from '../layout/panel-tabs';
import {Detail, PickerDialog, TextEntry} from './picker-dialog';
import {SearchBox} from '../input/search-box';
import {createDialogStack} from './dialog-stack';
import {
  applyCursorEditKey as applyReexportedCursorEditKey,
  deleteWordAtCursor as deleteReexportedWordAtCursor,
} from '../input/text-cursor';
import {applyCursorEditKey, deleteWordAtCursor, sliceCursorWindow, snapCursor} from '../input/text-cursor';
import {backspaceUnicode, useFilterableList} from '../input/use-filterable-list';
import type {Key} from '../../platform/input/opentui-key';

describe('createDialogStack', () => {
  test('tracks initial step, push, pop, replace, reset, and Escape back behavior', () => {
    createRoot(dispose => {
      try {
        const stack = createDialogStack<'root' | 'detail' | 'confirm' | 'custom'>('root');
        const observed: string[] = [];
        createComputed(() => {
          observed.push(`${stack.current()}:${stack.depth()}:${stack.canPop()}`);
        });

        expect(stack.current()).toBe('root');
        expect(stack.stack()).toEqual(['root']);
        expect(stack.depth()).toBe(1);
        expect(stack.canPop()).toBe(false);
        expect(stack.pop()).toBeUndefined();

        stack.push('detail');
        expect(stack.current()).toBe('detail');
        expect(stack.stack()).toEqual(['root', 'detail']);
        expect(stack.depth()).toBe(2);
        expect(stack.canPop()).toBe(true);

        stack.replace('confirm');
        expect(stack.current()).toBe('confirm');
        expect(stack.stack()).toEqual(['root', 'confirm']);
        expect(stack.depth()).toBe(2);

        let closed = 0;
        expect(
          stack.back(() => {
            closed++;
          }),
        ).toBe(true);
        expect(closed).toBe(0);
        expect(stack.current()).toBe('root');
        expect(stack.canPop()).toBe(false);

        expect(
          stack.back(() => {
            closed++;
          }),
        ).toBe(false);
        expect(closed).toBe(1);

        stack.push('detail');
        stack.push('confirm');
        stack.reset('custom');
        expect(stack.stack()).toEqual(['custom']);
        expect(stack.current()).toBe('custom');

        stack.reset();
        expect(stack.stack()).toEqual(['root']);
        expect(observed.length).toBeGreaterThan(1);
      } finally {
        dispose();
      }
    });
  });

  test('supports object step payloads and keeps base stack intact on replace', () => {
    createRoot(dispose => {
      try {
        type Step = {kind: 'list'} | {kind: 'browse'; name: string};
        const stack = createDialogStack<Step>({kind: 'list'});
        stack.push({kind: 'browse', name: 'first'});
        stack.replace({kind: 'browse', name: 'second'});
        expect(stack.depth()).toBe(2);
        expect(stack.current()).toEqual({kind: 'browse', name: 'second'});
        expect(stack.pop()).toEqual({kind: 'browse', name: 'second'});
        expect(stack.current()).toEqual({kind: 'list'});
      } finally {
        dispose();
      }
    });
  });
});

describe('backspaceUnicode', () => {
  test('removes whole Unicode grapheme clusters instead of splitting surrogate pairs or combining marks', () => {
    expect(backspaceUnicode('')).toBe('');
    expect(backspaceUnicode('abc')).toBe('ab');
    expect(backspaceUnicode('a🚀')).toBe('a');
    expect(backspaceUnicode('hi👨‍👩‍👧')).toBe('hi');
    expect(backspaceUnicode('cafe\u0301')).toBe('caf');
    expect(backspaceUnicode('e\u0301')).toBe('');
  });
});

describe('useFilterableList', () => {
  test('filters items, moves and clamps selection, and computes scrolling windows', () => {
    createRoot(dispose => {
      try {
        const [items, setItems] = createSignal([
          {id: '1', name: 'Alpha'},
          {id: '2', name: 'Beta'},
          {id: '3', name: 'Gamma'},
          {id: '4', name: 'Delta'},
          {id: '5', name: 'Epsilon'},
        ]);
        const [pageSize, setPageSize] = createSignal(3);

        const list = useFilterableList({
          items,
          match: (item, q) => item.name.toLocaleLowerCase().includes(q),
          pageSize,
          initialIndex: 1,
        });

        expect(list.index()).toBe(1);
        expect(list.selected()?.id).toBe('2');
        expect(list.windowed()).toEqual({
          items: items().slice(0, 3),
          start: 0,
          end: 3,
          total: 5,
          above: 0,
          below: 2,
        });

        list.move(2);
        expect(list.index()).toBe(3);
        expect(list.selected()?.id).toBe('4');
        expect(list.windowed()).toEqual({
          items: items().slice(1, 4),
          start: 1,
          end: 4,
          total: 5,
          above: 1,
          below: 1,
        });

        list.move(10);
        expect(list.index()).toBe(4);
        expect(list.windowed()).toEqual({
          items: items().slice(2, 5),
          start: 2,
          end: 5,
          total: 5,
          above: 2,
          below: 0,
        });

        // Shrinking the item list clamps index; clamp() locks rawIndex to the shrunk bound.
        setItems(prev => prev.slice(0, 2));
        expect(list.index()).toBe(1);
        list.clamp();
        setItems([
          {id: '1', name: 'Alpha'},
          {id: '2', name: 'Beta'},
          {id: '3', name: 'Gamma'},
          {id: '4', name: 'Delta'},
        ]);
        expect(list.index()).toBe(1);

        // Resizing pageSize updates the visible window dynamically.
        setPageSize(2);
        list.setIndex(3);
        expect(list.windowed().items.map(item => item.id)).toEqual(['3', '4']);
        expect(list.windowed().above).toBe(2);
        expect(list.windowed().below).toBe(0);

        // Filtering resets selection cleanly and handles empty matches.
        list.setFiltering(true);
        list.setQuery('ta');
        list.setIndex(0);
        expect(list.filtered().map(item => item.name)).toEqual(['Beta', 'Delta']);
        expect(list.selected()?.name).toBe('Beta');

        list.setQuery('zzz');
        expect(list.filtered()).toEqual([]);
        expect(list.selected()).toBeUndefined();
        expect(list.index()).toBe(0);
        expect(list.windowed()).toEqual({items: [], start: 0, end: 0, total: 0, above: 0, below: 0});
      } finally {
        dispose();
      }
    });
  });

  test('handles Unicode filter typing, backspace, sanitization, and clearing', () => {
    createRoot(dispose => {
      try {
        const list = useFilterableList({
          items: [{name: 'a🚀'}, {name: 'ab'}],
          match: (item, q) => item.name.includes(q),
        });

        list.setFiltering(true);
        expect(list.handleFilterKey('a🚀\n', {backspace: false, delete: false})).toBe(true);
        expect(list.query()).toBe('a🚀');
        expect(list.filtered().map(i => i.name)).toEqual(['a🚀']);

        expect(list.handleFilterKey('', {backspace: true, delete: false})).toBe(true);
        expect(list.query()).toBe('a');
        expect(list.filtered().map(i => i.name)).toEqual(['a🚀', 'ab']);

        expect(list.handleFilterKey('\x1b[31mb', {backspace: false, delete: false})).toBe(true);
        expect(list.query()).toBe('ab');

        list.clearFilter();
        expect(list.filtering()).toBe(false);
        expect(list.query()).toBe('');
        expect(list.index()).toBe(0);
      } finally {
        dispose();
      }
    });
  });

  test('passes filtering flag to match callback so action rows can hide during active filter mode', () => {
    createRoot(dispose => {
      try {
        type Row = {kind: 'item'; label: string} | {kind: 'action'; label: string};
        const rows: Row[] = [
          {kind: 'item', label: 'alpha'},
          {kind: 'action', label: 'Install…'},
        ];
        const list = useFilterableList({
          items: rows,
          match: (row, q, isFiltering) => (row.kind === 'item' ? !q || row.label.includes(q) : !q && !isFiltering),
        });

        expect(list.filtered()).toHaveLength(2);
        list.setFiltering(true);
        expect(list.filtered()).toEqual([{kind: 'item', label: 'alpha'}]);
        list.clearFilter();
        expect(list.filtered()).toHaveLength(2);
      } finally {
        dispose();
      }
    });
  });
});

function baseKey(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    home: false,
    end: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    super: false,
    hyper: false,
    capsLock: false,
    numLock: false,
    ...overrides,
  };
}

describe('text-cursor readline shortcuts and grapheme safety', () => {
  test('re-exports text-cursor helpers from features/question/text-cursor', () => {
    expect(applyReexportedCursorEditKey).toBe(applyCursorEditKey);
    expect(deleteReexportedWordAtCursor).toBe(deleteWordAtCursor);
  });

  test('supports Ctrl+A, Ctrl+E, Ctrl+U, Ctrl+K, Ctrl+W, Alt+Backspace, and paste shortcut', () => {
    let pastes = 0;
    const paste = () => {
      pastes++;
    };

    expect(applyCursorEditKey({text: 'hello world', cursor: 5}, 'a', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: {text: 'hello world', cursor: 0},
    });
    expect(applyCursorEditKey({text: 'hello world', cursor: 2}, 'e', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: {text: 'hello world', cursor: 11},
    });
    expect(applyCursorEditKey({text: 'hello world', cursor: 6}, 'u', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: {text: 'world', cursor: 0},
    });
    expect(applyCursorEditKey({text: 'hello', cursor: 0}, 'u', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: undefined,
    });
    expect(applyCursorEditKey({text: 'hello world', cursor: 5}, 'k', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: {text: 'hello', cursor: 5},
    });
    expect(applyCursorEditKey({text: 'hello', cursor: 5}, 'k', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: undefined,
    });

    // Ctrl+W and Alt+Backspace remove trailing whitespace + word without splitting graphemes.
    expect(applyCursorEditKey({text: 'alpha beta  ', cursor: 12}, 'w', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: {text: 'alpha ', cursor: 6},
    });
    const emojiSample = 'hi👨‍👩‍👧 test';
    expect(
      applyCursorEditKey(
        {text: emojiSample, cursor: emojiSample.length},
        '',
        baseKey({meta: true, backspace: true}),
        100,
        paste,
      ),
    ).toEqual({
      handled: true,
      next: {text: 'hi👨‍👩‍👧 ', cursor: 'hi👨‍👩‍👧 '.length},
    });
    expect(applyCursorEditKey({text: 'hi👨‍👩‍👧 ', cursor: 'hi👨‍👩‍👧 '.length}, 'w', baseKey({ctrl: true}), 100, paste)).toEqual(
      {
        handled: true,
        next: {text: 'hi', cursor: 2},
      },
    );
    const nfd = 'cha\u0300o tie\u0302\u0301ng';
    expect(applyCursorEditKey({text: nfd, cursor: nfd.length}, 'w', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: {text: 'cha\u0300o ', cursor: 'cha\u0300o '.length},
    });
    expect(applyCursorEditKey({text: 'foo/bar', cursor: 7}, 'w', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
      next: {text: 'foo/', cursor: 4},
    });

    expect(applyCursorEditKey({text: 'ab', cursor: 1}, 'v', baseKey({ctrl: true}), 100, paste)).toEqual({
      handled: true,
    });
    expect(pastes).toBe(1);
    expect(snapCursor('e\u0301', 1)).toBe(0);
    expect(sliceCursorWindow('abcdefghij', 9, 6)).toContain('▏');
  });
});

describe('DialogBody scroll paging and position hint', () => {
  test('pages with 1-line overlap and reports accurate above/below scroll hints', async () => {
    const view = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 7,
          get children() {
            return createComponent(DialogFrame, {
              width: 50,
              header: {title: 'Scrollable'},
              get body() {
                return createComponent(DialogBody, {
                  get children() {
                    return Array.from({length: 9}, (_, i) => createComponent(Text, {children: `line-${i + 1}`}));
                  },
                });
              },
            });
          },
        }),
      {width: 50, rows: 10},
    );
    try {
      expect(view.frame()).toContain('line-1');
      expect(view.frame()).toContain('line-3');
      expect(view.frame()).toContain('+6 more lines · PgUp/PgDn');

      // visible = 3 -> pageDown steps by 2, keeping line-3 as the 1-line overlap.
      await view.press('\x1b[6~');
      expect(view.frame()).toContain('line-3');
      expect(view.frame()).toContain('line-5');
      expect(view.frame()).toContain('↑ 2 above · +4 more lines · PgUp/PgDn');

      await view.press('\x1b[6~');
      await view.press('\x1b[6~');
      expect(view.frame()).toContain('line-9');
      expect(view.frame()).toContain('↑ 6 more lines above · PgUp/PgDn');

      await view.press('\x1b[5~');
      expect(view.frame()).toContain('line-5');
      expect(view.frame()).toContain('line-7');
      expect(view.frame()).toContain('↑ 4 above · +2 more lines · PgUp/PgDn');
    } finally {
      await view.unmount();
    }
  });
});

describe('ListPicker filtering, Esc clear, compact layout, and settingsKeys search state', () => {
  test('Esc clears active filter and updates hint dynamically before closing dialog', async () => {
    let cancels = 0;
    const view = await renderSolid(
      () =>
        createComponent(ListPicker, {
          items: [
            {id: 'a', label: 'Alpha'},
            {id: 'b', label: 'Beta'},
          ],
          onSelect: () => {},
          onCancel: () => cancels++,
        }),
      {width: 70, rows: 20},
    );
    try {
      expect(view.frame()).toContain('Esc to close');
      await view.press('Beta');
      expect(view.frame()).toContain('Esc clear');
      expect(view.frame()).not.toContain('Esc to close');

      await view.press('\x1b');
      expect(cancels).toBe(0);
      expect(view.frame()).toContain('Alpha');
      expect(view.frame()).toContain('Esc to close');

      await view.press('\x1b');
      expect(cancels).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('Esc clears filter even when ListPicker relies on a parent select:cancel handler', async () => {
    let parentClosed = 0;
    const view = await renderSolid(
      () => {
        createKeybindings({
          Select: {
            'select:cancel': () => {
              parentClosed++;
            },
          },
        });
        return createComponent(ListPicker, {
          items: [
            {id: 'a', label: 'Alpha'},
            {id: 'b', label: 'Beta'},
          ],
          onSelect: () => {},
        });
      },
      {width: 70, rows: 20},
    );
    try {
      await view.press('Beta');
      await view.press('\x1b');
      expect(parentClosed).toBe(0);
      expect(view.frame()).toContain('Alpha');

      await view.press('\x1b');
      expect(parentClosed).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('compact mode renders inline description under highlighted row, foreground active query, and fits 40x15', async () => {
    const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await engine.setTheme('dark');
    const tokens = engine.getActiveTokens();
    const items = Array.from({length: 12}, (_, i) => ({
      id: `item-${i}`,
      label: `Item ${i + 1}`,
      description: `Detail ${i + 1}`,
    }));
    const view = await renderSolid(
      () =>
        createComponent(LiveDialog, {
          rows: 15,
          get children() {
            return createComponent(PickerDialog, {
              title: 'Compact Picker',
              width: 40,
              items,
              onSelect: () => {},
            });
          },
        }),
      {themeEngine: engine, width: 40, rows: 15},
    );
    try {
      const lines = view.frame().split('\n');
      expect(lines.length).toBeLessThanOrEqual(15);
      const selectedIdx = lines.findIndex(line => line.includes('❯ Item 1'));
      expect(selectedIdx).toBeGreaterThan(0);
      expect(lines[selectedIdx + 1]?.trim()).toBe('Detail 1');

      await view.press('Item 2');
      const filtered = view.frame();
      expect(filtered).toContain('⌕ Item 2▏');
      expect(filtered).toContain('Esc clear');
      const spans = view.captureSpans().lines.flatMap(line => line.spans);
      const querySpan = spans.find(span => span.text.includes('Item 2'));
      expect(querySpan).toBeDefined();
      const hex =
        '#' +
        querySpan!.fg
          .toInts()
          .slice(0, 3)
          .map(v => v.toString(16).padStart(2, '0'))
          .join('');
      expect(hex).toBe(tokens.foreground.toLowerCase());
    } finally {
      await view.unmount();
    }
  });

  test('settingsKeys shows unfocused placeholder initially and activates search on click', async () => {
    const selected: string[] = [];
    const view = await renderSolid(
      () =>
        createComponent(ListPicker<PickerItem>, {
          settingsKeys: true,
          items: [
            {id: 'a', label: 'Alpha setting'},
            {id: 'b', label: 'Beta setting'},
          ],
          placeholder: 'Search settings…',
          showSearch: true,
          onSelect: item => selected.push(item.id),
        }),
      {width: 60, rows: 20},
    );
    try {
      expect(view.frame()).toContain('⌕ Press / to filter…');
      const searchRow = view
        .frame()
        .split('\n')
        .findIndex(line => line.includes('Press / to filter…'));
      expect(searchRow).toBeGreaterThanOrEqual(0);
      await view.mockMouse.click(4, searchRow);
      await view.flush();
      expect(view.frame()).toContain('⌕ Search settings…');

      // Once searching is active via click, space types into the filter instead of toggling the item.
      await view.press(' ');
      expect(selected).toEqual([]);
      expect(view.frame()).toContain('⌕  ▏');

      await view.press('\x1b');
      expect(view.frame()).toContain('⌕ Press / to filter…');
    } finally {
      await view.unmount();
    }
  });
});

describe('PickerDialog rememberSelection, TextEntry, Detail, SearchBox, and PanelTabs', () => {
  test('rememberSelection=false and initialItem="cancel" never read or write router.selections', async () => {
    const [mode, setMode] = createSignal<'explicit-false' | 'initial-cancel'>('explicit-false');
    let routerRef!: ReturnType<typeof useOverlay>;
    function Probe() {
      const router = useOverlay();
      routerRef = router;
      router.selections.set('Confirm delete', 'delete');
      router.selections.set('Confirm switch', 'confirm');
      return createComponent(PickerDialog<PickerItem>, {
        get title() {
          return mode() === 'explicit-false' ? 'Confirm delete' : 'Confirm switch';
        },
        get rememberSelection() {
          return mode() === 'explicit-false' ? false : undefined;
        },
        get initialItem() {
          return mode() === 'initial-cancel' ? 'cancel' : undefined;
        },
        get items() {
          return mode() === 'explicit-false'
            ? [
                {id: 'keep', label: 'Keep'},
                {id: 'delete', label: 'Delete'},
              ]
            : [
                {id: 'confirm', label: 'Confirm'},
                {id: 'cancel', label: 'Cancel'},
              ];
        },
        onSelect: () => {},
      });
    }
    const view = await renderSolid(() => createComponent(Probe, {}), {width: 60, rows: 20});
    try {
      expect(view.frame()).toContain('❯ Keep');
      await view.press('\x1b[B');
      expect(view.frame()).toContain('❯ Delete');
      expect(routerRef.selections.get('Confirm delete')).toBe('delete');

      setMode('initial-cancel');
      await view.flush();
      expect(view.frame()).toContain('❯ Cancel');
      await view.press('\x1b[A');
      expect(view.frame()).toContain('❯ Confirm');
      expect(routerRef.selections.get('Confirm switch')).toBe('confirm');
    } finally {
      await view.unmount();
    }
  });

  test('TextEntry supports isActive=false, cursor navigation/readline keys, and error-colored empty validation', async () => {
    const [active, setActive] = createSignal(false);
    let cancels = 0;
    const submitted: string[] = [];
    const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await engine.setTheme('dark');
    const tokens = engine.getActiveTokens();
    const view = await renderSolid(
      () =>
        createComponent(TextEntry, {
          label: 'Name',
          get isActive() {
            return active();
          },
          validate: value => (!value.trim() ? 'Value is required' : undefined),
          onCancel: () => cancels++,
          onSubmit: value => submitted.push(value),
        }),
      {themeEngine: engine, width: 60, rows: 10},
    );
    try {
      await view.press('ignored');
      await view.press('\x1b');
      expect(cancels).toBe(0);
      expect(view.frame()).toContain('Name: ▏');

      setActive(true);
      await view.flush();
      await view.press('\r');
      expect(submitted).toEqual([]);
      expect(view.frame()).toContain('Value is required');
      const errorSpan = view
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(span => span.text.includes('Value is required'));
      expect(errorSpan).toBeDefined();
      const errHex =
        '#' +
        errorSpan!.fg
          .toInts()
          .slice(0, 3)
          .map(v => v.toString(16).padStart(2, '0'))
          .join('');
      expect(errHex).toBe(tokens.error.toLowerCase());

      await view.press('hello world');
      await view.press('\x01'); // Ctrl+A
      await view.press('say ');
      expect(view.frame()).toContain('Name: say ▏hello world');
      await view.press('\x05'); // Ctrl+E
      await view.press('\x17'); // Ctrl+W
      expect(view.frame()).toContain('Name: say hello ▏');
      await view.press('\x15'); // Ctrl+U
      expect(view.frame()).toContain('Name: ▏');
      await view.press('abc');
      await view.press('\x01');
      await view.press('\x0b'); // Ctrl+K
      expect(view.frame()).toContain('Name: ▏');
    } finally {
      await view.unmount();
    }
  });

  test('Detail supports PageUp, PageDown, Home, End, and renders KeyHint footer', async () => {
    const view = await renderSolid(
      () =>
        createComponent(Detail, {
          text: 'r1\nr2\nr3\nr4\nr5',
          visibleRows: 3,
          onBack: () => {},
        }),
      {width: 60, rows: 10},
    );
    try {
      expect(view.frame()).toContain('1–3/5');
      expect(view.frame()).toContain('↑/↓ · PgUp/PgDn · Home/End · Enter back');

      await view.press('\x1b[6~'); // PgDn (overlap 1 row -> steps by 2)
      expect(view.frame()).toContain('3–5/5');
      await view.press('\x1b[H'); // Home
      expect(view.frame()).toContain('1–3/5');
      await view.press('\x1b[F'); // End
      expect(view.frame()).toContain('3–5/5');
      await view.press('\x1b[5~'); // PgUp
      expect(view.frame()).toContain('1–3/5');
    } finally {
      await view.unmount();
    }
  });

  test('PanelTabs wraps selected tab in brackets only when NO_COLOR and SearchBox supports mutedBorder and onClick', async () => {
    let clicked = 0;
    const noColor = await renderSolid(
      () =>
        createComponent(Box, {
          flexDirection: 'column',
          get children() {
            return [
              createComponent(PanelTabs, {
                title: 'Settings',
                tabs: ['Status', 'Config', 'Usage'],
                selected: 'Config',
              }),
              createComponent(SearchBox, {
                width: 30,
                mutedBorder: true,
                onClick: () => clicked++,
              }),
            ];
          },
        }),
      {width: 80, rows: 10},
    );
    try {
      expect(noColor.frame()).toContain('Settings  Status  [Config]  Usage');
      await noColor.mockMouse.click(4, 2);
      await noColor.flush();
      expect(clicked).toBe(1);
    } finally {
      await noColor.unmount();
    }

    const colorEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await colorEngine.setTheme('dark');
    const colored = await renderSolid(
      () =>
        createComponent(PanelTabs, {
          title: 'Settings',
          tabs: ['Status', 'Config', 'Usage'],
          selected: 'Config',
        }),
      {themeEngine: colorEngine, width: 80, rows: 10},
    );
    try {
      expect(colored.frame()).toBe('Settings  Status   Config   Usage');
    } finally {
      await colored.unmount();
    }
  });
});
