/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useUiLanguage} from '../../../contexts/ui-language';
import {Pointer} from '../../../ui/primitives/pointer';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine, safeText, truncatePath, truncateText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {vietnameseCommandDescriptions} from '../../help/copy';
import {singleLineText, splitMatchSpans} from '../logic';
import type {AutocompleteRowProps} from '../types';

export function AutocompleteRow(props: AutocompleteRowProps) {
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const isFile = () => props.item.kind === 'file';
  const labelWidth = () => (isFile() ? props.contentWidth : props.nameWidth);
  const labelColor = () =>
    ui.color(
      props.active
        ? 'selected'
        : isFile()
          ? 'path'
          : props.item.kind === 'skill' || props.item.kind === 'mcp-prompt'
            ? 'thinking'
            : 'command',
    );
  const displayLabel = () =>
    isFile()
      ? truncatePath(safeText(props.item.label).replace(/^@/, '').replace(/\n/g, ' '), props.contentWidth)
      : truncateText(singleLineText(props.item.label), props.nameWidth);
  const labelSpans = () => splitMatchSpans(displayLabel(), props.query, isFile());
  const description = () =>
    language() === 'vi' && props.item.kind === 'command'
      ? (vietnameseCommandDescriptions[props.item.label] ?? props.item.description)
      : props.item.description;

  return (
    <Box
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
      <Pointer selected={props.active} />
      <Box width={labelWidth()} minWidth={0}>
        <Text flexGrow={1} minWidth={0} preserveWhitespace color={labelColor()} wrap="truncate-end">
          <For each={labelSpans()}>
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
      <Show when={!isFile()}>
        <Box marginLeft={2} minWidth={0}>
          <TextLine
            width={props.descriptionWidth}
            color={ui.color(props.active ? 'selected' : 'dim')}
            wrap="truncate-end"
          >
            {truncateText(singleLineText(description()), props.descriptionWidth)}
          </TextLine>
        </Box>
      </Show>
    </Box>
  );
}
