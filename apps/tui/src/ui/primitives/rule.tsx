/** @jsxImportSource @opentui/solid */
import {useTerminalSize} from '../../contexts/terminal-size';
import {Text} from './primitives';
import {useUiTheme} from '../tokens/ui-theme';
/** `─` frames the composer and permission/question dialogs; `▔` opens panels (spec 7). */
export function Rule(props: {width?: number; color?: string; glyph?: '─' | '▔' | '╌'}) {
  const size = useTerminalSize();
  const theme = useUiTheme();
  return (
    <Text color={props.color ?? (theme.colors ? theme.tokens.border : undefined)}>
      {(props.glyph ?? '─').repeat(Math.max(0, Math.floor(props.width ?? size().columns)))}
    </Text>
  );
}
