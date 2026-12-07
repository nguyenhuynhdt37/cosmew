/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import {lessonExplanation, type Lesson, type MemoryInfo} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {useTerminalSize} from '../../contexts/terminal-size';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  ListPicker,
  MasterDetailPane,
  Panel,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  canSplitMasterDetail,
  safeText,
  Text,
  TextLine,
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
  Detail,
  useDialogSize,
  useDialogRefresh,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';

function DetailBackKey(props: {onBack: () => void}) {
  useKeymap({
    close: () => {
      props.onBack();
    },
  });
  return null;
}

type MemoryStudioTab = 'memories' | 'lessons' | 'folder';

function formatMemoryTimestamp(raw: string | null | undefined): string {
  if (!raw) return '';
  const clean = safeText(raw).trim();
  if (!clean) return '';
  return /^\d{4}-\d{2}-\d{2}T/.test(clean) ? clean.slice(0, 10) : clean;
}

export function MemoryDialog(props: DialogProps) {
  const client = useClient();
  const router = useOverlay();
  const theme = useTheme();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [highlightedId, setHighlightedId] = createSignal<string | null>(null);
  const [highlightedLessonId, setHighlightedLessonId] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal(false);
  const [deletePreview, setDeletePreview] = createSignal<string | null>(null);
  const previewCache = new Map<string, string>();
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const [showLessons, setShowLessons] = createSignal(false);
  const [lessonId, setLessonId] = createSignal<string>();
  const [seeEvidence, setSeeEvidence] = createSignal(false);
  const lessons = createMemo(() => {
    revision();
    return client.lessons();
  });
  const lesson = createMemo(() => lessons().find(item => item.id === lessonId()));
  const scope = (item: Lesson) =>
    item.scope.kind === 'path' ? item.scope.glob : item.scope.tool + ' · ' + item.scope.key.slice(0, 12);
  const lessonTitle = (item: Lesson) => `${item.level} · ${scope(item)}`;

  const entries = createMemo(() => {
    revision();
    return client.memories();
  });
  const entry = createMemo(() => entries().find(e => e.name === selected()));
  const memoryUsage = (memory: MemoryInfo) => {
    const count = memory.usage_count;
    return count
      ? `${memory.unused ? 'unused recently · ' : ''}used ${count} ${count === 1 ? 'time' : 'times'}`
      : 'unused';
  };
  const effectiveRows = () => dialogRows() ?? terminal().rows ?? 24;
  const listVisibleRows = () => {
    if (props.visibleRows !== undefined) return Math.max(1, props.visibleRows);
    if (fullScreen()) {
      const budget = effectiveRows();
      return budget >= 18 ? Math.max(6, budget - 12) : Math.max(1, budget - 6);
    }
    return size.visibleRows;
  };
  const detailVisibleRows = () => {
    if (props.visibleRows !== undefined) return Math.max(1, props.visibleRows);
    if (fullScreen()) {
      const budget = effectiveRows();
      return budget >= 18 ? Math.max(6, budget - 8) : Math.max(2, budget - 6);
    }
    return size.visibleRows;
  };
  const canSplit = () => canSplitMasterDetail(Math.max(20, size.width - 4), effectiveRows(), 88, 18);
  const canMainSplit = () => !selected() && !showLessons() && detail() === null && !deleting() && canSplit();
  const canLessonsSplit = () => showLessons() && !lesson() && !seeEvidence() && canSplit();
  const canLessonActionsSplit = () => showLessons() && Boolean(lesson()) && !seeEvidence() && canSplit();
  const canMemoryActionsSplit = () =>
    !showLessons() && Boolean(entry()) && detail() === null && !deleting() && canSplit();
  const canMemoryDeleteSplit = () =>
    !showLessons() && Boolean(entry()) && detail() === null && deleting() && canSplit();
  const isAtTopTabs = () =>
    showLessons() ? !lesson() && !seeEvidence() : !selected() && detail() === null && !deleting();

  const activeLessonCount = createMemo(
    () => lessons().filter(item => item.level === 'reminder' || item.level === 'check').length,
  );

  const studioTabs = createMemo<readonly StudioTabItem<MemoryStudioTab>[]>(() => [
    {id: 'memories', label: 'Memories', count: entries().length},
    {id: 'lessons', label: 'Lessons', count: lessons().length, attention: activeLessonCount() > 0},
    {id: 'folder', label: 'Open Folder', compactLabel: 'Folder'},
  ]);

  const memoryOverviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const list = entries();
    let usedCount = 0;
    let unusedCount = 0;
    for (const item of list) {
      if (item.usage_count > 0 && !item.unused) usedCount++;
      else unusedCount++;
    }
    const segments: StudioOverviewSegment[] = [];
    if (usedCount > 0) segments.push({label: `${usedCount} used`, tone: 'success'});
    if (unusedCount > 0) segments.push({label: `${unusedCount} unused`, tone: 'foregroundMuted'});
    const lessonCount = lessons().length;
    segments.push({label: `${lessonCount} ${lessonCount === 1 ? 'lesson' : 'lessons'}`, tone: 'info'});
    return segments;
  });

  const openMemoryDelete = (name: string) => {
    setSelected(name);
    const cached = previewCache.get(name) ?? null;
    setDeletePreview(cached);
    setDeleting(true);
    if (cached === null) {
      void client
        .readMemory(name)
        .then(result => {
          if (!mounted) return;
          if (result.status === 'ok') {
            previewCache.set(name, result.content);
            if (deleting() && selected() === name) setDeletePreview(result.content);
          }
        })
        .catch(() => {});
    }
  };

  const readMemoryDetail = (name: string) => {
    setSelected(name);
    void task.run(async signal => {
      const result = await client.readMemory(name);
      if (signal.aborted) return;
      if (result.status !== 'ok') {
        task.setMessage(result.content);
        return;
      }
      previewCache.set(name, result.content);
      setDetail(result.content);
      refresh();
    });
  };

  const runLessonMutation = (id: string, action: 'disable' | 'delete' | 'reset') => {
    void task.run(async signal => {
      if (action === 'disable') await client.disableLesson(id);
      else if (action === 'delete') await client.deleteLesson(id);
      else await client.resetLesson(id);
      if (signal.aborted) return;
      setLessonId(undefined);
      setSeeEvidence(false);
      refresh();
    });
  };

  const backToMemories = () => {
    task.setMessage('');
    setSelected(null);
  };

  const backFromMemoryDetail = () => {
    setDetail(null);
  };

  const backToMemoriesFromDetail = () => {
    task.setMessage('');
    setDetail(null);
    setSelected(null);
  };

  const cancelMemoryDelete = () => {
    task.setMessage('');
    setDeletePreview(null);
    setDeleting(false);
  };

  const backToMemoriesFromDelete = () => {
    task.setMessage('');
    setDeletePreview(null);
    setDeleting(false);
    setSelected(null);
  };

  const backToLessons = () => {
    task.setMessage('');
    setSeeEvidence(false);
    setLessonId(undefined);
  };

  const backFromEvidence = () => {
    setSeeEvidence(false);
  };

  const highlightedEntry = createMemo(() => {
    const list = entries();
    const id = highlightedId();
    if (id === '__open' || id === '__lessons') return undefined;
    return (id ? list.find(e => e.name === id) : undefined) ?? list[0];
  });

  const resolvedHighlightId = () => highlightedId() ?? entries()[0]?.name ?? '__open';

  const highlightedLesson = createMemo(() => {
    const list = lessons();
    const id = highlightedLessonId();
    if (id === '__back') return undefined;
    return (id ? list.find(item => item.id === id) : undefined) ?? list[0];
  });

  const resolvedLessonHighlightId = () => highlightedLessonId() ?? lessons()[0]?.id ?? '__back';

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const id = resolvedHighlightId();
    if (id === '__open') {
      return [
        {
          id: 'open',
          label: 'Open memory folder',
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => void task.run(() => client.openMemoryDirectory()),
        },
      ];
    }
    if (id === '__lessons') {
      return [
        {
          id: 'lessons',
          label: `View learned lessons (${lessons().length})`,
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => selectTopTab('lessons'),
        },
        {
          id: 'open',
          label: 'Open memory folder',
          onTrigger: () => void task.run(() => client.openMemoryDirectory()),
        },
      ];
    }
    const current = highlightedEntry();
    if (!current) return [];
    return [
      {
        id: 'read',
        label: 'Read memory',
        tone: 'accent',
        onTrigger: () => readMemoryDetail(current.name),
      },
      {
        id: 'delete',
        label: 'Delete memory…',
        tone: 'error',
        onTrigger: () => openMemoryDelete(current.name),
      },
      {
        id: 'open',
        label: 'Open memory folder',
        onTrigger: () => void task.run(() => client.openMemoryDirectory()),
      },
    ];
  });

  const lessonInspectorActions = createMemo<InspectorActionItem[]>(() => {
    const id = resolvedLessonHighlightId();
    const current = highlightedLesson();
    if (id === '__back' || !current) {
      return [
        {
          id: 'back',
          label: 'Back to memories',
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => selectTopTab('memories'),
        },
      ];
    }
    return [
      {
        id: 'evidence',
        label: 'View evidence',
        tone: 'accent',
        hint: `${current.stats.detections}`,
        onTrigger: () => {
          task.setMessage('');
          setLessonId(current.id);
          setSeeEvidence(true);
        },
      },
      {
        id: 'disable',
        label: 'Disable lesson',
        onTrigger: () => runLessonMutation(current.id, 'disable'),
      },
      {
        id: 'delete',
        label: 'Delete lesson',
        tone: 'error',
        onTrigger: () => runLessonMutation(current.id, 'delete'),
      },
      {
        id: 'reset',
        label: 'Reset lesson',
        onTrigger: () => runLessonMutation(current.id, 'reset'),
      },
      {
        id: 'back',
        label: 'Back to memories',
        onTrigger: () => selectTopTab('memories'),
      },
    ];
  });

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: inspectorActions,
  });

  const lessonsFocus = useMasterDetailFocus({
    enabled: canLessonsSplit,
    actions: lessonInspectorActions,
  });

  const selectTopTab = (next: MemoryStudioTab) => {
    if (task.busy()) return;
    task.setMessage('');
    if (next === 'folder') {
      void task.run(() => client.openMemoryDirectory());
      return;
    }
    focus.focusMaster();
    lessonsFocus.focusMaster();
    if (next === 'lessons') {
      setSelected(null);
      setDetail(null);
      setDeleting(false);
      setDeletePreview(null);
      setLessonId(undefined);
      setSeeEvidence(false);
      setShowLessons(true);
      return;
    }
    setLessonId(undefined);
    setSeeEvidence(false);
    setShowLessons(false);
  };

  const toggleTopTab = () => {
    selectTopTab(showLessons() ? 'memories' : 'lessons');
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          toggleTopTab();
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          toggleTopTab();
        },
      },
    },
    {isActive: () => isAtTopTabs() && !focus.detailFocused() && !lessonsFocus.detailFocused() && !task.busy()},
  );

  const rootItems = createMemo<readonly PickerItem[]>(() => {
    const isSplit = canMainSplit();
    return [
      ...entries().map(e => ({
        id: e.name,
        label: e.name,
        description: isSplit
          ? undefined
          : `${e.type} · ${memoryUsage(e)} · ${e.description}${e.last_usage ? ` · ${e.last_usage}` : ''}`,
        keywords: `${e.type} ${e.description}`,
      })),
      {id: '__open', label: 'Open memory folder'},
      {
        id: '__lessons',
        label: 'Lessons',
        description: isSplit ? undefined : `${lessons().length} learned in this workspace`,
        keywords: 'lessons',
      },
    ];
  });

  const lessonItems = createMemo<readonly PickerItem[]>(() => {
    const isSplit = canLessonsSplit();
    return [
      ...lessons().map(item => ({
        id: item.id,
        label: lessonTitle(item),
        description: isSplit ? undefined : lessonExplanation(item),
        keywords: `${item.level} ${scope(item)} ${lessonExplanation(item)}`,
      })),
      {id: '__back', label: 'Back to memories'},
    ];
  });

  const mainFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    if (focus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: 'action'},
        {id: 'apply', keys: 'Enter', label: 'apply'},
        {id: 'back', keys: '←/Esc', label: 'back to list', onTrigger: () => focus.focusMaster()},
      ];
    }
    return [
      {id: 'filter', label: 'Type to filter'},
      {id: 'nav', keys: '↑/↓', label: 'move'},
      {id: 'select', keys: 'Enter', label: 'select'},
      {id: 'actions', keys: '→', label: 'actions', onTrigger: () => focus.focusDetail(0)},
      {id: 'tabs', keys: 'Tab', label: 'tabs', onTrigger: toggleTopTab},
      {id: 'close', keys: 'Esc', label: 'close', onTrigger: () => router.close()},
    ];
  });

  const lessonsFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    if (lessonsFocus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: 'action'},
        {id: 'apply', keys: 'Enter', label: 'apply'},
        {id: 'back', keys: '←/Esc', label: 'back to list', onTrigger: () => lessonsFocus.focusMaster()},
      ];
    }
    return [
      {id: 'filter', label: 'Type to filter'},
      {id: 'nav', keys: '↑/↓', label: 'move'},
      {id: 'select', keys: 'Enter', label: 'select'},
      {id: 'actions', keys: '→', label: 'actions', onTrigger: () => lessonsFocus.focusDetail(0)},
      {id: 'tabs', keys: 'Tab', label: 'tabs', onTrigger: toggleTopTab},
      {id: 'back', keys: 'Esc', label: 'back', onTrigger: () => selectTopTab('memories')},
    ];
  });

  const rootMessage = () => task.message() || (!client.memoryDirectory() ? 'Memories disabled.' : '');

  const topTabs = () => (
    <StudioTabs
      tabs={studioTabs()}
      selected={showLessons() ? 'lessons' : 'memories'}
      onSelect={selectTopTab}
      width={size.width}
      hint="Tab/Shift+Tab switch · Click any tab"
      isActive={!task.busy()}
    />
  );

  const overviewStrip = () => (
    <Show when={entries().length > 0 || lessons().length > 0}>
      <StudioOverview
        total={`${entries().length} ${entries().length === 1 ? 'memory' : 'memories'}`}
        segments={memoryOverviewSegments()}
        width={size.width}
      />
    </Show>
  );

  const renderLessonInspectorBody = (item: Lesson, detailWidth: number, maxEvidence?: number) => {
    const compactInspector = () => effectiveRows() < 34;
    const showDivider = () => !compactInspector();
    const evidenceLimit = maxEvidence ?? (effectiveRows() >= 34 ? 8 : 4);
    const metaRows: StudioMetaRow[] = [
      {label: 'Level', value: item.level, tone: item.level === 'dormant' ? 'foregroundMuted' : 'warning'},
      {label: 'Scope', value: scope(item), tone: 'info'},
    ];
    const updated = formatMemoryTimestamp(item.updatedAt);
    if (updated) metaRows.push({label: 'Updated', value: updated});
    return (
      <>
        <Text bold color={theme.color('accent')} wrap="truncate-end">
          {safeText(lessonTitle(item))}
        </Text>
        <StudioSection
          title="Lesson details"
          width={detailWidth}
          divider={showDivider()}
          marginTop={compactInspector() ? 0 : 1}
        >
          <StudioMetaGrid width={detailWidth} rows={metaRows} />
        </StudioSection>
        <StudioSection title="Summary" width={detailWidth} marginTop={compactInspector() ? 0 : 1}>
          <For each={wrapText(safeText(lessonExplanation(item)), Math.max(16, detailWidth - 2))}>
            {line => <TextLine>{line}</TextLine>}
          </For>
        </StudioSection>
        <StudioSection title="Stats" width={detailWidth} marginTop={compactInspector() ? 0 : 1}>
          {detailWidth >= 54 ? (
            <TextLine color={theme.color('foregroundMuted')}>
              {`  ${item.stats.detections} detections · ${item.stats.triggers} triggers · ${item.stats.complied} complied · ${item.stats.violated} violated`}
            </TextLine>
          ) : (
            <>
              <TextLine color={theme.color('foregroundMuted')}>
                {`  ${item.stats.detections} detections · ${item.stats.triggers} triggers`}
              </TextLine>
              <TextLine color={theme.color('foregroundMuted')}>
                {`  ${item.stats.complied} complied · ${item.stats.violated} violated`}
              </TextLine>
            </>
          )}
        </StudioSection>
        <StudioSection
          title={`Evidence (${item.evidenceRefs.length})`}
          width={detailWidth}
          marginTop={compactInspector() ? 0 : 1}
        >
          <Show
            when={item.evidenceRefs.length > 0}
            fallback={
              <TextLine color={theme.color('foregroundMuted')}>{'  No detections recorded since reset.'}</TextLine>
            }
          >
            <For each={item.evidenceRefs.slice(0, evidenceLimit)}>
              {ref => <TextLine>{`  • ${safeText(ref)}`}</TextLine>}
            </For>
            <Show when={item.evidenceRefs.length > evidenceLimit}>
              <TextLine color={theme.color('foregroundMuted')}>
                {`  +${item.evidenceRefs.length - evidenceLimit} more (View evidence)`}
              </TextLine>
            </Show>
          </Show>
        </StudioSection>
      </>
    );
  };

  const renderMemoryInspectorBody = (
    item: MemoryInfo,
    detailWidth: number,
    noteContent: string | null,
    options?: {maxLines?: number; emptyFallback?: string; prefixBar?: boolean},
  ) => {
    const compactInspector = () => effectiveRows() < 28;
    const showDivider = () => !compactInspector();
    const defaultMaxLines = effectiveRows() >= 34 ? 12 : effectiveRows() >= 28 ? 6 : 4;
    const maxLines = options?.maxLines ?? defaultMaxLines;
    const previewLines = (noteContent ?? '')
      .split('\n')
      .map(line => safeText(line).trimEnd())
      .filter(Boolean)
      .slice(0, maxLines);
    const memoryDir = client.memoryDirectory();
    const metaRows: StudioMetaRow[] = [
      {label: 'Scope', value: item.type, tone: 'info'},
      {
        label: 'Usage count',
        value: memoryUsage(item),
        tone: item.usage_count > 0 && !item.unused ? 'success' : 'foregroundMuted',
      },
    ];
    const updated = formatMemoryTimestamp(item.updated_at);
    if (updated) metaRows.push({label: 'Updated', value: updated});
    const lastUsed = formatMemoryTimestamp(item.last_usage);
    if (lastUsed) metaRows.push({label: 'Last used', value: lastUsed});
    metaRows.push({
      label: 'Lessons',
      value: `${lessons().length} ${lessons().length === 1 ? 'lesson' : 'lessons'}`,
      tone: lessons().length > 0 ? 'info' : 'foregroundMuted',
    });
    if (memoryDir) metaRows.push({label: 'Folder', value: memoryDir});
    return (
      <>
        <Text bold color={theme.color('accent')} wrap="truncate-end">
          {safeText(item.name)}
        </Text>
        <StudioSection
          title="Memory details"
          width={detailWidth}
          divider={showDivider()}
          marginTop={compactInspector() ? 0 : 1}
        >
          <StudioMetaGrid width={detailWidth} rows={metaRows} />
        </StudioSection>
        <StudioSection title="Summary" width={detailWidth} marginTop={compactInspector() ? 0 : 1}>
          <For each={wrapText(safeText(item.description), Math.max(16, detailWidth - 2))}>
            {line => <TextLine>{line}</TextLine>}
          </For>
          <Show when={previewLines.length > 0 || options?.emptyFallback}>
            <Box marginTop={compactInspector() ? 0 : 1} flexDirection="column" minWidth={0}>
              <Show
                when={previewLines.length > 0}
                fallback={<TextLine color={theme.color('foregroundMuted')}>{options?.emptyFallback ?? ''}</TextLine>}
              >
                <For each={previewLines}>
                  {line => (
                    <Text
                      color={options?.prefixBar ? theme.color('foregroundMuted') : theme.color('foreground')}
                      wrap="truncate-end"
                    >
                      {options?.prefixBar ? `│ ${line}` : line}
                    </Text>
                  )}
                </For>
              </Show>
            </Box>
          </Show>
        </StudioSection>
      </>
    );
  };

  return (
    <Switch
      fallback={
        <Show
          when={canMainSplit()}
          fallback={
            <PickerDialog
              title="Memory"
              width={size.width}
              visibleRows={listVisibleRows()}
              message={rootMessage()}
              items={rootItems()}
              onHighlight={item => setHighlightedId(item.id)}
              onSelect={item => {
                if (item.id === '__open') void task.run(() => client.openMemoryDirectory());
                else if (item.id === '__lessons') selectTopTab('lessons');
                else setSelected(item.id);
              }}
            >
              {topTabs()}
              {overviewStrip()}
              <Show when={!entries().length && client.memoryDirectory()}>
                <TextLine>No saved memories yet.</TextLine>
                <TextLine>Ask Cosmew to remember a detail.</TextLine>
              </Show>
            </PickerDialog>
          }
        >
          <Panel
            title="Memory"
            width={size.width}
            onClose={() => router.close()}
            footer={
              <Box flexDirection="column" minWidth={0}>
                <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
                <ClickableFooterBar wrap items={mainFooterItems()} isActive={!task.busy()} />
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
                {topTabs()}
                {overviewStrip()}
                <Show when={!entries().length && client.memoryDirectory()}>
                  <TextLine>No saved memories yet.</TextLine>
                  <TextLine>Ask Cosmew to remember a detail.</TextLine>
                </Show>
              </Box>
              <MasterDetailPane
                width={Math.max(20, size.width - 4)}
                rows={effectiveRows()}
                minSplitWidth={88}
                masterRatio={0.46}
                masterMin={40}
                focus={focus}
                actions={inspectorActions()}
                master={() => (
                  <ListPicker
                    items={rootItems()}
                    visibleRows={listVisibleRows()}
                    isActive={!focus.detailFocused()}
                    hint={false}
                    onHighlight={item => setHighlightedId(item.id)}
                    onSelect={item => {
                      if (item.id === '__open') void task.run(() => client.openMemoryDirectory());
                      else if (item.id === '__lessons') selectTopTab('lessons');
                      else setSelected(item.id);
                    }}
                  />
                )}
                detail={detailWidth => {
                  const id = resolvedHighlightId();
                  const memoryDir = client.memoryDirectory();
                  const showDivider = () => effectiveRows() >= 22;
                  if (id === '__open') {
                    return (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        <Show
                          when={memoryDir}
                          fallback={
                            <StudioProblemCard
                              title="Memories disabled"
                              explanation="Enable persistent memory in settings to save notes across sessions."
                              width={detailWidth}
                            />
                          }
                        >
                          {dir => (
                            <>
                              <Text bold color={theme.color('accent')}>
                                Open memory folder
                              </Text>
                              <StudioSection
                                title="Memory details"
                                width={detailWidth}
                                divider={showDivider()}
                                marginTop={1}
                              >
                                <StudioMetaGrid
                                  width={detailWidth}
                                  rows={[
                                    {label: 'Folder', value: dir()},
                                    {label: 'Memories', value: `${entries().length} saved`, tone: 'info'},
                                    {label: 'Lessons', value: `${lessons().length} learned`, tone: 'info'},
                                  ]}
                                />
                              </StudioSection>
                            </>
                          )}
                        </Show>
                        <InspectorActions
                          actions={inspectorActions()}
                          focused={focus.detailFocused()}
                          cursor={focus.actionCursor()}
                          onInvoke={idx => focus.invokeAction(idx)}
                        />
                      </Box>
                    );
                  }
                  if (id === '__lessons') {
                    const maxPreview = effectiveRows() >= 32 ? 10 : 4;
                    return (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        <Text bold color={theme.color('accent')}>
                          Lessons
                        </Text>
                        <StudioSection title="Memory details" width={detailWidth} divider={showDivider()} marginTop={1}>
                          <StudioMetaGrid
                            width={detailWidth}
                            rows={[
                              {
                                label: 'Lessons',
                                value: `${lessons().length} learned in this workspace`,
                                tone: lessons().length > 0 ? 'info' : 'foregroundMuted',
                              },
                              {
                                label: 'Active',
                                value: `${activeLessonCount()}`,
                                tone: activeLessonCount() > 0 ? 'warning' : 'foregroundMuted',
                              },
                              ...(memoryDir ? [{label: 'Folder', value: memoryDir}] : []),
                            ]}
                          />
                        </StudioSection>
                        <Show when={lessons().length > 0}>
                          <StudioSection title="Summary" width={detailWidth} marginTop={1}>
                            <For each={lessons().slice(0, maxPreview)}>
                              {l => <TextLine>{`• ${safeText(l.level)} · ${safeText(scope(l))}`}</TextLine>}
                            </For>
                          </StudioSection>
                        </Show>
                        <InspectorActions
                          actions={inspectorActions()}
                          focused={focus.detailFocused()}
                          cursor={focus.actionCursor()}
                          onInvoke={idx => focus.invokeAction(idx)}
                        />
                      </Box>
                    );
                  }
                  const e = highlightedEntry();
                  if (!e) {
                    if (!memoryDir) {
                      return (
                        <Box flexDirection="column" width={detailWidth} minWidth={0}>
                          <StudioProblemCard
                            title="Memories disabled"
                            explanation="Enable persistent memory in settings to save notes across sessions."
                            width={detailWidth}
                          />
                        </Box>
                      );
                    }
                    return null;
                  }
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0}>
                      <Show when={!memoryDir}>
                        <Box marginBottom={1} minWidth={0}>
                          <StudioProblemCard
                            title="Memories disabled"
                            explanation="Enable persistent memory in settings to save notes across sessions."
                            width={detailWidth}
                          />
                        </Box>
                      </Show>
                      {renderMemoryInspectorBody(e, detailWidth, previewCache.get(e.name) ?? null, {
                        emptyFallback: 'Select Read memory to view note content.',
                      })}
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
            </Box>
          </Panel>
        </Show>
      }
    >
      <Match when={showLessons() && seeEvidence() && lesson() ? lesson() : undefined}>
        {current => (
          <Dialog
            title="Lesson evidence"
            width={size.width}
            visibleRows={detailVisibleRows()}
            onClose={backFromEvidence}
            footer={
              <ClickableFooterBar
                items={[
                  {id: 'enter', keys: 'Enter', label: 'back', onTrigger: backFromEvidence},
                  {id: 'scroll', keys: '↑↓', label: 'scroll'},
                  {id: 'esc', keys: 'Esc', label: 'back', onTrigger: backFromEvidence},
                ]}
              />
            }
          >
            <BreadcrumbBar
              backLabel="Lesson"
              current={lessonTitle(current())}
              compact={size.width < 52}
              onBack={backFromEvidence}
            />
            <Detail
              text={current().evidenceRefs.join('\n') || 'No detections recorded since reset.'}
              visibleRows={detailVisibleRows()}
              onBack={backFromEvidence}
            />
            <DetailBackKey onBack={backFromEvidence} />
          </Dialog>
        )}
      </Match>
      <Match when={showLessons() && lesson() ? lesson() : undefined}>
        {current => {
          const actionItems = () => [
            {id: 'evidence', label: 'View evidence', description: `${current().stats.detections} detections`},
            {id: 'disable', label: 'Disable lesson'},
            {id: 'delete', label: 'Delete lesson'},
            {id: 'reset', label: 'Reset lesson'},
            {id: 'back', label: 'Back to lessons'},
          ];
          const handleLessonAction = (item: {id: string}) => {
            if (item.id === 'back') backToLessons();
            else if (item.id === 'evidence') setSeeEvidence(true);
            else if (item.id === 'disable' || item.id === 'delete' || item.id === 'reset') {
              runLessonMutation(current().id, item.id);
            }
          };
          return (
            <Show
              when={canLessonActionsSplit()}
              fallback={
                <PickerDialog
                  title={`Lesson · ${lessonTitle(current())}`}
                  width={size.width}
                  visibleRows={size.visibleRows}
                  filterable={false}
                  message={task.message() || lessonExplanation(current())}
                  items={actionItems()}
                  onCancel={backToLessons}
                  onSelect={handleLessonAction}
                >
                  <Show when={effectiveRows() >= 10}>
                    <BreadcrumbBar
                      compact
                      backLabel="Lessons"
                      current={size.width >= 48 ? lessonTitle(current()) : undefined}
                      onBack={backToLessons}
                    />
                  </Show>
                </PickerDialog>
              }
            >
              <Panel
                title={`Lesson · ${lessonTitle(current())}`}
                width={size.width}
                onClose={backToLessons}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'nav', keys: '↑/↓', label: 'move'},
                        {id: 'select', keys: 'Enter', label: 'select'},
                        {id: 'back', keys: 'Esc', label: 'back', onTrigger: backToLessons},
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
                    <BreadcrumbBar backLabel="Lessons" current={lessonTitle(current())} onBack={backToLessons} />
                  </Box>
                  <MasterDetailPane
                    width={Math.max(20, size.width - 4)}
                    rows={effectiveRows()}
                    minSplitWidth={88}
                    masterRatio={0.44}
                    masterMin={38}
                    arrowFocus={false}
                    master={() => (
                      <ListPicker
                        items={actionItems()}
                        filterable={false}
                        initialCursor={0}
                        visibleRows={listVisibleRows()}
                        hint={false}
                        onCancel={backToLessons}
                        onSelect={handleLessonAction}
                      />
                    )}
                    detail={detailWidth => (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        {renderLessonInspectorBody(current(), detailWidth, effectiveRows() >= 32 ? 10 : 6)}
                      </Box>
                    )}
                  />
                </Box>
              </Panel>
            </Show>
          );
        }}
      </Match>
      <Match when={showLessons()}>
        <Show
          when={canLessonsSplit()}
          fallback={
            <PickerDialog
              title="Lessons"
              width={size.width}
              visibleRows={size.visibleRows}
              message={task.message() || (!lessons().length ? 'No lessons learned in this workspace.' : '')}
              items={lessonItems()}
              onHighlight={item => setHighlightedLessonId(item.id)}
              onCancel={() => selectTopTab('memories')}
              onSelect={item => (item.id === '__back' ? selectTopTab('memories') : setLessonId(item.id))}
            >
              {topTabs()}
              {overviewStrip()}
            </PickerDialog>
          }
        >
          <Panel
            title="Lessons"
            width={size.width}
            onClose={() => selectTopTab('memories')}
            footer={
              <Box flexDirection="column" minWidth={0}>
                <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
                <ClickableFooterBar wrap items={lessonsFooterItems()} isActive={!task.busy()} />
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
                {topTabs()}
                {overviewStrip()}
                <Show when={!lessons().length}>
                  <TextLine color={theme.color('foregroundMuted')}>No lessons learned in this workspace.</TextLine>
                </Show>
              </Box>
              <MasterDetailPane
                width={Math.max(20, size.width - 4)}
                rows={effectiveRows()}
                minSplitWidth={88}
                masterRatio={0.44}
                masterMin={38}
                focus={lessonsFocus}
                actions={lessonInspectorActions()}
                master={() => (
                  <ListPicker
                    items={lessonItems()}
                    visibleRows={listVisibleRows()}
                    isActive={!lessonsFocus.detailFocused()}
                    hint={false}
                    onHighlight={item => setHighlightedLessonId(item.id)}
                    onCancel={() => selectTopTab('memories')}
                    onSelect={item => {
                      if (item.id === '__back') selectTopTab('memories');
                      else {
                        task.setMessage('');
                        setLessonId(item.id);
                      }
                    }}
                  />
                )}
                detail={detailWidth => {
                  const id = resolvedLessonHighlightId();
                  const current = highlightedLesson();
                  if (id === '__back' || !current) {
                    return (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        <Text bold color={theme.color('accent')}>
                          Back to memories
                        </Text>
                        <TextLine color={theme.color('foregroundMuted')}>
                          {`${entries().length} saved ${entries().length === 1 ? 'memory' : 'memories'} in this workspace`}
                        </TextLine>
                        <InspectorActions
                          actions={lessonInspectorActions()}
                          focused={lessonsFocus.detailFocused()}
                          cursor={lessonsFocus.actionCursor()}
                          onInvoke={idx => lessonsFocus.invokeAction(idx)}
                        />
                      </Box>
                    );
                  }
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0}>
                      {renderLessonInspectorBody(current, detailWidth)}
                      <InspectorActions
                        actions={lessonInspectorActions()}
                        focused={lessonsFocus.detailFocused()}
                        cursor={lessonsFocus.actionCursor()}
                        onInvoke={idx => lessonsFocus.invokeAction(idx)}
                      />
                    </Box>
                  );
                }}
              />
            </Box>
          </Panel>
        </Show>
      </Match>
      <Match when={detail() !== null}>
        <Dialog
          title={`Memory · ${selected()}`}
          width={size.width}
          visibleRows={detailVisibleRows()}
          onClose={backFromMemoryDetail}
          message={task.message()}
          footer={
            <ClickableFooterBar
              items={[
                {id: 'enter', keys: 'Enter', label: 'back', onTrigger: backFromMemoryDetail},
                {id: 'scroll', keys: '↑↓', label: 'scroll'},
                {id: 'esc', keys: 'Esc', label: 'back', onTrigger: backFromMemoryDetail},
              ]}
            />
          }
        >
          <BreadcrumbBar
            backLabel="Memories"
            current={selected() ?? undefined}
            compact={size.width < 52}
            onBack={backToMemoriesFromDetail}
          />
          <Detail text={detail()!} visibleRows={detailVisibleRows()} onBack={backFromMemoryDetail} />
          <DetailBackKey onBack={backFromMemoryDetail} />
        </Dialog>
      </Match>
      <Match when={entry() && deleting() ? entry() : undefined}>
        {e => {
          const previewText = () => deletePreview() ?? previewCache.get(e().name) ?? null;
          const previewLines = () =>
            (previewText() ?? '')
              .split('\n')
              .map(line => safeText(line).trimEnd())
              .filter(Boolean)
              .slice(0, 4);
          const deleteItems = () => [
            {id: 'cancel', label: 'Keep memory'},
            {id: 'delete', label: `Delete ${e().name}`},
          ];
          const handleDeleteSelect = (item: {id: string}) =>
            void task.run(async signal => {
              if (item.id === 'delete') {
                const result = await client.deleteMemory(e().name);
                if (signal.aborted) return;
                task.setMessage(result.content);
                if (result.status !== 'ok') return;
                previewCache.delete(e().name);
              }
              setDeletePreview(null);
              setSelected(null);
              setDeleting(false);
              refresh();
            });
          return (
            <Show
              when={canMemoryDeleteSplit()}
              fallback={
                <PickerDialog
                  title="Delete memory?"
                  width={size.width}
                  visibleRows={size.visibleRows}
                  filterable={false}
                  initialItem="cancel"
                  rememberSelection={false}
                  message={task.message()}
                  items={deleteItems()}
                  onCancel={cancelMemoryDelete}
                  onSelect={handleDeleteSelect}
                >
                  <Show when={effectiveRows() >= 10}>
                    <BreadcrumbBar
                      compact
                      backLabel="Memories"
                      current={size.width >= 48 ? e().name : undefined}
                      onBack={backToMemoriesFromDelete}
                    />
                  </Show>
                  <TextLine
                    color={theme.color('warning')}
                  >{`${e().name} · ${e().type} · ${memoryUsage(e())}`}</TextLine>
                  <TextLine color={theme.color('foregroundMuted')}>{e().description}</TextLine>
                  <Show when={previewLines().length > 0}>
                    <Box flexDirection="column" minWidth={0}>
                      <For each={previewLines()}>
                        {line => (
                          <TextLine
                            color={theme.color('foregroundMuted')}
                            width={Math.max(8, size.width - 4)}
                            wrap="truncate-end"
                          >
                            {`│ ${line}`}
                          </TextLine>
                        )}
                      </For>
                    </Box>
                  </Show>
                </PickerDialog>
              }
            >
              <Panel
                title="Delete memory?"
                width={size.width}
                onClose={cancelMemoryDelete}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'nav', keys: '↑/↓', label: 'move'},
                        {id: 'select', keys: 'Enter', label: 'confirm'},
                        {id: 'back', keys: 'Esc', label: 'back', onTrigger: cancelMemoryDelete},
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
                    <BreadcrumbBar backLabel="Memories" current={e().name} onBack={backToMemoriesFromDelete} />
                  </Box>
                  <MasterDetailPane
                    width={Math.max(20, size.width - 4)}
                    rows={effectiveRows()}
                    minSplitWidth={88}
                    masterRatio={0.44}
                    masterMin={38}
                    arrowFocus={false}
                    master={() => (
                      <Box flexDirection="column" minWidth={0}>
                        <TextLine
                          color={theme.color('warning')}
                        >{`${e().name} · ${e().type} · ${memoryUsage(e())}`}</TextLine>
                        <ListPicker
                          items={deleteItems()}
                          filterable={false}
                          initialCursor={0}
                          visibleRows={Math.min(listVisibleRows(), 4)}
                          hint={false}
                          onCancel={cancelMemoryDelete}
                          onSelect={handleDeleteSelect}
                        />
                      </Box>
                    )}
                    detail={detailWidth => (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        {renderMemoryInspectorBody(e(), detailWidth, previewText(), {
                          maxLines: effectiveRows() >= 32 ? 12 : 8,
                          prefixBar: true,
                        })}
                      </Box>
                    )}
                  />
                </Box>
              </Panel>
            </Show>
          );
        }}
      </Match>
      <Match when={entry()}>
        {e => {
          const actionItems = () => [
            {id: 'read', label: 'Read memory'},
            {id: 'delete', label: 'Delete memory'},
            {id: 'back', label: 'Back to memories'},
          ];
          const handleMemoryAction = (item: {id: string}) => {
            if (item.id === 'delete') openMemoryDelete(e().name);
            else if (item.id === 'back') backToMemories();
            else readMemoryDetail(e().name);
          };
          return (
            <Show
              when={canMemoryActionsSplit()}
              fallback={
                <PickerDialog
                  title={e().name}
                  width={size.width}
                  visibleRows={size.visibleRows}
                  filterable={false}
                  message={task.message()}
                  items={actionItems()}
                  onCancel={backToMemories}
                  onSelect={handleMemoryAction}
                >
                  <Show when={effectiveRows() >= 10}>
                    <BreadcrumbBar compact backLabel="Memories" onBack={backToMemories} />
                  </Show>
                  <TextLine>{`${e().type} · ${memoryUsage(e())} · ${e().description}${e().last_usage ? ` · ${e().last_usage}` : ''}`}</TextLine>
                </PickerDialog>
              }
            >
              <Panel
                title={e().name}
                width={size.width}
                onClose={backToMemories}
                footer={
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={task.message()}>
                      {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                    </Show>
                    <ClickableFooterBar
                      items={[
                        {id: 'nav', keys: '↑/↓', label: 'move'},
                        {id: 'select', keys: 'Enter', label: 'select'},
                        {id: 'back', keys: 'Esc', label: 'back', onTrigger: backToMemories},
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
                    <BreadcrumbBar backLabel="Memories" current={e().name} onBack={backToMemories} />
                  </Box>
                  <MasterDetailPane
                    width={Math.max(20, size.width - 4)}
                    rows={effectiveRows()}
                    minSplitWidth={88}
                    masterRatio={0.44}
                    masterMin={38}
                    arrowFocus={false}
                    master={() => (
                      <ListPicker
                        items={actionItems()}
                        filterable={false}
                        initialCursor={0}
                        visibleRows={listVisibleRows()}
                        hint={false}
                        onCancel={backToMemories}
                        onSelect={handleMemoryAction}
                      />
                    )}
                    detail={detailWidth => (
                      <Box flexDirection="column" width={detailWidth} minWidth={0}>
                        {renderMemoryInspectorBody(e(), detailWidth, previewCache.get(e().name) ?? null, {
                          maxLines: effectiveRows() >= 32 ? 12 : 8,
                          emptyFallback: 'Select Read memory to view note content.',
                        })}
                      </Box>
                    )}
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
