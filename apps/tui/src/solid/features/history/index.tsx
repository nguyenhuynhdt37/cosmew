/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {createSignal, For, Show} from 'solid-js';
import {Box, Rule, Text, TextLine, safeText, truncateText, useUiTheme} from '../../ui';
import {useTerminalSize} from '../../hooks/use-terminal-size';
import {historyAge, recordHistory, splitQueryMatches} from './logic';
export {filterHistory, historyAge, recordHistory, searchHistory, splitQueryMatches} from './logic';

export function useHistory(initial: readonly string[] = []) {
  const [entries, setEntries] = createSignal<string[]>(
    initial.reduce<string[]>((items, text) => recordHistory(items, text), []),
  );
  return {
    get entries() {
      return entries();
    },
    setEntries,
    record: (content: string) => setEntries(items => recordHistory(items, content)),
  };
}

export interface HistoryProps {
  query: string;
  scope?: 'session' | 'project' | 'everywhere';
  timestamps?: readonly string[];
  /** Matching prompts, newest first (see `filterHistory`). */
  matches: readonly string[];
  selected?: number;
  width?: number;
  /** One-line notice that replaces the key help (for example "Not implemented"). */
  notice?: string;
  rows?: number;
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
  onScroll?: (delta: number) => void;
}

const oneLine = (text: string) => safeText(text).replace(/\s*\n\s*/g, ' ');

/**
 * Ctrl+R panel (spec 2): `▔` rule, title, the list on the left with a rounded preview box on the right
 * (stacked vertically below 56 columns), a rounded filter box, relative timestamps and the current history scope.
 */
export function History(props: HistoryProps) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const ui = useUiTheme();
  const total = () => Math.max(8, Math.floor(props.width ?? terminal().columns ?? 80));
  const room = () => total() - 2;
  const stacked = () => total() < 56;
  const listWidth = () => (stacked() ? room() : Math.max(6, Math.floor(room() * 0.5)));
  const previewWidth = () => (stacked() ? room() : Math.max(6, room() - listWidth() - 1));
  const index = () => Math.max(0, Math.min(props.selected ?? 0, props.matches.length - 1));
  const visible = () => Math.max(1, props.rows ?? 5);
  const previewRows = () => (stacked() ? Math.min(3, visible()) : visible());
  const start = () => Math.max(0, Math.min(index() - visible() + 1, Math.max(0, props.matches.length - visible())));
  const shown = () => props.matches.slice(start(), start() + visible());
  const preview = () =>
    safeText(props.matches[index()] ?? '')
      .split('\n')
      .slice(0, previewRows())
      .map(line => truncateText(line, Math.max(1, previewWidth() - 4)));
  const helpText = () =>
    props.notice ??
    (stacked()
      ? total() < 46
        ? '↑/↓ · ctrl+s · Enter · Esc'
        : tr('↑/↓ · ctrl+s scope · Enter use · Esc cancel', '↑/↓ · ctrl+s phạm vi · Enter dùng · Esc hủy')
      : tr(
          '↑/↓ to navigate · ctrl+s to change scope · Enter to use · Esc to cancel',
          '↑/↓ di chuyển · ctrl+s đổi phạm vi · Enter dùng · Esc hủy',
        ));
  const rowWidth = () => (stacked() ? listWidth() : Math.max(1, listWidth() - 1));

  return (
    <Box flexDirection="column" width={total()} minWidth={0}>
      <Rule width={total()} glyph="▔" />
      <Box paddingLeft={1}>
        <Text
          bold
          wrap="truncate-end"
        >{`${tr('Search prompts', 'Tìm lời nhắc')} · ${tr(props.scope ?? 'everywhere', props.scope === 'project' ? 'dự án' : 'mọi nơi')}`}</Text>
      </Box>
      <Box paddingLeft={1} flexDirection={stacked() ? 'column' : 'row'} minWidth={0}>
        <Box
          flexDirection="column"
          width={listWidth()}
          minWidth={0}
          onMouseScroll={event => {
            if (event.scroll) props.onScroll?.(event.scroll.direction === 'up' ? -1 : 1);
          }}
        >
          <Show
            when={props.matches.length > 0}
            fallback={
              <TextLine width={rowWidth()} color={ui.color('dim')}>
                {tr('No match', 'Không có kết quả')}
              </TextLine>
            }
          >
            <For each={shown()}>
              {(entry, offset) => {
                const itemIndex = () => start() + offset();
                const active = () => itemIndex() === index();
                const parts = () => splitQueryMatches(oneLine(entry), props.query);
                return (
                  <Box
                    width={rowWidth()}
                    minWidth={0}
                    onMouseDown={event => {
                      if (event.button !== 0 || event.modifiers.shift || event.modifiers.alt || event.modifiers.ctrl)
                        return;
                      event.stopPropagation();
                      if (active() && props.onAccept) props.onAccept(itemIndex());
                      else {
                        props.onSelect?.(itemIndex());
                        if (!props.onSelect) props.onAccept?.(itemIndex());
                      }
                    }}
                  >
                    <Text
                      flexGrow={1}
                      minWidth={0}
                      preserveWhitespace
                      color={active() ? ui.color('selected') : ui.color('dim')}
                      wrap="truncate-end"
                    >
                      {`${active() ? '❯ ' : '  '}${props.timestamps ? historyAge(props.timestamps[itemIndex()] ?? '').padEnd(8) + ' ' : ''}`}
                      <For each={parts()}>
                        {part => (
                          <Text
                            bold={part.match}
                            color={part.match ? (active() ? ui.color('selected') : ui.color('accent')) : undefined}
                            underline={part.match && !active()}
                          >
                            {part.text}
                          </Text>
                        )}
                      </For>
                    </Text>
                  </Box>
                );
              }}
            </For>
          </Show>
        </Box>
        <Box
          flexDirection="column"
          width={previewWidth()}
          minWidth={0}
          borderStyle="round"
          borderColor={ui.color('dim')}
          paddingX={1}
          height={previewRows() + 2}
        >
          <For each={preview()}>
            {line => (
              <TextLine width={Math.max(1, previewWidth() - 4)} wrap="truncate-end">
                {line}
              </TextLine>
            )}
          </For>
        </Box>
      </Box>
      <Box paddingLeft={1} width={total()} minWidth={0}>
        <Box
          borderStyle="round"
          borderColor={props.query ? ui.color('selected') : ui.color('dim')}
          width={total() - 2}
          paddingX={1}
          minWidth={0}
        >
          <Text color={ui.color('dim')}>{'⌕ '}</Text>
          <Show
            when={props.query}
            fallback={
              <Text color={ui.color('dim')} wrap="truncate-end">
                {tr('Filter history…', 'Lọc lịch sử…')}
              </Text>
            }
          >
            <Text wrap="truncate-start" flexGrow={1} minWidth={0}>
              {`${truncateText(safeText(props.query), Math.max(1, total() - 9), 'start')}▏`}
            </Text>
          </Show>
        </Box>
      </Box>
      <Box paddingLeft={2} minWidth={0}>
        <TextLine width={Math.max(1, total() - 2)} color={ui.color('dim')} wrap="truncate-end">
          {helpText()}
        </TextLine>
      </Box>
    </Box>
  );
}
