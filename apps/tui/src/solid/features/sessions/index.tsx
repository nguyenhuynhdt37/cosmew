/** @jsxImportSource @opentui/solid */
import {formatResumeVerificationNotice, type SessionRecord, type SessionSummary} from '@cosmew/contracts';
import {callClient, isRemoteClient} from '../../hooks/client-call';
import {sessionVerificationLine} from '../../../core/features/verification/logic';
import {createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import {useClient, useStatus} from '../../contexts/client';
import {createKeybindings, type Keystroke} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  ListPicker,
  MasterDetailPane,
  Panel,
  StudioEmptyState,
  StudioMetaGrid,
  StudioOverview,
  StudioSection,
  StudioTabs,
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

type SessionDialogMode = 'actions' | 'delete' | 'rename';
type SessionFilterTab = 'all' | 'active';
type SessionStudioTab = SessionFilterTab | 'new';

function normalizeSessionTitle(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
}

function validateSessionTitle(raw: string): string | undefined {
  const normalized = normalizeSessionTitle(raw);
  if (!normalized) return 'Session title cannot be empty.';
  if (Array.from(normalized).length > 200) return 'Session title must be 200 characters or fewer.';
  return undefined;
}

function extractRecentPreviewLines(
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
      const speaker = msg.role === 'user' ? 'You' : 'Cosmew';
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
  return [truncateText(normalized || 'No messages yet', maxWidth)];
}

function buildWrappedPreviewLines(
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
      const speaker = msg.role === 'user' ? 'You' : 'Cosmew';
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
  return wrapText(normalized || 'No messages yet', width).slice(0, limit);
}

function formatOptionalDate(raw: string | undefined): string {
  if (!raw) return '';
  const clean = safeText(raw).trim();
  if (!clean) return '';
  return /^\d{4}-\d{2}-\d{2}T/.test(clean) ? clean.slice(0, 10) : clean;
}

function buildSessionMetaRows(session: SessionSummary, isActive: boolean): StudioMetaRow[] {
  const statusValue = isActive
    ? 'Active session'
    : session.lastState === 'interrupted'
      ? 'Saved session · interrupted'
      : 'Saved session';
  const rows: StudioMetaRow[] = [
    {
      label: 'Status',
      value: statusValue,
      tone: isActive ? 'success' : session.lastState === 'interrupted' ? 'warning' : 'foregroundMuted',
    },
    {label: 'Model', value: session.selection.modelId, tone: 'accent'},
    {
      label: 'Messages',
      value: `${session.messageCount} ${session.messageCount === 1 ? 'message' : 'messages'}`,
      tone: 'info',
    },
    {label: 'Session ID', value: session.id},
  ];
  const updated = formatOptionalDate((session as SessionSummary & {updatedAt?: string}).updatedAt);
  if (updated) rows.push({label: 'Updated', value: updated});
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
    return client.listSessions();
  });
  const target = createMemo(() => sessions().find(s => s.id === selected()));
  const project = createMemo(() => status().workspace.split('/').filter(Boolean).at(-1) ?? 'project');
  const activeModelId = createMemo(() => status().activeModel?.id ?? status().selection?.modelId ?? '');
  const activeSessions = createMemo(() => {
    const activeId = status().activeSessionId;
    if (!activeId) return [];
    return sessions().filter(s => s.id === activeId);
  });
  const tabSessions = createMemo(() => (tab() === 'active' ? activeSessions() : sessions()));

  const filteredSessions = createMemo(() => {
    const q = query().toLocaleLowerCase();
    const list = tabSessions();
    if (!q) return list;
    return list.filter(s =>
      `${s.title || s.id} ${s.selection.modelId} · ${s.preview} ${s.id}`.toLocaleLowerCase().includes(q),
    );
  });

  const studioTabs = createMemo<readonly StudioTabItem<SessionStudioTab>[]>(() => [
    {id: 'all', label: 'All Sessions', compactLabel: 'All', count: sessions().length},
    {id: 'active', label: 'Active Chat', compactLabel: 'Active', count: activeSessions().length},
    {id: 'new', label: '+ New Chat', compactLabel: '+ New'},
  ]);

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const segments: StudioOverviewSegment[] = [{label: project(), tone: 'info'}];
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
      // After done(): resuming resets the shell's notices.
      const notice = formatResumeVerificationNotice(client.verification());
      if (notice) props.onNotice?.(notice);
    });

  const forkSessionById = (id: string) =>
    void task.run(async () => {
      await callClient(client, 'forkSession', id);
      sessionCache.clear();
      refresh();
      done();
      props.onNotice?.('Forked session.');
    });

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const s = highlightedSession();
    if (!s) {
      return [
        {
          id: 'new',
          label: 'Start new session',
          tone: 'accent',
          hint: 'Ctrl+N',
          onTrigger: startNew,
        },
      ];
    }
    return [
      {
        id: 'resume',
        label: 'Resume session',
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => resumeSessionById(s.id),
      },
      {
        id: 'fork',
        label: 'Fork session',
        hint: 'Ctrl+F',
        onTrigger: () => forkSessionById(s.id),
      },
      {
        id: 'rename',
        label: 'Rename session…',
        hint: 'Ctrl+R',
        onTrigger: () => openRename(s.id),
      },
      {
        id: 'delete',
        label: 'Delete session…',
        tone: 'error',
        hint: 'Ctrl+D',
        onTrigger: () => openDelete(s.id),
      },
      {
        id: 'new',
        label: 'Start new session',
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

  const toggleSessionTab = () => {
    selectSessionTab(tab() === 'all' ? 'active' : 'all');
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          toggleSessionTab();
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          toggleSessionTab();
        },
      },
    },
    {isActive: () => !target() && !focus.detailFocused() && !task.busy()},
  );

  const rootItems = createMemo<readonly PickerItem[]>(() => {
    const isSplit = canMainSplit();
    const activeId = status().activeSessionId;
    const list = tabSessions();
    if (tab() === 'active' && list.length === 0) {
      return [
        {
          id: '__new',
          label: 'Start new session',
          description: isSplit ? undefined : 'No active chat yet — start a new session',
          keywords: 'new start active chat',
        },
      ];
    }
    return list.map(s => ({
      id: s.id,
      label: s.title || s.id,
      current: s.id === activeId,
      description: isSplit ? undefined : `${s.selection.modelId} · ${s.preview}`,
      keywords: `${s.id} ${s.selection.modelId} ${s.preview}`,
    }));
  });

  const rootFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    if (!sessions().length) {
      return [
        {id: 'new', keys: 'Ctrl+N', label: 'start a chat', tone: 'accent', onTrigger: startNew},
        {id: 'close', keys: 'Esc', label: 'close', onTrigger: () => router.close()},
      ];
    }
    if (canMainSplit() && focus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: 'action'},
        {id: 'apply', keys: 'Enter', label: 'apply'},
        {id: 'back', keys: '←/Esc', label: 'back to list', onTrigger: () => focus.focusMaster()},
      ];
    }
    const closeItem: FooterActionItem = query()
      ? {id: 'clear', keys: 'Esc', label: 'clear'}
      : {id: 'close', keys: 'Esc', label: 'close', onTrigger: () => router.close()};
    if (size.width < 64) {
      return [
        {id: 'new', keys: 'Ctrl+N', label: 'new', tone: 'accent', onTrigger: startNew},
        {id: 'select', keys: 'Enter', label: 'open'},
        closeItem,
      ];
    }
    if (canMainSplit()) {
      return [
        {id: 'new', keys: 'Ctrl+N', label: 'new', tone: 'accent', onTrigger: startNew},
        {id: 'nav', keys: '↑/↓', label: 'move'},
        {id: 'actions', keys: '→', label: 'actions', onTrigger: () => focus.focusDetail(0)},
        {id: 'select', keys: 'Enter', label: 'select'},
        {id: 'tabs', keys: 'Tab', label: 'tabs', onTrigger: toggleSessionTab},
        closeItem,
      ];
    }
    return [
      {id: 'new', keys: 'Ctrl+N', label: 'new', tone: 'accent', onTrigger: startNew},
      {id: 'nav', keys: '↑/↓', label: 'move'},
      {id: 'select', keys: 'Enter', label: 'select'},
      {id: 'tabs', keys: 'Tab', label: 'tabs', onTrigger: toggleSessionTab},
      closeItem,
    ];
  });
  const previewActive = () => Boolean(!canMainSplit() && showPreview() && highlightedSession());

  const renderTargetInspector = (session: SessionSummary, detailWidth: number, showRenameHint = false) => {
    const isActiveSession = () => session.id === status().activeSessionId;
    const verificationLine = () => sessionVerificationLine(session.verification);
    const metaRows = () => buildSessionMetaRows(session, isActiveSession());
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
      buildWrappedPreviewLines(session, recordFor(session), Math.max(16, detailWidth - 2), maxPreviewLines());
    return (
      <Box flexDirection="column" width={detailWidth} minWidth={0}>
        <Text bold color={theme.color('accent')} wrap="truncate-end">
          {safeText(session.title || session.id)}
        </Text>
        <StudioSection
          title="Session details"
          width={detailWidth}
          divider={showDivider()}
          marginTop={compactInspector() ? 0 : 1}
        >
          <StudioMetaGrid width={detailWidth} rows={metaRows()} />
          <Show when={verificationLine()}>{line => <TextLine>{line()}</TextLine>}</Show>
        </StudioSection>
        <StudioSection
          title={
            compactInspector()
              ? `Conversation Preview · ${session.messageCount} message${session.messageCount === 1 ? '' : 's'}${isActiveSession() ? ' · Active session' : ''}`
              : 'Conversation preview'
          }
          width={detailWidth}
          marginTop={compactInspector() ? 0 : 1}
        >
          <Show when={!compactInspector()}>
            <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
              {`Preview · ${session.messageCount} message${session.messageCount === 1 ? '' : 's'}${isActiveSession() ? ' · Active session' : ''}`}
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
              {isActiveSession() ? 'Rename: Edit title of active session' : 'Rename:'}
            </TextLine>
            <Show when={!isActiveSession()}>
              <TextLine color={theme.color('foregroundMuted')}>{'  Switches to this session and renames it'}</TextLine>
            </Show>
          </Box>
        </Show>
      </Box>
    );
  };

  return (
    <Switch
      fallback={
        <Panel
          title="Resume session"
          width={size.width}
          onClose={() => router.close()}
          footer={
            <Box flexDirection="column" minWidth={0}>
              <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
              <ClickableFooterBar wrap items={rootFooterItems()} isActive={!target() && !task.busy()} />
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
              <StudioTabs
                tabs={studioTabs()}
                selected={tab()}
                onSelect={selectSessionTab}
                width={size.width}
                hint="Tab/Shift+Tab switch · Click any tab"
                isActive={!target() && !task.busy()}
              />
              <Show
                when={sessions().length > 0}
                fallback={
                  <StudioEmptyState
                    intro="Start a new chat with Ctrl+N or click + New Chat to begin a conversation in this workspace."
                    width={size.width}
                  />
                }
              >
                <StudioOverview
                  total={`${sessions().length} ${sessions().length === 1 ? 'session' : 'sessions'}`}
                  segments={overviewSegments()}
                  width={size.width}
                />
              </Show>
            </Box>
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
                  placeholder="Filter sessions…"
                  showSearch
                  empty={tab() === 'active' ? 'No active chat yet.' : 'No saved chats to resume yet.'}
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
                          ? 'No active chat yet.'
                          : 'No matching session.'}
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
                const metaRows = () => buildSessionMetaRows(s, isActive());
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
                  buildWrappedPreviewLines(s, recordFor(s), Math.max(16, detailWidth - 2), maxPreviewLines());
                return (
                  <Box flexDirection="column" width={detailWidth} minWidth={0}>
                    <Text bold color={theme.color('accent')} wrap="truncate-end">
                      {safeText(s.title || s.id)}
                    </Text>
                    <StudioSection
                      title="Session details"
                      width={detailWidth}
                      divider={showDivider()}
                      marginTop={compactInspector() ? 0 : 1}
                    >
                      <StudioMetaGrid width={detailWidth} rows={metaRows()} />
                    </StudioSection>
                    <StudioSection
                      title={
                        compactInspector()
                          ? `Conversation Preview · ${s.messageCount} message${s.messageCount === 1 ? '' : 's'}${isActive() ? ' · Active session' : ''}`
                          : 'Conversation preview'
                      }
                      width={detailWidth}
                      marginTop={compactInspector() ? 0 : 1}
                    >
                      <Show when={!compactInspector()}>
                        <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                          {`Preview · ${s.messageCount} message${s.messageCount === 1 ? '' : 's'}${isActive() ? ' · Active session' : ''}`}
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
                const lines = () => extractRecentPreviewLines(s(), recordFor(s()), Math.max(16, size.width - 8));
                return (
                  <Box flexDirection="column" minWidth={0} marginTop={1} flexShrink={0}>
                    <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                      {`  Preview · ${s().messageCount} message${s().messageCount === 1 ? '' : 's'}${s().id === status().activeSessionId ? ' · Active session' : ''}`}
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
          </Box>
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
            hasHighlighted={() => Boolean(highlightedSession())}
            disabled={() => task.busy()}
          />
        </Panel>
      }
    >
      <Match when={target() && mode() === 'delete' ? target() : undefined}>
        {t => {
          const deleteItems = () => [
            {id: 'cancel', label: 'Keep session'},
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
                task.setMessage('Session was not deleted.');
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
                  title="Delete session?"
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
                      backLabel="Sessions"
                      current={size.width >= 48 ? t().title || t().id : undefined}
                      onBack={backToSessions}
                    />
                  </Show>
                  <TextLine>{`${t().messageCount} message${t().messageCount === 1 ? '' : 's'} · ${t().selection.modelId}`}</TextLine>
                  <Show when={t().id === status().activeSessionId}>
                    <TextLine color={theme.color('warning')}>
                      Active session — deleting clears the current chat view.
                    </TextLine>
                  </Show>
                </PickerDialog>
              }
            >
              <Panel
                title="Delete session?"
                width={size.width}
                onClose={cancelDelete}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'nav', keys: '↑/↓', label: 'move'},
                        {id: 'select', keys: 'Enter', label: 'confirm'},
                        {id: 'back', keys: 'Esc', label: 'back', onTrigger: cancelDelete},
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
                    <BreadcrumbBar backLabel="Sessions" current={t().title || t().id} onBack={backToSessions} />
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
                        <TextLine>{`${t().messageCount} message${t().messageCount === 1 ? '' : 's'} · ${t().selection.modelId}`}</TextLine>
                        <Show when={t().id === status().activeSessionId}>
                          <TextLine color={theme.color('warning')}>
                            Active session — deleting clears the current chat view.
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
              props.onNotice?.('Session renamed.');
              task.setMessage('Session renamed.');
            });
          };
          return (
            <Show
              when={canSubflowSplit()}
              fallback={
                <Dialog title="Rename session" width={props.width} onClose={cancelRename} message={task.message()}>
                  <Show when={effectiveRows() >= 10}>
                    <BreadcrumbBar
                      compact
                      backLabel="Sessions"
                      current={size.width >= 48 ? t().title || t().id : undefined}
                      onBack={backToSessions}
                    />
                  </Show>
                  <Show when={t().id !== status().activeSessionId}>
                    <TextLine color={theme.color('foregroundMuted')}>
                      Renaming switches the active view to this session.
                    </TextLine>
                  </Show>
                  <TextEntry
                    label="Session title"
                    initialValue={t().title || t().id}
                    clearOnSubmit={false}
                    maxLength={200}
                    validate={validateSessionTitle}
                    hint="Enter save · Esc back"
                    isActive={!task.busy()}
                    onCancel={cancelRename}
                    onSubmit={submitRename}
                  />
                </Dialog>
              }
            >
              <Panel
                title="Rename session"
                width={size.width}
                onClose={cancelRename}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'save', keys: 'Enter', label: 'save'},
                        {id: 'back', keys: 'Esc', label: 'back', onTrigger: cancelRename},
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
                    <BreadcrumbBar backLabel="Sessions" current={t().title || t().id} onBack={backToSessions} />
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
                            Renaming switches the active view to this session.
                          </TextLine>
                        </Show>
                        <TextEntry
                          label="Session title"
                          width={masterWidth}
                          initialValue={t().title || t().id}
                          clearOnSubmit={false}
                          maxLength={200}
                          validate={validateSessionTitle}
                          hint="Enter save · Esc back"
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
            {id: 'resume', label: 'Resume session'},
            {id: 'delete', label: 'Delete session'},
            {
              id: 'fork',
              label: 'Fork session',
              description: includeDescriptions ? 'Clone history into a new active session' : undefined,
            },
            {
              id: 'rename',
              label: 'Rename session',
              description: includeDescriptions
                ? t().id === status().activeSessionId
                  ? 'Edit title of active session'
                  : 'Switches to this session and renames it'
                : undefined,
            },
            {id: 'back', label: 'Back to sessions'},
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
                    <BreadcrumbBar compact backLabel="Sessions" onBack={backToSessions} />
                  </Show>
                  <TextLine>{t().preview}</TextLine>
                  <Show when={sessionVerificationLine(t().verification)}>{line => <TextLine>{line()}</TextLine>}</Show>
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
                        {id: 'nav', keys: '↑/↓', label: 'move'},
                        {id: 'select', keys: 'Enter', label: 'select'},
                        {id: 'back', keys: 'Esc', label: 'back', onTrigger: backToSessions},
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
                    <BreadcrumbBar backLabel="Sessions" current={t().title || t().id} onBack={backToSessions} />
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
