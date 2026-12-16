import type {SessionSummary} from '@cosmew/contracts';
import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {groupSessionsByProject, isResumable, runningSessions} from './grouping';
import {useClient, useStatus} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {canSplitMasterDetail, useMasterDetailFocus} from '../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import type {StudioOverviewSegment, StudioTabItem} from '../../ui/layout/studio-chrome';
import {useDialogRefresh, useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {buildSessionInspectorActions, buildSessionRootFooterItems, createSessionActions} from './actions';
import {buildSessionRootItems, computeSessionListVisibleRows} from './presentation';
import {
  SESSION_TABS,
  type SessionDialogMode,
  type SessionFilterTab,
  type SessionsDialogProps,
  type SessionStudioTab,
} from './types';
import {useSessionPreview} from './use-session-preview';

export function useSessions(props: SessionsDialogProps) {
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

  const [selected, setSelected] = createSignal<string | null>(null);
  const [mode, setMode] = createSignal<SessionDialogMode>('actions');
  const [tab, setTab] = createSignal<SessionFilterTab>('all');
  const [highlightedId, setHighlightedId] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal('');

  const sessions = createMemo(() => {
    revision();
    // Lịch sử của mọi dự án; các dòng thuộc dự án khác được hiển thị nhưng không thể tiếp tục.
    // Backend xây dựng trước khi có `allSessions` sẽ không gửi trường snapshot này.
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
  const previewActive = () => Boolean(!canMainSplit() && showPreview() && highlightedSession());

  const activePreviewSession = createMemo(() => {
    const t = target();
    if (t) return canSubflowSplit() ? t : undefined;
    return showPreview() ? highlightedSession() : undefined;
  });

  const {sessionCache, recordFor} = useSessionPreview(client, activePreviewSession);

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

  const sessionActions = createSessionActions({
    props,
    client,
    task,
    translate,
    activeSessionId: () => status().activeSessionId,
    sessionCache,
    refresh,
    closeDialog: () => router.close(),
    setMode,
    setSelected,
  });

  const inspectorActions = createMemo(() =>
    buildSessionInspectorActions({
      session: highlightedSession(),
      resumable,
      notResumableNotice,
      translate,
      onStartNew: sessionActions.startNew,
      onSetMessage: task.setMessage,
      onResume: sessionActions.resumeSessionById,
      onFork: sessionActions.forkSessionById,
      onOpenRename: openRename,
      onOpenDelete: openDelete,
    }),
  );

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: inspectorActions,
  });

  const selectSessionTab = (next: SessionStudioTab) => {
    if (task.busy()) return;
    task.setMessage('');
    if (next === 'new') {
      sessionActions.startNew();
      return;
    }
    focus.focusMaster();
    setHighlightedId(null);
    setTab(next);
  };

  const toggleSessionTab = () =>
    selectSessionTab(SESSION_TABS[(SESSION_TABS.indexOf(tab()) + 1) % SESSION_TABS.length]!);

  const rootItems = createMemo(() =>
    buildSessionRootItems({
      tab: tab(),
      list: tabSessions(),
      groups: groups(),
      showGroupHeadings: Boolean(showGroupHeadings()),
      isSplit: canMainSplit(),
      activeSessionId: status().activeSessionId,
      waitingSessionId: waitingSessionId(),
      now: now(),
      language: language(),
      translate,
      resumable,
    }),
  );

  const rootFooterItems = createMemo(() =>
    buildSessionRootFooterItems({
      hasSessions: sessions().length > 0,
      canMainSplit: canMainSplit(),
      detailFocused: focus.detailFocused(),
      hasQuery: Boolean(query()),
      width: size.width,
      translate,
      onStartNew: sessionActions.startNew,
      onClose: () => router.close(),
      onFocusMaster: () => focus.focusMaster(),
      onFocusDetail: () => focus.focusDetail(0),
      onToggleTab: toggleSessionTab,
    }),
  );

  const listVisibleRows = () =>
    computeSessionListVisibleRows({
      propsVisibleRows: props.visibleRows,
      fullScreen: fullScreen(),
      effectiveRows: effectiveRows(),
      canMainSplit: canMainSplit(),
      showPreview: showPreview(),
      hasHighlighted: Boolean(highlightedSession()),
      terminalRows: terminal().rows,
      sizeVisibleRows: size.visibleRows,
    });

  const selectRootItem = (id: string) => {
    if (id === '__new') {
      sessionActions.startNew();
      return;
    }
    task.setMessage('');
    const picked = sessions().find(s => s.id === id);
    if (picked && !resumable(picked)) {
      task.setMessage(notResumableNotice(picked));
      return;
    }
    if (tab() === 'running' && picked) {
      sessionActions.resumeSessionById(picked.id);
      return;
    }
    setMode('actions');
    setSelected(id);
  };

  return {
    language,
    translate,
    status,
    router,
    task,
    size,
    fullScreen,
    mode,
    setMode,
    tab,
    setHighlightedId,
    setQuery,
    sessions,
    activeSessions,
    running,
    now,
    waitingSessionId,
    resumable,
    target,
    studioTabs,
    overviewSegments,
    highlightedSession,
    effectiveRows,
    canSubflowSplit,
    previewActive,
    recordFor,
    backToSessions,
    openRename,
    openDelete,
    sessionActions,
    inspectorActions,
    focus,
    selectSessionTab,
    rootItems,
    rootFooterItems,
    listVisibleRows,
    selectRootItem,
  };
}
