/** @jsxImportSource @opentui/solid */
import {createSignal} from 'solid-js';
import {Box, Text} from './primitives';
import {useEvents} from '../contexts/client';
import {useTheme} from '../contexts/theme';
import {ResultLine, safeText} from './text-line';
import {useUiTheme} from './ui-theme';
import {subagentNotice, type TranscriptNotice} from '../../core/ui/notices-logic';
export * from '../../core/ui/notices-logic';
export interface NoticesProps {
  notices: readonly TranscriptNotice[];
  width?: number;
}
export function Notices(props: NoticesProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      {props.notices.map(notice =>
        notice.kind === 'event' ? (
          <Box width={props.width} minWidth={0}>
            <Text color={notice.ok === false ? theme.color('error') : ui.color('toolSuccess')}>⏺ </Text>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text wrap="wrap">{safeText(notice.text)}</Text>
            </Box>
          </Box>
        ) : (
          <ResultLine width={props.width}>
            <Text wrap="wrap" color={theme.color(/⚠|warning/i.test(notice.text) ? 'warning' : 'foregroundMuted')}>
              {safeText(notice.text)}
            </Text>
          </ResultLine>
        ),
      )}
    </Box>
  );
}
export function useNotices(limit = 16, {subscribeSubagents = true}: {subscribeSubagents?: boolean} = {}) {
  const [notices, setNotices] = createSignal<TranscriptNotice[]>([]);
  const addNotice = (notice: string | Omit<TranscriptNotice, 'id'>) =>
    setNotices(previous =>
      [
        ...previous,
        {
          id: crypto.randomUUID(),
          ...(typeof notice === 'string' ? {text: notice} : notice),
          text: safeText(typeof notice === 'string' ? notice : notice.text),
        },
      ].slice(-Math.max(1, limit)),
    );
  useEvents({
    subagent: notice => {
      if (subscribeSubagents)
        addNotice({text: subagentNotice(notice), kind: 'event', ok: notice.status === 'completed'});
    },
  });
  return {notices, addNotice, clearNotices: () => setNotices([])};
}
