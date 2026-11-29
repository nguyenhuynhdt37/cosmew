/** @jsxImportSource @opentui/solid */
import {createMemo, useContext, Index} from 'solid-js';
import {Box, Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {safeText} from './text-line';
import {HighlightedText, highlightedRuns, useHighlightedCode} from './highlight';
import {ScrollCoordinates, WindowedRows} from './windowed-rows';
import {wrapSource} from '../../core/ui/diff-logic';
export {useHighlightedCode} from './highlight';
export type {CodeBlockProps} from '../../core/ui/code-block-types';
import type {CodeBlockProps} from '../../core/ui/code-block-types';
export function CodeBlock(props: CodeBlockProps) {
  const theme = useTheme();
  const scroll = useContext(ScrollCoordinates);
  const source = createMemo(() => safeText(props.code.slice(0, 262144)));
  const lang = () => safeText(props.language ?? '').split(/\s/)[0] ?? '';
  const rendered = useHighlightedCode(
    source,
    () => (['sh', 'zsh', 'shell'].includes(lang().toLowerCase()) ? 'bash' : lang().toLowerCase()),
    () => !!props.provisional,
  );
  const lines = createMemo(() => rendered().split('\n'));
  const digits = () => String(lines().length).length;
  const physical = createMemo(() => {
    if (!scroll || props.width === undefined) return [];
    const width = Math.max(1, (props.width ?? 80) - (props.lineNumbers ? digits() + 3 : 0));
    return lines().flatMap((line, index) => {
      const runs = highlightedRuns(line);
      let runIndex = 0,
        consumed = 0;
      return wrapSource(runs.map(run => run.text).join(''), width).map((text, continuation) => {
        const row: ReturnType<typeof highlightedRuns> = [];
        let remaining = text.length;
        while (remaining && runIndex < runs.length) {
          const run = runs[runIndex]!;
          const length = Math.min(remaining, run.text.length - consumed);
          row.push({text: run.text.slice(consumed, consumed + length), color: run.color});
          remaining -= length;
          consumed += length;
          if (consumed === run.text.length) {
            runIndex++;
            consumed = 0;
          }
        }
        return {index, continuation, runs: row};
      });
    });
  });
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      {lang() && props.label !== false ? <Text color={theme.color('foregroundMuted')}>{lang()}</Text> : null}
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
                <Text color={theme.color('foregroundSubtle')}>{String(index + 1).padStart(digits())} │ </Text>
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
      {props.code.length > 262144 ? <Text>… code truncated at 262144 characters</Text> : null}
    </Box>
  );
}
