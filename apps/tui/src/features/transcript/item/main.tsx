/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, For, onCleanup, Show, useContext} from 'solid-js';
import type {Renderable} from '@opentui/core';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {Box} from '../../../ui/primitives/primitives';
import {ScrollCoordinates} from '../../../ui/primitives/windowed-rows';
import {PromptAnchors, SearchAnchors, TranscriptComputations, TranscriptMeasurements} from '../contexts';
import {transcriptParts} from '../model';
import {formatClock, itemPresentation, liveTail} from '../presentation';
import {TRANSCRIPT_ITEM_GAP} from '../viewport-logic';
import {TranscriptEntryRow} from './entry-row';
import {buildTranscriptEntries, formatTranscriptStamp} from './helpers';
import type {TailSliceFn, TranscriptItemProps} from './types';
import {TranscriptSearchMatch} from './views';

export type {TranscriptItemProps};

const EMPTY_EXPANSION: ReadonlySet<string> = new Set();

export function TranscriptItem(props: TranscriptItemProps) {
  const terminal = useTerminalSize();
  const anchors = useContext(PromptAnchors);
  const searchAnchors = useContext(SearchAnchors);
  const measurements = useContext(TranscriptMeasurements);
  const item = () => props.item;
  const streamingPart = createMemo(() => (item().streaming ? transcriptParts(item()).length - 1 : -1));
  const width = () => props.width ?? 80;
  const expanded = () => props.expandedIds ?? EMPTY_EXPANSION;
  const countComputation = useContext(TranscriptComputations);
  const scrollCoordinates = useContext(ScrollCoordinates);
  const tailStream = props.tailStream;
  const presentation = createMemo(() => {
    countComputation?.('presentation', item().id);
    return itemPresentation(item());
  });
  const liveRows = () => props.liveRows ?? Math.max(8, (terminal().rows || 24) - 12);
  const bodyWidth = () => Math.max(1, width() - 2);
  const formatTime = () => props.formatTime ?? formatClock;
  const stamp = (block: {at?: number}) =>
    formatTranscriptStamp(block, item().model, props.model, width(), formatTime());
  const entries = createMemo(() => {
    const current = item();
    countComputation?.('entries', current.id);
    return buildTranscriptEntries({
      current,
      presentation: presentation(),
      detailed: !!props.detailed,
      showSpinner: props.showSpinner !== false,
      showTurnDuration: props.showTurnDuration !== false,
      hasTailScroll: Boolean(tailStream && scrollCoordinates),
      stamp,
    });
  });
  const keys = createMemo(() => entries().map(entry => entry.key), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]),
  });
  const byKey = createMemo(() => new Map(entries().map(entry => [entry.key, entry])));
  const tailSlice: TailSliceFn = (source, active) => {
    const shown =
      active && (!scrollCoordinates || source.length > 262144) ? liveTail(source, liveRows(), bodyWidth()) : source;
    return {shown, offset: source.length - shown.length};
  };

  return (
    <Box
      id={`transcript-item:${item().id}`}
      width={width()}
      minWidth={0}
      flexDirection="column"
      marginBottom={TRANSCRIPT_ITEM_GAP}
      ref={(el: Renderable) => {
        const id = item().id;
        if (item().role === 'user') anchors?.set(id, el);
        searchAnchors?.set(id, el);
        if (measurements)
          createEffect(() => {
            const enabled = measurements.enabled();
            el.onSizeChange = enabled ? () => measurements.measure(id) : undefined;
            if (enabled) measurements.measure(id);
          });
        onCleanup(() => {
          if (anchors?.get(id) === el) anchors.delete(id);
          if (searchAnchors?.get(id) === el) searchAnchors.delete(id);
        });
      }}
    >
      <Show when={props.searchMatch && props.searchMatch.id === item().id ? props.searchMatch : undefined}>
        {match => <TranscriptSearchMatch match={match()} width={width()} />}
      </Show>
      <For each={keys()}>
        {(key, at) => (
          <TranscriptEntryRow
            entryKey={key}
            index={at}
            item={item()}
            byKey={byKey}
            presentation={presentation}
            streamingPart={streamingPart}
            width={width()}
            bodyWidth={bodyWidth()}
            expanded={expanded()}
            focusedId={props.focusedId}
            detailed={!!props.detailed}
            verbose={!!props.verbose}
            animate={props.animate !== false}
            tailStream={tailStream}
            searchQuery={props.searchQuery}
            formatTime={formatTime()}
            stamp={stamp}
            tailSlice={tailSlice}
          />
        )}
      </For>
    </Box>
  );
}
