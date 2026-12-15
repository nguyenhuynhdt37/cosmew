import {createMemo, createSignal} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/dialog/picker-dialog';
import {canSplitMasterDetail} from '../../ui/layout/master-detail';
import {
  buildLessonItems,
  buildMemoryOverviewSegments,
  buildMemoryRootItems,
  buildMemoryStudioTabs,
  buildStudioFooterItems,
  computeMemoryVisibleRows,
} from './builders';
import type {MemoryStudioTab} from './types';
import {useMemoryActions} from './use-memory-actions';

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

  const actions = useMemoryActions({
    client,
    task,
    refresh,
    selected,
    setSelected,
    setDetail,
    deleting,
    setDeleting,
    setDeletePreview,
    showLessons,
    setShowLessons,
    setLessonId,
    setSeeEvidence,
    lessons,
    highlightedEntry,
    resolvedHighlightId,
    highlightedLesson,
    resolvedLessonHighlightId,
    canMainSplit,
    canLessonsSplit,
    isAtTopTabs,
  });

  const rootItems = createMemo(() => buildMemoryRootItems(entries(), lessons().length, canMainSplit()));
  const lessonItems = createMemo(() => buildLessonItems(lessons(), canLessonsSplit()));
  const mainFooterItems = createMemo(() =>
    buildStudioFooterItems({
      detailFocused: actions.focus.detailFocused(),
      closeLabel: 'close',
      onFocusMaster: () => actions.focus.focusMaster(),
      onFocusDetail: () => actions.focus.focusDetail(0),
      onToggleTab: actions.toggleTopTab,
      onClose: () => router.close(),
    }),
  );
  const lessonsFooterItems = createMemo(() =>
    buildStudioFooterItems({
      detailFocused: actions.lessonsFocus.detailFocused(),
      closeLabel: 'back',
      onFocusMaster: () => actions.lessonsFocus.focusMaster(),
      onFocusDetail: () => actions.lessonsFocus.focusDetail(0),
      onToggleTab: actions.toggleTopTab,
      onClose: () => actions.selectTopTab('memories'),
    }),
  );

  const rootMessage = () => task.message() || (!client.memoryDirectory() ? 'Memories disabled.' : '');
  const selectedTopTab = (): MemoryStudioTab => (showLessons() ? 'lessons' : 'memories');
  const topTabs = () => ({
    selected: selectedTopTab(),
    onSelect: actions.selectTopTab,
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
    highlightedEntry,
    resolvedHighlightId,
    highlightedLesson,
    resolvedLessonHighlightId,
    ...actions,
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
