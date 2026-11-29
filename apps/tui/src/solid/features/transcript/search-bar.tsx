/** @jsxImportSource @opentui/solid */
import {Box, Text, Rule} from '../../ui';
import type {Key} from '../../core/key';
import {createKeybindings} from '../../contexts/keymap';
import {safeText} from '../../../core/ui/text-layout';

export function SearchBar(props: {
  query: string;
  onChange(query: string): void;
  onClose(keep: boolean): void;
  width: number;
  badge?: string | null;
  count?: number;
}) {
  const edit = (input: string, key: Key) => {
    if (key.escape) props.onClose(false);
    else if (key.return) props.onClose(true);
    else if (key.backspace || key.delete) props.onChange(Array.from(props.query).slice(0, -1).join(''));
    else if (!key.ctrl && !key.meta && input) props.onChange(props.query + safeText(input));
    else if (key.ctrl && input === 'u') props.onChange('');
    return true;
  };
  createKeybindings(
    {Transcript: {'transcript:exit': () => props.onClose(false)}, Chat: {'chat:submit': () => props.onClose(true)}},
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
