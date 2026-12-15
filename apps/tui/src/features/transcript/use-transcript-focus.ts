import {createMemo, createSignal, onCleanup, useContext} from 'solid-js';
import {createKeybindings, useBindingLabel, useKeymap} from '../../contexts/keymap';
import {keyLabels} from '../../keymap/keymap';
import {keymapStore} from '../../keymap/store';
import {TranscriptToggleKey} from './contexts';
import type {createTranscriptItems} from './state/item-store';
import {DETAILED_RECENT_LIMIT} from './state/show-all';
import type {TranscriptProps} from './types';

export function useTranscriptFocus(props: TranscriptProps, store: ReturnType<typeof createTranscriptItems>) {
  const [localFocus, setFocus] = createSignal<string>();
  const [expandedIds, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [keymap, setKeymap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setKeymap(keymapStore.get())));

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
      previous: () => {
        focus(-1);
      },
      next: () => {
        focus(1);
      },
      expand: () => {
        toggleSelected();
      },
    },
    {isActive: () => !!props.isActive},
  );

  createKeybindings(
    {
      Transcript: {
        'transcript:focusPrevious': () => {
          focus(-1);
        },
        'transcript:focusNext': () => {
          focus(1);
        },
        'transcript:toggleItem': () => {
          toggleSelected();
        },
      },
    },
    {isActive: () => !!props.isActive},
  );

  const toggleKey = () => keyLabels(keymap(), 'Transcript', 'transcript:toggleShowAll')[0] ?? 'unbound';

  const idsShown = createMemo(() => {
    const all = store.ids();
    if (props.detailed) return props.showAll || props.virtualScroll ? all : all.slice(-DETAILED_RECENT_LIMIT);
    if (props.historyOffset !== undefined) {
      const end = Math.max(0, all.length - Math.max(0, props.historyOffset));
      return all.slice(Math.max(0, end - Math.max(1, props.liveItems ?? 8)), end);
    }
    return all;
  });

  return {live, selected, expandedIds, toggleKeyLabel, toggleKey, idsShown};
}
