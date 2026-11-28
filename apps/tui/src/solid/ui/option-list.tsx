/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box, Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {useUiTheme} from './ui-theme';
import {safeText} from './text-line';

export interface OptionItem {
  id: string;
  label: string;
  /** Rich label (bold fragments); `label` stays the plain text for tests and accessibility. */
  content?: JSX.Element | (() => JSX.Element);
  /** Indented muted line under the label (question options, rule that will be saved). */
  description?: string;
  /** Left of the number, e.g. a checkbox of a multi-select option. */
  prefix?: string;
  /** Unnumbered row. */
  numbered?: boolean;
  /** Muted label while not highlighted (`Type something.`). */
  muted?: boolean;
}

export interface OptionListProps {
  items: readonly OptionItem[];
  cursor: number;
  /** Pointer input changes the highlight; Enter remains the explicit confirmation. */
  onCursorChange?: (index: number) => void;
  isActive?: boolean;
  /** Split lists can keep wheel navigation across all of their sections. */
  onWheel?: (direction: -1 | 1) => void;
  /** Columns left of the pointer (permission dialogs use 1, questions 0). */
  indent?: number;
  width?: number;
  /** Number of the first row (a list split by a rule continues the numbering). */
  start?: number;
}

/** Numbered, wrapping choice list of permission, question and plan dialogs: `❯ 1. Yes`. */
export function OptionList(props: OptionListProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const activeFlag = () => props.isActive !== false;

  const numberedRows = createMemo(() => {
    let number = (props.start ?? 1) - 1;
    return props.items.map((item, index) => ({
      item,
      index,
      shown: item.numbered === false ? '' : `${++number}. `,
    }));
  });

  return (
    <Box
      flexDirection="column"
      width={props.width}
      minWidth={0}
      onMouseScroll={event => {
        if (!activeFlag() || !props.onCursorChange || !props.items.length || !event.scroll) return;
        const direction: -1 | 1 = event.scroll.direction === 'up' ? -1 : 1;
        if (props.onWheel) props.onWheel(direction);
        else props.onCursorChange(Math.max(0, Math.min(props.items.length - 1, props.cursor + direction)));
      }}
    >
      <For each={numberedRows()}>
        {row => {
          const isCurrent = () => row.index === props.cursor;
          return (
            <Box
              flexDirection="column"
              minWidth={0}
              paddingLeft={props.indent ?? 0}
              onMouseOver={() => {
                if (activeFlag()) props.onCursorChange?.(row.index);
              }}
            >
              <Box minWidth={0}>
                <Box flexShrink={0}>
                  <Text color={isCurrent() ? ui.color('selected') : undefined}>{isCurrent() ? '❯ ' : '  '}</Text>
                  <Show when={row.shown}>
                    <Text color={muted()}>{row.shown}</Text>
                  </Show>
                </Box>
                <Box flexShrink={1} minWidth={0}>
                  <Text color={isCurrent() ? ui.color('selected') : row.item.muted ? muted() : undefined} wrap="wrap">
                    {row.item.prefix ?? ''}
                    {typeof row.item.content === 'function'
                      ? row.item.content()
                      : (row.item.content ?? safeText(row.item.label))}
                  </Text>
                </Box>
              </Box>
              <Show when={row.item.description}>
                {desc => (
                  <Box paddingLeft={2 + row.shown.length} minWidth={0}>
                    <Text color={muted()} wrap="wrap">
                      {safeText(desc())}
                    </Text>
                  </Box>
                )}
              </Show>
            </Box>
          );
        }}
      </For>
    </Box>
  );
}
