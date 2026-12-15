/** @jsxImportSource @opentui/solid */
import {createMemo, For, useContext} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {Box, Text} from '../../ui/primitives/primitives';
import {TranscriptComputations, TranscriptToggleKey} from './contexts';
import {TranscriptItem} from './item/main';
import type {TranscriptItem as Item} from './model';
import {createTranscriptItems} from './state/item-store';
import {DETAILED_RECENT_LIMIT} from './state/show-all';
import type {TranscriptProps} from './types';
import {useDetailedTranscript} from './use-detailed-transcript';
import {useTranscriptFocus} from './use-transcript-focus';

export {useDetailedTranscript};
export type {TranscriptProps};

/** Native history is retained by the scroll viewport; settled rows are never printed to stdout. */
export function Transcript(props: TranscriptProps) {
  const terminal = useTerminalSize();
  const store = createTranscriptItems(() => props.items);
  const focus = useTranscriptFocus(props, store);
  const width = () => Math.max(1, props.width ?? terminal().columns);
  const previousCount = () =>
    props.detailed && !props.virtualScroll ? Math.max(0, store.ids().length - DETAILED_RECENT_LIMIT) : 0;
  const countComputation = useContext(TranscriptComputations);

  return (
    <Box width={width()} minWidth={0} flexDirection="column">
      {previousCount() > 0 ? (
        <Text dimColor wrap="truncate-end">
          {focus.toggleKey() === 'ctrl+e' ? 'Ctrl+E' : focus.toggleKey()} to {props.showAll ? 'hide' : 'show'}{' '}
          <Text bold>{previousCount()}</Text> previous messages
        </Text>
      ) : null}
      {props.historyOffset !== undefined ? (
        <Text dimColor>
          History · {focus.live().length} of {store.ids().length} messages
        </Text>
      ) : null}
      <TranscriptToggleKey.Provider value={focus.toggleKeyLabel}>
        <For each={focus.idsShown()}>
          {id => {
            const item = createMemo<Item>(previous => {
              countComputation?.('item', id);
              return store.item(id) ?? previous;
            }, store.item(id)!);
            return (
              <TranscriptItem
                item={item()}
                width={width()}
                focusedId={focus.selected()?.startsWith(`${id}:`) ? focus.selected() : undefined}
                expandedIds={props.expandedByItem ? props.expandedByItem.get(id) : focus.expandedIds()}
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
