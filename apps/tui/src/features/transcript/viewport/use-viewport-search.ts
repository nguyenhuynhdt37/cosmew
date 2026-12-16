import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {TranscriptItem} from '../model';
import {buildSearchIndexAsync, findMatchesAsync, searchExcerpt, type SearchIndex, type SearchMatch} from '../search';

export function useViewportSearch(input: {
  sourceItems: Accessor<readonly TranscriptItem[]>;
  width: Accessor<number>;
  detailed: Accessor<boolean>;
  working: Accessor<boolean>;
  onScrollInput: () => (() => void) | undefined;
  onRevealMatch: (found: SearchMatch) => void;
}) {
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [index, setIndex] = createSignal<SearchIndex>([]);
  const [indexedItems, setIndexedItems] = createSignal<readonly TranscriptItem[]>([]);
  const [matchedIndex, setMatchedIndex] = createSignal<SearchIndex>();
  const [matchedQuery, setMatchedQuery] = createSignal('');
  const [building, setBuilding] = createSignal(false);
  const [matches, setMatches] = createSignal<SearchMatch[]>([]);
  const [current, setCurrent] = createSignal(0);

  const validMatches = () =>
    indexedItems() === input.sourceItems() && matchedIndex() === index() && matchedQuery() === query() ? matches() : [];
  const match = () => validMatches()[current()];
  const highlight = createMemo(() => {
    const found = match();
    const item = found && input.sourceItems()[found.itemIndex];
    return found && item
      ? {id: item.id, ...searchExcerpt(index()[found.itemIndex] ?? '', found, input.width())}
      : undefined;
  });

  const cycle = (delta: number) => {
    if (!validMatches().length) return;
    const next = (current() + delta + validMatches().length) % validMatches().length;
    setCurrent(next);
    input.onRevealMatch(validMatches()[next]!);
  };

  let buildGeneration = 0;
  createEffect(() => {
    const refresh = input.onScrollInput();
    if (!refresh || !input.detailed() || !input.working() || (!searching() && !query())) return;
    // Tìm kiếm đang mở vẫn lập chỉ mục văn bản vừa vẽ. Khi tìm kiếm đã đóng thì không
    // bao giờ cần chụp snapshot bản ghi định kỳ.
    const timer = setInterval(refresh, 500);
    onCleanup(() => clearInterval(timer));
  });

  createEffect(() => {
    const items = input.sourceItems();
    const active = searching() || !!query();
    const generation = ++buildGeneration;
    if (!active) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    setBuilding(true);
    void buildSearchIndexAsync(items, controller.signal).then(value => {
      if (value && generation === buildGeneration) {
        setIndex(value);
        setIndexedItems(items);
        setBuilding(false);
      }
    });
  });

  createEffect(() => {
    const values = index();
    const needle = query();
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void findMatchesAsync(values, needle, controller.signal).then(found => {
      if (found && !controller.signal.aborted) {
        setMatchedIndex(values);
        setMatchedQuery(needle);
        setMatches(found);
        setCurrent(0);
        if (found[0]) input.onRevealMatch(found[0]);
      }
    });
  });

  onCleanup(() => {
    buildGeneration++;
  });

  const reset = () => {
    setSearching(false);
    setQuery('');
  };

  return {
    searching,
    setSearching,
    query,
    setQuery,
    index,
    building,
    current,
    validMatches,
    match,
    highlight,
    cycle,
    reset,
  };
}
