import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {
  activitySummary,
  groupHeading,
  groupSessionsByProject,
  isSessionRunning,
  pathTail,
  sessionRunningState,
} from './grouping';
import {safeText, truncateText, wrapText} from '../../ui/primitives/text-line';
import type {PickerItem} from '../../ui/input/list-picker';
import type {StudioMetaRow} from '../../ui/layout/studio-chrome';
import type {SessionFilterTab, TranslateFn} from './types';

export function messageCount(count: number, translate: TranslateFn): string {
  return translate(`${count} message${count === 1 ? '' : 's'}`, `${count} tin nhắn`);
}

export function normalizeSessionTitle(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
}

export function validateSessionTitle(translate: TranslateFn, raw: string): string | undefined {
  const normalized = normalizeSessionTitle(raw);
  if (!normalized) return translate('Session title cannot be empty.', 'Tên phiên không được để trống.');
  if (Array.from(normalized).length > 200)
    return translate('Session title must be 200 characters or fewer.', 'Tên phiên tối đa 200 ký tự.');
  return undefined;
}

export function extractRecentPreviewLines(
  translate: TranslateFn,
  session: SessionSummary,
  record: SessionRecord | undefined,
  maxWidth: number,
  maxMessages = 2,
): string[] {
  const lines: string[] = [];
  if (record?.messages?.length) {
    for (const msg of record.messages) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      const flat = safeText(msg.content).replace(/\s+/g, ' ').trim();
      if (!flat) continue;
      const speaker = msg.role === 'user' ? translate('You', 'Bạn') : 'Cosmew';
      lines.push(`${speaker}: ${flat}`);
    }
  }
  const recent = lines.slice(-maxMessages);
  if (recent.length) {
    return recent.map(line => truncateText(line, maxWidth));
  }
  const fallback = (session as SessionSummary & {firstPrompt?: string}).firstPrompt || session.preview;
  const normalized = safeText(fallback ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return [truncateText(normalized || translate('No messages yet', 'Chưa có tin nhắn'), maxWidth)];
}

export function buildWrappedPreviewLines(
  translate: TranslateFn,
  session: SessionSummary,
  record: SessionRecord | undefined,
  wrapWidth: number,
  maxLines: number,
): string[] {
  const limit = Math.max(1, maxLines);
  const width = Math.max(16, wrapWidth);
  if (record?.messages?.length) {
    const entries: string[] = [];
    for (const msg of record.messages) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      const flat = safeText(msg.content).replace(/\s+/g, ' ').trim();
      if (!flat) continue;
      const speaker = msg.role === 'user' ? translate('You', 'Bạn') : 'Cosmew';
      entries.push(`${speaker}: ${flat}`);
    }
    if (entries.length) {
      const wrapped: string[] = [];
      for (const entry of entries.slice(-limit)) {
        wrapped.push(...wrapText(entry, width));
      }
      return wrapped.slice(-limit);
    }
  }
  const fallback = (session as SessionSummary & {firstPrompt?: string}).firstPrompt || session.preview;
  const normalized = safeText(fallback ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return wrapText(normalized || translate('No messages yet', 'Chưa có tin nhắn'), width).slice(0, limit);
}

export function formatOptionalDate(raw: string | undefined): string {
  if (!raw) return '';
  const clean = safeText(raw).trim();
  if (!clean) return '';
  return /^\d{4}-\d{2}-\d{2}T/.test(clean) ? clean.slice(0, 10) : clean;
}

export function buildSessionMetaRows(
  translate: TranslateFn,
  language: UiLanguage,
  session: SessionSummary,
  isActive: boolean,
  waitingSessionId?: string | null,
  now = Date.now(),
): StudioMetaRow[] {
  const statusValue = isActive
    ? translate('Active session', 'Phiên đang mở')
    : session.lastState === 'interrupted'
      ? translate('Saved session · interrupted', 'Phiên đã lưu · bị gián đoạn')
      : translate('Saved session', 'Phiên đã lưu');
  const rows: StudioMetaRow[] = [
    {
      label: translate('Status', 'Trạng thái'),
      value: statusValue,
      tone: isActive ? 'success' : session.lastState === 'interrupted' ? 'warning' : 'foregroundMuted',
    },
    {label: translate('Model', 'Mô hình'), value: session.selection.modelId, tone: 'accent'},
    {
      label: translate('Messages', 'Tin nhắn'),
      value: messageCount(session.messageCount, translate),
      tone: 'info',
    },
    {label: translate('Session ID', 'ID phiên'), value: session.id},
  ];
  // Dự án hiện tại được ngầm hiểu; chỉ các đoạn chat ở nơi khác mới cần nêu tên chủ sở hữu.
  if (session.scope === 'global')
    rows.splice(3, 0, {
      label: translate('Project', 'Dự án'),
      value: translate('General chat (any project)', 'Phiên chat chung (mọi dự án)'),
    });
  else if (session.scope === 'unknown')
    rows.splice(3, 0, {
      label: translate('Project', 'Dự án'),
      value: translate('Unknown (legacy history)', 'Chưa rõ (lịch sử cũ)'),
    });
  else if (session.workspace && session.local === false)
    rows.splice(3, 0, {label: translate('Project', 'Dự án'), value: pathTail(session.workspace, 3)});
  const activity = activitySummary(session, waitingSessionId, now, language);
  if (isSessionRunning(session, waitingSessionId) && activity) {
    rows.splice(1, 0, {
      label: translate('Activity', 'Hoạt động'),
      value: activity,
      tone: sessionRunningState(session, waitingSessionId) === 'waiting' ? 'warning' : 'success',
    });
  }
  const updated = formatOptionalDate((session as SessionSummary & {updatedAt?: string}).updatedAt);
  if (updated) rows.push({label: translate('Updated', 'Cập nhật'), value: updated});
  return rows;
}

type SessionProjectGroup = ReturnType<typeof groupSessionsByProject>[number];

export function buildSessionRootItems(params: {
  tab: SessionFilterTab;
  list: readonly SessionSummary[];
  groups: readonly SessionProjectGroup[];
  showGroupHeadings: boolean;
  isSplit: boolean;
  activeSessionId: string | null | undefined;
  waitingSessionId: string | null;
  now: number;
  language: UiLanguage;
  translate: TranslateFn;
  resumable: (s: SessionSummary) => boolean;
}): PickerItem[] {
  const {tab, list, isSplit, translate} = params;
  if (tab === 'active' && list.length === 0) {
    return [
      {
        id: '__new',
        label: translate('Start new session', 'Bắt đầu phiên mới'),
        description: isSplit
          ? undefined
          : translate('No active chat yet — start a new session', 'Chưa có phiên đang mở. Hãy bắt đầu phiên mới.'),
        keywords: 'new start active chat',
      },
    ];
  }
  if (tab === 'running' && list.length === 0) {
    return [
      {
        id: '__new',
        label: translate('Start new session', 'Bắt đầu phiên mới'),
        description: isSplit
          ? undefined
          : translate('Nothing is running in the background', 'Không có tác vụ nền đang chạy'),
        keywords: 'new start running background',
      },
    ];
  }
  const headings = new Map<string, string>();
  if (tab === 'all' && params.showGroupHeadings) {
    for (const group of params.groups) {
      for (const s of group.sessions) headings.set(s.id, groupHeading(group, params.language));
    }
  }
  return list.map(s => {
    const state = sessionRunningState(s, params.waitingSessionId);
    const live = isSessionRunning(s, params.waitingSessionId);
    const activity = live ? activitySummary(s, params.waitingSessionId, params.now, params.language) : '';
    const mark = state === 'waiting' ? '◷ ' : live ? '● ' : '';
    const group = headings.get(s.id);
    return {
      id: s.id,
      label: `${mark}${s.title || s.id}`,
      current: s.id === params.activeSessionId,
      ...(group ? {group} : {}),
      dim: !params.resumable(s),
      description: isSplit
        ? tab === 'running'
          ? activity || undefined
          : undefined
        : tab === 'running'
          ? `${activity} · ${s.selection.modelId}`
          : `${s.selection.modelId} · ${s.preview}`,
      keywords: `${s.id} ${s.selection.modelId} ${s.preview} ${s.workspace ?? ''} ${s.scope === 'global' ? 'general chats' : ''}`,
    };
  });
}

export function computeSessionListVisibleRows(params: {
  propsVisibleRows: number | undefined;
  fullScreen: boolean;
  effectiveRows: number;
  canMainSplit: boolean;
  showPreview: boolean;
  hasHighlighted: boolean;
  terminalRows: number;
  sizeVisibleRows: number;
}): number {
  if (params.propsVisibleRows !== undefined) return Math.max(1, params.propsVisibleRows);
  if (params.fullScreen) {
    const budget = params.effectiveRows;
    if (!params.canMainSplit && params.showPreview && params.hasHighlighted) {
      return Math.max(3, budget - 15);
    }
    return budget >= 18 ? Math.max(4, budget - 11) : Math.max(2, budget - 8);
  }
  return params.showPreview && params.terminalRows < 28
    ? Math.max(3, params.sizeVisibleRows - 3)
    : params.sizeVisibleRows;
}

export function computeInspectorMaxPreviewLines(params: {
  rows: number;
  compact: boolean;
  fullScreen: boolean;
  mode: 'root' | 'target';
  metaRowsCount?: number;
  actionsCount?: number;
  showRenameHint?: boolean;
}): number {
  const {rows} = params;
  if (params.mode === 'target') {
    if (rows >= 36) return params.showRenameHint ? 14 : 16;
    if (rows >= 32) return 12;
    if (rows >= 26) return 8;
    return rows < 22 ? 2 : 4;
  }
  const innerRows = Math.max(8, rows - (params.fullScreen && rows >= 18 ? 9 : 8));
  const metaRowsCount = params.metaRowsCount ?? 0;
  const actionsCount = params.actionsCount ?? 0;
  const fixedOverhead = params.compact
    ? 1 + 1 + metaRowsCount + 1 + actionsCount + 2
    : 1 + 1 + 1 + 1 + metaRowsCount + 1 + 1 + 1 + actionsCount + 2;
  const budget = Math.max(1, innerRows - fixedOverhead);
  const cap = rows >= 36 ? 14 : rows >= 32 ? 12 : rows >= 26 ? 8 : rows < 22 ? 2 : 3;
  return Math.min(cap, budget);
}
