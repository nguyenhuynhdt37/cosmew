/** @jsxImportSource @opentui/solid */
import {onCleanup} from 'solid-js';
import {usePaste} from '@opentui/solid';
import {backspaceUnicode, Box, Text, Rule} from '../../ui';
import type {Key} from '../../core/key';
import {createKeybindings} from '../../contexts/keymap';
import {useInputEnabled} from '../../contexts/input-scope';
import {safeText} from '../../../core/ui/text-layout';
import {readClipboardText} from '../../../clipboard';

const pasteTextDecoder = new TextDecoder();

export function SearchBar(props: {
  query: string;
  onChange(query: string): void;
  onClose(keep: boolean): void;
  width: number;
  badge?: string | null;
  count?: number;
  readClipboard?: () => Promise<string | undefined>;
}) {
  const enabled = useInputEnabled();
  let mounted = true;
  let pastingClipboard = false;
  onCleanup(() => {
    mounted = false;
  });
  const appendText = (raw: string) => {
    const clean = safeText(raw.replace(/\r\n|[\r\n]/g, ' '));
    if (clean) props.onChange(props.query + clean);
  };
  const pasteFromClipboard = () => {
    if (pastingClipboard) return;
    pastingClipboard = true;
    const reader = props.readClipboard ?? readClipboardText;
    void Promise.resolve()
      .then(() => reader())
      .then(text => {
        if (mounted && enabled() && text) appendText(text);
      })
      .catch(() => {
        /* Clipboard unavailable on this host; ignore silently. */
      })
      .finally(() => {
        pastingClipboard = false;
      });
  };
  usePaste(event => {
    if (!enabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    appendText(pasteTextDecoder.decode(event.bytes));
  });
  const edit = (input: string, key: Key) => {
    if (key.eventType === 'release') return;
    const lower = input.toLowerCase();
    if (key.escape) props.onClose(false);
    else if (key.return) props.onClose(true);
    else if ((key.ctrl || key.super || key.meta) && lower === 'v') pasteFromClipboard();
    else if (key.ctrl && lower === 'u') props.onChange('');
    else if (key.backspace || key.delete) props.onChange(backspaceUnicode(props.query));
    else if (!key.ctrl && !key.meta && !key.super && input) appendText(input);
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
  const hints = () =>
    [
      props.badge,
      props.width >= 70 && (props.count ?? 0) > 0 ? 'enter to keep' : null,
      props.width >= 50 ? 'esc to cancel' : null,
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <Box flexDirection="column" width={props.width} flexShrink={0}>
      <Rule width={props.width} />
      <Box paddingLeft={2} width={props.width}>
        <Box flexGrow={1} flexShrink={1} width={0}>
          <Text preserveWhitespace>{`⌕ ${props.query || 'Search transcript…'}`}</Text>
        </Box>
        <Box flexShrink={0} paddingX={2}>
          <Text dimColor>{hints()}</Text>
        </Box>
      </Box>
    </Box>
  );
}
