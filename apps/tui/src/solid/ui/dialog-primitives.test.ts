import {describe, expect, test} from 'bun:test';
import {createComputed, createRoot, createSignal} from 'solid-js';
import {createDialogStack} from './dialog-stack';
import {backspaceUnicode, useFilterableList} from './use-filterable-list';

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
