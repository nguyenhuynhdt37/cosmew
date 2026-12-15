/** @jsxImportSource @opentui/solid */
import {createSignal, Show} from 'solid-js';
import {Box} from './primitives';
import {useKeymap} from '../../contexts/keymap';
import {KeyHint} from '../input/key-hint';
import {safeText, TextLine} from './text-line';

export interface TruncateProps {
  text: string;
  maxLines?: number;
  expanded?: boolean;
  onToggle?: () => void;
  isActive?: boolean;
  width?: number;
}

export function Truncate(props: TruncateProps) {
  const [localExpanded, setExpanded] = createSignal(false);
  const open = () => props.expanded ?? localExpanded();
  const lines = () => safeText(props.text).split('\n');
  const limit = () => Math.max(1, props.maxLines ?? 8);
  useKeymap(
    {
      expand: () => {
        if (props.expanded === undefined) setExpanded(value => !value);
        props.onToggle?.();
      },
    },
    {isActive: () => props.isActive ?? false},
  );
  return (
    <Box flexDirection="column" minWidth={0}>
      <TextLine width={props.width}>{(open() ? lines() : lines().slice(0, limit())).join('\n')}</TextLine>
      <Show when={lines().length > limit()}>
        <KeyHint keys="Ctrl+O" label={open() ? 'collapse' : `expand · +${lines().length - limit()} lines`} />
      </Show>
    </Box>
  );
}
