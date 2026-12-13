/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  ListDetailStudio,
  ListPicker,
  MasterDetailPane,
  Panel,
  PillBar,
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
  type StudioMetaRow,
  type StudioOverviewSegment,
  type StudioTabItem,
} from '../../ui';
import {
  Dialog,
  PickerDialog,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';
import {TaskOutput, type TaskOutputControls} from './output';
import {formatElapsed} from '../../../core/features/agents/logic';
import {
  detectServerEndpoint,
  formatTaskBreakdown,
  sessionTasks,
  sortTasksBySection,
  taskBreakdown,
  taskCategory,
  taskIcon,
  taskKindLabel,
  taskStatusLabel,
  type VisibleTask,
} from '../../../core/features/background-tasks/tasks';
import {AgentConversation, type AgentPresentation} from './conversation';

const marks = {running: '●', done: '✔', failed: '✘', stopped: '■'} as const;

export const TASK_STUDIO_TABS = ['all', 'running', 'completed', 'agents', 'shell'] as const;
export type TaskStudioTab = (typeof TASK_STUDIO_TABS)[number];

function taskTone(item: VisibleTask): 'success' | 'warning' | 'error' | 'dim' {
  if (item.interrupted || item.status === 'stopped') return 'dim';
  if (item.status === 'done') return 'success';
  if (item.status === 'failed') return 'error';
  return 'warning';
}

type Translate = ReturnType<typeof useTranslateText>;

const statusLabels: Record<string, string> = {
  running: 'đang chạy',
  done: 'hoàn tất',
  failed: 'thất bại',
  stopped: 'đã dừng',
  interrupted: 'bị gián đoạn',
  'waiting for permission': 'đang chờ cấp quyền',
};

const taskStateText = (item: VisibleTask, tr: Translate) => {
  const status = taskStatusLabel(item);
  return tr(status, statusLabels[status] ?? status);
};

const taskKindText = (item: VisibleTask, tr: Translate) =>
  tr(taskKindLabel(item), {agent: 'Tác nhân', shell: 'Lệnh shell', server: 'Máy chủ dev'}[taskCategory(item)]);

function buildTaskMetaRows(item: VisibleTask, elapsed: string, tr: Translate): StudioMetaRow[] {
  const tone = taskTone(item);
  const kindValue = `${taskKindText(item, tr)}${item.foreground ? tr(' · foreground', ' · chạy ở tiền cảnh') : item.tty ? ' · pty' : ''}`;
  const endpoint = taskCategory(item) === 'server' ? detectServerEndpoint(item.outputTail) : undefined;
  return [
    {
      label: tr('Status', 'Trạng thái'),
      value: `${item.waitingForPermission ? '◷' : marks[item.status]} ${taskStateText(item, tr)}`,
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

function formatTaskPreviewLines(outputTail: string, width: number, maxLines: number): string[] {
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

function TaskInspectorView(props: {
  item: VisibleTask;
  width: number;
  elapsed: string;
  maxPreviewLines: number;
  showDivider?: boolean;
  onOpen: (id: string) => void;
  actions: readonly InspectorActionItem[];
  detailFocused: boolean;
  actionCursor: number;
  onInvoke: (index: number) => void;
}) {
  const theme = useTheme();
  const tr = useTranslateText();
  const cardWidth = () => Math.max(16, props.width - 2);
  const metaRows = createMemo(() => buildTaskMetaRows(props.item, props.elapsed, tr));
  const previewLines = createMemo(() =>
    formatTaskPreviewLines(props.item.outputTail, props.width, props.maxPreviewLines),
  );

  return (
    <Box flexDirection="column" width={props.width} minWidth={0} overflow="hidden">
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <Text bold color={theme.color('accent')} wrap="truncate-end">
          {safeText(props.item.description)}
        </Text>
      </Box>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection
          title={tr('Task details', 'Chi tiết tác vụ')}
          width={props.width}
          divider={props.showDivider}
          marginTop={1}
        >
          <StudioMetaGrid width={props.width} rows={metaRows()} />
        </StudioSection>
      </Box>
      <Show when={props.item.status === 'failed'}>
        <Box marginTop={1} flexShrink={0} minWidth={0}>
          <StudioProblemCard
            title={
              props.item.exitCode != null
                ? `Task failed (Exit ${props.item.exitCode})`
                : tr('Task failed', 'Tác vụ thất bại')
            }
            explanation={
              props.item.kind === 'agent'
                ? tr(
                    'Open the agent conversation to review the error and tool steps.',
                    'Mở cuộc trò chuyện của tác nhân để xem lỗi và các bước đã chạy.',
                  )
                : tr('Open full output to inspect the error log.', 'Mở toàn bộ đầu ra để xem nhật ký lỗi.')
            }
            quickFixKey="Enter"
            quickFixLabel={
              props.item.kind === 'agent'
                ? tr('Open conversation', 'Mở cuộc trò chuyện')
                : tr('Open full output', 'Xem toàn bộ đầu ra')
            }
            onQuickFix={() => props.onOpen(props.item.id)}
            tone="error"
            width={cardWidth()}
          />
        </Box>
      </Show>
      <Show when={props.item.waitingForPermission}>
        <Box marginTop={1} flexShrink={0} minWidth={0}>
          <StudioProblemCard
            title={tr('Waiting for permission approval', 'Đang chờ cấp quyền')}
            explanation={tr(
              'This agent is paused until its pending permission request is resolved.',
              'Tác nhân tạm dừng đến khi có quyết định cấp quyền.',
            )}
            quickFixKey="Enter"
            quickFixLabel={tr('Inspect agent', 'Xem tác nhân')}
            onQuickFix={() => props.onOpen(props.item.id)}
            tone="warning"
            width={cardWidth()}
          />
        </Box>
      </Show>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection
          title={tr('Output preview', 'Xem trước đầu ra')}
          width={props.width}
          divider={props.showDivider}
          marginTop={1}
        >
          <Show
            when={previewLines().length > 0}
            fallback={
              <TextLine color={theme.color('foregroundMuted')}>
                {tr('No output captured yet.', 'Chưa có đầu ra.')}
              </TextLine>
            }
          >
            <For each={previewLines()}>{line => <TextLine>{line}</TextLine>}</For>
          </Show>
        </StudioSection>
      </Box>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <InspectorActions
          actions={props.actions}
          focused={props.detailFocused}
          cursor={props.actionCursor}
          onInvoke={props.onInvoke}
        />
      </Box>
    </Box>
  );
}

/** Snapshot/control only: the shell remains the sole owner of SDK turns and notifications. */
export type TaskDialogProps = DialogProps & {initialTaskId?: string; onClose?: () => void};

export function BackgroundTasksDialog(props: TaskDialogProps) {
  const client = useClient();
  const {revision} = useDialogRefresh();
  const sessionKey = () => {
    revision();
    return client.activeSession()?.id ?? 'no-session';
  };
  return (
    <Show when={sessionKey()} keyed>
      {_ => <SessionTasks {...props} />}
    </Show>
  );
}

function SessionTasks(props: TaskDialogProps) {
  const tr = useTranslateText();
  const {language} = useUiLanguage();
  const client = useClient();
  const overlay = useOverlay();
  const theme = useTheme();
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

  const taskCounts = createMemo(() => {
    let running = 0;
    let done = 0;
    let failed = 0;
    let stopped = 0;
    for (const item of tasks()) {
      if (item.status === 'running') running++;
      else if (item.status === 'done') done++;
      else if (item.status === 'failed') failed++;
      else stopped++;
    }
    return {running, done, failed, stopped};
  });

  const runningCount = () => taskCounts().running;
  const failedCount = () => taskCounts().failed;
  const completedCount = () => taskCounts().done + taskCounts().failed + taskCounts().stopped;

  const sectionCounts = createMemo(() => {
    const agentList = tasks().filter(item => item.kind === 'agent');
    const shellList = tasks().filter(item => item.kind !== 'agent');
    return {
      agents: agentList.length,
      agentsRunning: agentList.filter(item => item.status === 'running').length,
      shell: shellList.length,
      shellRunning: shellList.filter(item => item.status === 'running').length,
      breakdown: taskBreakdown(tasks().filter(item => item.status === 'running')),
    };
  });

  const filteredTasks = createMemo(() => {
    const active = tab();
    if (active === 'agents') return tasks().filter(item => item.kind === 'agent');
    if (active === 'shell') return tasks().filter(item => item.kind !== 'agent');
    if (active === 'running') return sortTasksBySection(tasks().filter(item => item.status === 'running'));
    if (active === 'completed') return sortTasksBySection(tasks().filter(item => item.status !== 'running'));
    return sortTasksBySection(tasks());
  });
  /** Section headings only help when one list mixes both kinds. */
  const showSectionHeadings = createMemo(
    () =>
      ['all', 'running', 'completed'].includes(tab()) &&
      filteredTasks().some(item => item.kind === 'agent') &&
      filteredTasks().some(item => item.kind !== 'agent'),
  );

  /** The two kind tabs need width; narrow dialogs keep the three status tabs. */
  const visibleTabIds = createMemo<readonly TaskStudioTab[]>(() =>
    Math.max(20, size.width - 4) >= 60 ? TASK_STUDIO_TABS : TASK_STUDIO_TABS.slice(0, 3),
  );
  const studioTabs = createMemo<readonly StudioTabItem<TaskStudioTab>[]>(() =>
    (
      [
        {
          id: 'all',
          label: tr('All', 'Tất cả'),
          count: tasks().length,
          attention: hasRunning() || failedCount() > 0,
        },
        {
          id: 'running',
          label: tr('Running', 'Đang chạy'),
          count: runningCount(),
          attention: runningCount() > 0,
        },
        {
          id: 'completed',
          label: tr('Completed', 'Hoàn tất'),
          compactLabel: tr('Done', 'Xong'),
          count: completedCount(),
        },
        {
          id: 'agents',
          label: tr('Agents', 'Tác nhân'),
          count: sectionCounts().agents,
          attention: sectionCounts().agentsRunning > 0,
        },
        {
          id: 'shell',
          label: size.width >= 100 ? tr('Shell & servers', 'Shell và máy chủ') : 'Shell',
          compactLabel: 'Shell',
          count: sectionCounts().shell,
          attention: sectionCounts().shellRunning > 0,
        },
      ] as StudioTabItem<TaskStudioTab>[]
    ).filter(tabItem => visibleTabIds().includes(tabItem.id)),
  );

  const overviewTotal = createMemo(() => {
    const total = tasks().length;
    return `${total} ${tr(total === 1 ? 'task' : 'tasks', 'tác vụ')}`;
  });

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const counts = taskCounts();
    const segments: StudioOverviewSegment[] = [];
    if (counts.running > 0) segments.push({label: `${counts.running} ${tr('running', 'đang chạy')}`, tone: 'warning'});
    if (counts.done > 0) segments.push({label: `${counts.done} ${tr('done', 'hoàn tất')}`, tone: 'success'});
    if (counts.failed > 0) segments.push({label: `${counts.failed} ${tr('failed', 'thất bại')}`, tone: 'error'});
    if (counts.stopped > 0)
      segments.push({label: `${counts.stopped} ${tr('stopped', 'đã dừng')}`, tone: 'foregroundMuted'});
    const split = formatTaskBreakdown(sectionCounts().breakdown, language());
    if (counts.running > 0 && split && size.width >= 100)
      segments.push({label: `${tr('now', 'hiện có')} ${split}`, tone: 'foregroundMuted'});
    return segments;
  });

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
      'footer:close': () => {
        closeTask();
      },
      'footer:stop': () => {
        closeTask();
      },
    },
  });

  const effectiveRows = () => dialogRows() ?? terminal().rows ?? 24;
  const innerWidth = () => Math.max(20, size.width - 4);
  const canMainSplit = () =>
    !current() && tasks().length > 0 && canSplitMasterDetail(innerWidth(), effectiveRows(), 88, 18);

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const item = highlighted();
    if (!item) {
      return [
        ...(tab() !== 'all'
          ? [
              {
                id: 'show-all',
                label: tr('Show all tasks', 'Xem tất cả tác vụ'),
                tone: 'accent' as const,
                hint: '1',
                onTrigger: () => switchTab('all'),
              },
            ]
          : []),
        {
          id: 'refresh',
          label: tr('Refresh tasks', 'Làm mới tác vụ'),
          onTrigger: refresh,
        },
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
        onTrigger: () => setSelected(item.id),
      },
    ];
    if (item.status === 'running') {
      actions.push({
        id: 'stop',
        label: tr('Stop running task', 'Dừng tác vụ đang chạy'),
        tone: 'error',
        hint: stopKey(),
        onTrigger: () => closeTask(item),
      });
    }
    actions.push({
      id: 'refresh',
      label: tr('Refresh tasks', 'Làm mới tác vụ'),
      onTrigger: refresh,
    });
    return actions;
  });

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: inspectorActions,
  });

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
        if (input === '1') {
          switchTab('all');
          return true;
        }
        if (input === '2') {
          switchTab('running');
          return true;
        }
        if (input === '3') {
          switchTab('completed');
          return true;
        }
        if (input === '4' && visibleTabIds().includes('agents')) {
          switchTab('agents');
          return true;
        }
        if (input === '5' && visibleTabIds().includes('shell')) {
          switchTab('shell');
          return true;
        }
      },
    },
  );

  const mainFooterItems = createMemo<FooterActionItem[]>(() => {
    const compactFooter = size.width < 52;
    if (focus.detailFocused()) {
      return [
        {id: 'move', keys: '↑/↓', label: tr('action', 'thao tác')},
        {
          id: 'apply',
          keys: 'Enter',
          label: tr('apply', 'áp dụng'),
          onTrigger: () => focus.invokeAction(focus.actionCursor()),
        },
        {
          id: 'back',
          keys: `←/${backKey()}`,
          label: compactFooter ? tr('back', 'quay lại') : tr('back to list', 'về danh sách'),
          onTrigger: () => focus.focusMaster(),
        },
      ];
    }
    const split = canMainSplit();
    const item = highlighted();
    if (!item) {
      const items: FooterActionItem[] = [];
      if (tasks().length > 0 && tab() !== 'all') {
        items.push({id: 'all', keys: '1', label: tr('show all', 'xem tất cả'), onTrigger: () => switchTab('all')});
      }
      items.push(
        {id: 'refresh', keys: 'Enter', label: tr('refresh', 'làm mới'), onTrigger: refresh},
        {id: 'close', keys: backKey(), label: tr('close', 'đóng'), onTrigger: closeDialog},
      );
      return items;
    }
    const items: FooterActionItem[] = [];
    if (!compactFooter) items.push({id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')});
    items.push({
      id: 'open',
      keys: 'Enter',
      label: tr('output', 'đầu ra'),
      onTrigger: () => setSelected(item.id),
    });
    if (item.status === 'running') {
      items.push({
        id: 'stop',
        keys: stopKey(),
        label: tr('stop', 'dừng'),
        tone: 'error',
        onTrigger: () => closeTask(item),
      });
    }
    if (split) {
      items.push({id: 'actions', keys: '→', label: tr('actions', 'thao tác'), onTrigger: () => focus.focusDetail(0)});
    }
    items.push({id: 'close', keys: backKey(), label: tr('close', 'đóng'), onTrigger: closeDialog});
    return items;
  });

  const listVisibleRows = createMemo(() => {
    if (props.visibleRows !== undefined) return size.visibleRows;
    if (fullScreen() && dialogRows()) {
      const rows = dialogRows()!;
      const headerOverhead = 2 + (innerWidth() >= 56 ? 2 : 1) + (tasks().length > 0 ? 1 : 2);
      const footerOverhead = rows >= 18 ? 2 : 1;
      if (rows < 18) {
        return Math.max(1, Math.min(size.visibleRows, rows - headerOverhead - footerOverhead - 1));
      }
      return Math.max(6, rows - headerOverhead - footerOverhead - 2);
    }
    return size.visibleRows;
  });

  const listItems = createMemo(() => {
    const isSplit = canMainSplit();
    if (!tasks().length)
      return [{id: '__refresh', label: tr('No background tasks', 'Chưa có tác vụ nền'), description: ''}];
    const list = filteredTasks();
    if (!list.length) {
      return [
        {
          id: '__empty',
          label:
            tab() === 'running'
              ? tr('No running tasks', 'Không có tác vụ đang chạy')
              : tab() === 'agents'
                ? tr('No agents', 'Chưa có tác nhân')
                : tab() === 'shell'
                  ? tr('No shell tasks or dev servers', 'Chưa có lệnh shell hoặc máy chủ dev')
                  : tr('No completed tasks', 'Chưa có tác vụ hoàn tất'),
          description: '',
        },
      ];
    }
    const headings = showSectionHeadings();
    const iconPrefixFor = (item: VisibleTask) => (innerWidth() >= 56 ? `${taskIcon(item)} ` : '');
    const counts = sectionCounts();
    return list.map(item => {
      const tone = taskTone(item);
      const elapsed = item.status === 'running' && item.startedAt ? formatElapsed(item.startedAt, null, now()) : '';
      const iconPrefix = iconPrefixFor(item);
      const category = taskCategory(item);
      const endpoint = category === 'server' ? detectServerEndpoint(item.outputTail) : undefined;
      const group = headings
        ? item.kind === 'agent'
          ? `${tr('Agents', 'Tác nhân')} · ${counts.agents}${counts.agentsRunning ? ` (${counts.agentsRunning} ${tr('running', 'đang chạy')})` : ''}`
          : `${tr('Shell & dev servers', 'Shell và máy chủ dev')} · ${counts.shell}${counts.shellRunning ? ` (${counts.shellRunning} ${tr('running', 'đang chạy')})` : ''}`
        : undefined;
      return {
        id: item.id,
        label: `${iconPrefix}${item.waitingForPermission ? '◷' : marks[item.status]} ${taskStateText(item, tr)} · ${item.description}${endpoint ? ` · ${endpoint.url}` : ''}`,
        labelTone: tone,
        dim: tone === 'dim',
        ...(group ? {group} : {}),
        description: isSplit
          ? undefined
          : `${taskKindText(item, tr)}${item.foreground ? tr(' · foreground', ' · chạy ở tiền cảnh') : ''}${elapsed ? ` · ${elapsed}` : ''} · ${item.id}`,
      };
    });
  });

  const taskInspectorLayout = (item: VisibleTask, elapsed: string) => {
    const basePreview = effectiveRows() >= 30 ? 14 : 6;
    const chromeRows =
      (innerWidth() >= 56 ? 8 : 7) + (task.message() ? 1 : 0) + (fillViewport() && effectiveRows() >= 18 ? 1 : 0);
    const interiorBudget = Math.max(8, effectiveRows() - chromeRows);
    const problemRows = (item.status === 'failed' ? 4 : 0) + (item.waitingForPermission ? 4 : 0);
    const showDivider = interiorBudget - problemRows >= 20;
    const metaCount = buildTaskMetaRows(item, elapsed, tr).filter(row => row.value.trim().length > 0).length;
    const sectionChrome = 2 + (showDivider ? 1 : 0);
    const reserved = 1 + (sectionChrome + metaCount) + sectionChrome + (inspectorActions().length + 2) + problemRows;
    return {
      showDivider,
      maxPreviewLines: Math.max(2, Math.min(basePreview, interiorBudget - reserved)),
    };
  };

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

  const renderNonSplitIntro = () => (
    <>
      <StudioTabs
        tabs={studioTabs()}
        selected={tab()}
        onSelect={switchTab}
        width={innerWidth()}
        cycleKeys={cycleTabKeys()}
      />
      <Show
        when={tasks().length > 0}
        fallback={
          <>
            <TextLine>{tr('Track commands and agents here.', 'Theo dõi lệnh và tác nhân tại đây.')}</TextLine>
            <Show
              when={!client.toolsEnabled() && client.status().activeModel}
              fallback={
                <TextLine>
                  {tr('Ctrl+B moves a running task here.', 'Nhấn Ctrl+B để đưa tác vụ đang chạy xuống nền.')}
                </TextLine>
              }
            >
              <TextLine color={theme.color('warning')}>
                {tr('Tools are disabled for the current model.', 'Công cụ đang tắt cho mô hình hiện tại.')}
              </TextLine>
            </Show>
          </>
        }
      >
        <StudioOverview total={overviewTotal()} segments={overviewSegments()} width={innerWidth()} />
      </Show>
    </>
  );

  return (
    <Switch
      fallback={
        <Show
          when={canMainSplit()}
          fallback={
            <Show
              when={fillViewport()}
              fallback={
                <PickerDialog<{
                  id: string;
                  label: string;
                  labelTone?: 'dim' | 'error' | 'success' | 'warning';
                  dim?: boolean;
                  description?: string;
                }>
                  title={tr('Background tasks & agents', 'Tác vụ nền và tác nhân')}
                  width={size.width}
                  visibleRows={listVisibleRows()}
                  message={task.message()}
                  filterable={false}
                  cursor={cursor()}
                  onCursorChange={setCursor}
                  hint={baseHint()}
                  items={listItems()}
                  onSelect={onMainSelect}
                >
                  {renderNonSplitIntro()}
                </PickerDialog>
              }
            >
              <Panel
                title={tr('Background tasks & agents', 'Tác vụ nền và tác nhân')}
                width={size.width}
                focused
                onClose={closeDialog}
                footer={<ClickableFooterBar items={mainFooterItems()} wrap />}
              >
                {renderNonSplitIntro()}
                <ListPicker<{
                  id: string;
                  label: string;
                  labelTone?: 'dim' | 'error' | 'success' | 'warning';
                  dim?: boolean;
                  description?: string;
                }>
                  items={listItems()}
                  filterable={false}
                  visibleRows={listVisibleRows()}
                  cursor={cursor()}
                  onCursorChange={setCursor}
                  hint={false}
                  onSelect={onMainSelect}
                />
                <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
              </Panel>
            </Show>
          }
        >
          <ListDetailStudio
            title={tr('Background tasks & agents', 'Tác vụ nền và tác nhân')}
            width={size.width}
            chromeWidth={innerWidth()}
            focused
            onClose={closeDialog}
            footer={mainFooterItems()}
            message={task.message()}
            messagePlacement="body"
            tabs={{items: studioTabs(), selected: tab(), onSelect: switchTab, cycleKeys: cycleTabKeys()}}
            overview={{total: overviewTotal(), segments: overviewSegments()}}
          >
            <MasterDetailPane
              width={innerWidth()}
              rows={effectiveRows()}
              minSplitWidth={88}
              masterRatio={0.5}
              masterMin={44}
              focus={focus}
              actions={inspectorActions()}
              master={() => (
                <ListPicker<{
                  id: string;
                  label: string;
                  labelTone?: 'dim' | 'error' | 'success' | 'warning';
                  dim?: boolean;
                  description?: string;
                }>
                  items={listItems()}
                  filterable={false}
                  visibleRows={listVisibleRows()}
                  cursor={cursor()}
                  onCursorChange={setCursor}
                  isActive={!focus.detailFocused()}
                  hint={false}
                  onSelect={onMainSelect}
                />
              )}
              detail={detailWidth => {
                const item = highlighted();
                if (!item) {
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0}>
                      <TextLine color={theme.color('foregroundMuted')}>
                        {tab() === 'running'
                          ? tr(
                              'No running tasks right now. Press 1 to view all tasks.',
                              'Không có tác vụ đang chạy. Nhấn 1 để xem tất cả.',
                            )
                          : tab() === 'agents'
                            ? tr(
                                'No agents yet. Press 1 to view all tasks.',
                                'Chưa có tác nhân. Nhấn 1 để xem tất cả tác vụ.',
                              )
                            : tab() === 'shell'
                              ? tr(
                                  'No shell tasks or dev servers yet. Press 1 to view all tasks.',
                                  'Chưa có lệnh shell hoặc máy chủ dev. Nhấn 1 để xem tất cả.',
                                )
                              : tr(
                                  'No completed tasks yet. Press 1 to view all tasks.',
                                  'Chưa có tác vụ hoàn tất. Nhấn 1 để xem tất cả.',
                                )}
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
                const elapsed =
                  item.status === 'running' && item.startedAt ? formatElapsed(item.startedAt, null, now()) : '';
                const layout = taskInspectorLayout(item, elapsed);
                return (
                  <TaskInspectorView
                    item={item}
                    width={detailWidth}
                    elapsed={elapsed}
                    maxPreviewLines={layout.maxPreviewLines}
                    showDivider={layout.showDivider}
                    onOpen={id => setSelected(id)}
                    actions={inspectorActions()}
                    detailFocused={focus.detailFocused()}
                    actionCursor={focus.actionCursor()}
                    onInvoke={idx => focus.invokeAction(idx)}
                  />
                );
              }}
            />
          </ListDetailStudio>
        </Show>
      }
    >
      <Match when={current()?.kind === 'agent' ? current() : undefined}>
        {agentTask => (
          <Show when={agentTask().id} keyed>
            {id => (
              <AgentConversation
                task={agentTask()}
                width={size.width}
                onBack={back}
                backLabel={props.initialTaskId ? tr('Main chat', 'Cuộc trò chuyện chính') : 'Task list'}
                onSwitch={switchAgent}
                agentPosition={`${agents().findIndex(item => item.id === id) + 1}/${agents().length}`}
                presentation={presentations.get(id)}
                onPresentation={value => {
                  presentations.delete(id);
                  presentations.set(id, value);
                  if (presentations.size > 32) presentations.delete(presentations.keys().next().value!);
                }}
                onStop={() => closeTask()}
                message={task.message()}
              />
            )}
          </Show>
        )}
      </Match>
      <Match when={current()}>
        {item => {
          let outputControls: TaskOutputControls | undefined;
          const colorKey = () => {
            const currentTone = taskTone(item());
            return currentTone === 'dim' ? ('foregroundMuted' as const) : currentTone;
          };
          const elapsed = () =>
            item().status === 'running' && item().startedAt ? formatElapsed(item().startedAt, null, now()) : '';
          const scrollFooterItems = createMemo<FooterActionItem[]>(() => [
            {id: 'scroll', keys: '↑/↓', label: tr('scroll', 'cuộn')},
            {
              id: 'follow',
              keys: followKey(),
              label: tr('follow latest', 'theo dõi đầu ra mới'),
              onTrigger: () => outputControls?.follow(),
            },
          ]);
          const actionFooterItems = createMemo<FooterActionItem[]>(() => {
            const items: FooterActionItem[] = [
              {
                id: 'back',
                keys: `${backKey()}/Enter`,
                label: tr('back', 'quay lại'),
                onTrigger: back,
              },
            ];
            if (item().status === 'running') {
              items.push({
                id: 'stop',
                keys: stopKey(),
                label: tr('stop', 'dừng'),
                tone: 'error',
                onTrigger: () => closeTask(item()),
              });
            }
            return items;
          });
          const outputVisibleRows = () =>
            Math.max(
              1,
              Math.min(
                size.visibleRows,
                effectiveRows() - (fullScreen() && effectiveRows() >= 18 ? 8 : 10) - (size.width < 64 ? 1 : 0),
              ),
            );
          return (
            <Dialog
              title={item().description}
              width={size.width}
              visibleRows={size.visibleRows}
              message={task.message()}
              onClose={closeDialog}
              footer={
                <Box flexDirection="column" minWidth={0}>
                  <Show
                    when={size.width >= 64}
                    fallback={
                      <>
                        <ClickableFooterBar items={scrollFooterItems()} />
                        <ClickableFooterBar items={actionFooterItems()} />
                      </>
                    }
                  >
                    <ClickableFooterBar items={[...scrollFooterItems(), ...actionFooterItems()]} />
                  </Show>
                </Box>
              }
            >
              <BreadcrumbBar
                backLabel={props.initialTaskId ? tr('Main chat', 'Cuộc trò chuyện chính') : tr('Tasks', 'Tác vụ')}
                current={item().description}
                compact={size.width < 64}
                onBack={back}
                extra={
                  <Show when={item().status === 'running'}>
                    <PillBar
                      wrap={false}
                      items={[
                        {
                          id: 'stop',
                          label: tr('■ Stop', '■ Dừng'),
                          tone: 'error',
                          onTrigger: () => closeTask(item()),
                        },
                      ]}
                    />
                  </Show>
                }
              />
              <TextLine color={theme.color(colorKey())}>
                {`${item().status[0]!.toUpperCase()}${item().status.slice(1)}${elapsed() ? ` · ${elapsed()}` : ''}${item().exitCode == null ? '' : ` · Exit ${item().exitCode}`}`}
              </TextLine>
              <Show when={item().id} keyed>
                {_ => (
                  <TaskOutput
                    text={item().outputTail}
                    width={Math.max(1, size.width - 4)}
                    visibleRows={outputVisibleRows()}
                    onBack={back}
                    onControls={next => {
                      outputControls = next;
                    }}
                  />
                )}
              </Show>
            </Dialog>
          );
        }}
      </Match>
    </Switch>
  );
}
