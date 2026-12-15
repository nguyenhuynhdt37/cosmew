/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {Box, Text} from '../../ui/primitives/primitives';
import {Rule} from '../../ui/primitives/rule';
import {TextLine} from '../../ui/primitives/text-line';
import type {HistoryProps} from './types';
import {useHistoryView} from './use-history';
import {HistoryPreview} from './views/history-preview';
import {HistoryRow} from './views/history-row';

export {filterHistory, historyAge, recordHistory, searchHistory, splitQueryMatches} from './logic';
export {useHistory} from './use-history';
export type {HistoryProps, HistoryScope} from './types';

/**
 * Ctrl+R panel, laid out like /resume: `▔` rule, title, rounded filter box, single-line rows, an unboxed preview
 * shown only for prompts that do not fit their row, relative timestamps and the current history scope.
 */
export function History(props: HistoryProps) {
  const vm = useHistoryView(props);

  return (
    <Box flexDirection="column" width={vm.total()} minWidth={0}>
      <Rule width={vm.total()} glyph="▔" />
      <Box paddingLeft={2}>
        <Text bold wrap="truncate-end">
          {vm.headerText()}
        </Text>
      </Box>
      <Box paddingLeft={2} width={vm.total()} minWidth={0}>
        <Box
          borderStyle="round"
          borderColor={props.query ? vm.ui.color('selected') : vm.ui.color('dim')}
          width={vm.rowWidth()}
          paddingX={1}
          minWidth={0}
        >
          <Text color={vm.ui.color('dim')}>{'⌕ '}</Text>
          <Show
            when={props.query}
            fallback={
              <Text color={vm.ui.color('dim')} wrap="truncate-end">
                {vm.tr('Filter history…', 'Lọc lịch sử…')}
              </Text>
            }
          >
            <Text wrap="truncate-start" flexGrow={1} minWidth={0}>
              {vm.queryDisplay()}
            </Text>
          </Show>
        </Box>
      </Box>
      <Box paddingLeft={2} flexDirection="column" minWidth={0}>
        <Box
          flexDirection="column"
          width={vm.rowWidth()}
          minWidth={0}
          onMouseScroll={event => {
            if (event.scroll) props.onScroll?.(event.scroll.direction === 'up' ? -1 : 1);
          }}
        >
          <Show
            when={props.matches.length > 0}
            fallback={
              <TextLine width={vm.rowWidth()} color={vm.ui.color('dim')}>
                {vm.tr('No match', 'Không có kết quả')}
              </TextLine>
            }
          >
            <For each={vm.shown()}>
              {(entry, offset) => {
                const itemIndex = () => vm.start() + offset();
                return (
                  <HistoryRow
                    entry={entry}
                    index={itemIndex()}
                    active={itemIndex() === vm.index()}
                    query={props.query}
                    hasTimestamps={Boolean(props.timestamps)}
                    timestamp={props.timestamps?.[itemIndex()]}
                    width={vm.rowWidth()}
                    onSelect={props.onSelect}
                    onAccept={props.onAccept}
                  />
                );
              }}
            </For>
          </Show>
        </Box>
        <HistoryPreview
          visible={vm.needsPreview()}
          title={vm.tr('Preview', 'Xem trước')}
          lines={vm.preview()}
          width={vm.rowWidth()}
          dimColor={vm.ui.color('dim')}
        />
      </Box>
      <Box paddingLeft={2} minWidth={0}>
        <TextLine width={Math.max(1, vm.total() - 2)} color={vm.ui.color('dim')} wrap="truncate-end">
          {vm.helpText()}
        </TextLine>
      </Box>
    </Box>
  );
}
