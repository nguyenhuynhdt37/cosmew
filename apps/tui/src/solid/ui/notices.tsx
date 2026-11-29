/** @jsxImportSource @opentui/solid */
import {createSignal} from 'solid-js';
import {Box, Text} from './primitives';
import {useEvents} from '../contexts/client';
import {useTheme} from '../contexts/theme';
import {safeText} from './text-line';
import {statusRoles} from './design';
import {subagentNotice, type NoticeSeverity, type TranscriptNotice} from '../../core/ui/notices-logic';
export * from '../../core/ui/notices-logic';
export interface NoticesProps {
  notices: readonly TranscriptNotice[];
  width?: number;
}
const marks = {info: 'ℹ', success: '✓', warning: '⚠', error: '✕'} as const;

export function NoticeLine(props: {text: string; severity?: NoticeSeverity; width?: number}) {
  const theme = useTheme();
  const severity = () => props.severity ?? (/^⚠|^warning\b/i.test(props.text) ? 'warning' : 'info');
  return (
    <Box width={props.width} minWidth={0}>
      <Text color={theme.color(statusRoles[severity()])} flexShrink={0}>
        {marks[severity()]}{' '}
      </Text>
      <Box flexGrow={1} flexShrink={1} minWidth={0}>
        <Text wrap="wrap">{safeText(props.text)}</Text>
      </Box>
    </Box>
  );
}

export function Notices(props: NoticesProps) {
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      {props.notices.map(notice => (
        <NoticeLine
          text={notice.text}
          severity={notice.severity ?? (notice.ok == null ? undefined : notice.ok ? 'success' : 'error')}
          width={props.width}
        />
      ))}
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
