/** @jsxImportSource @opentui/solid */
import {createSignal, For, Show} from 'solid-js';
import {Box, Pointer, TextLine, safeText, useUiTheme} from '../../ui';
import {useTerminalSize} from '../../hooks/use-terminal-size';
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
  const [selected, setSelected] = createSignal<number | null>(null);
  const [dismissed, setDismissed] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  return {
    get selected() {
      return selected();
    },
    setSelected,
    get dismissed() {
      return dismissed();
    },
    setDismissed,
    get expanded() {
      return expanded();
    },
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
export function Autocomplete(props: AutocompleteProps) {
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const room = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const nameWidth = () => Math.min(40, Math.max(1, Math.floor((room() - 4) * 0.45)));
  const descriptionWidth = () => Math.max(1, room() - 4 - nameWidth());
  const selectedProp = () => props.selected ?? 0;
  const index = () => Math.max(0, Math.min(selectedProp(), props.items.length - 1));
  const range = () => menuWindow(props.items, index(), descriptionWidth(), Math.max(1, props.visibleRows ?? 5));
  const visibleItems = () => props.items.slice(range().start, range().end);

  return (
    <Box flexDirection="column" width={room()} minWidth={0}>
      <For each={visibleItems()}>
        {(item, offset) => {
          const active = () => selectedProp() >= 0 && range().start + offset() === index();
          const tint = () => (active() ? ui.color('selected') : ui.color('dim'));
          return (
            <Show
              when={item.kind === 'file'}
              fallback={
                <Box paddingLeft={2} minWidth={0}>
                  <Pointer selected={active()} />
                  <TextLine
                    width={nameWidth()}
                    color={
                      active()
                        ? tint()
                        : ui.color(item.kind === 'skill' || item.kind === 'mcp-prompt' ? 'thinking' : 'command')
                    }
                    wrap="truncate-end"
                  >
                    {safeText(item.label)}
                  </TextLine>
                  <Box flexDirection="column" width={descriptionWidth()} minWidth={0}>
                    <For each={descriptionLines(item.description, descriptionWidth())}>
                      {line => (
                        <TextLine width={descriptionWidth()} color={tint()} wrap="truncate-end">
                          {line}
                        </TextLine>
                      )}
                    </For>
                  </Box>
                </Box>
              }
            >
              <Box paddingLeft={2} minWidth={0}>
                <Pointer selected={active()} />
                <TextLine
                  width={Math.max(1, room() - 4)}
                  color={active() ? tint() : ui.color('path')}
                  wrap="truncate-end"
                >
                  {`+ ${safeText(item.label.replace(/^@/, ''))}`}
                </TextLine>
              </Box>
            </Show>
          );
        }}
      </For>
    </Box>
  );
}
