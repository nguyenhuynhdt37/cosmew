/** @jsxImportSource @opentui/solid */
import {For} from 'solid-js';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText} from '../../../ui/primitives/text-layout';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {historyAge, splitQueryMatches} from '../logic';
import type {HistoryRowProps} from '../types';

const oneLine = (text: string) => safeText(text).replace(/\s*\n\s*/g, ' ');

export function HistoryRow(props: HistoryRowProps) {
  const ui = useUiTheme();
  const parts = () => splitQueryMatches(oneLine(props.entry), props.query);
  const prefix = () =>
    `${props.active ? '❯ ' : '  '}${props.hasTimestamps ? historyAge(props.timestamp ?? '').padEnd(8) + ' ' : ''}`;

  return (
    <Box
      width={props.width}
      minWidth={0}
      onMouseDown={event => {
        if (event.button !== 0 || event.modifiers.shift || event.modifiers.alt || event.modifiers.ctrl) return;
        event.stopPropagation();
        if (props.active && props.onAccept) props.onAccept(props.index);
        else {
          props.onSelect?.(props.index);
          if (!props.onSelect) props.onAccept?.(props.index);
        }
      }}
    >
      <Text
        flexGrow={1}
        minWidth={0}
        preserveWhitespace
        color={props.active ? ui.color('selected') : ui.color('dim')}
        wrap="truncate-end"
      >
        {prefix()}
        <For each={parts()}>
          {part => (
            <Text
              bold={part.match}
              color={part.match ? (props.active ? ui.color('selected') : ui.color('accent')) : undefined}
              underline={part.match && !props.active}
            >
              {part.text}
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );
}
