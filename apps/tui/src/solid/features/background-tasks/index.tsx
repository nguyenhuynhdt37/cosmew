/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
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
import {sessionTasks, taskStatusLabel, type VisibleTask} from '../../../core/features/background-tasks/tasks';
import {AgentConversation, type AgentPresentation} from './conversation';

const marks = {running: '●', done: '✔', failed: '✘', stopped: '■'} as const;

export const TASK_STUDIO_TABS = ['all', 'running', 'completed'] as const;
export type TaskStudioTab = (typeof TASK_STUDIO_TABS)[number];

function taskTone(item: VisibleTask): 'success' | 'warning' | 'error' | 'dim' {
  if (item.interrupted || item.status === 'stopped') return 'dim';
  if (item.status === 'done') return 'success';
  if (item.status === 'failed') return 'error';
  return 'warning';
}

function buildTaskMetaRows(item: VisibleTask, elapsed: string): StudioMetaRow[] {
  const tone = taskTone(item);
  const kindValue = `${item.kind}${item.foreground ? ' · foreground' : item.tty ? ' · pty' : ''}`;
  return [
    {
      label: 'Status',
      value: `${item.waitingForPermission ? '◷' : marks[item.status]} ${taskStatusLabel(item)}`,
      tone: tone === 'dim' ? 'foregroundMuted' : tone,
    },
    {label: 'Kind', value: kindValue},
    {label: 'Duration', value: elapsed},
    {
      label: 'Exit code',
      value: item.exitCode == null ? '' : String(item.exitCode),
      tone: item.exitCode === 0 ? 'success' : item.exitCode != null ? 'error' : undefined,
    },
    {label: 'Task ID', value: item.id},
    {label: item.kind === 'shell' ? 'Command' : 'Summary', value: item.description},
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
  const cardWidth = () => Math.max(16, props.width - 2);
  const metaRows = createMemo(() => buildTaskMetaRows(props.item, props.elapsed));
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
        <StudioSection title="Task details" width={props.width} divider={props.showDivider} marginTop={1}>
          <StudioMetaGrid width={props.width} rows={metaRows()} />
        </StudioSection>
      </Box>
      <Show when={props.item.status === 'failed'}>
        <Box marginTop={1} flexShrink={0} minWidth={0}>
          <StudioProblemCard
            title={props.item.exitCode != null ? `Task failed (Exit ${props.item.exitCode})` : 'Task failed'}
            explanation={
              props.item.kind === 'agent'
                ? 'Open the agent conversation to review the error and tool steps.'
                : 'Open full output to inspect the error log.'
            }
            quickFixKey="Enter"
            quickFixLabel={props.item.kind === 'agent' ? 'Open conversation' : 'Open full output'}
            onQuickFix={() => props.onOpen(props.item.id)}
            tone="error"
            width={cardWidth()}
          />
        </Box>
      </Show>
      <Show when={props.item.waitingForPermission}>
        <Box marginTop={1} flexShrink={0} minWidth={0}>
          <StudioProblemCard
            title="Waiting for permission approval"
            explanation="This agent is paused until its pending permission request is resolved."
            quickFixKey="Enter"
            quickFixLabel="Inspect agent"
            onQuickFix={() => props.onOpen(props.item.id)}
            tone="warning"
            width={cardWidth()}
          />
        </Box>
      </Show>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection title="Output preview" width={props.width} divider={props.showDivider} marginTop={1}>
          <Show
            when={previewLines().length > 0}
            fallback={<TextLine color={theme.color('foregroundMuted')}>No output captured yet.</TextLine>}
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

  const filteredTasks = createMemo(() => {
    const active = tab();
    if (active === 'running') return tasks().filter(item => item.status === 'running');
    if (active === 'completed') return tasks().filter(item => item.status !== 'running');
    return tasks();
  });

  const studioTabs = createMemo<readonly StudioTabItem<TaskStudioTab>[]>(() => [
    {
      id: 'all',
      label: 'All',
      count: tasks().length,
      attention: hasRunning() || failedCount() > 0,
    },
    {
      id: 'running',
      label: 'Running',
      count: runningCount(),
      attention: runningCount() > 0,
    },
    {
      id: 'completed',
      label: 'Completed',
      compactLabel: 'Done',
      count: completedCount(),
    },
  ]);

  const overviewTotal = createMemo(() => {
    const total = tasks().length;
    return `${total} ${total === 1 ? 'task' : 'tasks'}`;
  });

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const counts = taskCounts();
    const segments: StudioOverviewSegment[] = [];
    if (counts.running > 0) segments.push({label: `${counts.running} running`, tone: 'warning'});
    if (counts.done > 0) segments.push({label: `${counts.done} done`, tone: 'success'});
    if (counts.failed > 0) segments.push({label: `${counts.failed} failed`, tone: 'error'});
    if (counts.stopped > 0) segments.push({label: `${counts.stopped} stopped`, tone: 'foregroundMuted'});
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
      task.setMessage(stopped ? 'Stopping task…' : 'Task is no longer running.');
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
                label: 'Show all tasks',
                tone: 'accent' as const,
                hint: '1',
                onTrigger: () => switchTab('all'),
              },
            ]
          : []),
        {
          id: 'refresh',
          label: 'Refresh tasks',
          onTrigger: refresh,
        },
      ];
    }
    const actions: InspectorActionItem[] = [
      {
        id: 'open',
        label: item.kind === 'agent' ? 'Open agent conversation' : 'Open full output',
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => setSelected(item.id),
      },
    ];
    if (item.status === 'running') {
      actions.push({
        id: 'stop',
        label: 'Stop running task',
        tone: 'error',
        hint: stopKey(),
        onTrigger: () => closeTask(item),
      });
    }
    actions.push({
      id: 'refresh',
      label: 'Refresh tasks',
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

  const rotateTab = (delta: 1 | -1) => {
    const idx = TASK_STUDIO_TABS.indexOf(tab());
    switchTab(TASK_STUDIO_TABS[(idx + delta + TASK_STUDIO_TABS.length) % TASK_STUDIO_TABS.length]!);
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          rotateTab(1);
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          rotateTab(-1);
        },
      },
    },
    {isActive: () => !current() && !focus.detailFocused()},
  );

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
      },
    },
  );

  const mainFooterItems = createMemo<FooterActionItem[]>(() => {
    const compactFooter = size.width < 52;
    if (focus.detailFocused()) {
      return [
        {id: 'move', keys: '↑/↓', label: 'action'},
        {id: 'apply', keys: 'Enter', label: 'apply', onTrigger: () => focus.invokeAction(focus.actionCursor())},
        {
          id: 'back',
          keys: `←/${backKey()}`,
          label: compactFooter ? 'back' : 'back to list',
          onTrigger: () => focus.focusMaster(),
        },
      ];
    }
    const split = canMainSplit();
    const item = highlighted();
    if (!item) {
      const items: FooterActionItem[] = [];
      if (tasks().length > 0 && tab() !== 'all') {
        items.push({id: 'all', keys: '1', label: 'show all', onTrigger: () => switchTab('all')});
      }
      items.push(
        {id: 'refresh', keys: 'Enter', label: 'refresh', onTrigger: refresh},
        {id: 'close', keys: backKey(), label: 'close', onTrigger: closeDialog},
      );
      return items;
    }
    const items: FooterActionItem[] = [];
    if (!compactFooter) items.push({id: 'move', keys: '↑/↓', label: 'move'});
    items.push({
      id: 'open',
      keys: 'Enter',
      label: 'output',
      onTrigger: () => setSelected(item.id),
    });
    if (item.status === 'running') {
      items.push({
        id: 'stop',
        keys: stopKey(),
        label: 'stop',
        tone: 'error',
        onTrigger: () => closeTask(item),
      });
    }
    if (split) {
      items.push({id: 'actions', keys: '→', label: 'actions', onTrigger: () => focus.focusDetail(0)});
    }
    items.push({id: 'close', keys: backKey(), label: 'close', onTrigger: closeDialog});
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
    if (!tasks().length) return [{id: '__refresh', label: 'No background tasks', description: ''}];
    const list = filteredTasks();
    if (!list.length) {
      return [
        {
          id: '__empty',
          label: tab() === 'running' ? 'No running tasks' : 'No completed tasks',
          description: '',
        },
      ];
    }
    return list.map(item => {
      const tone = taskTone(item);
      const elapsed = item.status === 'running' && item.startedAt ? formatElapsed(item.startedAt, null, now()) : '';
      return {
        id: item.id,
        label: `${item.waitingForPermission ? '◷' : marks[item.status]} ${taskStatusLabel(item)} · ${item.description}`,
        labelTone: tone,
        dim: tone === 'dim',
        description: isSplit
          ? undefined
          : `${item.kind}${item.foreground ? ' · foreground' : ''}${elapsed ? ` · ${elapsed}` : ''} · ${item.id}`,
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
    const metaCount = buildTaskMetaRows(item, elapsed).filter(row => row.value.trim().length > 0).length;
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
      <StudioTabs tabs={studioTabs()} selected={tab()} onSelect={switchTab} width={innerWidth()} />
      <Show
        when={tasks().length > 0}
        fallback={
          <>
            <TextLine>Track commands and agents here.</TextLine>
            <Show
              when={!client.toolsEnabled() && client.status().activeModel}
              fallback={<TextLine>Ctrl+B moves a running task here.</TextLine>}
            >
              <TextLine color={theme.color('warning')}>Tools are disabled for the current model.</TextLine>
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
                  title="Background tasks & agents"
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
                title="Background tasks & agents"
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
          <Panel
            title="Background tasks & agents"
            width={size.width}
            focused
            onClose={closeDialog}
            footer={<ClickableFooterBar items={mainFooterItems()} wrap />}
          >
            <StudioTabs tabs={studioTabs()} selected={tab()} onSelect={switchTab} width={innerWidth()} />
            <StudioOverview total={overviewTotal()} segments={overviewSegments()} width={innerWidth()} />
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
                          ? 'No running tasks right now. Press 1 to view all tasks.'
                          : 'No completed tasks yet. Press 1 to view all tasks.'}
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
            <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
          </Panel>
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
                backLabel={props.initialTaskId ? 'Main chat' : 'Task list'}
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
            {id: 'scroll', keys: '↑/↓', label: 'scroll'},
            {
              id: 'follow',
              keys: followKey(),
              label: 'follow latest',
              onTrigger: () => outputControls?.follow(),
            },
          ]);
          const actionFooterItems = createMemo<FooterActionItem[]>(() => {
            const items: FooterActionItem[] = [
              {
                id: 'back',
                keys: `${backKey()}/Enter`,
                label: 'back',
                onTrigger: back,
              },
            ];
            if (item().status === 'running') {
              items.push({
                id: 'stop',
                keys: stopKey(),
                label: 'stop',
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
                backLabel={props.initialTaskId ? 'Main chat' : 'Tasks'}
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
                          label: '■ Stop',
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
