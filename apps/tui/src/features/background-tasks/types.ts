import {
  detectServerEndpoint,
  sortTasksBySection,
  taskBreakdown,
  taskCategory,
  taskKindLabel,
  taskStatusLabel,
  type VisibleTask,
} from './tasks';
import {safeText, wrapText} from '../../ui/primitives/text-layout';
import type {useTranslateText} from '../../contexts/ui-language';
import type {StudioMetaRow} from '../../ui/layout/studio-chrome';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const TASK_MARKS = {running: '●', done: '✔', failed: '✘', stopped: '■'} as const;

export const TASK_STUDIO_TABS = ['all', 'running', 'completed', 'agents', 'shell'] as const;
export type TaskStudioTab = (typeof TASK_STUDIO_TABS)[number];

/** Snapshot/control only: the shell remains the sole owner of SDK turns and notifications. */
export type TaskDialogProps = DialogProps & {initialTaskId?: string; onClose?: () => void};

export type TaskTranslate = ReturnType<typeof useTranslateText>;

export interface TaskListItem {
  id: string;
  label: string;
  labelTone?: 'dim' | 'error' | 'success' | 'warning';
  dim?: boolean;
  group?: string;
  description?: string;
}

const statusLabels: Record<string, string> = {
  running: 'đang chạy',
  done: 'hoàn tất',
  failed: 'thất bại',
  stopped: 'đã dừng',
  interrupted: 'bị gián đoạn',
  'waiting for permission': 'đang chờ cấp quyền',
};

export function taskTone(item: VisibleTask): 'success' | 'warning' | 'error' | 'dim' {
  if (item.interrupted || item.status === 'stopped') return 'dim';
  if (item.status === 'done') return 'success';
  if (item.status === 'failed') return 'error';
  return 'warning';
}

export function taskStateText(item: VisibleTask, tr: TaskTranslate): string {
  const status = taskStatusLabel(item);
  return tr(status, statusLabels[status] ?? status);
}

export function taskKindText(item: VisibleTask, tr: TaskTranslate): string {
  return tr(taskKindLabel(item), {agent: 'Tác nhân', shell: 'Lệnh shell', server: 'Máy chủ dev'}[taskCategory(item)]);
}

export function buildTaskMetaRows(item: VisibleTask, elapsed: string, tr: TaskTranslate): StudioMetaRow[] {
  const tone = taskTone(item);
  const kindValue = `${taskKindText(item, tr)}${item.foreground ? tr(' · foreground', ' · chạy ở tiền cảnh') : item.tty ? ' · pty' : ''}`;
  const endpoint = taskCategory(item) === 'server' ? detectServerEndpoint(item.outputTail) : undefined;
  return [
    {
      label: tr('Status', 'Trạng thái'),
      value: `${item.waitingForPermission ? '◷' : TASK_MARKS[item.status]} ${taskStateText(item, tr)}`,
      tone: tone === 'dim' ? 'foregroundMuted' : tone,
    },
    {label: tr('Kind', 'Loại'), value: kindValue},
    {label: tr('Endpoint', 'Địa chỉ'), value: endpoint?.url ?? '', tone: 'info'},
    {label: tr('Duration', 'Thời lượng'), value: elapsed},
    {
      label: tr('Exit code', 'Mã thoát'),
      value: item.exitCode == null ? '' : String(item.exitCode),
      tone: item.exitCode === 0 ? 'success' : item.exitCode != null ? 'error' : undefined,
    },
    {label: tr('Task ID', 'Mã tác vụ'), value: item.id},
    {label: item.kind === 'shell' ? tr('Command', 'Lệnh') : tr('Summary', 'Tóm tắt'), value: item.description},
  ];
}

export function formatTaskPreviewLines(outputTail: string, width: number, maxLines: number): string[] {
  const clean = safeText(outputTail || '');
  if (!clean.trim()) return [];
  const wrapWidth = Math.max(16, width - 2);
  const rawLines = clean
    .split('\n')
    .map(line => line.trimEnd())
    .filter(Boolean);
  const wrapped: string[] = [];
  for (const line of rawLines.slice(-Math.max(maxLines * 2, 32))) {
    wrapped.push(...wrapText(line, wrapWidth));
  }
  return wrapped.slice(-Math.max(1, maxLines));
}

export function computeTaskCounts(tasks: readonly VisibleTask[]) {
  let running = 0;
  let done = 0;
  let failed = 0;
  let stopped = 0;
  for (const item of tasks) {
    if (item.status === 'running') running++;
    else if (item.status === 'done') done++;
    else if (item.status === 'failed') failed++;
    else stopped++;
  }
  return {running, done, failed, stopped};
}

export function computeSectionCounts(tasks: readonly VisibleTask[]) {
  const agentList = tasks.filter(item => item.kind === 'agent');
  const shellList = tasks.filter(item => item.kind !== 'agent');
  return {
    agents: agentList.length,
    agentsRunning: agentList.filter(item => item.status === 'running').length,
    shell: shellList.length,
    shellRunning: shellList.filter(item => item.status === 'running').length,
    breakdown: taskBreakdown(tasks.filter(item => item.status === 'running')),
  };
}

export function filterBackgroundTasks(tasks: readonly VisibleTask[], active: TaskStudioTab): VisibleTask[] {
  if (active === 'agents') return tasks.filter(item => item.kind === 'agent');
  if (active === 'shell') return tasks.filter(item => item.kind !== 'agent');
  if (active === 'running') return sortTasksBySection(tasks.filter(item => item.status === 'running'));
  if (active === 'completed') return sortTasksBySection(tasks.filter(item => item.status !== 'running'));
  return sortTasksBySection(tasks);
}

export function computeTaskListVisibleRows(params: {
  overrideRows: number | undefined;
  fallbackRows: number;
  fullScreen: boolean;
  dialogRows: number | undefined;
  innerWidth: number;
  hasTasks: boolean;
}): number {
  if (params.overrideRows !== undefined) return params.fallbackRows;
  if (params.fullScreen && params.dialogRows) {
    const rows = params.dialogRows;
    const headerOverhead = 2 + (params.innerWidth >= 56 ? 2 : 1) + (params.hasTasks ? 1 : 2);
    const footerOverhead = rows >= 18 ? 2 : 1;
    if (rows < 18) return Math.max(1, Math.min(params.fallbackRows, rows - headerOverhead - footerOverhead - 1));
    return Math.max(6, rows - headerOverhead - footerOverhead - 2);
  }
  return params.fallbackRows;
}
