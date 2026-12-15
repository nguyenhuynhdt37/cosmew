/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {createSignal, For, Show} from 'solid-js';
import {Box, Text} from '../../ui/primitives/primitives';
import {Rule} from '../../ui/primitives/rule';
import {TextLine, safeText, truncateText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {useTerminalSize} from '../../contexts/terminal-size';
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
 * Ctrl+R panel, laid out like /resume: `▔` rule, title, rounded filter box, single-line rows, an unboxed preview
 * shown only for prompts that do not fit their row, relative timestamps and the current history scope.
 */
export function History(props: HistoryProps) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const ui = useUiTheme();
  const total = () => Math.max(8, Math.floor(props.width ?? terminal().columns ?? 80));
  const room = () => total() - 4;
  const rowWidth = () => room();
  const index = () => Math.max(0, Math.min(props.selected ?? 0, props.matches.length - 1));
  const visible = () => Math.max(1, props.rows ?? 5);
  const previewRows = () => Math.min(3, visible());
  const start = () => Math.max(0, Math.min(index() - visible() + 1, Math.max(0, props.matches.length - visible())));
  const shown = () => props.matches.slice(start(), start() + visible());
  const preview = () =>
    safeText(props.matches[index()] ?? '')
      .split('\n')
      .slice(0, previewRows())
      .map(line => truncateText(line, Math.max(1, rowWidth() - 4)));
  const helpText = () =>
    props.notice ??
    (total() < 56
      ? total() < 46
        ? '↑/↓ · ctrl+s · Enter · Esc'
        : tr('↑/↓ · ctrl+s scope · Enter use · Esc cancel', '↑/↓ · ctrl+s phạm vi · Enter dùng · Esc hủy')
      : tr(
          '↑/↓ to navigate · ctrl+s to change scope · Enter to use · Esc to cancel',
          '↑/↓ di chuyển · ctrl+s đổi phạm vi · Enter dùng · Esc hủy',
        ));

  // Like /resume: filter box on top, single-line rows, and an unboxed preview that only appears when the
  // selected prompt does not already fit on its row.
  const selectedText = () => safeText(props.matches[index()] ?? '');
  const needsPreview = () => {
    const text = selectedText();
    return text.includes('\n') || text.length > rowWidth() - 4;
  };

  return (
    <Box flexDirection="column" width={total()} minWidth={0}>
      <Rule width={total()} glyph="▔" />
      <Box paddingLeft={2}>
        <Text
          bold
          wrap="truncate-end"
        >{`${tr('Search prompts', 'Tìm lời nhắc')} · ${tr(props.scope ?? 'everywhere', props.scope === 'project' ? 'dự án' : 'mọi nơi')}`}</Text>
      </Box>
      <Box paddingLeft={2} width={total()} minWidth={0}>
        <Box
          borderStyle="round"
          borderColor={props.query ? ui.color('selected') : ui.color('dim')}
          width={total() - 4}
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
              {`${truncateText(safeText(props.query), Math.max(1, total() - 11), 'start')}▏`}
            </Text>
          </Show>
        </Box>
      </Box>
      <Box paddingLeft={2} flexDirection="column" minWidth={0}>
        <Box
          flexDirection="column"
          width={rowWidth()}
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
        <Show when={needsPreview()}>
          <Box flexDirection="column" minWidth={0} paddingTop={1}>
            <TextLine width={rowWidth()} color={ui.color('dim')} wrap="truncate-end">
              {tr('Preview', 'Xem trước')}
            </TextLine>
            <For each={preview()}>
              {line => (
                <TextLine width={Math.max(1, rowWidth() - 2)} wrap="truncate-end">
                  {`  ${line}`}
                </TextLine>
              )}
            </For>
          </Box>
        </Show>
      </Box>
      <Box paddingLeft={2} minWidth={0}>
        <TextLine width={Math.max(1, total() - 2)} color={ui.color('dim')} wrap="truncate-end">
          {helpText()}
        </TextLine>
      </Box>
    </Box>
  );
}
