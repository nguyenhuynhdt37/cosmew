/** @jsxImportSource @opentui/solid */
import {Show, type Accessor} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {isPrimaryMouseClick} from '../open-dialog';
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

export interface OpenDialogSelectRowProps<T> {
  row: DisplayRow<T>;
  rowPadding: Accessor<number>;
  contentWidth: Accessor<number>;
  maxTitleCells: Accessor<number>;
  enabled: Accessor<boolean>;
  current?: T;
  activeIndex: Accessor<number>;
  hasCurrentSlot: Accessor<boolean>;
  inputMode: Accessor<'keyboard' | 'mouse'>;
  setMouseMode: () => void;
  mouseState: SelectMouseState;
  selectIndex: (next: number, source?: 'keyboard' | 'mouse') => void;
  activate: (option: OpenDialogSelectOption<T> | undefined) => void;
}

export function OpenDialogSelectRow<T>(props: OpenDialogSelectRowProps<T>) {
  const theme = useTheme();
  const ui = useUiTheme();

  if (props.row.kind === 'category') {
    const label = props.row.label;
    return (
      <Box
        width="100%"
        minWidth={0}
        paddingLeft={props.rowPadding() + 2}
        paddingRight={props.rowPadding()}
        flexShrink={0}
      >
        <Text bold color={theme.color('foregroundSubtle')} wrap="truncate-end">
          {label.toUpperCase()}
        </Text>
      </Box>
    );
  }

  const option = props.row.option;
  const idx = props.row.flatIndex;
  const isSelected = () => idx === props.activeIndex() && !option.disabled;
  const isCurrent = () => Boolean(option.current || (props.current !== undefined && option.value === props.current));

  const rowBg = () => (isSelected() && theme.colors ? theme.color('selection') : undefined);
  const footerText = () => (option.footer ? safeText(option.footer) : '');
  const footerWidth = () => (footerText() ? stringCells(footerText()) : 0);
  const gutterCells = () => 2 + (props.hasCurrentSlot() ? 2 : 0);
  const availableForLeft = () =>
    Math.max(8, props.contentWidth() - gutterCells() - (footerWidth() > 0 ? footerWidth() + 2 : 0));

  const titleRaw = () => safeText(option.title);
  const titleTrunc = () => truncateText(titleRaw(), Math.min(props.maxTitleCells(), availableForLeft()));
  const descBudget = () => {
    if (!option.description) return 0;
    const titleCol = Math.max(stringCells(titleTrunc()), Math.min(props.maxTitleCells(), availableForLeft()));
    return Math.max(0, availableForLeft() - titleCol - 2);
  };
  const titlePad = () => {
    if (descBudget() <= 0) return '';
    const pad = Math.max(2, props.maxTitleCells() - stringCells(titleTrunc()) + 2);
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
      paddingLeft={props.rowPadding()}
      paddingRight={props.rowPadding()}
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
}
