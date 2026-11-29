/** @jsxImportSource @opentui/solid */
import {Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {safeText} from './text-line';
import {textRoles, type KeyHintSpec} from './design';
export type KeyHintProps = KeyHintSpec;
export function KeyHint(props: KeyHintProps) {
  const {color} = useTheme();
  return (
    <Text color={color(textRoles.hint.token)}>{[props.keys, props.label].filter(Boolean).map(safeText).join(' ')}</Text>
  );
}
