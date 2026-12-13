/** @jsxImportSource @opentui/solid */
import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import {callClient, isRemoteClient} from '../../hooks/client-call';
import {
  activitySummary,
  groupHeading,
  groupSessionsByProject,
  isResumable,
  isSessionRunning,
  pathTail,
  runningSessions,
  sessionRunningState,
} from '../../../core/features/sessions/grouping';
import {createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import {useClient, useStatus} from '../../contexts/client';
import {createKeybindings, type Keystroke} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  ListPicker,
  MasterDetailPane,
  Panel,
  StudioMetaGrid,
  StudioSection,
  canSplitMasterDetail,
  safeText,
  Text,
  TextLine,
  truncateText,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  wrapText,
  type FooterActionItem,
  type InspectorActionItem,
  type PickerItem,
  type StudioMetaRow,
  type StudioOverviewSegment,
  type StudioTabItem,
  ListDetailStudio,
} from '../../ui';
import {
  Dialog,
  PickerDialog,
  TextEntry,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';

export interface SessionsDialogProps extends DialogProps {
  onChanged?: () => void;
  onNotice?: (text: string) => void;
}

type Translate = ReturnType<typeof useTranslateText>;

function messageCount(count: number, translate: Translate): string {
  return translate(`${count} message${count === 1 ? '' : 's'}`, `${count} tin nhắn`);
}

type SessionDialogMode = 'actions' | 'delete' | 'rename';
type SessionFilterTab = 'all' | 'active' | 'running';
const SESSION_TABS: readonly SessionFilterTab[] = ['all', 'active', 'running'];
type SessionStudioTab = SessionFilterTab | 'new';

function normalizeSessionTitle(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
}

function validateSessionTitle(translate: Translate, raw: string): string | undefined {
  const normalized = normalizeSessionTitle(raw);
  if (!normalized) return translate('Session title cannot be empty.', 'Tên phiên không được để trống.');
  if (Array.from(normalized).length > 200)
    return translate('Session title must be 200 characters or fewer.', 'Tên phiên tối đa 200 ký tự.');
  return undefined;
}

function extractRecentPreviewLines(
  translate: Translate,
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

function buildWrappedPreviewLines(
  translate: Translate,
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

function formatOptionalDate(raw: string | undefined): string {
  if (!raw) return '';
  const clean = safeText(raw).trim();
  if (!clean) return '';
  return /^\d{4}-\d{2}-\d{2}T/.test(clean) ? clean.slice(0, 10) : clean;
}

function buildSessionMetaRows(
  translate: Translate,
  language: ReturnType<ReturnType<typeof useUiLanguage>['language']>,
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
  // The current project is implied; only chats that live elsewhere need their owner named.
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

function isPlainCtrl(stroke: Keystroke | undefined, key: string): boolean {
  return Boolean(stroke && stroke.ctrl && !stroke.alt && !stroke.shift && !stroke.super && stroke.key === key);
}

function SessionRootShortcuts(props: {
  onNew: () => void;
  onRename: () => void;
  onFork: () => void;
  onDelete: () => void;
  hasHighlighted: () => boolean;
  disabled?: () => boolean;
}) {
  const canActOnHighlighted = () => !props.disabled?.() && props.hasHighlighted();
  createKeybindings(
    {
      Select: {
        'select:next': stroke => {
          if (isPlainCtrl(stroke, 'n')) {
            if (!props.disabled?.()) props.onNew();
            return true;
          }
          return false;
        },
      },
      Global: {
        'history:search': stroke => {
          if (isPlainCtrl(stroke, 'r') && canActOnHighlighted()) {
            props.onRename();
            return true;
          }
          return false;
        },
        'app:exit': stroke => {
          if (isPlainCtrl(stroke, 'd') && canActOnHighlighted()) {
            props.onDelete();
            return true;
          }
          return false;
        },
      },
    },
    {
      onKey: (_input, key, stroke) => {
        if (key.eventType === 'release' || !canActOnHighlighted()) return;
        if (isPlainCtrl(stroke, 'f')) {
          props.onFork();
          return true;
        }
        if (isPlainCtrl(stroke, 'r')) {
          props.onRename();
          return true;
        }
        if (isPlainCtrl(stroke, 'd')) {
          props.onDelete();
          return true;
        }
      },
    },
  );
  return null;
}

export function SessionsDialog(props: SessionsDialogProps) {
  const client = useClient();
  const {language} = useUiLanguage();
  const translate = useTranslateText();
  const status = useStatus();
  const router = useOverlay();
  const terminal = useTerminalSize();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const theme = useTheme();
  const [selected, setSelected] = createSignal<string | null>(null);
  const [mode, setMode] = createSignal<SessionDialogMode>('actions');
  const [tab, setTab] = createSignal<SessionFilterTab>('all');
  const [highlightedId, setHighlightedId] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal('');
  const [previewRecord, setPreviewRecord] = createSignal<SessionRecord | undefined>(undefined);
  const sessionCache = new Map<string, {revision: number; record: SessionRecord | undefined}>();
  let mounted = true;

  onCleanup(() => {
    mounted = false;
  });

  const done = () => {
    props.onChanged?.();
    router.close();
  };

  const startNew = () => {
    void task.run(async () => {
      await callClient(client, 'createSession');
      done();
    });
  };

  const sessions = createMemo(() => {
    revision();
    // Every project's history; rows of other projects are shown but not resumable.
    // A backend built before `allSessions` existed sends no such snapshot field.
    return client.listAllSessions() ?? client.listSessions();
  });
  const [now, setNow] = createSignal(Date.now());
  const waitingSessionId = createMemo(() => {
    revision();
    try {
      return client.listPendingPermissions().length > 0 ? (status().activeSessionId ?? null) : null;
    } catch {
      return null;
    }
  });
  const running = createMemo(() => runningSessions(sessions(), waitingSessionId()));
  createEffect(() => {
    if (!running().length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => clearInterval(timer));
  });
  const groups = createMemo(() => groupSessionsByProject(sessions(), status().workspace));
  const showGroupHeadings = createMemo(() => groups().length > 1 || (groups()[0] && groups()[0]!.kind !== 'current'));
  const resumable = (s: SessionSummary) => isResumable(s, status().workspace);
  const notResumableNotice = (s: SessionSummary) =>
    s.scope === 'unknown'
      ? translate(
          'This legacy chat has no recorded project and cannot be resumed.',
          'Phiên chat cũ thiếu thông tin dự án nên không thể mở lại.',
        )
      : `This chat belongs to ${s.workspace ?? 'another project'}. Start Cosmew there to resume it.`;
  const target = createMemo(() => sessions().find(s => s.id === selected()));
  const project = createMemo(
    () => status().workspace.split('/').filter(Boolean).at(-1) ?? translate('project', 'dự án'),
  );
  const activeModelId = createMemo(() => status().activeModel?.id ?? status().selection?.modelId ?? '');
  const activeSessions = createMemo(() => {
    const activeId = status().activeSessionId;
    if (!activeId) return [];
    return sessions().filter(s => s.id === activeId);
  });
  const tabSessions = createMemo(() =>
    tab() === 'active' ? activeSessions() : tab() === 'running' ? running() : groups().flatMap(group => group.sessions),
  );

  const filteredSessions = createMemo(() => {
    const q = query().toLocaleLowerCase();
    const list = tabSessions();
    if (!q) return list;
    return list.filter(s =>
      `${s.title || s.id} ${s.selection.modelId} · ${s.preview} ${s.id}`.toLocaleLowerCase().includes(q),
    );
  });

  const studioTabs = createMemo<readonly StudioTabItem<SessionStudioTab>[]>(() => [
    {
      id: 'all',
      label: translate('All Sessions', 'Tất cả phiên'),
      compactLabel: translate('All', 'Tất cả'),
      count: sessions().length,
    },
    {
      id: 'active',
      label: translate('Active Chat', 'Phiên đang mở'),
      compactLabel: translate('Active', 'Đang mở'),
      count: activeSessions().length,
    },
    {id: 'running', label: translate('Running', 'Đang chạy'), count: running().length, attention: running().length > 0},
    {
      id: 'new',
      label: translate('+ New Chat', '+ Chat mới'),
      compactLabel: translate('+ New', '+ Mới'),
      skipCycle: true,
    },
  ]);

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const segments: StudioOverviewSegment[] = [{label: project(), tone: 'info'}];
    const otherProjects = groups().filter(group => group.kind === 'project').length;
    if (otherProjects > 0)
      segments.push({
        label: `${otherProjects} other ${otherProjects === 1 ? 'project' : 'projects'}`,
        tone: 'foregroundMuted',
      });
    if (running().length > 0) segments.push({label: `${running().length} running`, tone: 'warning'});
    const modelId = activeModelId();
    if (modelId) segments.push({label: modelId, tone: 'accent'});
    return segments;
  });

  const highlightedSession = createMemo(() => {
    const list = filteredSessions();
    if (!list.length) return undefined;
    const id = highlightedId();
    return (id ? list.find(s => s.id === id) : undefined) ?? list[0];
  });

  const effectiveRows = () => dialogRows() ?? terminal().rows ?? 24;
  const canSplit = () => canSplitMasterDetail(Math.max(20, size.width - 4), effectiveRows(), 88, 18);
  const canMainSplit = () => !target() && sessions().length > 0 && canSplit();
  const canSubflowSplit = () => Boolean(target()) && canSplit();
  const showPreview = () => !target() && terminal().rows >= 20 && Boolean(highlightedSession());

  const activePreviewSession = createMemo(() => {
    const t = target();
    if (t) return canSubflowSplit() ? t : undefined;
    return showPreview() ? highlightedSession() : undefined;
  });

  const loadSessionDetail = (id: string): Promise<SessionRecord | undefined> => {
    if (isRemoteClient(client)) {
      return callClient(client, 'getSession', id);
    }
    return Promise.resolve().then(() => client.getSession(id));
  };

  const recordFor = (session: SessionSummary): SessionRecord | undefined => {
    const current = previewRecord();
    if (current?.id === session.id) return current;
    const cached = sessionCache.get(session.id);
    return cached && cached.revision === session.revision ? cached.record : undefined;
  };

  createEffect(() => {
    const current = activePreviewSession();
    if (!current) {
      setPreviewRecord(undefined);
      return;
    }
    const cached = sessionCache.get(current.id);
    if (cached && cached.revision === current.revision) {
      setPreviewRecord(cached.record);
      return;
    }
    setPreviewRecord(undefined);
    const targetId = current.id;
    const targetRevision = current.revision;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    void loadSessionDetail(targetId)
      .then(record => {
        if (!mounted) return;
        sessionCache.set(targetId, {revision: targetRevision, record});
        if (!stale && activePreviewSession()?.id === targetId) {
          setPreviewRecord(record);
        }
      })
      .catch(() => {
        if (!mounted) return;
        if (!stale && activePreviewSession()?.id === targetId) {
          setPreviewRecord(undefined);
        }
      });
  });

  const listVisibleRows = () => {
    if (props.visibleRows !== undefined) return Math.max(1, props.visibleRows);
    if (fullScreen()) {
      const budget = effectiveRows();
      if (!canMainSplit() && showPreview() && highlightedSession()) {
        return Math.max(3, budget - 15);
      }
      return budget >= 18 ? Math.max(4, budget - 11) : Math.max(2, budget - 8);
    }
    return showPreview() && terminal().rows < 28 ? Math.max(3, size.visibleRows - 3) : size.visibleRows;
  };

  const backToSessions = () => {
    task.setMessage('');
    setMode('actions');
    setSelected(null);
  };

  const openRename = (id: string) => {
    task.setMessage('');
    setSelected(id);
    setMode('rename');
  };

  const openDelete = (id: string) => {
    task.setMessage('');
    setSelected(id);
    setMode('delete');
  };

  const resumeSessionById = (id: string) =>
    void task.run(async () => {
      await callClient(client, 'resumeSession', id);
      done();
    });

  const forkSessionById = (id: string) =>
    void task.run(async () => {
      await callClient(client, 'forkSession', id);
      sessionCache.clear();
      refresh();
      done();
      props.onNotice?.(translate('Forked session.', 'Đã tách nhánh phiên.'));
    });

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const s = highlightedSession();
    if (!s) {
      return [
        {
          id: 'new',
          label: translate('Start new session', 'Bắt đầu phiên mới'),
          tone: 'accent',
          hint: 'Ctrl+N',
          onTrigger: startNew,
        },
      ];
    }
    if (!resumable(s)) {
      return [
        {
          id: 'notice',
          label:
            s.scope === 'unknown'
              ? translate('Cannot resume legacy chat', 'Không thể mở lại phiên cũ')
              : translate('Open from its project to resume', 'Mở từ thư mục dự án để tiếp tục'),
          hint: 'Enter',
          onTrigger: () => task.setMessage(notResumableNotice(s)),
        },
        {id: 'new', label: translate('Start new session', 'Bắt đầu phiên mới'), hint: 'Ctrl+N', onTrigger: startNew},
      ];
    }
    return [
      {
        id: 'resume',
        label: translate('Resume session', 'Mở lại phiên'),
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => resumeSessionById(s.id),
      },
      {
        id: 'fork',
        label: translate('Fork session', 'Tách nhánh phiên'),
        hint: 'Ctrl+F',
        onTrigger: () => forkSessionById(s.id),
      },
      {
        id: 'rename',
        label: translate('Rename session…', 'Đổi tên phiên…'),
        hint: 'Ctrl+R',
        onTrigger: () => openRename(s.id),
      },
      {
        id: 'delete',
        label: translate('Delete session…', 'Xóa phiên…'),
        tone: 'error',
        hint: 'Ctrl+D',
        onTrigger: () => openDelete(s.id),
      },
      {
        id: 'new',
        label: translate('Start new session', 'Bắt đầu phiên mới'),
        hint: 'Ctrl+N',
        onTrigger: startNew,
      },
    ];
  });

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: inspectorActions,
  });

  const selectSessionTab = (next: SessionStudioTab) => {
    if (task.busy()) return;
    task.setMessage('');
    if (next === 'new') {
      startNew();
      return;
    }
    focus.focusMaster();
    setHighlightedId(null);
    setTab(next);
  };

  const rotateSessionTab = (delta: 1 | -1) => {
    selectSessionTab(SESSION_TABS[(SESSION_TABS.indexOf(tab()) + delta + SESSION_TABS.length) % SESSION_TABS.length]!);
  };
  const toggleSessionTab = () => rotateSessionTab(1);

  const rootItems = createMemo<readonly PickerItem[]>(() => {
    const isSplit = canMainSplit();
    const activeId = status().activeSessionId;
    const list = tabSessions();
    if (tab() === 'active' && list.length === 0) {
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
    if (tab() === 'running' && list.length === 0) {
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
    if (tab() === 'all' && showGroupHeadings())
      for (const group of groups()) for (const s of group.sessions) headings.set(s.id, groupHeading(group, language()));
    return list.map(s => {
      const state = sessionRunningState(s, waitingSessionId());
      const live = isSessionRunning(s, waitingSessionId());
      const activity = live ? activitySummary(s, waitingSessionId(), now(), language()) : '';
      const mark = state === 'waiting' ? '◷ ' : live ? '● ' : '';
      const group = headings.get(s.id);
      return {
        id: s.id,
        label: `${mark}${s.title || s.id}`,
        current: s.id === activeId,
        ...(group ? {group} : {}),
        dim: !resumable(s),
        description: isSplit
          ? tab() === 'running'
            ? activity || undefined
            : undefined
          : tab() === 'running'
            ? `${activity} · ${s.selection.modelId}`
            : `${s.selection.modelId} · ${s.preview}`,
        keywords: `${s.id} ${s.selection.modelId} ${s.preview} ${s.workspace ?? ''} ${s.scope === 'global' ? 'general chats' : ''}`,
      };
    });
  });

  const rootFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    if (!sessions().length) {
      return [
        {
          id: 'new',
          keys: 'Ctrl+N',
          label: translate('start a chat', 'bắt đầu chat'),
          tone: 'accent',
          onTrigger: startNew,
        },
        {id: 'close', keys: 'Esc', label: translate('close', 'đóng'), onTrigger: () => router.close()},
      ];
    }
    if (canMainSplit() && focus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: translate('action', 'thao tác')},
        {id: 'apply', keys: 'Enter', label: translate('apply', 'áp dụng')},
        {
          id: 'back',
          keys: '←/Esc',
          label: translate('back to list', 'về danh sách'),
          onTrigger: () => focus.focusMaster(),
        },
      ];
    }
    const closeItem: FooterActionItem = query()
      ? {id: 'clear', keys: 'Esc', label: translate('clear', 'xóa bộ lọc')}
      : {id: 'close', keys: 'Esc', label: translate('close', 'đóng'), onTrigger: () => router.close()};
    if (size.width < 64) {
      return [
        {id: 'new', keys: 'Ctrl+N', label: translate('new', 'mới'), tone: 'accent', onTrigger: startNew},
        {id: 'select', keys: 'Enter', label: translate('open', 'mở')},
        closeItem,
      ];
    }
    if (canMainSplit()) {
      return [
        {id: 'new', keys: 'Ctrl+N', label: translate('new', 'mới'), tone: 'accent', onTrigger: startNew},
        {id: 'nav', keys: '↑/↓', label: translate('move', 'di chuyển')},
        {id: 'actions', keys: '→', label: translate('actions', 'thao tác'), onTrigger: () => focus.focusDetail(0)},
        {id: 'select', keys: 'Enter', label: translate('select', 'chọn')},
        {id: 'tabs', keys: 'Tab', label: translate('tabs', 'thẻ'), onTrigger: toggleSessionTab},
        closeItem,
      ];
    }
    return [
      {id: 'new', keys: 'Ctrl+N', label: translate('new', 'mới'), tone: 'accent', onTrigger: startNew},
      {id: 'nav', keys: '↑/↓', label: translate('move', 'di chuyển')},
      {id: 'select', keys: 'Enter', label: translate('select', 'chọn')},
      {id: 'tabs', keys: 'Tab', label: translate('tabs', 'thẻ'), onTrigger: toggleSessionTab},
      closeItem,
    ];
  });
  const previewActive = () => Boolean(!canMainSplit() && showPreview() && highlightedSession());

  const renderTargetInspector = (session: SessionSummary, detailWidth: number, showRenameHint = false) => {
    const isActiveSession = () => session.id === status().activeSessionId;
    const metaRows = () =>
      buildSessionMetaRows(translate, language(), session, isActiveSession(), waitingSessionId(), now());
    const compactInspector = () => effectiveRows() < 28;
    const maxPreviewLines = () => {
      const rows = effectiveRows();
      if (rows >= 36) return showRenameHint ? 14 : 16;
      if (rows >= 32) return 12;
      if (rows >= 26) return 8;
      return rows < 22 ? 2 : 4;
    };
    const showDivider = () => !compactInspector();
    const lines = () =>
      buildWrappedPreviewLines(
        translate,
        session,
        recordFor(session),
        Math.max(16, detailWidth - 2),
        maxPreviewLines(),
      );
    return (
      <Box flexDirection="column" width={detailWidth} minWidth={0}>
        <Text bold color={theme.color('accent')} wrap="truncate-end">
          {safeText(session.title || session.id)}
        </Text>
        <StudioSection
          title={translate('Session details', 'Chi tiết phiên')}
          width={detailWidth}
          divider={showDivider()}
          marginTop={compactInspector() ? 0 : 1}
        >
          <StudioMetaGrid width={detailWidth} rows={metaRows()} />
        </StudioSection>
        <StudioSection
          title={
            compactInspector()
              ? `${translate('Conversation Preview', 'Xem trước cuộc trò chuyện')} · ${messageCount(session.messageCount, translate)}${isActiveSession() ? translate(' · Active session', ' · Phiên đang mở') : ''}`
              : translate('Conversation preview', 'Xem trước cuộc trò chuyện')
          }
          width={detailWidth}
          marginTop={compactInspector() ? 0 : 1}
        >
          <Show when={!compactInspector()}>
            <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
              {`${translate('Preview', 'Xem trước')} · ${messageCount(session.messageCount, translate)}${isActiveSession() ? translate(' · Active session', ' · Phiên đang mở') : ''}`}
            </Text>
          </Show>
          <For each={lines()}>
            {wrapped => (
              <Text color={theme.color('foreground')} wrap="truncate-end">
                {`  ${wrapped}`}
              </Text>
            )}
          </For>
        </StudioSection>
        <Show when={showRenameHint}>
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <TextLine color={theme.color('foregroundMuted')}>
              {isActiveSession()
                ? translate('Rename: Edit title of active session', 'Đổi tên: Sửa tên phiên đang mở')
                : translate('Rename:', 'Đổi tên:')}
            </TextLine>
            <Show when={!isActiveSession()}>
              <TextLine color={theme.color('foregroundMuted')}>
                {translate('  Switches to this session and renames it', '  Chuyển sang phiên này để đổi tên')}
              </TextLine>
            </Show>
          </Box>
        </Show>
      </Box>
    );
  };

  return (
    <Switch
      fallback={
        <ListDetailStudio
          title={translate('Resume session', 'Mở lại phiên')}
          width={size.width}
          onClose={() => router.close()}
          footer={rootFooterItems()}
          footerActive={!target() && !task.busy()}
          message={task.message() || undefined}
          tabs={{
            items: studioTabs(),
            selected: tab(),
            onSelect: selectSessionTab,
            hint: translate('Tab/Shift+Tab switch · Click any tab', 'Tab/Shift+Tab đổi thẻ · Có thể bấm vào thẻ'),
            isActive: !target() && !task.busy(),
            cycleKeys: !target() && !focus.detailFocused() && !task.busy(),
          }}
          empty={
            sessions().length > 0
              ? undefined
              : {
                  intro: translate(
                    'Start a new chat with Ctrl+N or click + New Chat to begin a conversation in this workspace.',
                    'Nhấn Ctrl+N hoặc chọn + Chat mới để bắt đầu trò chuyện trong thư mục này.',
                  ),
                }
          }
          overview={{
            total: `${sessions().length} ${sessions().length === 1 ? 'session' : 'sessions'}`,
            segments: overviewSegments(),
          }}
        >
          <MasterDetailPane
            width={Math.max(20, size.width - 4)}
            rows={effectiveRows()}
            minSplitWidth={sessions().length > 0 ? 88 : Number.MAX_SAFE_INTEGER}
            masterRatio={0.46}
            masterMin={42}
            focus={focus}
            actions={inspectorActions()}
            master={(_masterWidth, isSplit) => (
              <ListPicker
                items={rootItems()}
                sectionGroups
                placeholder={translate('Filter sessions…', 'Lọc phiên…')}
                showSearch
                empty={
                  tab() === 'active'
                    ? translate('No active chat yet.', 'Chưa có phiên đang mở.')
                    : tab() === 'running'
                      ? translate('Nothing is running in the background.', 'Không có tác vụ nền đang chạy.')
                      : translate('No saved chats to resume yet.', 'Chưa có phiên đã lưu để mở lại.')
                }
                visibleRows={listVisibleRows()}
                isActive={!isSplit || !focus.detailFocused()}
                onQueryChange={setQuery}
                onHighlight={item => setHighlightedId(item.id === '__new' ? null : item.id)}
                hint={false}
                onSelect={item => {
                  if (item.id === '__new') {
                    startNew();
                    return;
                  }
                  task.setMessage('');
                  const picked = sessions().find(s => s.id === item.id);
                  if (picked && !resumable(picked)) {
                    task.setMessage(notResumableNotice(picked));
                    return;
                  }
                  if (tab() === 'running' && picked) {
                    resumeSessionById(picked.id);
                    return;
                  }
                  setMode('actions');
                  setSelected(item.id);
                }}
              />
            )}
            detail={detailWidth => {
              const s = highlightedSession();
              if (!s) {
                return (
                  <Box flexDirection="column" width={detailWidth} minWidth={0}>
                    <TextLine color={theme.color('foregroundMuted')}>
                      {tab() === 'active' && !activeSessions().length
                        ? translate('No active chat yet.', 'Chưa có phiên đang mở.')
                        : tab() === 'running' && !running().length
                          ? translate('Nothing is running in the background.', 'Không có tác vụ nền đang chạy.')
                          : translate('No matching session.', 'Không tìm thấy phiên phù hợp.')}
                    </TextLine>
                    <InspectorActions
                      actions={inspectorActions()}
                      focused={focus.detailFocused()}
                      cursor={focus.actionCursor()}
                      onInvoke={idx => focus.invokeAction(idx)}
                    />
                  </Box>
                );
              }
              const isActive = () => s.id === status().activeSessionId;
              const metaRows = () =>
                buildSessionMetaRows(translate, language(), s, isActive(), waitingSessionId(), now());
              const compactInspector = () => effectiveRows() < 28;
              const maxPreviewLines = () => {
                const rows = effectiveRows();
                const innerRows = Math.max(8, rows - (fullScreen() && rows >= 18 ? 9 : 8));
                const fixedOverhead = compactInspector()
                  ? 1 + 1 + metaRows().length + 1 + inspectorActions().length + 2
                  : 1 + 1 + 1 + 1 + metaRows().length + 1 + 1 + 1 + inspectorActions().length + 2;
                const budget = Math.max(1, innerRows - fixedOverhead);
                const cap = rows >= 36 ? 14 : rows >= 32 ? 12 : rows >= 26 ? 8 : rows < 22 ? 2 : 3;
                return Math.min(cap, budget);
              };
              const showDivider = () => !compactInspector();
              const lines = () =>
                buildWrappedPreviewLines(translate, s, recordFor(s), Math.max(16, detailWidth - 2), maxPreviewLines());
              return (
                <Box flexDirection="column" width={detailWidth} minWidth={0}>
                  <Text bold color={theme.color('accent')} wrap="truncate-end">
                    {safeText(s.title || s.id)}
                  </Text>
                  <StudioSection
                    title={translate('Session details', 'Chi tiết phiên')}
                    width={detailWidth}
                    divider={showDivider()}
                    marginTop={compactInspector() ? 0 : 1}
                  >
                    <StudioMetaGrid width={detailWidth} rows={metaRows()} />
                  </StudioSection>
                  <StudioSection
                    title={
                      compactInspector()
                        ? `${translate('Conversation Preview', 'Xem trước cuộc trò chuyện')} · ${messageCount(s.messageCount, translate)}${isActive() ? translate(' · Active session', ' · Phiên đang mở') : ''}`
                        : translate('Conversation preview', 'Xem trước cuộc trò chuyện')
                    }
                    width={detailWidth}
                    marginTop={compactInspector() ? 0 : 1}
                  >
                    <Show when={!compactInspector()}>
                      <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                        {`${translate('Preview', 'Xem trước')} · ${messageCount(s.messageCount, translate)}${isActive() ? translate(' · Active session', ' · Phiên đang mở') : ''}`}
                      </Text>
                    </Show>
                    <For each={lines()}>
                      {wrapped => (
                        <Text color={theme.color('foreground')} wrap="truncate-end">
                          {`  ${wrapped}`}
                        </Text>
                      )}
                    </For>
                  </StudioSection>
                  <InspectorActions
                    actions={inspectorActions()}
                    focused={focus.detailFocused()}
                    cursor={focus.actionCursor()}
                    onInvoke={idx => focus.invokeAction(idx)}
                  />
                </Box>
              );
            }}
          />
          <Show when={previewActive() ? highlightedSession() : undefined}>
            {s => {
              const lines = () =>
                extractRecentPreviewLines(translate, s(), recordFor(s()), Math.max(16, size.width - 8));
              return (
                <Box flexDirection="column" minWidth={0} marginTop={1} flexShrink={0}>
                  <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                    {`  ${translate('Preview', 'Xem trước')} · ${messageCount(s().messageCount, translate)}${s().id === status().activeSessionId ? translate(' · Active session', ' · Phiên đang mở') : ''}`}
                  </Text>
                  <For each={lines()}>
                    {line => (
                      <Text color={theme.color('foreground')} wrap="truncate-end">
                        {`    ${line}`}
                      </Text>
                    )}
                  </For>
                </Box>
              );
            }}
          </Show>
          <SessionRootShortcuts
            onNew={startNew}
            onRename={() => {
              const s = highlightedSession();
              if (s) openRename(s.id);
            }}
            onFork={() => {
              const s = highlightedSession();
              if (s) forkSessionById(s.id);
            }}
            onDelete={() => {
              const s = highlightedSession();
              if (s) openDelete(s.id);
            }}
            hasHighlighted={() => {
              const s = highlightedSession();
              return Boolean(s && resumable(s));
            }}
            disabled={() => task.busy()}
          />
        </ListDetailStudio>
      }
    >
      <Match when={target() && mode() === 'delete' ? target() : undefined}>
        {t => {
          const deleteItems = () => [
            {id: 'cancel', label: translate('Keep session', 'Giữ phiên')},
            {id: 'delete', label: `Delete ${t().title || t().id}`},
          ];
          const cancelDelete = () => {
            task.setMessage('');
            setMode('actions');
          };
          const handleDeleteSelect = (item: {id: string}) => {
            if (item.id === 'cancel') {
              cancelDelete();
              return;
            }
            void task.run(async () => {
              if (!(await callClient(client, 'deleteSession', t().id))) {
                task.setMessage(translate('Session was not deleted.', 'Chưa xóa được phiên.'));
                return;
              }
              sessionCache.delete(t().id);
              props.onChanged?.();
              setMode('actions');
              setSelected(null);
              refresh();
            });
          };
          return (
            <Show
              when={canSubflowSplit()}
              fallback={
                <PickerDialog
                  title={translate('Delete session?', 'Xóa phiên này?')}
                  width={props.width}
                  visibleRows={props.visibleRows}
                  filterable={false}
                  initialItem="cancel"
                  rememberSelection={false}
                  message={task.message()}
                  items={deleteItems()}
                  onCancel={cancelDelete}
                  onSelect={handleDeleteSelect}
                >
                  <Show when={effectiveRows() >= 10}>
                    <BreadcrumbBar
                      compact
                      backLabel={translate('Sessions', 'Các phiên')}
                      current={size.width >= 48 ? t().title || t().id : undefined}
                      onBack={backToSessions}
                    />
                  </Show>
                  <TextLine>{`${messageCount(t().messageCount, translate)} · ${t().selection.modelId}`}</TextLine>
                  <Show when={t().id === status().activeSessionId}>
                    <TextLine color={theme.color('warning')}>
                      {translate(
                        'Active session — deleting clears the current chat view.',
                        'Xóa phiên đang mở sẽ làm trống màn hình chat.',
                      )}
                    </TextLine>
                  </Show>
                </PickerDialog>
              }
            >
              <Panel
                title={translate('Delete session?', 'Xóa phiên này?')}
                width={size.width}
                onClose={cancelDelete}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'nav', keys: '↑/↓', label: translate('move', 'di chuyển')},
                        {id: 'select', keys: 'Enter', label: translate('confirm', 'xác nhận')},
                        {id: 'back', keys: 'Esc', label: translate('back', 'quay lại'), onTrigger: cancelDelete},
                      ]}
                    />
                  </Box>
                }
              >
                <Box
                  flexDirection="column"
                  width="100%"
                  minWidth={0}
                  flexGrow={fullScreen() ? 1 : undefined}
                  minHeight={fullScreen() ? 0 : undefined}
                >
                  <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
                    <BreadcrumbBar
                      backLabel={translate('Sessions', 'Các phiên')}
                      current={t().title || t().id}
                      onBack={backToSessions}
                    />
                  </Box>
                  <MasterDetailPane
                    width={Math.max(20, size.width - 4)}
                    rows={effectiveRows()}
                    minSplitWidth={88}
                    masterRatio={0.44}
                    masterMin={38}
                    masterMax={48}
                    arrowFocus={false}
                    master={() => (
                      <Box flexDirection="column" minWidth={0}>
                        <TextLine>{`${messageCount(t().messageCount, translate)} · ${t().selection.modelId}`}</TextLine>
                        <Show when={t().id === status().activeSessionId}>
                          <TextLine color={theme.color('warning')}>
                            {translate(
                              'Active session — deleting clears the current chat view.',
                              'Xóa phiên đang mở sẽ làm trống màn hình chat.',
                            )}
                          </TextLine>
                        </Show>
                        <ListPicker
                          items={deleteItems()}
                          filterable={false}
                          initialCursor={0}
                          visibleRows={Math.min(size.visibleRows, 4)}
                          hint={false}
                          onCancel={cancelDelete}
                          onSelect={handleDeleteSelect}
                        />
                      </Box>
                    )}
                    detail={detailWidth => renderTargetInspector(t(), detailWidth)}
                  />
                </Box>
              </Panel>
            </Show>
          );
        }}
      </Match>
      <Match when={target() && mode() === 'rename' ? target() : undefined}>
        {t => {
          const cancelRename = () => {
            task.setMessage('');
            setMode('actions');
          };
          const submitRename = (value: string) => {
            const trimmed = normalizeSessionTitle(value);
            void task.run(async signal => {
              if (t().id !== status().activeSessionId) {
                await callClient(client, 'resumeSession', t().id);
              }
              await callClient(client, 'renameCurrentSession', trimmed, signal);
              if (signal.aborted) return;
              sessionCache.delete(t().id);
              setMode('actions');
              setSelected(null);
              refresh();
              props.onChanged?.();
              props.onNotice?.(translate('Session renamed.', 'Đã đổi tên phiên.'));
              task.setMessage(translate('Session renamed.', 'Đã đổi tên phiên.'));
            });
          };
          return (
            <Show
              when={canSubflowSplit()}
              fallback={
                <Dialog
                  title={translate('Rename session', 'Đổi tên phiên')}
                  width={props.width}
                  onClose={cancelRename}
                  message={task.message()}
                >
                  <Show when={effectiveRows() >= 10}>
                    <BreadcrumbBar
                      compact
                      backLabel={translate('Sessions', 'Các phiên')}
                      current={size.width >= 48 ? t().title || t().id : undefined}
                      onBack={backToSessions}
                    />
                  </Show>
                  <Show when={t().id !== status().activeSessionId}>
                    <TextLine color={theme.color('foregroundMuted')}>
                      {translate(
                        'Renaming switches the active view to this session.',
                        'Khi đổi tên, màn hình sẽ chuyển sang phiên này.',
                      )}
                    </TextLine>
                  </Show>
                  <TextEntry
                    label={translate('Session title', 'Tên phiên')}
                    initialValue={t().title || t().id}
                    clearOnSubmit={false}
                    maxLength={200}
                    validate={value => validateSessionTitle(translate, value)}
                    hint={translate('Enter save · Esc back', 'Enter lưu · Esc quay lại')}
                    isActive={!task.busy()}
                    onCancel={cancelRename}
                    onSubmit={submitRename}
                  />
                </Dialog>
              }
            >
              <Panel
                title={translate('Rename session', 'Đổi tên phiên')}
                width={size.width}
                onClose={cancelRename}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'save', keys: 'Enter', label: translate('save', 'lưu')},
                        {id: 'back', keys: 'Esc', label: translate('back', 'quay lại'), onTrigger: cancelRename},
                      ]}
                    />
                  </Box>
                }
              >
                <Box
                  flexDirection="column"
                  width="100%"
                  minWidth={0}
                  flexGrow={fullScreen() ? 1 : undefined}
                  minHeight={fullScreen() ? 0 : undefined}
                >
                  <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
                    <BreadcrumbBar
                      backLabel={translate('Sessions', 'Các phiên')}
                      current={t().title || t().id}
                      onBack={backToSessions}
                    />
                  </Box>
                  <MasterDetailPane
                    width={Math.max(20, size.width - 4)}
                    rows={effectiveRows()}
                    minSplitWidth={88}
                    masterRatio={0.44}
                    masterMin={38}
                    masterMax={48}
                    arrowFocus={false}
                    master={masterWidth => (
                      <Box flexDirection="column" minWidth={0}>
                        <Show when={t().id !== status().activeSessionId}>
                          <TextLine color={theme.color('foregroundMuted')}>
                            {translate(
                              'Renaming switches the active view to this session.',
                              'Khi đổi tên, màn hình sẽ chuyển sang phiên này.',
                            )}
                          </TextLine>
                        </Show>
                        <TextEntry
                          label={translate('Session title', 'Tên phiên')}
                          width={masterWidth}
                          initialValue={t().title || t().id}
                          clearOnSubmit={false}
                          maxLength={200}
                          validate={value => validateSessionTitle(translate, value)}
                          hint={translate('Enter save · Esc back', 'Enter lưu · Esc quay lại')}
                          isActive={!task.busy()}
                          onCancel={cancelRename}
                          onSubmit={submitRename}
                        />
                      </Box>
                    )}
                    detail={detailWidth => renderTargetInspector(t(), detailWidth)}
                  />
                </Box>
              </Panel>
            </Show>
          );
        }}
      </Match>
      <Match when={target()}>
        {t => {
          const actionItems = (includeDescriptions: boolean) => [
            {id: 'resume', label: translate('Resume session', 'Mở lại phiên')},
            {id: 'delete', label: translate('Delete session', 'Xóa phiên')},
            {
              id: 'fork',
              label: translate('Fork session', 'Tách nhánh phiên'),
              description: includeDescriptions
                ? translate(
                    'Clone history into a new active session',
                    'Sao chép lịch sử sang phiên mới rồi mở phiên đó',
                  )
                : undefined,
            },
            {
              id: 'rename',
              label: translate('Rename session', 'Đổi tên phiên'),
              description: includeDescriptions
                ? t().id === status().activeSessionId
                  ? translate('Edit title of active session', 'Sửa tên phiên đang mở')
                  : translate('Switches to this session and renames it', 'Chuyển sang phiên này để đổi tên')
                : undefined,
            },
            {id: 'back', label: translate('Back to sessions', 'Về danh sách phiên')},
          ];
          const handleActionSelect = (item: {id: string}) => {
            if (item.id === 'delete') {
              task.setMessage('');
              setMode('delete');
            } else if (item.id === 'rename') {
              task.setMessage('');
              setMode('rename');
            } else if (item.id === 'fork') {
              forkSessionById(t().id);
            } else if (item.id === 'back') {
              backToSessions();
            } else {
              resumeSessionById(t().id);
            }
          };
          return (
            <Show
              when={canSubflowSplit()}
              fallback={
                <PickerDialog
                  title={t().title || t().id}
                  width={props.width}
                  visibleRows={props.visibleRows}
                  filterable={false}
                  initialItem="resume"
                  rememberSelection={false}
                  message={task.message()}
                  items={actionItems(true)}
                  onCancel={backToSessions}
                  onSelect={handleActionSelect}
                >
                  <Show when={effectiveRows() >= 10}>
                    <BreadcrumbBar compact backLabel={translate('Sessions', 'Các phiên')} onBack={backToSessions} />
                  </Show>
                  <TextLine>{t().preview}</TextLine>
                </PickerDialog>
              }
            >
              <Panel
                title={t().title || t().id}
                width={size.width}
                onClose={backToSessions}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'nav', keys: '↑/↓', label: translate('move', 'di chuyển')},
                        {id: 'select', keys: 'Enter', label: translate('select', 'chọn')},
                        {id: 'back', keys: 'Esc', label: translate('back', 'quay lại'), onTrigger: backToSessions},
                      ]}
                    />
                  </Box>
                }
              >
                <Box
                  flexDirection="column"
                  width="100%"
                  minWidth={0}
                  flexGrow={fullScreen() ? 1 : undefined}
                  minHeight={fullScreen() ? 0 : undefined}
                >
                  <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
                    <BreadcrumbBar
                      backLabel={translate('Sessions', 'Các phiên')}
                      current={t().title || t().id}
                      onBack={backToSessions}
                    />
                  </Box>
                  <MasterDetailPane
                    width={Math.max(20, size.width - 4)}
                    rows={effectiveRows()}
                    minSplitWidth={88}
                    masterRatio={0.44}
                    masterMin={38}
                    masterMax={48}
                    arrowFocus={false}
                    master={() => (
                      <ListPicker
                        items={actionItems(false)}
                        filterable={false}
                        initialCursor={0}
                        visibleRows={Math.min(size.visibleRows, 6)}
                        hint={false}
                        onCancel={backToSessions}
                        onSelect={handleActionSelect}
                      />
                    )}
                    detail={detailWidth => renderTargetInspector(t(), detailWidth, true)}
                  />
                </Box>
              </Panel>
            </Show>
          );
        }}
      </Match>
    </Switch>
  );
}
