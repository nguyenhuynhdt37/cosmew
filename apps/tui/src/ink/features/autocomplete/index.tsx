/** @jsxImportSource react */
import {useTerminalSize} from '../../hooks/use-terminal-size';
import {useState} from 'react';
import {Box} from '../../render';
import {Pointer, TextLine, safeText} from '../../ui';
import {useUiTheme} from '../../ui/ui-theme';
import {descriptionLines, menuWindow, type Completion} from './logic';
export {
  completionContext,
  descriptionLines,
  getCompletions,
  itemRows,
  menuWindow,
  type Completion,
  type CompletionContext,
} from './logic';

export function useAutocomplete() {
  const [selected, setSelected] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  return {
    selected,
    setSelected,
    dismissed,
    setDismissed,
    expanded,
    setExpanded,
  };
}
export interface AutocompleteProps {
  items: readonly Completion[];
  selected?: number;
  visibleRows?: number;
  width?: number;
}
/** Name column 42 cells from the pointer, accented selection, files as `+ path`. */
export function Autocomplete({items, selected = 0, visibleRows = 5, width}: AutocompleteProps) {
  const ui = useUiTheme();
  const {columns} = useTerminalSize();
  const room = Math.max(1, width ?? columns ?? 80);
  const nameWidth = Math.min(40, Math.max(1, Math.floor((room - 4) * 0.45)));
  const descriptionWidth = Math.max(1, room - 4 - nameWidth);
  const index = Math.max(0, Math.min(selected, items.length - 1));
  const {start, end} = menuWindow(items, index, descriptionWidth, Math.max(1, visibleRows));
  return (
    <Box flexDirection="column" width={room} minWidth={0}>
      {items.slice(start, end).map((item, offset) => {
        const active = selected >= 0 && start + offset === index;
        const tint = active ? ui.color('selected') : ui.color('dim');
        if (item.kind === 'file')
          return (
            <Box key={`${item.kind}:${item.label}`} paddingLeft={2} minWidth={0}>
              <Pointer selected={active} />
              <TextLine width={Math.max(1, room - 4)} color={active ? tint : ui.color('path')} wrap="truncate-end">
                {`+ ${safeText(item.label.replace(/^@/, ''))}`}
              </TextLine>
            </Box>
          );
        return (
          <Box key={`${item.kind}:${item.label}`} paddingLeft={2} minWidth={0}>
            <Pointer selected={active} />
            <TextLine
              width={nameWidth}
              color={
                active ? tint : ui.color(item.kind === 'skill' || item.kind === 'mcp-prompt' ? 'thinking' : 'command')
              }
              wrap="truncate-end"
            >
              {safeText(item.label)}
            </TextLine>
            <Box flexDirection="column" width={descriptionWidth} minWidth={0}>
              {descriptionLines(item.description, descriptionWidth).map((line, n) => (
                <TextLine key={n} width={descriptionWidth} color={tint} wrap="truncate-end">
                  {line}
                </TextLine>
              ))}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
