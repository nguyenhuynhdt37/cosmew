/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText, stringCells} from '../../../ui/primitives/text-layout';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {historyAge, historyEntryBadge, splitQueryMatches} from '../logic';
import type {HistoryRowProps} from '../types';

const oneLine = (text: string) => safeText(text).replace(/\s*\n\s*/g, ' ');

function padCellsEnd(text: string, width: number): string {
  const cells = stringCells(text);
  return cells >= width ? text : text + ' '.repeat(width - cells);
}

export function HistoryRow(props: HistoryRowProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const parts = () => splitQueryMatches(oneLine(props.entry), props.query);
  const badge = () => (props.width >= 52 ? historyEntryBadge(props.entry, props.language) : undefined);
  const ageColWidth = () => (props.language === 'vi' ? 9 : 7);
  const ageLabel = () =>
    props.hasTimestamps
      ? padCellsEnd(historyAge(props.timestamp ?? '', Date.now(), props.language), ageColWidth())
      : '';
  const rowBg = () => (props.active && theme.colors ? theme.color('selection') : undefined);

  return (
    <Box
      flexDirection="row"
      justifyContent="space-between"
      width={props.width}
      minWidth={0}
      backgroundColor={rowBg()}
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
      <Box flexDirection="row" flexGrow={1} minWidth={0} backgroundColor={rowBg()}>
        <Text
          flexShrink={0}
          bold={props.active}
          color={props.active ? ui.color('selected') : ui.color('dim')}
          backgroundColor={rowBg()}
          preserveWhitespace
        >
          {props.active ? '❯ ' : '  '}
        </Text>
        <Show when={props.hasTimestamps}>
          <Text
            flexShrink={0}
            color={props.active ? ui.color('selected') : ui.color('dim')}
            backgroundColor={rowBg()}
            preserveWhitespace
          >
            {`${ageLabel()} `}
          </Text>
        </Show>
        <Text
          flexGrow={1}
          minWidth={0}
          preserveWhitespace
          bold={props.active}
          color={props.active ? theme.color('foreground') : ui.color('dim')}
          backgroundColor={rowBg()}
          wrap="truncate-end"
        >
          <For each={parts()}>
            {part => (
              <Text
                bold={part.match || props.active}
                color={part.match ? (props.active ? ui.color('selected') : ui.color('accent')) : undefined}
                underline={part.match}
                backgroundColor={rowBg()}
              >
                {part.text}
              </Text>
            )}
          </For>
        </Text>
      </Box>
      <Show when={badge()}>
        {info => (
          <Box flexShrink={0} paddingLeft={1} backgroundColor={rowBg()}>
            <Text color={ui.color(info().tone)} backgroundColor={rowBg()}>
              {info().label}
            </Text>
          </Box>
        )}
      </Show>
    </Box>
  );
}
