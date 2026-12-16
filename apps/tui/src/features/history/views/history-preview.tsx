/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {splitQueryMatches} from '../logic';

export interface HistoryPreviewProps {
  visible: boolean;
  title: string;
  lines: readonly string[];
  overflowLines?: number;
  overflowLabel?: string;
  query: string;
  width: number;
  dimColor?: string;
}

/** Khung xem trước gọn, có thanh phân tách và tô sáng từ khóa cho prompt dài hoặc nhiều dòng. */
export function HistoryPreview(props: HistoryPreviewProps) {
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <Show when={props.visible}>
      <Box flexDirection="column" width={props.width} minWidth={0} paddingTop={1}>
        <TextLine width={props.width} color={props.dimColor} wrap="truncate-end">
          {`─ ${props.title}`}
        </TextLine>
        <For each={props.lines}>
          {line => (
            <Box flexDirection="row" width={props.width} minWidth={0}>
              <Text flexShrink={0} color={props.dimColor} preserveWhitespace>
                {'  '}
              </Text>
              <Text flexGrow={1} minWidth={0} color={theme.color('foreground')} preserveWhitespace wrap="truncate-end">
                <For each={splitQueryMatches(line, props.query)}>
                  {part => (
                    <Text bold={part.match} color={part.match ? ui.color('accent') : undefined} underline={part.match}>
                      {part.text}
                    </Text>
                  )}
                </For>
              </Text>
            </Box>
          )}
        </For>
        <Show when={(props.overflowLines ?? 0) > 0 && props.overflowLabel}>
          <TextLine width={props.width} color={props.dimColor} wrap="truncate-end">
            {`  ${props.overflowLabel}`}
          </TextLine>
        </Show>
      </Box>
    </Show>
  );
}
