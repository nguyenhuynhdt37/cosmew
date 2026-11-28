/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {Box, Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {safeText} from './text-line';
import {HighlightedText, useHighlightedCode} from './highlight';
export {useHighlightedCode} from './highlight';
export type {CodeBlockProps} from '../../ink/ui/code-block';
import type {CodeBlockProps} from '../../ink/ui/code-block';
export function CodeBlock(props: CodeBlockProps) {
  const theme = useTheme();
  const source = createMemo(() => safeText(props.code.slice(0, 262144)));
  const lang = () => safeText(props.language ?? '').split(/\s/)[0] ?? '';
  const rendered = useHighlightedCode(source, () =>
    ['sh', 'zsh', 'shell'].includes(lang().toLowerCase()) ? 'bash' : lang().toLowerCase(),
  );
  const lines = createMemo(() => rendered().split('\n'));
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      {lang() && props.label !== false ? <Text color={theme.color('foregroundMuted')}>{lang()}</Text> : null}
      {lines().map((line, index) => (
        <Box minWidth={0}>
          {props.lineNumbers ? (
            <Text color={theme.color('foregroundSubtle')}>
              {String(index + 1).padStart(String(lines().length).length)} │{' '}
            </Text>
          ) : null}
          <Box minWidth={0} flexShrink={1}>
            <Text wrap="wrap" color={props.foreground}>
              {line ? <HighlightedText text={line} /> : ' '}
            </Text>
          </Box>
        </Box>
      ))}
      {props.code.length > 262144 ? <Text>… code truncated at 262144 characters</Text> : null}
    </Box>
  );
}
