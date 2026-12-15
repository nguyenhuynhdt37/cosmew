/** @jsxImportSource @opentui/solid */
import {Box, Text} from '../primitives/primitives';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiTheme} from '../tokens/ui-theme';
import {safeText} from '../primitives/text-line';
export interface SearchBoxProps {
  /** Text typed so far; empty shows the muted placeholder. */
  value?: string;
  /** Shown after `⌕ ` while empty (`Search…`, `Search settings…`, `Filter history…`). */
  placeholder?: string;
  /** Total width of the framed box; defaults to the terminal width minus the 2-column indent on both sides. */
  width?: number;
  /** Show the caret (the box owns the keyboard). */
  focused?: boolean;
  /** Use a softer border when the search box is not active. */
  mutedBorder?: boolean;
  /** Handle pointer clicks on the search box. */
  onClick?: () => void;
}
/** The bordered `⌕` search box of the command panels (spec 7): rounded frame in the selection colour. */
export function SearchBox(props: SearchBoxProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const size = useTerminalSize();
  const clean = () => safeText(props.value ?? '').replace(/\n/g, ' ');
  return (
    <Box
      borderStyle="round"
      borderColor={props.mutedBorder ? ui.color('dim') : ui.color('selected')}
      width={Math.max(6, props.width ?? size().columns - 4)}
      paddingX={1}
      minWidth={0}
      onMouseDown={() => props.onClick?.()}
    >
      <Text color={color('foregroundMuted')}>{'⌕ '}</Text>
      {clean() ? (
        <Text>
          {clean()}
          {props.focused !== false ? '▏' : ''}
        </Text>
      ) : (
        <Text color={color('foregroundMuted')}>{safeText(props.placeholder ?? 'Search…')}</Text>
      )}
    </Box>
  );
}
