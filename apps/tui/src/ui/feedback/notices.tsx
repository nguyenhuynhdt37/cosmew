/** @jsxImportSource @opentui/solid */
import {createSignal, onCleanup} from 'solid-js';
import {Box, Text} from '../primitives/primitives';
import {useEvents} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {safeText} from '../primitives/text-line';
import {statusRoles} from '../tokens/design';
import {subagentNotice, type NoticeSeverity, type TranscriptNotice} from './notices-logic';
export {
  backgroundCommandNotice,
  compactionNotice,
  hookNotice,
  subagentNotice,
  type NoticeSeverity,
  type TranscriptNotice,
} from './notices-logic';
export interface NoticesProps {
  notices: readonly TranscriptNotice[];
  width?: number;
}
const marks = {info: 'ℹ', success: '✓', warning: '⚠', error: '✕'} as const;

function resolveNoticeSeverity(notice: Pick<TranscriptNotice, 'text' | 'severity' | 'ok'>): NoticeSeverity {
  return (
    notice.severity ??
    (notice.ok == null ? (/^⚠|^warning\b/i.test(notice.text) ? 'warning' : 'info') : notice.ok ? 'success' : 'error')
  );
}

export function NoticeLine(props: {text: string; severity?: NoticeSeverity; width?: number}) {
  const theme = useTheme();
  const severity = () => resolveNoticeSeverity({text: props.text, severity: props.severity});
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
export function useNotices(limit = 16, {subscribeSubagents = true, durationMs = 0} = {}) {
  const [notices, setNotices] = createSignal<TranscriptNotice[]>([]);
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const clearTimer = (id: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };
  const clearTimers = () => timers.forEach((_timer, id) => clearTimer(id));
  onCleanup(clearTimers);
  const addNotice = (notice: string | Omit<TranscriptNotice, 'id'>) => {
    const input = typeof notice === 'string' ? {text: notice} : notice;
    const item: TranscriptNotice = {...input, id: crypto.randomUUID(), text: safeText(input.text)};
    const severity = resolveNoticeSeverity(item);
    setNotices(previous => {
      const remaining = previous.filter(other => {
        const duplicate = other.text === item.text && resolveNoticeSeverity(other) === severity;
        if (duplicate) clearTimer(other.id);
        return !duplicate;
      });
      const items = [...remaining, item];
      const keep = Math.max(1, limit);
      items.slice(0, Math.max(0, items.length - keep)).forEach(dropped => clearTimer(dropped.id));
      return items.slice(-keep);
    });
    if (durationMs > 0) {
      const timer = setTimeout(() => {
        timers.delete(item.id);
        setNotices(items => items.filter(other => other.id !== item.id));
      }, durationMs);
      (timer as {unref?: () => void}).unref?.();
      timers.set(item.id, timer);
    }
  };
  useEvents({
    subagent: notice => {
      if (subscribeSubagents)
        addNotice({text: subagentNotice(notice), kind: 'event', ok: notice.status === 'completed'});
    },
  });
  return {
    notices,
    addNotice,
    clearNotices: () => {
      clearTimers();
      setNotices([]);
    },
  };
}
