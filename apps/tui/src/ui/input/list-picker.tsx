/** @jsxImportSource @opentui/solid */
import {createMemo, Index, Show} from 'solid-js';
import {useTheme} from '../../contexts/theme';
import {Box, Text} from '../primitives/primitives';
import {useUiTheme} from '../tokens/ui-theme';
import {Pointer} from '../primitives/pointer';
import {SearchBox} from './search-box';
import {safeText, stringCells, truncateText} from '../primitives/text-line';
import {markPanelControl} from '../primitives/panel-controls';
import {KeyHint} from './key-hint';
import {useListPicker} from './use-list-picker';
import type {ListPickerProps, PickerItem} from './list-picker-types';

export type {PickerItem, ListPickerProps} from './list-picker-types';

export function ListPicker<T extends PickerItem>(input: ListPickerProps<T>) {
  const theme = useTheme();
  const ui = useUiTheme();
  const picker = useListPicker(input);
  const {props} = picker;

  return (
    <Box
      ref={markPanelControl}
      onSizeChange={function () {
        picker.setMeasuredWidth(this.width);
      }}
      flexDirection="column"
      width="100%"
      minWidth={0}
      backgroundColor={theme.color('background')}
      onMouseScroll={event => {
        if (picker.enabled() && event.scroll) picker.move(picker.index() + (event.scroll.direction === 'up' ? -1 : 1));
      }}
    >
      <Show when={picker.searchVisible()}>
        <Show
          when={!picker.compact()}
          fallback={
            <Box minWidth={0} onMouseDown={picker.activateSearch}>
              <Text color={theme.color(picker.query() ? 'foreground' : 'foregroundMuted')} wrap="truncate-end">
                {picker.query() ? `⌕ ${picker.query()}▏` : `⌕ ${safeText(picker.searchPlaceholder())}`}
              </Text>
            </Box>
          }
        >
          <SearchBox
            value={picker.query()}
            placeholder={picker.searchPlaceholder()}
            width={picker.width()}
            focused={picker.searchFocused()}
            onClick={picker.activateSearch}
          />
        </Show>
      </Show>
      <Show when={props.heading}>
        <Text bold>{`  ${safeText(props.heading!)}`}</Text>
      </Show>
      <Show when={!picker.filtered().length}>
        <Text color={theme.color('foregroundMuted')}>
          {`  ${props.items.length ? picker.copy().empty : (props.empty ?? picker.copy().empty)}`}
        </Text>
      </Show>
      <Show when={picker.top() > 0 && !picker.compact()}>
        <Text color={theme.color('foregroundMuted')}>{`    ↑ ${picker.top()} ${picker.copy().more}`}</Text>
      </Show>
      <Index each={picker.visible()}>
        {(item, offset) => {
          const rowIndex = createMemo(() => picker.top() + offset);
          const selected = createMemo(() => rowIndex() === picker.index());
          const groupHeader = createMemo(() => {
            const current = item();
            return current.group && picker.visible()[offset - 1]?.group !== current.group
              ? safeText(current.group)
              : '';
          });
          const label = createMemo(() => safeText(item().label));
          const description = createMemo(() =>
            item().description && picker.keepDetails() ? safeText(item().description!) : '',
          );
          const labelText = createMemo(() => {
            const text =
              picker.keepDetails() && (item().description || props.keepDescriptions)
                ? truncateText(label(), picker.labelWidth())
                : label();
            return item().disabled ? `${text} (${picker.copy().unavailable})` : text;
          });
          const labelColor = createMemo(() =>
            selected() ? ui.color('selected') : item().labelTone ? ui.color(item().labelTone!) : undefined,
          );
          const gap = createMemo(() =>
            description() ? ' '.repeat(Math.max(2, picker.labelWidth() - stringCells(label()) + 2)) : '',
          );
          const descriptionColor = createMemo(() => ui.color(item().descriptionTone ?? 'dim'));
          return (
            <Box flexDirection="column" minWidth={0}>
              <Show when={groupHeader()}>
                <Show when={props.sectionGroups && offset > 0 && !picker.compact()}>
                  <Text> </Text>
                </Show>
                <Text
                  bold
                  dimColor={item().dim}
                  color={theme.color(props.sectionGroups && !item().dim ? 'accent' : 'foregroundMuted')}
                >
                  {props.sectionGroups ? `▾ ${groupHeader()}` : `  ${groupHeader()}`}
                </Text>
              </Show>
              <Box
                minWidth={0}
                onMouseDown={() => {
                  if (picker.enabled()) picker.move(rowIndex());
                }}
              >
                <Text wrap="truncate-end">
                  <Show when={props.sectionGroups && item().group}>{'  '}</Show>
                  <Pointer selected={selected()} />
                  <Show when={picker.markerSlot()}>
                    <Show when={item().current} fallback={'  '}>
                      <Text color={theme.color('success')}>{'✔ '}</Text>
                    </Show>
                  </Show>
                  <Show when={props.numbered}>
                    <Text color={theme.color('foregroundMuted')}>{`${rowIndex() + 1}. `}</Text>
                  </Show>
                  <Text color={labelColor()} dimColor={item().disabled || (!selected() && item().dim)}>
                    {labelText()}
                  </Text>
                  <Show when={description()}>
                    {gap()}
                    <Text color={descriptionColor()}>{description()}</Text>
                  </Show>
                </Text>
              </Box>
              <Show when={selected() && picker.compact() && !props.keepDescriptions && item().description}>
                <Text color={ui.color(item().descriptionTone ?? 'dim')} wrap="truncate-end">
                  {`  ${safeText(item().description!).replace(/\n/g, ' ')}`}
                </Text>
              </Show>
            </Box>
          );
        }}
      </Index>
      <Show when={picker.overflowLabel()}>
        {summary => <Text color={theme.color('foregroundMuted')}>{summary()}</Text>}
      </Show>
      <Show when={props.hint !== false}>
        <Show when={!picker.compact()}>
          <Text> </Text>
        </Show>
        <KeyHint keys="" label={picker.hintLabel()} />
      </Show>
    </Box>
  );
}
