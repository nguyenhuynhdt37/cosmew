/** @jsxImportSource @opentui/solid */
import {Text} from '../primitives/primitives';
import {useTheme} from '../../contexts/theme';
import {safeText} from '../primitives/text-line';
import {textRoles, type KeyHintSpec} from '../tokens/design';
import {markPanelControl} from '../primitives/panel-controls';
export type KeyHintProps = KeyHintSpec;
export function KeyHint(props: KeyHintProps) {
  const {color} = useTheme();
  return (
    <Text ref={markPanelControl} color={color(textRoles.hint.token)}>
      {[props.keys, props.label].filter(Boolean).map(safeText).join(' ')}
    </Text>
  );
}
