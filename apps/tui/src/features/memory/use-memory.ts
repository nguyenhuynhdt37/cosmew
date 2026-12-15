import {createMemo, createSignal, onCleanup} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {canSplitMasterDetail, useMasterDetailFocus} from '../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/dialog/picker-dialog';
import {
  buildLessonInspectorActions,
  buildLessonItems,
  buildMemoryInspectorActions,
  buildMemoryOverviewSegments,
  buildMemoryRootItems,
  buildMemoryStudioTabs,
  buildStudioFooterItems,
  computeMemoryVisibleRows,
} from './builders';
import type {MemoryStudioTab} from './types';

export function useMemory(props: DialogProps) {
  const client = useClient();
  const router = useOverlay();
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
  const entries = createMemo(() => {
    revision();
    return client.memories();
  });
  const entry = createMemo(() => entries().find(e => e.name === selected()));

  const effectiveRows = () => dialogRows() ?? terminal().rows ?? 24;
  const listVisibleRows = () =>
    computeMemoryVisibleRows(props.visibleRows, fullScreen(), effectiveRows(), size.visibleRows, 'list');
  const detailVisibleRows = () =>
    computeMemoryVisibleRows(props.visibleRows, fullScreen(), effectiveRows(), size.visibleRows, 'detail');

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
  const studioTabs = createMemo(() => buildMemoryStudioTabs(entries().length, lessons().length, activeLessonCount()));
  const memoryOverviewSegments = createMemo(() => buildMemoryOverviewSegments(entries(), lessons().length));

  const openMemoryDirectory = () => {
    void task.run(() => client.openMemoryDirectory());
  };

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

  const handleDeleteSelect = (name: string, actionId: string) => {
    void task.run(async signal => {
      if (actionId === 'delete') {
        const result = await client.deleteMemory(name);
        if (signal.aborted) return;
        task.setMessage(result.content);
        if (result.status !== 'ok') return;
        previewCache.delete(name);
      }
      setDeletePreview(null);
      setSelected(null);
      setDeleting(false);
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

  const resetMemorySubstate = (clearSelected: boolean) => {
    task.setMessage('');
    setDetail(null);
    setDeletePreview(null);
    setDeleting(false);
    if (clearSelected) setSelected(null);
  };
  const backToMemories = () => {
    task.setMessage('');
    setSelected(null);
  };
  const backFromMemoryDetail = () => setDetail(null);
  const backToMemoriesReset = () => resetMemorySubstate(true);
  const cancelMemoryDelete = () => {
    task.setMessage('');
    setDeletePreview(null);
    setDeleting(false);
  };
  const backToLessons = () => {
    task.setMessage('');
    setSeeEvidence(false);
    setLessonId(undefined);
  };
  const backFromEvidence = () => setSeeEvidence(false);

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

  const inspectorActions = createMemo(() =>
    buildMemoryInspectorActions({
      highlightId: resolvedHighlightId(),
      highlightedEntry: highlightedEntry(),
      lessonCount: lessons().length,
      openMemoryDirectory,
      selectLessonsTab: () => selectTopTab('lessons'),
      readMemoryDetail,
      openMemoryDelete,
    }),
  );

  const lessonInspectorActions = createMemo(() =>
    buildLessonInspectorActions({
      highlightId: resolvedLessonHighlightId(),
      highlightedLesson: highlightedLesson(),
      selectMemoriesTab: () => selectTopTab('memories'),
      openEvidence: id => {
        task.setMessage('');
        setLessonId(id);
        setSeeEvidence(true);
      },
      runLessonMutation,
    }),
  );

  const focus = useMasterDetailFocus({enabled: canMainSplit, actions: inspectorActions});
  const lessonsFocus = useMasterDetailFocus({enabled: canLessonsSplit, actions: lessonInspectorActions});

  const selectTopTab = (next: MemoryStudioTab) => {
    if (task.busy()) return;
    task.setMessage('');
    if (next === 'folder') {
      openMemoryDirectory();
      return;
    }
    focus.focusMaster();
    lessonsFocus.focusMaster();
    if (next === 'lessons') {
      resetMemorySubstate(true);
      setLessonId(undefined);
      setSeeEvidence(false);
      setShowLessons(true);
      return;
    }
    setLessonId(undefined);
    setSeeEvidence(false);
    setShowLessons(false);
  };

  const toggleTopTab = () => selectTopTab(showLessons() ? 'memories' : 'lessons');

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => (stroke.key === 'right' ? false : toggleTopTab()),
        'tabs:previous': stroke => (stroke.key === 'left' ? false : toggleTopTab()),
      },
    },
    {isActive: () => isAtTopTabs() && !focus.detailFocused() && !lessonsFocus.detailFocused() && !task.busy()},
  );

  const rootItems = createMemo(() => buildMemoryRootItems(entries(), lessons().length, canMainSplit()));
  const lessonItems = createMemo(() => buildLessonItems(lessons(), canLessonsSplit()));
  const mainFooterItems = createMemo(() =>
    buildStudioFooterItems({
      detailFocused: focus.detailFocused(),
      closeLabel: 'close',
      onFocusMaster: () => focus.focusMaster(),
      onFocusDetail: () => focus.focusDetail(0),
      onToggleTab: toggleTopTab,
      onClose: () => router.close(),
    }),
  );
  const lessonsFooterItems = createMemo(() =>
    buildStudioFooterItems({
      detailFocused: lessonsFocus.detailFocused(),
      closeLabel: 'back',
      onFocusMaster: () => lessonsFocus.focusMaster(),
      onFocusDetail: () => lessonsFocus.focusDetail(0),
      onToggleTab: toggleTopTab,
      onClose: () => selectTopTab('memories'),
    }),
  );

  const rootMessage = () => task.message() || (!client.memoryDirectory() ? 'Memories disabled.' : '');
  const selectedTopTab = (): MemoryStudioTab => (showLessons() ? 'lessons' : 'memories');
  const topTabs = () => ({
    selected: selectedTopTab(),
    onSelect: selectTopTab,
    hint: 'Tab/Shift+Tab switch · Click any tab',
    isActive: !task.busy(),
  });
  const hasOverview = () => entries().length > 0 || lessons().length > 0;
  const overview = () => ({
    total: `${entries().length} ${entries().length === 1 ? 'memory' : 'memories'}`,
    segments: memoryOverviewSegments(),
  });

  return {
    client,
    router,
    task,
    size,
    selected,
    setSelected,
    setHighlightedId,
    setHighlightedLessonId,
    detail,
    deleting,
    deletePreview,
    getCachedPreview: (name: string) => previewCache.get(name) ?? null,
    showLessons,
    setLessonId,
    seeEvidence,
    setSeeEvidence,
    lessons,
    lesson,
    entries,
    entry,
    effectiveRows,
    listVisibleRows,
    detailVisibleRows,
    canMainSplit,
    canLessonsSplit,
    canLessonActionsSplit,
    canMemoryActionsSplit,
    canMemoryDeleteSplit,
    activeLessonCount,
    studioTabs,
    openMemoryDirectory,
    openMemoryDelete,
    readMemoryDetail,
    handleDeleteSelect,
    runLessonMutation,
    backToMemories,
    backFromMemoryDetail,
    backToMemoriesFromDetail: backToMemoriesReset,
    cancelMemoryDelete,
    backToMemoriesFromDelete: backToMemoriesReset,
    backToLessons,
    backFromEvidence,
    highlightedEntry,
    resolvedHighlightId,
    highlightedLesson,
    resolvedLessonHighlightId,
    inspectorActions,
    lessonInspectorActions,
    focus,
    lessonsFocus,
    selectTopTab,
    rootItems,
    lessonItems,
    mainFooterItems,
    lessonsFooterItems,
    rootMessage,
    topTabs,
    hasOverview,
    overview,
  };
}

export type MemoryState = ReturnType<typeof useMemory>;
