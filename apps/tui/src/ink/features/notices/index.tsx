/** @jsxImportSource react */
import {useCallback, useState} from 'react';
import {Box, Text} from '../../render';
import {useEvents} from '../../hooks';
import {useTheme} from '../../theme';
import {ResultLine, safeText, useUiTheme} from '../../ui';
import {subagentNotice, type TranscriptNotice} from '../../ui/notices-logic';
export * from '../../ui/notices-logic';
export function useNotices(limit = 16, {subscribeSubagents = true}: {subscribeSubagents?: boolean} = {}) {
  const [notices, setNotices] = useState<TranscriptNotice[]>([]);
  const addNotice = useCallback(
    (notice: string | Omit<TranscriptNotice, 'id'>) =>
      setNotices(previous =>
        [
          ...previous,
          {
            id: crypto.randomUUID(),
            ...(typeof notice === 'string' ? {text: notice} : notice),
            text: safeText(typeof notice === 'string' ? notice : notice.text),
          },
        ].slice(-Math.max(1, limit)),
      ),
    [limit],
  );
  useEvents({
    subagent: notice => {
      if (subscribeSubagents)
        addNotice({text: subagentNotice(notice), kind: 'event', ok: notice.status === 'completed'});
    },
  });
  return {notices, addNotice, clearNotices: useCallback(() => setNotices([]), [])};
}
export interface NoticesProps {
  notices: readonly TranscriptNotice[];
  width?: number;
}
export function Notices({notices, width}: NoticesProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  return (
    <Box flexDirection="column" width={width} minWidth={0}>
      {notices.map(notice =>
        notice.kind === 'event' ? (
          <Box key={notice.id} width={width} minWidth={0}>
            <Text color={notice.ok === false ? color('error') : ui.color('toolSuccess')}>⏺ </Text>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text wrap="wrap">{notice.text}</Text>
            </Box>
          </Box>
        ) : (
          <ResultLine key={notice.id} width={width}>
            <Text wrap="wrap" color={color(/⚠|warning/i.test(notice.text) ? 'warning' : 'foregroundMuted')}>
              {notice.text}
            </Text>
          </ResultLine>
        ),
      )}
    </Box>
  );
}
