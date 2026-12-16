import {formatElapsed} from '../agents/logic';
import {detectServerEndpoint, formatTaskBreakdown, taskCategory, taskIcon, type VisibleTask} from './tasks';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import type {InspectorActionItem} from '../../ui/layout/master-detail';
import type {StudioOverviewSegment, StudioTabItem} from '../../ui/layout/studio-chrome';
import {buildTaskMetaRows, taskKindText, taskStateText, taskTone} from './logic';
import {TASK_MARKS, type TaskListItem, type TaskStudioTab, type TaskTranslate} from './types';

export interface TaskCounts {
  running: number;
  done: number;
  failed: number;
  stopped: number;
}

export interface TaskSectionCounts {
  agents: number;
  agentsRunning: number;
  shell: number;
  shellRunning: number;
  breakdown: ReturnType<typeof import('./tasks').taskBreakdown>;
}

export function buildTaskStudioTabs(params: {
  total: number;
  runningCount: number;
  failedCount: number;
  completedCount: number;
  sectionCounts: TaskSectionCounts;
  width: number;
  visibleTabIds: readonly TaskStudioTab[];
  tr: TaskTranslate;
}): readonly StudioTabItem<TaskStudioTab>[] {
  const {tr} = params;
  const all: StudioTabItem<TaskStudioTab>[] = [
    {
      id: 'all',
      label: tr('All', 'Tất cả'),
      count: params.total,
      attention: params.runningCount > 0 || params.failedCount > 0,
    },
    {
      id: 'running',
      label: tr('Running', 'Đang chạy'),
      count: params.runningCount,
      attention: params.runningCount > 0,
    },
    {
      id: 'completed',
      label: tr('Completed', 'Hoàn tất'),
      compactLabel: tr('Done', 'Xong'),
      count: params.completedCount,
    },
    {
      id: 'agents',
      label: tr('Agents', 'Tác nhân'),
      count: params.sectionCounts.agents,
      attention: params.sectionCounts.agentsRunning > 0,
    },
    {
      id: 'shell',
      label: params.width >= 100 ? tr('Shell & servers', 'Shell và máy chủ') : 'Shell',
      compactLabel: 'Shell',
      count: params.sectionCounts.shell,
      attention: params.sectionCounts.shellRunning > 0,
    },
  ];
  return all.filter(tabItem => params.visibleTabIds.includes(tabItem.id));
}

export function buildTaskOverviewSegments(params: {
  counts: TaskCounts;
  breakdown: TaskSectionCounts['breakdown'];
  language: 'en' | 'vi';
  width: number;
  tr: TaskTranslate;
}): readonly StudioOverviewSegment[] {
  const {counts, tr} = params;
  const segments: StudioOverviewSegment[] = [];
  if (counts.running > 0) segments.push({label: `${counts.running} ${tr('running', 'đang chạy')}`, tone: 'warning'});
  if (counts.done > 0) segments.push({label: `${counts.done} ${tr('done', 'hoàn tất')}`, tone: 'success'});
  if (counts.failed > 0) segments.push({label: `${counts.failed} ${tr('failed', 'thất bại')}`, tone: 'error'});
  if (counts.stopped > 0) {
    segments.push({label: `${counts.stopped} ${tr('stopped', 'đã dừng')}`, tone: 'foregroundMuted'});
  }
  const split = formatTaskBreakdown(params.breakdown, params.language);
  if (counts.running > 0 && split && params.width >= 100) {
    segments.push({label: `${tr('now', 'hiện có')} ${split}`, tone: 'foregroundMuted'});
  }
  return segments;
}

export function buildTaskInspectorActions(params: {
  item: VisibleTask | undefined;
  tab: TaskStudioTab;
  stopKey: string;
  tr: TaskTranslate;
  onShowAll: () => void;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  onStop: (item: VisibleTask) => void;
}): InspectorActionItem[] {
  const {item, tr} = params;
  if (!item) {
    return [
      ...(params.tab !== 'all'
        ? [
            {
              id: 'show-all',
              label: tr('Show all tasks', 'Xem tất cả tác vụ'),
              tone: 'accent' as const,
              hint: '1',
              onTrigger: params.onShowAll,
            },
          ]
        : []),
      {id: 'refresh', label: tr('Refresh tasks', 'Làm mới tác vụ'), onTrigger: params.onRefresh},
    ];
  }
  const actions: InspectorActionItem[] = [
    {
      id: 'open',
      label:
        item.kind === 'agent'
          ? tr('Open agent conversation', 'Mở cuộc trò chuyện của tác nhân')
          : tr('Open full output', 'Xem toàn bộ đầu ra'),
      tone: 'accent',
      hint: 'Enter',
      onTrigger: () => params.onOpen(item.id),
    },
  ];
  if (item.status === 'running') {
    actions.push({
      id: 'stop',
      label: tr('Stop running task', 'Dừng tác vụ đang chạy'),
      tone: 'error',
      hint: params.stopKey,
      onTrigger: () => params.onStop(item),
    });
  }
  actions.push({id: 'refresh', label: tr('Refresh tasks', 'Làm mới tác vụ'), onTrigger: params.onRefresh});
  return actions;
}

export function buildTaskMainFooterItems(params: {
  width: number;
  detailFocused: boolean;
  canSplit: boolean;
  item: VisibleTask | undefined;
  hasTasks: boolean;
  tab: TaskStudioTab;
  backKey: string;
  stopKey: string;
  tr: TaskTranslate;
  onApplyAction: () => void;
  onFocusMaster: () => void;
  onFocusDetail: () => void;
  onShowAll: () => void;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  onStop: (item: VisibleTask) => void;
  onClose: () => void;
}): FooterActionItem[] {
  const {tr} = params;
  const compactFooter = params.width < 52;
  if (params.detailFocused) {
    return [
      {id: 'move', keys: '↑/↓', label: tr('action', 'thao tác')},
      {id: 'apply', keys: 'Enter', label: tr('apply', 'áp dụng'), onTrigger: params.onApplyAction},
      {
        id: 'back',
        keys: `←/${params.backKey}`,
        label: compactFooter ? tr('back', 'quay lại') : tr('back to list', 'về danh sách'),
        onTrigger: params.onFocusMaster,
      },
    ];
  }
  const item = params.item;
  if (!item) {
    const items: FooterActionItem[] = [];
    if (params.hasTasks && params.tab !== 'all') {
      items.push({id: 'all', keys: '1', label: tr('show all', 'xem tất cả'), onTrigger: params.onShowAll});
    }
    items.push(
      {id: 'refresh', keys: 'Enter', label: tr('refresh', 'làm mới'), onTrigger: params.onRefresh},
      {id: 'close', keys: params.backKey, label: tr('close', 'đóng'), onTrigger: params.onClose},
    );
    return items;
  }
  const items: FooterActionItem[] = [];
  if (!compactFooter) items.push({id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')});
  items.push({id: 'open', keys: 'Enter', label: tr('output', 'đầu ra'), onTrigger: () => params.onOpen(item.id)});
  if (item.status === 'running') {
    items.push({
      id: 'stop',
      keys: params.stopKey,
      label: tr('stop', 'dừng'),
      tone: 'error',
      onTrigger: () => params.onStop(item),
    });
  }
  if (params.canSplit) {
    items.push({id: 'actions', keys: '→', label: tr('actions', 'thao tác'), onTrigger: params.onFocusDetail});
  }
  items.push({id: 'close', keys: params.backKey, label: tr('close', 'đóng'), onTrigger: params.onClose});
  return items;
}

export function buildTaskListItems(params: {
  allTasksCount: number;
  filteredTasks: readonly VisibleTask[];
  tab: TaskStudioTab;
  isSplit: boolean;
  showSectionHeadings: boolean;
  innerWidth: number;
  sectionCounts: TaskSectionCounts;
  now: number;
  tr: TaskTranslate;
}): TaskListItem[] {
  const {tr} = params;
  if (!params.allTasksCount) {
    return [{id: '__refresh', label: tr('No background tasks', 'Chưa có tác vụ nền'), description: ''}];
  }
  if (!params.filteredTasks.length) {
    return [
      {
        id: '__empty',
        label:
          params.tab === 'running'
            ? tr('No running tasks', 'Không có tác vụ đang chạy')
            : params.tab === 'agents'
              ? tr('No agents', 'Chưa có tác nhân')
              : params.tab === 'shell'
                ? tr('No shell tasks or dev servers', 'Chưa có lệnh shell hoặc máy chủ dev')
                : tr('No completed tasks', 'Chưa có tác vụ hoàn tất'),
        description: '',
      },
    ];
  }
  const iconPrefixFor = (item: VisibleTask) => (params.innerWidth >= 56 ? `${taskIcon(item)} ` : '');
  const counts = params.sectionCounts;
  return params.filteredTasks.map(item => {
    const tone = taskTone(item);
    const elapsed = item.status === 'running' && item.startedAt ? formatElapsed(item.startedAt, null, params.now) : '';
    const endpoint = taskCategory(item) === 'server' ? detectServerEndpoint(item.outputTail) : undefined;
    const group = params.showSectionHeadings
      ? item.kind === 'agent'
        ? `${tr('Agents', 'Tác nhân')} · ${counts.agents}${counts.agentsRunning ? ` (${counts.agentsRunning} ${tr('running', 'đang chạy')})` : ''}`
        : `${tr('Shell & dev servers', 'Shell và máy chủ dev')} · ${counts.shell}${counts.shellRunning ? ` (${counts.shellRunning} ${tr('running', 'đang chạy')})` : ''}`
      : undefined;
    return {
      id: item.id,
      label: `${iconPrefixFor(item)}${item.waitingForPermission ? '◷' : TASK_MARKS[item.status]} ${taskStateText(item, tr)} · ${item.description}${endpoint ? ` · ${endpoint.url}` : ''}`,
      labelTone: tone,
      dim: tone === 'dim',
      ...(group ? {group} : {}),
      description: params.isSplit
        ? undefined
        : `${taskKindText(item, tr)}${item.foreground ? tr(' · foreground', ' · chạy ở tiền cảnh') : ''}${elapsed ? ` · ${elapsed}` : ''} · ${item.id}`,
    };
  });
}

export function computeTaskInspectorLayout(params: {
  item: VisibleTask;
  elapsed: string;
  effectiveRows: number;
  innerWidth: number;
  hasMessage: boolean;
  fillViewport: boolean;
  actionsCount: number;
  tr: TaskTranslate;
}): {showDivider: boolean; maxPreviewLines: number} {
  const basePreview = params.effectiveRows >= 30 ? 14 : 6;
  const chromeRows =
    (params.innerWidth >= 56 ? 8 : 7) +
    (params.hasMessage ? 1 : 0) +
    (params.fillViewport && params.effectiveRows >= 18 ? 1 : 0);
  const interiorBudget = Math.max(8, params.effectiveRows - chromeRows);
  const problemRows = (params.item.status === 'failed' ? 4 : 0) + (params.item.waitingForPermission ? 4 : 0);
  const showDivider = interiorBudget - problemRows >= 20;
  const metaCount = buildTaskMetaRows(params.item, params.elapsed, params.tr).filter(
    row => row.value.trim().length > 0,
  ).length;
  const sectionChrome = 2 + (showDivider ? 1 : 0);
  const reserved = 1 + (sectionChrome + metaCount) + sectionChrome + (params.actionsCount + 2) + problemRows;
  return {
    showDivider,
    maxPreviewLines: Math.max(2, Math.min(basePreview, interiorBudget - reserved)),
  };
}
