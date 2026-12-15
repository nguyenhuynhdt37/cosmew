/** @jsxImportSource @opentui/solid */
import {createMemo, useContext, Index} from 'solid-js';
import {Box, Text} from '../primitives/primitives';
import {useTheme} from '../../contexts/theme';
import {safeText} from '../primitives/text-line';
import {HighlightedText, useHighlightedCode, wrapHighlightedLine} from './highlight';
import {ScrollCoordinates, WindowedRows} from '../primitives/windowed-rows';
export {useHighlightedCode} from './highlight';
export type {CodeBlockProps} from './code-block-types';
import type {CodeBlockProps} from './code-block-types';
export function CodeBlock(props: CodeBlockProps) {
  const theme = useTheme();
  const scroll = useContext(ScrollCoordinates);
  const rawCode = () => props.code ?? '';
  const source = createMemo(() => safeText(rawCode().slice(0, 262144)));
  const lang = () =>
    safeText(props.language ?? '')
      .trim()
      .split(/\s+/)[0] ?? '';
  const rendered = useHighlightedCode(
    source,
    () => (['sh', 'zsh', 'shell'].includes(lang().toLowerCase()) ? 'bash' : lang().toLowerCase()),
    () => !!props.provisional,
  );
  const lines = createMemo(() => rendered().split('\n'));
  const digits = () => String(lines().length).length;
  const physical = createMemo(() => {
    if (!scroll || props.width === undefined) return [];
    const columns = Math.max(1, Math.floor(props.width));
    const width = Math.max(1, columns - (props.lineNumbers ? digits() + 3 : 0));
    return lines().flatMap((line, index) =>
      wrapHighlightedLine(line, width).map((runs, continuation) => ({index, continuation, runs})),
    );
  });
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      {lang() && props.label !== false ? (
        <Text wrap="truncate-end" color={theme.color('foregroundMuted')}>
          {lang()}
        </Text>
      ) : null}
      {scroll && props.width !== undefined ? (
        <WindowedRows
          count={physical().length}
          render={(first, end) => (
            <Index each={physical().slice(first(), end())}>
              {row => (
                <Box height={1} flexShrink={0} minWidth={0}>
                  {props.lineNumbers ? (
                    <Text color={theme.color('foregroundSubtle')}>
                      {row().continuation
                        ? ' '.repeat(digits() + 3)
                        : `${String(row().index + 1).padStart(digits())} │ `}
                    </Text>
                  ) : null}
                  <Text wrap="truncate-end" color={props.foreground}>
                    {row().runs.length ? (
                      <Index each={row().runs}>{run => <Text color={run().color}>{run().text}</Text>}</Index>
                    ) : (
                      ' '
                    )}
                  </Text>
                </Box>
              )}
            </Index>
          )}
        />
      ) : (
        <Index each={lines()}>
          {(line, index) => (
            <Box minWidth={0}>
              {props.lineNumbers ? (
                <Box flexShrink={0}>
                  <Text color={theme.color('foregroundSubtle')}>{String(index + 1).padStart(digits())} │ </Text>
                </Box>
              ) : null}
              <Box minWidth={0} flexShrink={1}>
                <Text wrap="wrap" color={props.foreground}>
                  {line() ? <HighlightedText text={line()} /> : ' '}
                </Text>
              </Box>
            </Box>
          )}
        </Index>
      )}
      {rawCode().length > 262144 ? (
        <Text color={theme.color('foregroundMuted')}>… code truncated at 262144 characters</Text>
      ) : null}
    </Box>
  );
}
