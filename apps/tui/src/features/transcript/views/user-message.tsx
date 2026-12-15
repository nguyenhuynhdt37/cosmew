/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText, stringCells, wrapRuns} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {promptRuns} from '../presentation';
import {splitSearchHighlights} from '../search';

export const MAX_USER_ROWS = 200;

/** Preserve the command name and inline code styling through line wrapping. */
export interface UserMessageProps {
  text: string;
  width?: number;
  /** Dim text for a message that is still queued. */
  queued?: boolean;
  searchQuery?: string;
}

type RunStyle = 'command' | 'code' | 'match' | 'command:match' | 'code:match';

/** `❯ text` on the user-message background, full row width, continuation rows indented 2. */
export function UserMessage(props: UserMessageProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const view = createMemo(() => {
    const {text, width = 80, queued = false, searchQuery} = props;

    const bg = ui.color('userMessage');
    const foreground = theme.color(queued ? 'foregroundMuted' : 'foreground');
    const tint = {command: ui.color('command'), code: theme.color('markdownCode')};
    const baseRuns = promptRuns(safeText(text));
    const runs = searchQuery
      ? baseRuns.flatMap(run =>
          splitSearchHighlights(run.text, searchQuery).map(part => ({
            text: part.text,
            style: (part.match ? (run.style ? `${run.style}:match` : 'match') : run.style) as RunStyle | undefined,
          })),
        )
      : baseRuns;
    const lines = wrapRuns<RunStyle>(runs as {text: string; style?: RunStyle}[], Math.max(1, width - 2));
    const shown = lines.slice(0, MAX_USER_ROWS);
    return (
      <Box flexDirection="column" width={width} minWidth={0}>
        {shown.map((line, index) => {
          const used = line.reduce((total, run) => total + stringCells(run.text), 0);
          return (
            <Text backgroundColor={bg}>
              <Text color={ui.color('dim')}>{index === 0 ? '❯ ' : '  '}</Text>
              {line.map(run => {
                const isMatch = run.style === 'match' || run.style?.endsWith(':match');
                const baseStyle =
                  run.style === 'command' || run.style === 'command:match'
                    ? 'command'
                    : run.style === 'code' || run.style === 'code:match'
                      ? 'code'
                      : undefined;
                return (
                  <Text
                    inverse={isMatch || undefined}
                    color={isMatch ? ui.color('accent') : baseStyle ? tint[baseStyle] : foreground}
                  >
                    {run.text}
                  </Text>
                );
              })}
              {' '.repeat(Math.max(0, width - 2 - used))}
            </Text>
          );
        })}
        {lines.length > shown.length ? (
          <Text color={ui.color('dim')}>{`… +${lines.length - shown.length} lines`}</Text>
        ) : null}
      </Box>
    );
  });
  return <>{view()}</>;
}
