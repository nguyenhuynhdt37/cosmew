/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {useTheme} from '../../contexts/theme';
import {Box, Text, safeText, stringCells, wrapRuns} from '../../ui';
import {useUiTheme} from '../../ui/ui-theme';
import {promptRuns} from '../../../core/features/transcript/presentation';

export const MAX_USER_ROWS = 200;

/** Preserve the command name and inline code styling through line wrapping. */
export interface UserMessageProps {
  text: string;
  width?: number;
  /** Dim text for a message that is still queued. */
  queued?: boolean;
}

/** `❯ text` on the user-message background, full row width, continuation rows indented 2. */
export function UserMessage(props: UserMessageProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const view = createMemo(() => {
    const {text, width = 80, queued = false} = props;

    const bg = ui.color('userMessage');
    const foreground = theme.color(queued ? 'foregroundMuted' : 'foreground');
    const tint = {command: ui.color('command'), code: theme.color('markdownCode')};
    const lines = wrapRuns(promptRuns(safeText(text)), Math.max(1, width - 2));
    const shown = lines.slice(0, MAX_USER_ROWS);
    return (
      <Box flexDirection="column" width={width} minWidth={0}>
        {shown.map((line, index) => {
          const used = line.reduce((total, run) => total + stringCells(run.text), 0);
          return (
            <Text backgroundColor={bg}>
              <Text color={ui.color('dim')}>{index === 0 ? '❯ ' : '  '}</Text>
              {line.map(run => (
                <Text color={run.style ? tint[run.style] : foreground}>{run.text}</Text>
              ))}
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
