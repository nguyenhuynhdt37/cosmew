/** @jsxImportSource @opentui/solid */
import {Show, createComputed, createSignal} from 'solid-js';
import {
  applyCursorEditKey,
  Box,
  insertAtCursor,
  Rule,
  sanitizeInlineInput,
  sliceCursorWindow,
  snapCursor,
  stringCells,
  Text,
  useInlinePaste,
  useUiTheme,
  type CursorEditState,
} from '../../ui';
import type {Key} from '../../core/key';
import {createKeybindings} from '../../contexts/keymap';
import {safeText} from '../../../core/ui/text-layout';

const MAX_QUERY_LENGTH = 512;

export function SearchBar(props: {
  query: string;
  onChange(query: string): void;
  onClose(keep: boolean): void;
  width: number;
  badge?: string | null;
  count?: number;
  readClipboard?: () => Promise<string | undefined>;
}) {
  const ui = useUiTheme();
  const [editState, setEditState] = createSignal<CursorEditState>({
    text: props.query,
    cursor: props.query.length,
  });
  createComputed(() => {
    const external = props.query;
    setEditState(prev => (prev.text === external ? prev : {text: external, cursor: external.length}));
  });
  const applyNext = (next?: CursorEditState) => {
    if (!next) return;
    const normalized: CursorEditState = {
      text: next.text,
      cursor: snapCursor(next.text, next.cursor),
    };
    setEditState(normalized);
    if (normalized.text !== props.query) props.onChange(normalized.text);
  };
  const pasteFromClipboard = useInlinePaste({
    active: () => true,
    readClipboard: props.readClipboard,
    onText: raw => {
      const current = editState();
      const normalized = raw.replace(/\r\n|[\r\n]/g, ' ');
      const clean = current.cursor > 0 ? safeText(normalized) : sanitizeInlineInput(raw, true);
      if (!clean) return;
      applyNext(insertAtCursor(current, clean, false, MAX_QUERY_LENGTH));
    },
  });
  const edit = (input: string, key: Key) => {
    if (key.eventType === 'release') return;
    if (key.escape) {
      props.onClose(false);
      return true;
    }
    if (key.return) {
      props.onClose(true);
      return true;
    }
    const result = applyCursorEditKey(editState(), input, key, MAX_QUERY_LENGTH, pasteFromClipboard);
    if (result.next) applyNext(result.next);
    return true;
  };
  createKeybindings(
    {
      Transcript: {'transcript:exit': () => props.onClose(false)},
      Chat: {'chat:submit': () => props.onClose(true), 'chat:imagePaste': pasteFromClipboard},
    },
    {rawFirst: true, onKey: edit},
  );
  createKeybindings({}, {onKey: edit});
  const badgeText = () => props.badge ?? (editState().text && props.count === 0 ? '0 matches' : undefined);
  const isNoMatch = () => {
    const status = badgeText();
    return status === '0 matches' || status === 'no matches';
  };
  const trailingHints = () =>
    [
      props.width >= 70 && (props.count ?? 0) > 0 ? 'enter to keep' : null,
      props.width >= 50 ? 'esc to cancel' : null,
    ].filter((item): item is string => Boolean(item));
  const rightCells = () => {
    const parts = [badgeText(), ...trailingHints()].filter(Boolean);
    return parts.length ? stringCells(parts.join(' · ')) + 4 : 2;
  };
  const inputCells = () => Math.max(4, props.width - 4 - rightCells());
  const renderedInput = () => {
    const current = editState();
    if (!current.text) return undefined;
    return sliceCursorWindow(current.text, current.cursor, inputCells());
  };
  return (
    <Box flexDirection="column" width={props.width} flexShrink={0}>
      <Rule width={props.width} />
      <Box paddingLeft={2} width={props.width}>
        <Box flexGrow={1} flexShrink={1} width={0}>
          <Text preserveWhitespace>
            {'⌕ '}
            {renderedInput() ?? <Text dimColor>Search transcript…</Text>}
          </Text>
        </Box>
        <Box flexShrink={0} paddingX={2}>
          <Show when={badgeText()}>
            {status => (
              <Text color={isNoMatch() ? ui.color('warning') : undefined} dimColor={!isNoMatch()}>
                {status()}
              </Text>
            )}
          </Show>
          {badgeText() && trailingHints().length ? <Text dimColor>{' · '}</Text> : null}
          {trailingHints().length ? <Text dimColor>{trailingHints().join(' · ')}</Text> : null}
        </Box>
      </Box>
    </Box>
  );
}
