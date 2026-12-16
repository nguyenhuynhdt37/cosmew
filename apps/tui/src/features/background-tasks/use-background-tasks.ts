import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import type {AgentPresentation} from './conversation-logic';
import {sessionTasks, type VisibleTask} from './tasks';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {callClient} from '../../platform/client-call';
import {canSplitMasterDetail, useMasterDetailFocus} from '../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useDialogRefresh, useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {
  buildTaskInspectorActions,
  buildTaskListItems,
  buildTaskMainFooterItems,
  buildTaskOverviewSegments,
  buildTaskStudioTabs,
  computeTaskInspectorLayout,
} from './builders';
import {computeSectionCounts, computeTaskCounts, computeTaskListVisibleRows, filterBackgroundTasks} from './logic';
import {TASK_STUDIO_TABS, type TaskDialogProps, type TaskStudioTab} from './types';

export function useBackgroundTasks(props: TaskDialogProps) {
  const tr = useTranslateText();
  const {language} = useUiLanguage();
  const client = useClient();
  const overlay = useOverlay();
  const presentations = new Map<string, AgentPresentation>();
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const fillViewport = () => Boolean(fullScreen() && dialogRows());
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const terminal = useTerminalSize();
  const stopKey = useBindingLabel('Footer', 'footer:close');
  const backKey = useBindingLabel('Select', 'select:cancel');
  const followKey = useBindingLabel('Select', 'select:last');
  const [now, setNow] = createSignal(Date.now());

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  onCleanup(client.onBackgroundTaskEvent(() => refresh()));

  const tasks = createMemo(() => {
    revision();
    return sessionTasks(client);
  });

  const hasRunning = createMemo(() => tasks().some(item => item.status === 'running'));
  createEffect(() => {
    if (!hasRunning()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => clearInterval(timer));
  });

  const [tab, setTab] = createSignal<TaskStudioTab>('all');
  const [selected, setSelected] = createSignal<string | null>(props.initialTaskId ?? null);
  const [cursor, setCursor] = createSignal(
    Math.max(
      0,
      tasks().findIndex(item => item.id === props.initialTaskId),
    ),
  );

  const taskCounts = createMemo(() => computeTaskCounts(tasks()));
  const sectionCounts = createMemo(() => computeSectionCounts(tasks()));
  const filteredTasks = createMemo(() => filterBackgroundTasks(tasks(), tab()));

  /** Tiêu đề phân khu chỉ hữu ích khi một danh sách trộn cả hai loại. */
  const showSectionHeadings = createMemo(
    () =>
      ['all', 'running', 'completed'].includes(tab()) &&
      filteredTasks().some(item => item.kind === 'agent') &&
      filteredTasks().some(item => item.kind !== 'agent'),
  );

  /** Hai tab loại cần bề rộng; hộp thoại hẹp giữ lại ba tab trạng thái. */
  const visibleTabIds = createMemo<readonly TaskStudioTab[]>(() =>
    Math.max(20, size.width - 4) >= 60 ? TASK_STUDIO_TABS : TASK_STUDIO_TABS.slice(0, 3),
  );

  const studioTabs = createMemo(() => {
    const counts = taskCounts();
    return buildTaskStudioTabs({
      total: tasks().length,
      runningCount: counts.running,
      failedCount: counts.failed,
      completedCount: counts.done + counts.failed + counts.stopped,
      sectionCounts: sectionCounts(),
      width: size.width,
      visibleTabIds: visibleTabIds(),
      tr,
    });
  });

  const overviewTotal = createMemo(() => {
    const total = tasks().length;
    return `${total} ${tr(total === 1 ? 'task' : 'tasks', 'tác vụ')}`;
  });
  const overviewSegments = createMemo(() =>
    buildTaskOverviewSegments({
      counts: taskCounts(),
      breakdown: sectionCounts().breakdown,
      language: language(),
      width: size.width,
      tr,
    }),
  );

  const current = createMemo(() => tasks().find(item => item.id === selected()));
  const highlighted = createMemo(() => {
    const list = filteredTasks();
    return list[Math.min(cursor(), Math.max(0, list.length - 1))];
  });

  const back = () => {
    if (props.initialTaskId) closeDialog();
    else setSelected(null);
  };

  const agents = createMemo(() => tasks().filter(item => item.kind === 'agent'));
  const switchAgent = (delta: number) => {
    const list = agents();
    if (list.length < 2) return;
    const index = list.findIndex(item => item.id === selected());
    setSelected(list[(index + delta + list.length) % list.length]!.id);
  };

  const closeTask = (explicit?: VisibleTask) => {
    const target = explicit ?? current() ?? highlighted();
    if (!target || target.status !== 'running') return;
    void task.run(async () => {
      const stopped = target.foreground
        ? await callClient(client, 'stopSubagent', target.id)
        : await client.stopBackgroundTask(target.id);
      task.setMessage(
        stopped ? tr('Stopping task…', 'Đang dừng tác vụ…') : tr('Task is no longer running.', 'Tác vụ đã ngừng chạy.'),
      );
      refresh();
    });
  };

  createKeybindings({
    Select: {
      'select:cancel': () => {
        if (!selected()) return false;
        back();
      },
    },
    Footer: {
      'footer:close': () => closeTask(),
      'footer:stop': () => closeTask(),
    },
  });

  const effectiveRows = () => dialogRows() ?? terminal().rows ?? 24;
  const innerWidth = () => Math.max(20, size.width - 4);
  const canMainSplit = () =>
    !current() && tasks().length > 0 && canSplitMasterDetail(innerWidth(), effectiveRows(), 88, 18);

  const inspectorActions = createMemo(() =>
    buildTaskInspectorActions({
      item: highlighted(),
      tab: tab(),
      stopKey: stopKey(),
      tr,
      onShowAll: () => switchTab('all'),
      onRefresh: refresh,
      onOpen: id => setSelected(id),
      onStop: item => closeTask(item),
    }),
  );

  const focus = useMasterDetailFocus({enabled: canMainSplit, actions: inspectorActions});

  const switchTab = (next: TaskStudioTab) => {
    if (next === tab()) return;
    focus.focusMaster();
    setTab(next);
    setCursor(0);
  };

  const cycleTabKeys = () => !current() && !focus.detailFocused();

  createKeybindings(
    {},
    {
      isActive: () => !current() && !focus.detailFocused(),
      onKey: (input, key) => {
        if (key.eventType === 'release' || key.ctrl || key.meta || key.super) return;
        const map: Record<string, TaskStudioTab> = {
          '1': 'all',
          '2': 'running',
          '3': 'completed',
          '4': 'agents',
          '5': 'shell',
        };
        const target = map[input];
        if (!target) return;
        if ((target === 'agents' || target === 'shell') && !visibleTabIds().includes(target)) return;
        switchTab(target);
        return true;
      },
    },
  );

  const mainFooterItems = createMemo(() =>
    buildTaskMainFooterItems({
      width: size.width,
      detailFocused: focus.detailFocused(),
      canSplit: canMainSplit(),
      item: highlighted(),
      hasTasks: tasks().length > 0,
      tab: tab(),
      backKey: backKey(),
      stopKey: stopKey(),
      tr,
      onApplyAction: () => focus.invokeAction(focus.actionCursor()),
      onFocusMaster: () => focus.focusMaster(),
      onFocusDetail: () => focus.focusDetail(0),
      onShowAll: () => switchTab('all'),
      onRefresh: refresh,
      onOpen: id => setSelected(id),
      onStop: item => closeTask(item),
      onClose: closeDialog,
    }),
  );

  const listVisibleRows = createMemo(() =>
    computeTaskListVisibleRows({
      overrideRows: props.visibleRows,
      fallbackRows: size.visibleRows,
      fullScreen: fullScreen(),
      dialogRows: dialogRows(),
      innerWidth: innerWidth(),
      hasTasks: tasks().length > 0,
    }),
  );

  const listItems = createMemo(() =>
    buildTaskListItems({
      allTasksCount: tasks().length,
      filteredTasks: filteredTasks(),
      tab: tab(),
      isSplit: canMainSplit(),
      showSectionHeadings: showSectionHeadings(),
      innerWidth: innerWidth(),
      sectionCounts: sectionCounts(),
      now: now(),
      tr,
    }),
  );

  const taskInspectorLayout = (item: VisibleTask, elapsed: string) =>
    computeTaskInspectorLayout({
      item,
      elapsed,
      effectiveRows: effectiveRows(),
      innerWidth: innerWidth(),
      hasMessage: Boolean(task.message()),
      fillViewport: fillViewport(),
      actionsCount: inspectorActions().length,
      tr,
    });

  const baseHint = () =>
    filteredTasks().length
      ? `↑/↓ move · Enter output · ${backKey()} close${highlighted()?.status === 'running' ? `\n${stopKey()} stop running task` : ''}`
      : tasks().length
        ? `Enter show all · ${backKey()} close`
        : `Enter refresh · ${backKey()} close`;

  const onMainSelect = (item: {id: string}) => {
    if (item.id === '__refresh') refresh();
    else if (item.id === '__empty') switchTab('all');
    else setSelected(item.id);
  };

  const getPresentation = (id: string) => presentations.get(id);
  const savePresentation = (id: string, value: AgentPresentation) => {
    presentations.delete(id);
    presentations.set(id, value);
    if (presentations.size > 32) presentations.delete(presentations.keys().next().value!);
  };

  return {
    props,
    tr,
    client,
    size,
    fullScreen,
    fillViewport,
    task,
    stopKey,
    backKey,
    followKey,
    now,
    closeDialog,
    tasks,
    tab,
    switchTab,
    setSelected,
    cursor,
    setCursor,
    studioTabs,
    overviewTotal,
    overviewSegments,
    current,
    highlighted,
    back,
    agents,
    switchAgent,
    closeTask,
    effectiveRows,
    innerWidth,
    canMainSplit,
    inspectorActions,
    focus,
    cycleTabKeys,
    mainFooterItems,
    listVisibleRows,
    listItems,
    taskInspectorLayout,
    baseHint,
    onMainSelect,
    getPresentation,
    savePresentation,
  };
}

export type BackgroundTasksState = ReturnType<typeof useBackgroundTasks>;
