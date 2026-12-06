/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onCleanup, useContext, For} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {createKeybindings, useBindingLabel, useKeymap} from '../../contexts/keymap';
import {keyLabels} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {Box, Text} from '../../ui';
import {rowWithin} from './windowed-rows';
import type {TranscriptItem as Item} from '../../../core/features/transcript/logic';
import {activityIds, liveTail, formatClock} from '../../../core/features/transcript/presentation';
import {DETAILED_RECENT_LIMIT} from '../../../core/features/transcript/show-all';
import {createTranscriptItems} from './item-store';
import type {TranscriptTailSource} from './use-transcript';
import {TranscriptComputations, TranscriptToggleKey} from './contexts';
import {TranscriptItem} from './transcript-item';

export {TranscriptComputations, SearchAnchors, TranscriptMeasurements, PromptAnchors} from './contexts';
export {rowWithin};
export {activityIds, liveTail, formatClock};
export * from '../../../core/features/transcript/logic';
export * from '../../../core/features/transcript/summary';
export type TranscriptItem = Item;
export * from './use-transcript';
export {ToolDot} from './tool-entry';
export {UserMessage, type UserMessageProps} from './user-message';
export {TranscriptItem, type TranscriptItemProps} from './transcript-item';

export function useDetailedTranscript(initial = false) {
  const [detailed, setDetailed] = createSignal(initial);
  return {
    get detailed() {
      return detailed();
    },
    setDetailed,
    toggleDetailed: () => setDetailed(value => !value),
  };
}

export interface TranscriptProps {
  items: readonly Item[];
  width?: number;
  isActive?: boolean;
  liveItems?: number;
  /** Change on session/reset; Static is append-only. */
  historyKey?: string;
  focusedId?: string;
  onFocusChange?: (id: string) => void;
  expandedByItem?: ReadonlyMap<string, ReadonlySet<string>>;
  animate?: boolean;
  /** Explicit bounded history inspection: 0 = newest page, disables Static. */
  historyOffset?: number;
  /**
   * Render every passed item in the live tree. IntegratedShell owns the single Static
   * transcript and passes only its live items here, so this path must not archive them.
   */
  bounded?: boolean;
  liveRows?: number;
  showSpinner?: boolean;
  tailStream?: TranscriptTailSource;
  /** Ctrl+O detailed transcript (see `useDetailedTranscript`). */
  detailed?: boolean;
  /** User `verbose` preference: expands tool output in normal view while keeping the composer visible. */
  verbose?: boolean;
  showTurnDuration?: boolean;
  showAll?: boolean;
  /** Virtual history owns its window and disables the legacy show-all window (B4/B7). */
  virtualScroll?: boolean;
  searchMatch?: {id: string; start: number; end: number; text: string};
  searchQuery?: string;
  model?: string;
  formatTime?: (ms: number) => string;
}

/** Native history is retained by the scroll viewport; settled rows are never printed to stdout. */
export function Transcript(props: TranscriptProps) {
  const terminal = useTerminalSize();
  const [localFocus, setFocus] = createSignal<string>();
  const [expandedIds, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [keymap, setKeymap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setKeymap(keymapStore.get())));
  const store = createTranscriptItems(() => props.items);
  const live = createMemo(() => {
    const all = store.ids();
    if (props.historyOffset === undefined) {
      const running = all.findIndex(id => store.active(id));
      const split = Math.min(
        Math.max(0, all.length - Math.max(1, props.liveItems ?? 8)),
        running < 0 ? all.length : running,
      );
      return all.slice(split);
    }
    const end = Math.max(0, all.length - Math.max(0, props.historyOffset));
    return all.slice(Math.max(0, end - Math.max(1, props.liveItems ?? 8)), end);
  });
  const ids = createMemo(() => (props.isActive ? live().flatMap(id => store.activities(id)) : []), undefined, {
    equals: (a, b) => a.length === b.length && a.every((id, at) => id === b[at]),
  });
  const selected = createMemo(
    () => props.focusedId ?? (localFocus() && ids().includes(localFocus()!) ? localFocus() : ids().at(-1)),
  );
  const focus = (delta: number) => {
    const all = ids();
    if (!all.length) return;
    const id = all[(Math.max(0, all.indexOf(selected() ?? '')) + delta + all.length) % all.length]!;
    setFocus(id);
    props.onFocusChange?.(id);
  };
  const inheritedToggleKey = useContext(TranscriptToggleKey);
  const ownToggleKey = useBindingLabel('Transcript', 'transcript:toggleItem');
  const toggleKeyLabel = () => inheritedToggleKey?.() ?? ownToggleKey();
  const toggleSelected = () => {
    const id = selected();
    if (!id) return;
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  useKeymap(
    {
      previous: () => focus(-1),
      next: () => focus(1),
      expand: toggleSelected,
    },
    {isActive: () => !!props.isActive},
  );
  createKeybindings(
    {
      Transcript: {
        'transcript:focusPrevious': () => focus(-1),
        'transcript:focusNext': () => focus(1),
        'transcript:toggleItem': toggleSelected,
      },
    },
    {isActive: () => !!props.isActive},
  );
  const width = () => Math.max(1, props.width ?? terminal().columns);
  const previousCount = () =>
    props.detailed && !props.virtualScroll ? Math.max(0, store.ids().length - DETAILED_RECENT_LIMIT) : 0;
  const toggleKey = () => keyLabels(keymap(), 'Transcript', 'transcript:toggleShowAll')[0] ?? 'unbound';
  const idsShown = createMemo(() => {
    const ids = store.ids();
    if (props.detailed) return props.showAll || props.virtualScroll ? ids : ids.slice(-DETAILED_RECENT_LIMIT);
    if (props.historyOffset !== undefined) {
      const end = Math.max(0, ids.length - Math.max(0, props.historyOffset));
      return ids.slice(Math.max(0, end - Math.max(1, props.liveItems ?? 8)), end);
    }
    return ids;
  });
  const countComputation = useContext(TranscriptComputations);
  return (
    <Box width={width()} minWidth={0} flexDirection="column">
      {previousCount() > 0 ? (
        <Text dimColor wrap="truncate-end">
          {toggleKey() === 'ctrl+e' ? 'Ctrl+E' : toggleKey()} to {props.showAll ? 'hide' : 'show'}{' '}
          <Text bold>{previousCount()}</Text> previous messages
        </Text>
      ) : null}
      {props.historyOffset !== undefined ? (
        <Text dimColor>
          History · {live().length} of {store.ids().length} messages
        </Text>
      ) : null}
      <TranscriptToggleKey.Provider value={toggleKeyLabel}>
        <For each={idsShown()}>
          {id => {
            const item = createMemo<Item>(previous => {
              countComputation?.('item', id);
              return store.item(id) ?? previous;
            }, store.item(id)!);
            return (
              <TranscriptItem
                item={item()}
                width={width()}
                focusedId={selected()?.startsWith(`${id}:`) ? selected() : undefined}
                expandedIds={props.expandedByItem ? props.expandedByItem.get(id) : expandedIds()}
                liveRows={props.liveRows}
                showSpinner={props.showSpinner}
                tailStream={props.tailStream}
                animate={props.animate}
                detailed={props.detailed}
                verbose={props.verbose}
                showTurnDuration={props.showTurnDuration}
                searchMatch={props.searchMatch?.id === id ? props.searchMatch : undefined}
                searchQuery={props.searchQuery}
                model={props.model}
                formatTime={props.formatTime}
              />
            );
          }}
        </For>
      </TranscriptToggleKey.Provider>
    </Box>
  );
}
