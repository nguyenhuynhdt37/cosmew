/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, For, Show, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {isPrimaryMouseClick, useOpenDialogBodyRows} from '../open-dialog';
import {Box, Text} from '../../primitives/primitives';
import {safeText, stringCells, truncateText} from '../../primitives/text-line';
import {useUiTheme} from '../../tokens/ui-theme';
import type {DisplayRow, OpenDialogSelectOption, SelectMouseState} from './types';

export function OpenDialogSelectSearchLine(props: {queryText: string; searchWindow: string; placeholder: string}) {
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <Box flexDirection="row" flexGrow={1} flexShrink={1} minWidth={0}>
      <Show
        when={props.queryText.length > 0}
        fallback={
          <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
            <Text color={ui.color('accent')}>{'▏'}</Text>
            {props.placeholder}
          </Text>
        }
      >
        <Text color={theme.color('foreground')} wrap="truncate-end">
          {props.searchWindow}
        </Text>
      </Show>
    </Box>
  );
}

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
  const ui = useUiTheme();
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
              {row => {
                if (row.kind === 'category') {
                  return (
                    <Box
                      width="100%"
                      minWidth={0}
                      paddingLeft={rowPadding() + 2}
                      paddingRight={rowPadding()}
                      flexShrink={0}
                    >
                      <Text bold color={theme.color('foregroundSubtle')} wrap="truncate-end">
                        {row.label.toUpperCase()}
                      </Text>
                    </Box>
                  );
                }

                const option = row.option;
                const idx = row.flatIndex;
                const isSelected = () => idx === props.activeIndex() && !option.disabled;
                const isCurrent = () =>
                  Boolean(option.current || (props.current !== undefined && option.value === props.current));

                const rowBg = () => (isSelected() && theme.colors ? theme.color('selection') : undefined);
                const footerText = () => (option.footer ? safeText(option.footer) : '');
                const footerWidth = () => (footerText() ? stringCells(footerText()) : 0);
                const gutterCells = () => 2 + (props.hasCurrentSlot() ? 2 : 0);
                const availableForLeft = () =>
                  Math.max(8, contentWidth() - gutterCells() - (footerWidth() > 0 ? footerWidth() + 2 : 0));

                const titleRaw = () => safeText(option.title);
                const titleTrunc = () => truncateText(titleRaw(), Math.min(maxTitleCells(), availableForLeft()));
                const descBudget = () => {
                  if (!option.description) return 0;
                  const titleCol = Math.max(stringCells(titleTrunc()), Math.min(maxTitleCells(), availableForLeft()));
                  return Math.max(0, availableForLeft() - titleCol - 2);
                };
                const titlePad = () => {
                  if (descBudget() <= 0) return '';
                  const pad = Math.max(2, maxTitleCells() - stringCells(titleTrunc()) + 2);
                  return ' '.repeat(pad);
                };
                const descTrunc = () =>
                  descBudget() >= 6 && option.description
                    ? truncateText(safeText(option.description).replace(/\s+/g, ' ').trim(), descBudget())
                    : '';

                const titleColor = () => {
                  if (option.disabled) return theme.color('foregroundSubtle');
                  if (isSelected()) return theme.color('selectionForeground');
                  return theme.color('foreground');
                };
                const footerColor = () => {
                  if (option.disabled) return theme.color('foregroundSubtle');
                  if (option.footerTone) return ui.color(option.footerTone);
                  return theme.color('foregroundMuted');
                };

                return (
                  <Box
                    flexDirection="row"
                    justifyContent="space-between"
                    alignItems="center"
                    width="100%"
                    minWidth={0}
                    flexShrink={0}
                    paddingLeft={rowPadding()}
                    paddingRight={rowPadding()}
                    backgroundColor={rowBg()}
                    onMouseMove={event => {
                      if (!props.enabled() || option.disabled) return;
                      if (props.inputMode() === 'keyboard') {
                        if (!props.mouseState.origin) {
                          props.mouseState.origin = {x: event.x, y: event.y};
                          return;
                        }
                        if (props.mouseState.origin.x === event.x && props.mouseState.origin.y === event.y) return;
                        props.setMouseMode();
                      }
                      if (props.activeIndex() !== idx) props.selectIndex(idx, 'mouse');
                    }}
                    onMouseDown={event => {
                      if (!props.enabled() || option.disabled || !isPrimaryMouseClick(event)) return;
                      event.stopPropagation();
                      props.mouseState.pressedIndex = idx;
                      props.selectIndex(idx, 'mouse');
                    }}
                    onMouseUp={event => {
                      if (!props.enabled() || option.disabled || !isPrimaryMouseClick(event)) return;
                      event.stopPropagation();
                      const shouldActivate = props.mouseState.pressedIndex === idx;
                      props.mouseState.pressedIndex = undefined;
                      if (shouldActivate) props.activate(option);
                    }}
                  >
                    <Box flexDirection="row" flexShrink={1} minWidth={0} backgroundColor={rowBg()}>
                      <Text
                        bold={isSelected()}
                        color={isSelected() ? ui.color('accent') : theme.color('foregroundMuted')}
                        backgroundColor={rowBg()}
                      >
                        {isSelected() ? (theme.colors ? '┃ ' : '> ') : '  '}
                      </Text>
                      <Show when={props.hasCurrentSlot()}>
                        <Text color={isCurrent() ? ui.color('success') : undefined} backgroundColor={rowBg()}>
                          {isCurrent() ? '● ' : '  '}
                        </Text>
                      </Show>
                      <Text
                        bold={isSelected()}
                        dimColor={option.disabled}
                        inverse={Boolean(isSelected() && !theme.colors)}
                        color={titleColor()}
                        backgroundColor={rowBg()}
                        wrap="truncate-end"
                      >
                        {titleTrunc()}
                      </Text>
                      <Show when={descTrunc()}>
                        <Text color={theme.color('foregroundMuted')} backgroundColor={rowBg()} wrap="truncate-end">
                          {`${titlePad()}${descTrunc()}`}
                        </Text>
                      </Show>
                    </Box>
                    <Show when={footerText()}>
                      <Box flexShrink={0} paddingLeft={2} backgroundColor={rowBg()}>
                        <Text
                          bold={Boolean(option.footerTone === 'success' || option.footerTone === 'error')}
                          color={footerColor()}
                          backgroundColor={rowBg()}
                        >
                          {footerText()}
                        </Text>
                      </Box>
                    </Show>
                  </Box>
                );
              }}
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
