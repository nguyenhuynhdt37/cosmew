/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, For, Show, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {useOpenDialogBodyRows} from '../open-dialog';
import {Box, Text} from '../../primitives/primitives';
import {safeText, stringCells} from '../../primitives/text-line';
import {OpenDialogSelectRow, OpenDialogSelectSearchLine} from './row-view';
import type {DisplayRow, OpenDialogSelectOption, SelectMouseState} from './types';

export {OpenDialogSelectSearchLine};

export interface OpenDialogSelectListViewProps<T> {
  width: number;
  inset: number;
  enabled: Accessor<boolean>;
  filterable: Accessor<boolean>;
  searchInTitle: Accessor<boolean>;
  loading?: boolean;
  loadingText?: string;
  emptyText?: string;
  noMatchText?: string;
  current?: T;
  queryText: Accessor<string>;
  filtered: Accessor<readonly OpenDialogSelectOption<T>[]>;
  displayRows: Accessor<readonly DisplayRow<T>[]>;
  activeIndex: Accessor<number>;
  hasCurrentSlot: Accessor<boolean>;
  inputMode: Accessor<'keyboard' | 'mouse'>;
  setMouseMode: () => void;
  mouseState: SelectMouseState;
  renderSearchLine: () => JSX.Element;
  onViewportRowsChange: (rows: number) => void;
  moveBy: (delta: number, wrap?: boolean) => void;
  selectIndex: (next: number, source?: 'keyboard' | 'mouse') => void;
  activate: (option: OpenDialogSelectOption<T> | undefined) => void;
}

export function OpenDialogSelectListView<T>(props: OpenDialogSelectListViewProps<T>) {
  const theme = useTheme();
  const tr = useTranslateText();
  const bodyRows = useOpenDialogBodyRows();
  const extraSearchRow = () => (props.filterable() && !props.searchInTitle() ? 2 : 0);
  const listBudget = createMemo(() => Math.max(3, bodyRows() - extraSearchRow() - 1));
  createEffect(() => {
    props.onViewportRowsChange(listBudget());
  });

  const activeRowPos = createMemo(() => {
    const idx = props.activeIndex();
    return props.displayRows().findIndex(row => row.kind === 'option' && row.flatIndex === idx);
  });

  const windowBounds = createMemo<{start: number; end: number; above: number; below: number}>(
    prev => {
      const rows = props.displayRows();
      const total = rows.length;
      const budget = listBudget();
      if (total <= budget) return {start: 0, end: total, above: 0, below: 0};

      // Reserve 1 row for subtle overflow indicator when needed.
      const visibleCount = Math.max(2, budget - 1);
      let start = Math.max(0, Math.min(prev.start, Math.max(0, total - visibleCount)));
      const target = activeRowPos();
      if (target >= 0) {
        const minTarget = target > 0 && rows[target - 1]?.kind === 'category' ? target - 1 : target;
        if (minTarget < start) start = minTarget;
        else if (target >= start + visibleCount) start = target - visibleCount + 1;
      }
      start = Math.max(0, Math.min(start, Math.max(0, total - visibleCount)));
      const end = Math.min(total, start + visibleCount);
      return {start, end, above: start, below: Math.max(0, total - end)};
    },
    {start: 0, end: 0, above: 0, below: 0},
  );

  const visibleSlice = createMemo(() => props.displayRows().slice(windowBounds().start, windowBounds().end));
  const rowPadding = () => props.inset;
  const contentWidth = () => Math.max(12, props.width - rowPadding() * 2);

  const maxTitleCells = createMemo(() => {
    let max = 14;
    for (const row of visibleSlice()) {
      if (row.kind !== 'option') continue;
      const w = stringCells(safeText(row.option.title));
      if (w > max) max = w;
    }
    return Math.min(max, Math.max(14, Math.floor(contentWidth() * 0.42)));
  });

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={1}
      overflow="hidden"
      onMouseScroll={event => {
        if (!props.enabled() || !event.scroll) return;
        props.moveBy(event.scroll.direction === 'up' ? -1 : 1, false);
      }}
    >
      <Show when={props.filterable() && !props.searchInTitle()}>
        <Box
          flexDirection="row"
          width="100%"
          minWidth={0}
          paddingLeft={rowPadding()}
          paddingRight={rowPadding()}
          paddingTop={1}
          flexShrink={0}
        >
          {props.renderSearchLine()}
        </Box>
      </Show>

      <Show
        when={!props.loading}
        fallback={
          <Box paddingTop={1} paddingLeft={rowPadding()} paddingRight={rowPadding()}>
            <Text color={theme.color('foregroundMuted')}>
              {`… ${safeText(props.loadingText ?? tr('Loading…', 'Đang tải…'))}`}
            </Text>
          </Box>
        }
      >
        <Show
          when={props.filtered().length > 0}
          fallback={
            <Box paddingTop={1} paddingLeft={rowPadding()} paddingRight={rowPadding()}>
              <Text color={theme.color('foregroundMuted')}>
                {safeText(
                  props.queryText().trim().length > 0
                    ? (props.noMatchText ??
                        tr(
                          `No matches for "${props.queryText().trim()}"`,
                          `Không có kết quả cho "${props.queryText().trim()}"`,
                        ))
                    : (props.emptyText ?? tr('No items available', 'Chưa có mục nào')),
                )}
              </Text>
            </Box>
          }
        >
          <Box flexDirection="column" width="100%" minWidth={0} paddingTop={1}>
            <For each={visibleSlice()}>
              {row => (
                <OpenDialogSelectRow
                  row={row}
                  rowPadding={rowPadding}
                  contentWidth={contentWidth}
                  maxTitleCells={maxTitleCells}
                  enabled={props.enabled}
                  current={props.current}
                  activeIndex={props.activeIndex}
                  hasCurrentSlot={props.hasCurrentSlot}
                  inputMode={props.inputMode}
                  setMouseMode={props.setMouseMode}
                  mouseState={props.mouseState}
                  selectIndex={props.selectIndex}
                  activate={props.activate}
                />
              )}
            </For>

            <Show when={windowBounds().above > 0 || windowBounds().below > 0}>
              <Box width="100%" minWidth={0} paddingLeft={rowPadding() + 2} paddingRight={rowPadding()} flexShrink={0}>
                <Text color={theme.color('foregroundSubtle')}>
                  {[
                    windowBounds().above > 0
                      ? tr(`↑ ${windowBounds().above} more`, `↑ còn ${windowBounds().above}`)
                      : '',
                    windowBounds().below > 0
                      ? tr(`↓ ${windowBounds().below} more`, `↓ còn ${windowBounds().below}`)
                      : '',
                    `${props.activeIndex() + 1}/${props.filtered().length}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </Box>
            </Show>
          </Box>
        </Show>
      </Show>
    </Box>
  );
}
