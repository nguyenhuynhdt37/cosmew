/** @jsxImportSource @opentui/solid */
import {Text} from './primitives';
import {useUiTheme} from '../tokens/ui-theme';
export function Pointer(props: {selected?: boolean}) {
  const {color} = useUiTheme();
  return <Text color={props.selected ? color('selected') : undefined}>{props.selected ? '❯ ' : '  '}</Text>;
}
