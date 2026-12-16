/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText, stringCells, wrapRuns} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {promptRuns} from '../presentation';
import {splitSearchHighlights} from '../search';

export const MAX_USER_ROWS = 200;

/** Giữ nguyên kiểu hiển thị tên lệnh và code nội dòng khi văn bản xuống dòng. */
export interface UserMessageProps {
  text: string;
  width?: number;
  /** Làm mờ chữ đối với tin nhắn vẫn đang nằm trong hàng đợi. */
  queued?: boolean;
  searchQuery?: string;
}

type RunStyle = 'command' | 'code' | 'match' | 'command:match' | 'code:match';

/** `❯ text` trên nền tin nhắn người dùng, rộng hết hàng, các dòng tiếp theo thụt vào 2 ô. */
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
