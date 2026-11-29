/** @jsxImportSource @opentui/solid */
import {Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {safeText} from './text-line';
import {textRoles, type KeyHintSpec} from './design';
import {markPanelControl} from './panel-controls';
export type KeyHintProps = KeyHintSpec;
export function KeyHint(props: KeyHintProps) {
  const {color} = useTheme();
  return (
    <Text ref={markPanelControl} color={color(textRoles.hint.token)}>
      {[props.keys, props.label].filter(Boolean).map(safeText).join(' ')}
    </Text>
  );
}
