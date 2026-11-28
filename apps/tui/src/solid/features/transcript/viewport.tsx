/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {Box, Text, useUiTheme} from '../../ui';
import {createKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {Transcript, PromptAnchors, SearchAnchors, type TranscriptProps, type TranscriptItem} from '.';
import {ActivityNavigation, type ActivityAnchor} from './activity';
import {ScrollCoordinates, rowWithin} from './windowed-rows';
import {DetailedFooter} from './detailed-footer';
import {SearchBar} from './search-bar';
import {TranscriptLegend} from './legend';
import {useBindingLabel} from '../../contexts/keymap';
import {
  buildSearchIndexAsync,
  findMatchesAsync,
  searchStatus,
  type SearchIndex,
  type SearchMatch,
} from '../../../ink/features/transcript/search';
import {
  TRANSCRIPT_ITEM_GAP,
  OVERSCAN_ROWS,
  MIN_VIRTUAL_ITEMS,
  estimatedHeight,
  itemAt,
} from '../../../ink/features/transcript/viewport-logic';
export {TRANSCRIPT_ITEM_GAP} from '../../../ink/features/transcript/viewport-logic';

/** Logical row offsets share Ink's estimates; native measured heights replace them after layout. */
export function useTranscriptViewport(input: {
  items: Accessor<readonly TranscriptItem[]>;
  width: Accessor<number>;
  detailed: Accessor<boolean>;
  rows: Accessor<number | undefined>;
  back: Accessor<number>;
  anchors: ReadonlyMap<string, Renderable>;
  highlightedId?: Accessor<string | undefined>;
  showTurnDuration?: Accessor<boolean>;
}) {
  const [revision, setRevision] = createSignal(0);
  const caches = createMemo(() => {
    input.width();
    input.showTurnDuration?.();
    return [false, true].map(() => ({
      heights: new WeakMap<TranscriptItem, number>(),
      estimates: new WeakMap<TranscriptItem, number>(),
    }));
  });
  const enabled = () => input.rows() !== undefined && input.items().length > MIN_VIRTUAL_ITEMS;
  const offsets = createMemo(() => {
    revision();
    if (!enabled()) return [];
    const {heights, estimates} = caches()[input.detailed() ? 1 : 0]!;
    const values = [0];
    for (const item of input.items()) {
      let estimate = estimates.get(item);
      if (estimate === undefined) {
        estimate = estimatedHeight(item, input.width(), input.detailed());
        estimates.set(item, estimate);
      }
      values.push(values.at(-1)! + (heights.get(item) ?? estimate));
    }
    return values;
  });
  const range = createMemo(() => {
    const values = offsets();
    const total = values.at(-1) ?? 0;
    const bottom = Math.max(1, total - input.back());
    const first = enabled() ? itemAt(values, Math.max(0, bottom - (input.rows() ?? 0) - OVERSCAN_ROWS)) : 0;
    const end = enabled() ? itemAt(values, bottom + OVERSCAN_ROWS - 1) + 1 : input.items().length;
    return {
      first,
      end,
      shown: input.items().slice(first, end),
      before: values[first] ?? 0,
      after: total - (values[end] ?? 0),
    };
  });
  const measure = () => {
    if (!enabled()) return;
    const {heights, estimates} = caches()[input.detailed() ? 1 : 0]!;
    let changed = false;
    for (const item of range().shown) {
      if (item.id === input.highlightedId?.()) continue;
      const node = input.anchors.get(item.id);
      if (!node || node.isDestroyed) continue;
      const height = node.height + TRANSCRIPT_ITEM_GAP;
      if (height <= TRANSCRIPT_ITEM_GAP) continue;
      if ((heights.get(item) ?? estimates.get(item)) !== height) changed = true;
      heights.set(item, height);
    }
    if (changed) setRevision(value => value + 1);
  };
  return {enabled, offsets, range, measure};
}
export interface TranscriptViewportProps extends TranscriptProps {
  rows?: number;
  activityKeys?: boolean;
  children?: JSX.Element;
  onExitDetailed?: () => void;
  onOpenEditor?: () => void;
  onDumpScrollback?: () => void;
  editorName?: string;
}
/** Native sticky scroll, logical placeholders and the detailed viewer share one central keymap. */
export function TranscriptViewport(props: TranscriptViewportProps) {
  const terminal = useTerminalSize();
  const ui = useUiTheme();
  const width = () => props.width ?? terminal().columns;
  const rows = () => Math.max(1, props.rows ?? terminal().rows - 8);
  const sourceItems = createMemo(() => props.items);
  const [leading, setLeading] = createSignal<Renderable>();
  const leadingRows = () => {
    const node = leading();
    return node && !node.isDestroyed ? node.height : 0;
  };
  const [scroll, setScroll] = createSignal<ScrollBoxRenderable>();
  const [top, setTop] = createSignal(0);
  const [viewRows, setViewRows] = createSignal(rows());
  const [back, setBack] = createSignal(0);
  const [showAll, setShowAll] = createSignal(false);
  const [legend, setLegend] = createSignal(false);
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [index, setIndex] = createSignal<SearchIndex>([]);
  const [indexedItems, setIndexedItems] = createSignal<readonly TranscriptItem[]>([]);
  const [matchedIndex, setMatchedIndex] = createSignal<SearchIndex>();
  const [matchedQuery, setMatchedQuery] = createSignal('');
  const [building, setBuilding] = createSignal(false);
  const [matches, setMatches] = createSignal<SearchMatch[]>([]);
  const [current, setCurrent] = createSignal(0);
  const [focused, setFocused] = createSignal<string>();
  const [expanded, setExpanded] = createSignal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const anchors = new Map<string, Renderable>();
  const prompts = new Map<string, Renderable>();
  const activities = new Map<string, ActivityAnchor>();
  const expandHint = useBindingLabel('Transcript', 'transcript:toggleItem');
  const toggle = (itemId: string, id: string) =>
    setExpanded(previous => {
      const next = new Map(previous),
        ids = new Set(next.get(itemId));
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      next.set(itemId, ids);
      setFocused(id);
      return next;
    });
  const validMatches = () =>
    indexedItems() === sourceItems() && matchedIndex() === index() && matchedQuery() === query() ? matches() : [];
  const match = () => validMatches()[current()];
  const highlight = () => {
    const found = match();
    const item = found && sourceItems()[found.itemIndex];
    return found && item
      ? {id: item.id, start: found.start, end: found.end, text: index()[found.itemIndex] ?? ''}
      : undefined;
  };
  const window = useTranscriptViewport({
    items: () => sourceItems(),
    width,
    detailed: () => !!props.detailed,
    rows,
    back,
    anchors,
    highlightedId: () => highlight()?.id,
    showTurnDuration: () => props.showTurnDuration !== false,
  });
  const sync = () => {
    const node = scroll();
    if (!node || node.isDestroyed) return;
    setTop(node.scrollTop);
    setViewRows(node.viewport.height || rows());
    setBack(Math.max(0, node.scrollHeight - node.viewport.height - node.scrollTop));
    window.measure();
  };
  const configure = (node: ScrollBoxRenderable) => {
    setScroll(node);
    node.verticalScrollBar.onChange = sync;
    node.content.onSizeChange = sync;
    node.viewport.onSizeChange = sync;
    node.afterLayout(sync);
  };
  const move = (delta: number) => {
    scroll()?.scrollBy(delta);
    sync();
  };
  const bottom = () => {
    scroll()?.scrollTo(Infinity);
    setBack(0);
    sync();
  };
  const jump = (itemIndex: number) => {
    const item = sourceItems()[itemIndex];
    if (!item) return;
    const node = anchors.get(item.id);
    if (node && !node.isDestroyed && scroll()) scroll()!.scrollTo(rowWithin(node, scroll()!.content));
    else scroll()?.scrollTo((window.offsets()[itemIndex] ?? 0) + leadingRows());
    sync();
    scroll()?.afterLayout(() => {
      const fresh = anchors.get(item.id);
      if (fresh && !fresh.isDestroyed && scroll()) scroll()!.scrollTo(rowWithin(fresh, scroll()!.content));
      sync();
    });
  };
  const prompt = (delta: number) => {
    const positions = sourceItems().flatMap((item, at) => (item.role === 'user' ? [at] : []));
    const y = (at: number) => {
      const node = prompts.get(sourceItems()[at]!.id);
      const root = scroll()?.content;
      return node && root ? rowWithin(node, root) : (window.offsets()[at] ?? 0) + leadingRows();
    };
    const next = delta < 0 ? positions.filter(at => y(at) < top() - 1).at(-1) : positions.find(at => y(at) > top() + 1);
    if (next !== undefined) jump(next);
  };
  const cycle = (delta: number) => {
    if (!validMatches().length) return;
    const next = (current() + delta + validMatches().length) % validMatches().length;
    setCurrent(next);
    jump(validMatches()[next]!.itemIndex);
  };
  let buildGeneration = 0;
  createEffect(() => {
    const items = sourceItems(),
      active = searching() || !!query();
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
    const values = index(),
      needle = query();
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    void findMatchesAsync(values, needle, controller.signal).then(found => {
      if (found && !controller.signal.aborted) {
        setMatchedIndex(values);
        setMatchedQuery(needle);
        setMatches(found);
        setCurrent(0);
        if (found[0]) jump(found[0].itemIndex);
      }
    });
  });
  createEffect(() => {
    sourceItems();
    props.detailed;
    window.range();
    scroll()?.afterLayout(sync);
  });
  onCleanup(() => {
    buildGeneration++;
    anchors.clear();
    prompts.clear();
    activities.clear();
  });
  const active = () => props.isActive !== false && !searching();
  createKeybindings(
    {
      Scroll: {
        'scroll:lineUp': () => move(-1),
        'scroll:lineDown': () => move(1),
        'scroll:pageUp': () => move(-Math.max(1, Math.floor(viewRows() / 2))),
        'scroll:pageDown': () => move(Math.max(1, Math.floor(viewRows() / 2))),
        'scroll:top': () => {
          scroll()?.scrollTo(0);
          sync();
        },
        'scroll:bottom': bottom,
      },
    },
    {isActive: active},
  );
  createKeybindings(
    {
      Transcript: {
        'scroll:lineUp': () => move(-1),
        'scroll:lineDown': () => move(1),
        'scroll:halfPageUp': () => move(-Math.floor(viewRows() / 2)),
        'scroll:halfPageDown': () => move(Math.floor(viewRows() / 2)),
        'scroll:fullPageUp': () => move(-viewRows()),
        'scroll:fullPageDown': () => move(viewRows()),
        'scroll:top': () => {
          scroll()?.scrollTo(0);
          sync();
        },
        'scroll:bottom': bottom,
        'transcript:toggleShowAll': () => setShowAll(value => !value),
        'transcript:help': () => setLegend(value => !value),
        'transcript:exit': () => {
          if (legend()) setLegend(false);
          else props.onExitDetailed?.();
        },
        'transcript:search': () => setSearching(true),
        'transcript:nextMatch': () => cycle(1),
        'transcript:previousMatch': () => cycle(-1),
        'transcript:previousPrompt': () => prompt(-1),
        'transcript:nextPrompt': () => prompt(1),
        'transcript:openEditor': () => props.onOpenEditor?.(),
        'transcript:dumpScrollback': () => props.onDumpScrollback?.(),
      },
    },
    {isActive: () => active() && !!props.detailed},
  );
  createKeybindings(
    {
      Transcript: {
        'transcript:focusPrevious': () => focusActivity(-1),
        'transcript:focusNext': () => focusActivity(1),
        'transcript:toggleItem': () => {
          const id = focused();
          const item = id && activities.get(id)?.itemId;
          if (item && id) toggle(item, id);
        },
      },
    },
    {isActive: () => active() && props.activityKeys !== false},
  );
  const focusActivity = (delta: number) => {
    const root = scroll()?.content;
    const order = [...activities]
      .map(([id, entry]) => ({id, node: entry.node, row: root ? rowWithin(entry.node, root) : 0}))
      .sort((a, b) => a.row - b.row);
    const index = order.findIndex(entry => entry.id === focused());
    const current = order[index];
    const inView = (row: number) => row >= top() && row < top() + viewRows();
    const target =
      current && inView(current.row)
        ? order[index + delta]
        : delta < 0
          ? order.findLast(entry => inView(entry.row))
          : order.find(entry => inView(entry.row));
    if (!target) return;
    setFocused(target.id);
    const node = activities.get(target.id)?.node;
    const content = scroll()?.content;
    if (node && !node.isDestroyed && content) {
      const y = rowWithin(node, content);
      if (y < top()) scroll()?.scrollTo(y);
      else if (y + node.height > top() + viewRows()) scroll()?.scrollTo(Math.max(0, y - viewRows() + 2));
    }

    sync();
  };
  return (
    <Box flexDirection="column" width={width()} height={props.rows} flexGrow={1} minHeight={1}>
      <Box flexDirection="column" flexGrow={1} minHeight={1}>
        <scrollbox
          ref={configure}
          flexGrow={1}
          minHeight={1}
          scrollX={false}
          scrollY
          stickyScroll
          stickyStart="bottom"
          focused={false}
          verticalScrollbarOptions={{visible: false}}
          horizontalScrollbarOptions={{visible: false}}
          contentOptions={{flexDirection: 'column', flexShrink: 0}}
        >
          <ScrollCoordinates.Provider value={{topRow: top, viewRows, content: () => scroll()?.content}}>
            <PromptAnchors.Provider value={prompts}>
              <SearchAnchors.Provider value={anchors}>
                <ActivityNavigation.Provider
                  value={{
                    anchors: activities,
                    toggle,
                    get expandHint() {
                      return `(${expandHint()} to expand)`;
                    },
                  }}
                >
                  {props.children ? (
                    <Box ref={setLeading} flexDirection="column" flexShrink={0}>
                      {props.children}
                    </Box>
                  ) : null}
                  {window.range().before > 0 ? <Box height={window.range().before} flexShrink={0} /> : null}
                  <Transcript
                    {...props}
                    items={window.range().shown}
                    width={width()}
                    bounded
                    virtualScroll
                    isActive={false}
                    showAll={showAll()}
                    focusedId={focused()}
                    expandedByItem={expanded()}
                    searchMatch={highlight()}
                  />
                  {window.range().after > 0 ? <Box height={window.range().after} flexShrink={0} /> : null}
                </ActivityNavigation.Provider>
              </SearchAnchors.Provider>
            </PromptAnchors.Provider>
          </ScrollCoordinates.Provider>
        </scrollbox>
        {back() > 0 ? (
          <Box position="absolute" bottom={0} left={0} width="100%" justifyContent="center" onMouseUp={bottom}>
            <Text inverse color={ui.color('dim')}>
              {' Jump to bottom · fn+↓ to scroll '}
            </Text>
          </Box>
        ) : null}
      </Box>
      {props.detailed ? (
        searching() ? (
          <SearchBar
            width={width()}
            query={query()}
            onChange={setQuery}
            count={validMatches().length}
            badge={searchStatus({
              building: building(),
              query: query(),
              count: validMatches().length,
              current: current() + 1,
            })}
            onClose={keep => {
              setSearching(false);
              if (!keep) setQuery('');
            }}
          />
        ) : legend() ? (
          <TranscriptLegend width={width()} editorName={props.editorName} />
        ) : (
          <DetailedFooter
            width={width()}
            editorName={props.editorName}
            showingAll={showAll()}
            searchActive={!!query()}
            badge={
              query()
                ? (searchStatus({
                    building: building(),
                    query: query(),
                    count: validMatches().length,
                    current: current() + 1,
                  }) ?? undefined)
                : undefined
            }
          />
        )
      ) : null}
    </Box>
  );
}
