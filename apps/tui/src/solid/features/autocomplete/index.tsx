/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Show} from 'solid-js';
import {Box, Pointer, SectionHeader, TextLine, safeText, truncatePath, truncateText, useUiTheme} from '../../ui';
import {useTerminalSize} from '../../hooks/use-terminal-size';
import {menuWindow, type Completion} from '../../../core/features/autocomplete/logic';
export {
  completionContext,
  getCompletions,
  menuWindow,
  type Completion,
  type CompletionContext,
} from '../../../core/features/autocomplete/logic';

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

/** The selected result stays visible in a fixed-height list of single-row matches. */
export function Autocomplete(props: AutocompleteProps) {
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const room = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const contentWidth = () => Math.max(1, room() - 4);
  const nameWidth = () => Math.min(34, Math.max(1, Math.floor(contentWidth() * 0.42)));
  const descriptionWidth = () => Math.max(1, contentWidth() - nameWidth() - 2);
  const selected = () => Math.min(props.selected ?? 0, props.items.length - 1);
  const budget = () => Math.max(1, props.visibleRows ?? (terminal().rows < 16 ? 3 : 5));
  const range = createMemo(() => menuWindow(props.items.length, selected(), budget()));
  const title = createMemo(() => {
    const kinds = new Set(props.items.map(item => item.kind));
    const label = kinds.has('file')
      ? 'Files'
      : kinds.has('emoji')
        ? 'Emoji'
        : kinds.has('skill')
          ? kinds.size === 1
            ? 'Skills'
            : 'Commands & skills'
          : 'Commands';
    return `${label} · ${props.items.length} ${props.items.length === 1 ? 'match' : 'matches'}`;
  });
  const oneLine = (value: string) => safeText(value).replace(/\s+/g, ' ').trim();

  return (
    <Show when={props.items.length}>
      <Box flexDirection="column" width={room()} paddingLeft={2} minWidth={0}>
        <SectionHeader title={title()} />
        <For each={props.items.slice(range().start, range().end)}>
          {(item, offset) => {
            const active = () => range().start + offset() === selected();
            const nameColor = () =>
              ui.color(
                active() ? 'selected' : item.kind === 'skill' || item.kind === 'mcp-prompt' ? 'thinking' : 'command',
              );
            return (
              <Box minWidth={0}>
                <Pointer selected={active()} />
                <Show
                  when={item.kind !== 'file'}
                  fallback={
                    <TextLine
                      width={contentWidth()}
                      color={ui.color(active() ? 'selected' : 'path')}
                      wrap="truncate-end"
                    >
                      {truncatePath(safeText(item.label).replace(/^@/, '').replace(/\n/g, ' '), contentWidth())}
                    </TextLine>
                  }
                >
                  <TextLine width={nameWidth()} color={nameColor()} wrap="truncate-end">
                    {truncateText(oneLine(item.label), nameWidth())}
                  </TextLine>
                  <Box marginLeft={2} minWidth={0}>
                    <TextLine
                      width={descriptionWidth()}
                      color={ui.color(active() ? 'selected' : 'dim')}
                      wrap="truncate-end"
                    >
                      {truncateText(oneLine(item.description), descriptionWidth())}
                    </TextLine>
                  </Box>
                </Show>
              </Box>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
