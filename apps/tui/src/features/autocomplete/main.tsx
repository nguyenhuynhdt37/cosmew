/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {SectionHeader} from '../../ui/layout/section-header';
import {Box, Text} from '../../ui/primitives/primitives';
import type {AutocompleteProps} from './types';
import {useAutocompleteView} from './use-autocomplete';
import {AutocompleteRow} from './views/autocomplete-row';

export {
  completionContext,
  getCompletions,
  menuWindow,
  splitMatchSpans,
  type Completion,
  type CompletionContext,
  type MatchSpan,
} from './logic';
export {useAutocomplete} from './use-autocomplete';
export type {AutocompleteProps} from './types';

/** Kết quả đang chọn luôn hiển thị trong danh sách chiều cao cố định gồm các dòng khớp đơn. */
export function Autocomplete(props: AutocompleteProps) {
  const vm = useAutocompleteView(props);

  return (
    <Show when={props.items.length}>
      <Box
        flexDirection="column"
        width={vm.room()}
        paddingLeft={2}
        minWidth={0}
        onMouseScroll={event => {
          if (event.scroll) props.onScroll?.(event.scroll.direction === 'up' ? -1 : 1);
        }}
      >
        <SectionHeader
          title={vm.title()}
          extra={
            <Show when={vm.showCounter()}>
              <Text color={vm.ui.color('dim')}>{vm.counter()}</Text>
            </Show>
          }
        />
        <For each={vm.visibleItems()}>
          {(item, offset) => {
            const itemIndex = () => vm.range().start + offset();
            return (
              <AutocompleteRow
                item={item}
                index={itemIndex()}
                active={itemIndex() === vm.selected()}
                query={props.query ?? ''}
                contentWidth={vm.contentWidth()}
                nameWidth={vm.nameWidth()}
                descriptionWidth={vm.descriptionWidth()}
                onSelect={props.onSelect}
                onAccept={props.onAccept}
              />
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
