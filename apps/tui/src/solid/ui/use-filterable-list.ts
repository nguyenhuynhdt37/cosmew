import {createMemo, createSignal, type Accessor} from 'solid-js';
import type {Key} from '../../core/hooks/keymap/key';
import {graphemes, safeText} from '../../core/ui/text-layout';

/** Remove the trailing Unicode grapheme cluster so surrogate pairs and combining marks stay intact. */
export function backspaceUnicode(value: string): string {
  if (!value) return '';
  let lastIndex = 0;
  for (const {index} of graphemes.segment(value)) {
    lastIndex = index;
  }
  return value.slice(0, lastIndex);
}

export interface FilterableListOptions<T> {
  items: readonly T[] | ((query: string, filtering: boolean) => readonly T[]);
  match?: (item: T, normalizedQuery: string, filtering: boolean) => boolean;
  pageSize?: number | ((selected: T | undefined) => number);
  initialIndex?: number;
  initialQuery?: string;
  initialFiltering?: boolean;
  maxQueryLength?: number;
}

export interface FilterableListWindow<T> {
  items: readonly T[];
  start: number;
  end: number;
  total: number;
  above: number;
  below: number;
}

export interface FilterableList<T> {
  query: Accessor<string>;
  setQuery: (next: string | ((prev: string) => string)) => void;
  filtering: Accessor<boolean>;
  setFiltering: (next: boolean | ((prev: boolean) => boolean)) => void;
  filtered: Accessor<readonly T[]>;
  index: Accessor<number>;
  setIndex: (next: number | ((prev: number) => number)) => void;
  selected: Accessor<T | undefined>;
  windowed: Accessor<FilterableListWindow<T>>;
  move: (delta: number) => void;
  clamp: () => void;
  backspaceQuery: () => void;
  appendQuery: (input: string) => void;
  clearFilter: () => void;
  handleFilterKey: (input: string, key: Pick<Key, 'backspace' | 'delete'>) => boolean;
}

/** Reactive filtering, clamped selection index, and scrolling window state for dialog lists. */
export function useFilterableList<T>(options: FilterableListOptions<T>): FilterableList<T> {
  const maxQueryLength = Math.max(1, Math.floor(options.maxQueryLength ?? 256));
  const [query, setQuery] = createSignal(options.initialQuery ?? '');
  const [filtering, setFiltering] = createSignal(Boolean(options.initialFiltering));
  const [rawIndex, setRawIndex] = createSignal(Math.max(0, Math.floor(options.initialIndex ?? 0)));

  const resolvedPageSize = (selectedItem: T | undefined) => {
    if (options.pageSize === undefined) return undefined;
    const raw = typeof options.pageSize === 'function' ? options.pageSize(selectedItem) : options.pageSize;
    return Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : undefined;
  };

  const filtered = createMemo<readonly T[]>(() => {
    const rawQuery = query();
    const isFiltering = filtering();
    const list = typeof options.items === 'function' ? options.items(rawQuery, isFiltering) : options.items;
    const q = rawQuery.trim().toLocaleLowerCase();
    const match = options.match;
    if (!match || (!q && !isFiltering)) return list;
    return list.filter(item => match(item, q, isFiltering));
  });

  const maxIndex = () => Math.max(0, filtered().length - 1);
  const index = () => Math.max(0, Math.min(rawIndex(), maxIndex()));

  const setIndex = (next: number | ((prev: number) => number)) => {
    const resolved = typeof next === 'function' ? next(index()) : next;
    const normalized = Number.isFinite(resolved) ? Math.floor(resolved) : 0;
    setRawIndex(Math.max(0, Math.min(normalized, maxIndex())));
  };

  const move = (delta: number) => {
    if (!Number.isFinite(delta)) return;
    setIndex(index() + delta);
  };

  const clamp = () => {
    setRawIndex(index());
  };

  const selected = () => filtered()[index()];

  const windowed = createMemo<FilterableListWindow<T>>(() => {
    const list = filtered();
    const limit = resolvedPageSize(selected());
    if (limit === undefined) {
      return {items: list, start: 0, end: list.length, total: list.length, above: 0, below: 0};
    }
    const start = Math.max(0, index() - limit + 1);
    const end = Math.min(list.length, start + limit);
    return {
      items: list.slice(start, end),
      start,
      end,
      total: list.length,
      above: start,
      below: Math.max(0, list.length - end),
    };
  });

  const backspaceQuery = () => {
    setQuery(prev => backspaceUnicode(prev));
    setIndex(0);
  };

  const appendQuery = (input: string) => {
    const clean = safeText(input).replace(/\n/g, '');
    setQuery(prev => (prev + clean).slice(0, maxQueryLength));
    setIndex(0);
  };

  const clearFilter = () => {
    setFiltering(false);
    setQuery('');
    setIndex(0);
  };

  const handleFilterKey = (input: string, key: Pick<Key, 'backspace' | 'delete'>): boolean => {
    if (key.backspace || key.delete) {
      backspaceQuery();
      return true;
    }
    if (input) {
      appendQuery(input);
      return true;
    }
    return false;
  };

  return {
    query,
    setQuery,
    filtering,
    setFiltering,
    filtered,
    index,
    setIndex,
    selected,
    windowed,
    move,
    clamp,
    backspaceQuery,
    appendQuery,
    clearFilter,
    handleFilterKey,
  };
}
