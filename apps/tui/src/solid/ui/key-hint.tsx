/** @jsxImportSource @opentui/solid */
import {Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {safeText} from './text-line';
export interface KeyHintProps {
  keys: string;
  label: string;
}
export function KeyHint(props: KeyHintProps) {
  const {color} = useTheme();
  return <Text color={color('foregroundMuted')}>{`${safeText(props.keys)} ${safeText(props.label)}`}</Text>;
}
