/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {
  children as resolveChildren,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {AgentTypeView, SubagentSummaryView} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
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
  PillBar,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  Text,
  TextLine,
  canSplitMasterDetail,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type ActionPill,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioMetaRow,
  type StudioOverviewSegment,
  type StudioTabItem,
} from '../../ui';
import {Dialog, useDialogSize, useDialogRefresh, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {
  agentStatusGlyph,
  agentStatusTone,
  childRow,
  formatElapsed,
  tokenTotal,
  typeRow,
} from '../../../core/features/agents/logic';
import {AgentConversation} from '../background-tasks/conversation';
import {sessionTasks, type VisibleTask} from '../../../core/features/background-tasks/tasks';

export {transcriptLines, typeRow, childRow, formatDuration, tokenTotal} from '../../../core/features/agents/logic';

export const AGENT_STUDIO_TABS = ['all', 'runs', 'types'] as const;
export type AgentStudioTab = (typeof AGENT_STUDIO_TABS)[number];

export type AgentsDialogProps = DialogProps & {
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (active: boolean) => void;
};

type ExtendedSubagentView = SubagentSummaryView & {
  isolation?: string;
  worktree?: string | {path?: string; branch?: string};
};

const MUTATING_AGENT_TOOLS = new Set([
  'edit',
  'write',
  'apply_patch',
  'lsp_rename',
  'exec_command',
  'bash',
  'write_stdin',
]);

function isReadOnlyAgentType(type: AgentTypeView): boolean {
  if (type.name === 'explore' || type.name === 'plan') return true;
  return type.tools !== null && type.tools.length > 0 && !type.tools.some(tool => MUTATING_AGENT_TOOLS.has(tool));
}

function formatWorktreeValue(worktree: ExtendedSubagentView['worktree']): string {
  if (!worktree) return '';
  if (typeof worktree === 'string') return worktree;
  if (worktree.path) return worktree.branch ? `${worktree.path} (${worktree.branch})` : worktree.path;
  return worktree.branch ?? '';
}

function buildRunMetaRows(
  run: SubagentSummaryView,
  elapsed: string,
  options?: {compact?: boolean; omitHeaderDuplicates?: boolean},
): StudioMetaRow[] {
  const tone = agentStatusTone(run.status);
  const ext = run as ExtendedSubagentView;
  const tokens = tokenTotal(run.usage);
  const worktree = formatWorktreeValue(ext.worktree);
  if (options?.compact) {
    return [
      {
        label: 'Status',
        value: `${agentStatusGlyph(run.status)} ${run.status}`,
        tone: tone === 'dim' ? 'foregroundMuted' : tone,
      },
      {label: 'Agent type', value: run.agentType},
      {label: 'Run ID', value: run.id},
      {label: 'Duration', value: elapsed},
    ];
  }
  const rows: StudioMetaRow[] = [];
  if (!options?.omitHeaderDuplicates) {
    rows.push({
      label: 'Status',
      value: `${agentStatusGlyph(run.status)} ${run.status}`,
      tone: tone === 'dim' ? 'foregroundMuted' : tone,
    });
  }
  rows.push(
    {label: 'Agent type', value: run.agentType},
    {label: 'Run ID', value: run.id},
    {label: 'Duration', value: elapsed},
    {label: 'Tool calls', value: `${run.toolCount} (${run.background ? 'background' : 'foreground'})`},
    {label: 'Model', value: run.selection?.modelId ?? ''},
  );
  if (!options?.omitHeaderDuplicates) {
    rows.push({
      label: 'Tokens',
      value:
        tokens > 0
          ? `${tokens}${run.usage ? ` (${run.usage.inputTokens} in / ${run.usage.outputTokens} out)` : ''}`
          : '',
    });
  }
  rows.push(
    {label: 'Isolation', value: ext.isolation ?? (run.forkContext ? 'forked context' : '')},
    {label: 'Worktree', value: worktree},
  );
  return rows;
}

function buildAgentTypeMetaRows(type: AgentTypeView): StudioMetaRow[] {
  return [
    {label: 'Name', value: type.name},
    {label: 'Source', value: type.source === 'builtin' ? 'Built-in' : type.source},
    {
      label: 'Model',
      value: type.model ? (type.reasoningEffort ? `${type.model} (${type.reasoningEffort})` : type.model) : '',
    },
    {label: 'Tools', value: type.tools ? type.tools.join(', ') || 'none' : 'all tools'},
    {label: 'Read-only', value: isReadOnlyAgentType(type) ? 'Yes' : '', tone: 'info'},
    {label: 'Path', value: type.path ?? ''},
    {label: 'Plugin', value: type.pluginId ?? ''},
  ];
}

function formatRunPreviewLines(run: SubagentSummaryView, width: number, maxLines: number): string[] {
  const wrapWidth = Math.max(16, width - 2);
  const rawLines: string[] = [];
  if (run.summary) rawLines.push(safeText(run.summary));
  for (const step of run.steps) {
    if (step.kind === 'tool') {
      const target = step.target ? ` ${step.target}` : '';
      rawLines.push(safeText(`⏺ ${step.toolName ?? 'tool'}${target} [${step.status ?? 'ok'}]`));
      if (step.output) {
        for (const out of safeText(step.output).split('\n').slice(0, 2)) {
          if (out.trim()) rawLines.push(`  ⎿ ${out}`);
        }
      }
    } else if (step.text) {
      const clean = safeText(step.text);
      if (clean && clean !== rawLines[0]) rawLines.push(clean);
    }
  }
  const source = rawLines.length > 0 ? rawLines.join('\n') : 'No output recorded yet.';
  return wrapText(source, wrapWidth).slice(0, Math.max(1, maxLines));
}

function RunInspectorView(props: {
  run: SubagentSummaryView;
  width: number;
  elapsed: string;
  maxPreviewLines: number;
  showDivider?: boolean;
  compact?: boolean;
  diagnostics?: JSX.Element;
  actions?: readonly InspectorActionItem[];
  detailFocused?: boolean;
  actionCursor?: number;
  onInvoke?: (index: number) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const resolvedDiagnostics = resolveChildren(() => props.diagnostics);
  const metaRows = createMemo(() => buildRunMetaRows(props.run, props.elapsed, {compact: props.compact}));
  const previewLines = createMemo(() => formatRunPreviewLines(props.run, props.width, props.maxPreviewLines));
  const sectionMargin = () => (props.compact ? 0 : 1);

  return (
    <Box flexDirection="column" width={props.width} minWidth={0} overflow="hidden">
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <Text bold color={ui.color('rule')} wrap="truncate-end">
          {safeText(props.run.description)}
        </Text>
        <TextLine color={theme.color('foregroundMuted')}>
          {`${safeText(props.run.agentType)} · ${safeText(props.run.id.slice(0, 8))} · ${props.run.toolCount} tool call${props.run.toolCount === 1 ? '' : 's'}`}
        </TextLine>
      </Box>
      <Show when={resolvedDiagnostics()}>
        <Box flexDirection="column" flexShrink={0} minWidth={0}>
          {resolvedDiagnostics()}
        </Box>
      </Show>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection title="Run details" width={props.width} divider={props.showDivider} marginTop={sectionMargin()}>
          <StudioMetaGrid width={props.width} rows={metaRows()} />
        </StudioSection>
      </Box>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection
          title="Summary & output"
          width={props.width}
          divider={props.showDivider}
          marginTop={sectionMargin()}
        >
          <For each={previewLines()}>{line => <TextLine>{line}</TextLine>}</For>
        </StudioSection>
      </Box>
      <Show when={props.actions && props.actions.length > 0 && props.onInvoke}>
        <Box flexDirection="column" flexShrink={0} minWidth={0}>
          <InspectorActions
            actions={props.actions!}
            focused={Boolean(props.detailFocused)}
            cursor={props.actionCursor ?? 0}
            onInvoke={idx => props.onInvoke?.(idx)}
          />
        </Box>
      </Show>
    </Box>
  );
}

function AgentTypeInspectorView(props: {
  type: AgentTypeView;
  width: number;
  showPrefix?: boolean;
  diagnostics?: JSX.Element;
  actions?: readonly InspectorActionItem[];
  detailFocused?: boolean;
  actionCursor?: number;
  onInvoke?: (index: number) => void;
}) {
  const ui = useUiTheme();
  const resolvedDiagnostics = resolveChildren(() => props.diagnostics);
  const metaRows = createMemo(() => buildAgentTypeMetaRows(props.type));
  const descLines = createMemo(() =>
    wrapText(safeText(props.type.description || 'No description provided.'), Math.max(16, props.width - 2)),
  );

  return (
    <Box flexDirection="column" width={props.width} minWidth={0} overflow="hidden">
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <Text bold color={ui.color('rule')} wrap="truncate-end">
          {props.showPrefix === false ? safeText(props.type.name) : `Agent type · ${safeText(props.type.name)}`}
        </Text>
      </Box>
      <Show when={resolvedDiagnostics()}>
        <Box flexDirection="column" flexShrink={0} minWidth={0}>
          {resolvedDiagnostics()}
        </Box>
      </Show>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection title="Profile" width={props.width} divider marginTop={1}>
          <StudioMetaGrid width={props.width} rows={metaRows()} />
        </StudioSection>
      </Box>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection title="Description" width={props.width} divider marginTop={1}>
          <For each={descLines()}>{line => <TextLine>{line}</TextLine>}</For>
        </StudioSection>
      </Box>
      <Show when={props.actions && props.actions.length > 0 && props.onInvoke}>
        <Box flexDirection="column" flexShrink={0} minWidth={0}>
          <InspectorActions
            actions={props.actions!}
            focused={Boolean(props.detailFocused)}
            cursor={props.actionCursor ?? 0}
            onInvoke={idx => props.onInvoke?.(idx)}
          />
        </Box>
      </Show>
    </Box>
  );
}

function subagentToVisibleTask(child: SubagentSummaryView): VisibleTask {
  return {
    id: child.id,
    kind: 'agent',
    foreground: !child.background,
    description: child.description,
    status:
      child.status === 'completed'
        ? 'done'
        : child.status === 'failed'
          ? 'failed'
          : child.status === 'running'
            ? 'running'
            : 'stopped',
    startedAt: child.createdAt,
    outputTail: (child.summary || child.steps.map(step => step.text ?? step.output ?? '').join('\n')).slice(-8192),
    ...(child.status === 'interrupted' ? {interrupted: true} : {}),
  };
}

export function AgentsDialog(props: AgentsDialogProps) {
  const client = useClient();
  const overlay = useOverlay();
  const theme = useTheme();
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const fillViewport = () => Boolean(!props.embedded && fullScreen() && availableRows());
  const effectiveRows = () => availableRows() ?? terminal().rows ?? 24;
  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const [tab, setTab] = createSignal<AgentStudioTab>('all');
  const [rootCursor, setRootCursor] = createSignal(0);
  const [rootQuery, setRootQuery] = createSignal('');
  const [selected, setSelected] = createSignal<string | null>(null);
  const [highlightedId, setHighlightedId] = createSignal<string | null>(null);
  const [cachedChild, setCachedChild] = createSignal<SubagentSummaryView | undefined>(undefined);
  const [inspectedType, setInspectedType] = createSignal<AgentTypeView | null>(null);
  const [transcript, setTranscript] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());

  const report = createMemo(() => {
    revision();
    return client.agentTypes();
  });
  const children = createMemo(() => {
    revision();
    return client.subagents();
  });
  const hasRunning = createMemo(() => children().some(c => c.status === 'running'));
  createEffect(() => {
    if (!hasRunning()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => clearInterval(timer));
  });

  const child = createMemo(() => {
    const id = selected();
    if (!id) return undefined;
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) return live;
    const cached = cachedChild();
    return cached?.id === id ? cached : undefined;
  });

  createEffect(() => {
    const id = selected();
    if (!id) {
      setCachedChild(undefined);
      return;
    }
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) setCachedChild(live);
  });

  const visibleTask = createMemo(() => {
    const c = child();
    if (!c) return undefined;
    return sessionTasks(client).find(item => item.id === c.id) ?? subagentToVisibleTask(c);
  });

  const siblingIndex = createMemo(() => {
    const id = selected();
    if (!id) return -1;
    return children().findIndex(c => c.id === id);
  });

  const switchSibling = (delta: number) => {
    const list = children();
    if (list.length < 2) return;
    const currentIdx = Math.max(0, siblingIndex());
    const next = list[(currentIdx + delta + list.length) % list.length];
    if (next) {
      task.setMessage('');
      setSelected(next.id);
    }
  };

  createKeybindings(
    {
      Footer: {
        'footer:previous': () => {
          switchSibling(-1);
        },
        'footer:next': () => {
          switchSibling(1);
        },
      },
    },
    {isActive: () => Boolean(child() && !transcript() && !inspectedType() && children().length > 1)},
  );

  const rootInnerWidth = () => Math.max(20, size.width - 4);
  const rootSplit = () =>
    !selected() && !inspectedType() && !transcript() && canSplitMasterDetail(rootInnerWidth(), effectiveRows(), 84, 18);

  const agentTabs = createMemo<readonly StudioTabItem<AgentStudioTab>[]>(() => {
    const runs = children();
    const types = report().types;
    const running = hasRunning();
    return [
      {
        id: 'all',
        label: 'All',
        count: runs.length + types.length,
        attention: running,
      },
      {
        id: 'runs',
        label: 'Runs',
        count: runs.length,
        attention: running,
      },
      {
        id: 'types',
        label: 'Agent Types',
        compactLabel: 'Types',
        count: types.length,
      },
    ];
  });

  const statusCounts = createMemo(() => {
    let running = 0;
    let completed = 0;
    let failed = 0;
    let stopped = 0;
    for (const c of children()) {
      if (c.status === 'running') running++;
      else if (c.status === 'completed') completed++;
      else if (c.status === 'failed') failed++;
      else stopped++;
    }
    return {running, completed, failed, stopped};
  });

  const overviewTotal = createMemo(() => {
    const runCount = children().length;
    const typeCount = report().types.length;
    return `${runCount} ${runCount === 1 ? 'run' : 'runs'} · ${typeCount} ${typeCount === 1 ? 'type' : 'types'}`;
  });

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const counts = statusCounts();
    const segments: StudioOverviewSegment[] = [];
    if (counts.running > 0) segments.push({label: `${counts.running} running`, tone: 'warning'});
    if (counts.completed > 0) segments.push({label: `${counts.completed} completed`, tone: 'success'});
    if (counts.failed > 0) segments.push({label: `${counts.failed} failed`, tone: 'error'});
    if (counts.stopped > 0) segments.push({label: `${counts.stopped} stopped`, tone: 'foregroundMuted'});
    return segments;
  });

  const rootItems = createMemo(() => {
    const isSplit = rootSplit();
    const activeTab = tab();
    const runItems =
      activeTab === 'types'
        ? []
        : children().map(c => {
            const elapsed = formatElapsed(c.createdAt, c.finishedAt, c.status === 'running' ? now() : undefined);
            const tone = agentStatusTone(c.status);
            return {
              id: c.id,
              label: isSplit
                ? `${agentStatusGlyph(c.status)} ${c.status} · ${c.description}${elapsed ? ` (${elapsed})` : ''}`
                : `${agentStatusGlyph(c.status)} ${c.status} · ${c.description}`,
              labelTone: tone,
              dim: tone === 'dim',
              description: isSplit
                ? undefined
                : `${c.agentType} · ${c.id.slice(0, 8)}${elapsed ? ` · ${elapsed}` : ''}`,
              keywords: `${c.agentType} ${c.id} ${c.summary ?? ''}`,
              group: activeTab === 'all' ? 'Child runs' : undefined,
            };
          });
    const typeItems =
      activeTab === 'runs'
        ? []
        : report().types.map(t => ({
            id: `type:${t.name}`,
            label: isSplit ? `${t.name} · ${t.source === 'builtin' ? 'Built-in' : t.source}` : t.name,
            description: isSplit ? undefined : `${t.source === 'builtin' ? 'Built-in' : t.source} · ${t.description}`,
            keywords: `${typeRow(t)} ${t.description}`,
            group: activeTab === 'all' ? 'Types' : undefined,
          }));
    return [...runItems, ...typeItems];
  });

  const highlightedRun = createMemo(() => {
    if (tab() === 'types') return undefined;
    const list = children();
    const id = highlightedId();
    if (id?.startsWith('type:')) return undefined;
    const found = id ? list.find(c => c.id === id) : list[0];
    return found ? (client.inspectSubagent(found.id) ?? found) : undefined;
  });

  const highlightedType = createMemo(() => {
    if (tab() === 'runs') return undefined;
    const types = report().types;
    const id = highlightedId();
    if (id?.startsWith('type:')) return types.find(t => `type:${t.name}` === id);
    if (tab() === 'types' || !children().length) return types[0];
    return undefined;
  });

  const stopRun = (run: SubagentSummaryView) => {
    if (run.status !== 'running') return;
    void task.run(async () => {
      task.setMessage((await callClient(client, 'stopSubagent', run.id)) ? 'Stopping agent…' : 'Agent is not running.');
      refresh();
    });
  };

  const resolveHighlightedRun = (item?: {id: string}) => {
    if (tab() === 'types') return undefined;
    const id = item?.id ?? highlightedId();
    if (id?.startsWith('type:')) return undefined;
    const found = id ? children().find(c => c.id === id) : children()[0];
    return found ? (client.inspectSubagent(found.id) ?? found) : undefined;
  };

  const rootInspectorActions = createMemo<InspectorActionItem[]>(() => {
    const run = highlightedRun();
    if (run) {
      const items: InspectorActionItem[] = [
        {
          id: 'transcript',
          label: 'View transcript',
          tone: 'accent',
          hint: 't',
          onTrigger: () => {
            setSelected(run.id);
            setTranscript(true);
          },
        },
        {
          id: 'details',
          label: 'Manage run actions',
          hint: 'Enter',
          onTrigger: () => setSelected(run.id),
        },
      ];
      if (run.status === 'running') {
        items.push({
          id: 'stop',
          label: 'Stop running agent',
          tone: 'error',
          hint: 'x',
          onTrigger: () => stopRun(run),
        });
      }
      items.push({id: 'refresh', label: 'Refresh list', hint: 'r', onTrigger: refresh});
      return items;
    }
    const type = highlightedType();
    if (type) {
      return [
        {
          id: 'inspect',
          label: 'Inspect full profile',
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => setInspectedType(type),
        },
        {id: 'refresh', label: 'Refresh list', hint: 'r', onTrigger: refresh},
      ];
    }
    return [{id: 'refresh', label: 'Refresh list', hint: 'r', onTrigger: refresh}];
  });

  const focus = useMasterDetailFocus({
    enabled: rootSplit,
    actions: rootInspectorActions,
  });

  const switchTab = (next: AgentStudioTab) => {
    if (next === tab()) return;
    focus.focusMaster();
    setTab(next);
    setRootCursor(0);
    setHighlightedId(null);
  };

  const rotateTab = (delta: 1 | -1) => {
    const idx = AGENT_STUDIO_TABS.indexOf(tab());
    switchTab(AGENT_STUDIO_TABS[(idx + delta + AGENT_STUDIO_TABS.length) % AGENT_STUDIO_TABS.length]!);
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
    {
      isActive: () =>
        !props.embedded && !selected() && !inspectedType() && !transcript() && !focus.detailFocused() && !rootQuery(),
    },
  );

  const returnToRoot = () => {
    setSelected(null);
    setInspectedType(null);
    setTranscript(false);
    setRootCursor(0);
    setHighlightedId(null);
  };

  const rootFooterItems = createMemo<FooterActionItem[]>(() => {
    const compactFooter = size.width < 52;
    if (focus.detailFocused()) {
      return [
        {id: 'move', keys: '↑/↓', label: 'action'},
        {id: 'apply', keys: 'Enter', label: 'apply', onTrigger: () => focus.invokeAction(focus.actionCursor())},
        {
          id: 'back',
          keys: '←/Esc',
          label: compactFooter ? 'back' : 'back to list',
          onTrigger: () => focus.focusMaster(),
        },
      ];
    }
    const split = rootSplit();
    const run = highlightedRun();
    if (run) {
      const items: FooterActionItem[] = [
        {id: 'details', keys: 'Enter', label: compactFooter ? 'open' : 'details', onTrigger: () => setSelected(run.id)},
        {
          id: 'transcript',
          keys: 't',
          label: compactFooter ? 'log' : 'transcript',
          onTrigger: () => {
            setSelected(run.id);
            setTranscript(true);
          },
        },
      ];
      if (run.status === 'running') {
        items.push({id: 'stop', keys: 'x', label: 'stop', tone: 'error', onTrigger: () => stopRun(run)});
      }
      if (split) {
        items.push({id: 'actions', keys: '→', label: 'actions', onTrigger: () => focus.focusDetail(0)});
      }
      if (!compactFooter) {
        items.push({id: 'refresh', keys: 'r', label: 'refresh', onTrigger: refresh});
      }
      items.push({id: 'close', keys: 'Esc', label: 'close', onTrigger: closeDialog});
      return items;
    }
    const type = highlightedType();
    if (type) {
      const items: FooterActionItem[] = [
        {
          id: 'details',
          keys: 'Enter',
          label: compactFooter ? 'open' : 'details',
          onTrigger: () => setInspectedType(type),
        },
      ];
      if (split) {
        items.push({id: 'actions', keys: '→', label: 'actions', onTrigger: () => focus.focusDetail(0)});
      }
      items.push(
        {id: 'refresh', keys: 'r', label: 'refresh', onTrigger: refresh},
        {id: 'close', keys: 'Esc', label: 'close', onTrigger: closeDialog},
      );
      return items;
    }
    return [
      {id: 'refresh', keys: 'r', label: 'refresh', onTrigger: refresh},
      {id: 'close', keys: 'Esc', label: 'close', onTrigger: closeDialog},
    ];
  });

  const listVisibleRows = createMemo(() => {
    if (props.visibleRows !== undefined) return size.visibleRows;
    if (fullScreen() && availableRows()) {
      const rows = availableRows()!;
      const headerOverhead =
        2 +
        (rootInnerWidth() >= 56 ? 2 : 1) +
        1 +
        (!children().length && tab() !== 'types' ? 2 : 0) +
        (rootSplit() ? report().warnings.length : report().errors.length + report().warnings.length);
      const footerOverhead = rows >= 18 ? 2 : 1;
      if (rows < 18) {
        return Math.max(1, Math.min(size.visibleRows, rows - headerOverhead - footerOverhead - 1));
      }
      const pickerOverhead = (tab() === 'all' ? 2 : 0) + (rootItems().length > 8 ? 3 : 0) + 1;
      return Math.max(6, rows - headerOverhead - footerOverhead - pickerOverhead);
    }
    return size.visibleRows;
  });

  createEffect(() => {
    props.onSubflowChange?.(Boolean(selected() || inspectedType() || transcript() || focus.detailFocused()));
    props.onFullscreenChange?.(Boolean(child() && transcript() && visibleTask()));
  });

  const onRootSelect = (item: {id: string}) => {
    if (item.id.startsWith('type:')) {
      const type = report().types.find(t => `type:${t.name}` === item.id);
      if (type) setInspectedType(type);
      else task.setMessage('Agent type no longer available.');
    } else setSelected(item.id);
  };

  const renderInspectorDiagnostics = (detailWidth: number, run?: SubagentSummaryView) => {
    const cardWidth = Math.max(16, detailWidth - 2);
    const errors = report().errors;
    return (
      <>
        <Show when={run?.status === 'failed'}>
          <Box marginTop={1} flexShrink={0} minWidth={0}>
            <StudioProblemCard
              title={run!.errorCode ? `Agent failed (${safeText(run!.errorCode)})` : 'Agent run failed'}
              explanation={safeText(run!.summary || 'Open the transcript to inspect the failure details.')}
              quickFixKey="t"
              quickFixLabel="View transcript"
              onQuickFix={() => {
                setSelected(run!.id);
                setTranscript(true);
              }}
              tone="error"
              width={cardWidth}
            />
          </Box>
        </Show>
        <Show when={!client.toolsEnabled()}>
          <Box marginTop={1} flexShrink={0} minWidth={0}>
            <StudioProblemCard
              title="Tools disabled for current model"
              explanation="Subagents cannot run or accept new messages until you switch to a tool-capable model."
              tone="warning"
              width={cardWidth}
            />
          </Box>
        </Show>
        <Show when={errors.length > 0}>
          <Box marginTop={1} flexShrink={0} minWidth={0}>
            <StudioProblemCard
              title={`${errors.length} agent definition ${errors.length === 1 ? 'error' : 'errors'}`}
              explanation={errors.map(err => err.code).join(', ')}
              quickFixKey="r"
              quickFixLabel="Refresh list"
              onQuickFix={refresh}
              tone="error"
              width={cardWidth}
            />
          </Box>
        </Show>
      </>
    );
  };

  const rootRunInspectorLayout = (run: SubagentSummaryView, elapsed: string) => {
    const basePreview = effectiveRows() >= 30 ? 12 : 5;
    const chromeRows =
      (rootInnerWidth() >= 56 ? 8 : 7) + (task.message() ? 1 : 0) + (fillViewport() && effectiveRows() >= 18 ? 1 : 0);
    const interiorBudget = Math.max(8, effectiveRows() - chromeRows);
    const diagnosticRows =
      (run.status === 'failed' ? 4 : 0) + (!client.toolsEnabled() ? 4 : 0) + (report().errors.length > 0 ? 4 : 0);
    const remaining = interiorBudget - 2 - diagnosticRows;
    const compact = remaining < 16;
    const showDivider = !compact && remaining >= 24;
    const metaCount = buildRunMetaRows(run, elapsed, {compact}).filter(row => row.value.trim().length > 0).length;
    const sectionChrome = (compact ? 0 : 1) + 1 + (showDivider ? 1 : 0);
    const actionsRows = rootInspectorActions().length + 2;
    const previewBudget = remaining - (sectionChrome + metaCount) - sectionChrome - actionsRows;
    return {
      compact,
      showDivider,
      maxPreviewLines: Math.max(1, Math.min(basePreview, previewBudget)),
    };
  };

  const showRootFooter = () => rootSplit() || fillViewport();

  const rootContent = () => (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillViewport() ? 1 : undefined}
      minHeight={fillViewport() ? 0 : undefined}
    >
      <StudioTabs
        tabs={agentTabs()}
        selected={tab()}
        onSelect={switchTab}
        width={rootInnerWidth()}
        embedded={props.embedded}
      />
      <StudioOverview total={overviewTotal()} segments={overviewSegments()} width={rootInnerWidth()} />
      <Show when={!children().length && tab() !== 'types'}>
        <TextLine>No child agents in this session.</TextLine>
        <TextLine>Ask Cosmew to delegate a task.</TextLine>
      </Show>
      <For each={rootSplit() ? report().warnings : [...report().errors, ...report().warnings]}>
        {d => <TextLine color={theme.color('warning')}>{d.code}</TextLine>}
      </For>
      <MasterDetailPane
        width={rootInnerWidth()}
        rows={effectiveRows()}
        minSplitWidth={84}
        masterRatio={0.48}
        masterMin={44}
        focus={focus}
        actions={rootInspectorActions()}
        master={(_masterWidth, isSplit) => (
          <ListPicker
            items={rootItems()}
            cursor={rootCursor()}
            onCursorChange={setRootCursor}
            onQueryChange={setRootQuery}
            isActive={!focus.detailFocused()}
            onHighlight={item => setHighlightedId(item.id)}
            onSelect={onRootSelect}
            empty={tab() === 'runs' ? 'No child runs yet' : 'No matches'}
            hint={
              isSplit || fillViewport()
                ? false
                : (() => {
                    const run = highlightedRun();
                    if (!run) {
                      return size.width < 64
                        ? 'Enter details · r refresh · Esc close'
                        : 'Enter details · r refresh · / filter · Esc close';
                    }
                    const stopPart = run.status === 'running' ? ' · x stop' : '';
                    return size.width < 64
                      ? run.status === 'running'
                        ? 'Enter open · t log · x stop · Esc'
                        : 'Enter details · t log · Esc close'
                      : `Enter details · t transcript${stopPart} · r refresh · / filter · Esc close`;
                  })()
            }
            visibleRows={listVisibleRows()}
            onTextKey={(key, query, item) => {
              if (query) return false;
              if (key === '1') {
                switchTab('all');
                return true;
              }
              if (key === '2') {
                switchTab('runs');
                return true;
              }
              if (key === '3') {
                switchTab('types');
                return true;
              }
              if (key === 'r') {
                refresh();
                return true;
              }
              if (key === 't') {
                const run = resolveHighlightedRun(item);
                if (run) {
                  setSelected(run.id);
                  setTranscript(true);
                  return true;
                }
              }
              if (key === 'x') {
                const run = resolveHighlightedRun(item);
                if (run) {
                  if (run.status === 'running') stopRun(run);
                  return true;
                }
              }
              return false;
            }}
          />
        )}
        detail={detailWidth => {
          const run = highlightedRun();
          if (run) {
            const elapsed = formatElapsed(run.createdAt, run.finishedAt, run.status === 'running' ? now() : undefined);
            const layout = rootRunInspectorLayout(run, elapsed);
            return (
              <RunInspectorView
                run={run}
                width={detailWidth}
                elapsed={elapsed}
                maxPreviewLines={layout.maxPreviewLines}
                showDivider={layout.showDivider}
                compact={layout.compact}
                diagnostics={renderInspectorDiagnostics(detailWidth, run)}
                actions={rootInspectorActions()}
                detailFocused={focus.detailFocused()}
                actionCursor={focus.actionCursor()}
                onInvoke={idx => focus.invokeAction(idx)}
              />
            );
          }
          const type = highlightedType();
          if (type) {
            return (
              <AgentTypeInspectorView
                type={type}
                width={detailWidth}
                diagnostics={renderInspectorDiagnostics(detailWidth)}
                actions={rootInspectorActions()}
                detailFocused={focus.detailFocused()}
                actionCursor={focus.actionCursor()}
                onInvoke={idx => focus.invokeAction(idx)}
              />
            );
          }
          return (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <TextLine color={theme.color('foregroundMuted')}>
                Subagents work in isolated context to inspect files, run tests, or search documentation.
              </TextLine>
              {renderInspectorDiagnostics(detailWidth)}
            </Box>
          );
        }}
      />
      <Show when={props.embedded && rootSplit()}>
        <ClickableFooterBar items={rootFooterItems()} wrap />
      </Show>
    </Box>
  );

  return (
    <Switch
      fallback={
        <Show when={!props.embedded} fallback={rootContent()}>
          <Dialog
            title="Agents"
            width={size.width}
            visibleRows={size.visibleRows}
            message={task.message()}
            onClose={closeDialog}
            footer={showRootFooter() ? <ClickableFooterBar items={rootFooterItems()} wrap /> : undefined}
          >
            {rootContent()}
          </Dialog>
        </Show>
      }
    >
      <Match when={transcript() && (!child() || !visibleTask())}>
        <Dialog
          title="Agent transcript"
          width={size.width}
          visibleRows={2}
          onClose={closeDialog}
          footer={
            <ClickableFooterBar
              items={[{id: 'back', keys: 'Enter/Esc', label: 'back', onTrigger: () => setTranscript(false)}]}
              wrap
            />
          }
        >
          <TextLine color={theme.color('warning')}>
            {!client.toolsEnabled()
              ? 'Transcript unavailable: tools are disabled for the current model.'
              : 'Transcript unavailable: this child agent run is no longer available.'}
          </TextLine>
          <ListPicker
            items={[{id: 'back', label: 'Back to agent details'}]}
            visibleRows={2}
            filterable={false}
            onSelect={() => setTranscript(false)}
            onCancel={() => setTranscript(false)}
            hint={false}
          />
        </Dialog>
      </Match>
      <Match when={child() && transcript() && visibleTask() ? {child: child()!, task: visibleTask()!} : undefined}>
        {data => (
          <Show when={data().child.id} keyed>
            {_id => (
              <AgentConversation
                task={data().task}
                fallbackChild={data().child}
                width={size.width}
                onBack={() => {
                  setTranscript(false);
                }}
                onSwitch={children().length > 1 ? switchSibling : undefined}
                agentPosition={
                  children().length > 0 && siblingIndex() >= 0
                    ? `${siblingIndex() + 1}/${children().length}`
                    : undefined
                }
                message={task.message()}
                onStop={() => {
                  if (data().child.status !== 'running') return;
                  void task.run(async () => {
                    task.setMessage(
                      (await callClient(client, 'stopSubagent', data().child.id))
                        ? 'Stopping agent…'
                        : 'Agent is not running.',
                    );
                    refresh();
                  });
                }}
              />
            )}
          </Show>
        )}
      </Match>
      <Match when={inspectedType()}>
        {type => {
          const innerWidth = () => Math.max(20, size.width - 4);
          const typeDetailFooterItems = createMemo<FooterActionItem[]>(() => [
            {id: 'back', keys: 'Enter/Esc', label: 'back to agents', onTrigger: returnToRoot},
          ]);
          const body = () => (
            <Box
              flexDirection="column"
              width="100%"
              minWidth={0}
              flexGrow={fillViewport() ? 1 : undefined}
              minHeight={fillViewport() ? 0 : undefined}
            >
              <BreadcrumbBar backLabel="Agents" current={type().name} compact={size.width < 64} onBack={returnToRoot} />
              <MasterDetailPane
                width={innerWidth()}
                rows={effectiveRows()}
                minSplitWidth={80}
                masterRatio={0.42}
                masterMin={32}
                masterMax={44}
                arrowFocus={false}
                master={(_masterWidth, isSplit) => (
                  <Box flexDirection="column" minWidth={0}>
                    <TextLine color={theme.color('foregroundMuted')}>
                      {`Source: ${type().source === 'builtin' ? 'Built-in' : type().source}`}
                    </TextLine>
                    <TextLine color={theme.color('foregroundMuted')}>
                      {`Tools: ${type().tools ? type().tools!.join(', ') || 'none' : 'all tools'}`}
                    </TextLine>
                    <Show when={!isSplit && type().description}>
                      <Box marginTop={1} flexDirection="column" minWidth={0}>
                        <For each={wrapText(safeText(type().description), Math.max(16, innerWidth() - 2))}>
                          {line => <TextLine>{line}</TextLine>}
                        </For>
                      </Box>
                    </Show>
                    <ListPicker
                      items={[{id: 'back', label: 'Back to agents'}]}
                      visibleRows={2}
                      filterable={false}
                      onSelect={returnToRoot}
                      onCancel={returnToRoot}
                      hint={props.embedded ? 'Enter or Esc back to agents' : false}
                    />
                  </Box>
                )}
                detail={detailWidth => <AgentTypeInspectorView type={type()} width={detailWidth} showPrefix={false} />}
              />
            </Box>
          );
          return (
            <Show
              when={!props.embedded}
              fallback={
                <Box flexDirection="column" width="100%" minWidth={0}>
                  <Text bold color={ui.color('rule')} wrap="truncate-end">
                    {`Agent type · ${safeText(type().name)}`}
                  </Text>
                  {body()}
                </Box>
              }
            >
              <Dialog
                title={`Agent type · ${type().name}`}
                width={size.width}
                visibleRows={size.visibleRows}
                message={task.message()}
                onClose={closeDialog}
                footer={<ClickableFooterBar items={typeDetailFooterItems()} wrap />}
              >
                {body()}
              </Dialog>
            </Show>
          );
        }}
      </Match>
      <Match when={child()}>
        {c => {
          const innerWidth = () => Math.max(20, size.width - 4);
          const colorKey = () => {
            const currentTone = agentStatusTone(c().status);
            return currentTone === 'dim' ? ('foregroundMuted' as const) : currentTone;
          };
          const siblingPills = createMemo<ActionPill[]>(() => {
            const list = children();
            if (list.length < 2) return [];
            const compactLabels = size.width < 52;
            return [
              {
                id: 'prev',
                label: compactLabels ? '◀' : '◀ Prev',
                tone: 'accent',
                onTrigger: () => switchSibling(-1),
              },
              {
                id: 'pos',
                label: `${Math.max(0, siblingIndex()) + 1}/${list.length}`,
                disabled: true,
                onTrigger: () => {},
              },
              {
                id: 'next',
                label: compactLabels ? '▶' : 'Next ▶',
                tone: 'accent',
                onTrigger: () => switchSibling(1),
              },
            ];
          });
          const childDetailFooterItems = createMemo<FooterActionItem[]>(() => {
            const items: FooterActionItem[] = [];
            if (children().length > 1 && siblingIndex() >= 0) {
              items.push({
                id: 'sibling',
                keys: '←/→',
                label: `sibling (${siblingIndex() + 1}/${children().length})`,
                onTrigger: () => switchSibling(1),
              });
            }
            items.push({id: 'select', keys: 'Enter', label: 'select', onTrigger: () => setTranscript(true)});
            if (c().status === 'running') {
              items.push({id: 'stop', keys: '■', label: 'stop', tone: 'error', onTrigger: () => stopRun(c())});
            }
            items.push({id: 'back', keys: 'Esc', label: 'back', onTrigger: returnToRoot});
            return items;
          });
          const body = () => (
            <Box
              flexDirection="column"
              width="100%"
              minWidth={0}
              flexGrow={fillViewport() ? 1 : undefined}
              minHeight={fillViewport() ? 0 : undefined}
            >
              <BreadcrumbBar
                backLabel="Agents"
                current={c().description}
                compact={size.width < 64}
                onBack={returnToRoot}
                extra={
                  <Show when={siblingPills().length > 0}>
                    <PillBar compact wrap={false} items={siblingPills()} />
                  </Show>
                }
              />
              <MasterDetailPane
                width={innerWidth()}
                rows={effectiveRows()}
                minSplitWidth={80}
                masterRatio={0.46}
                masterMin={34}
                masterMax={48}
                arrowFocus={false}
                master={(_masterWidth, isSplit) => (
                  <Box flexDirection="column" minWidth={0}>
                    <Show when={!isSplit}>
                      <Text wrap="wrap">
                        <Text color={theme.color(colorKey())}>{`${agentStatusGlyph(c().status)} `}</Text>
                        {childRow(c(), false, now())}
                      </Text>
                    </Show>
                    <Show when={c().id} keyed>
                      {_id => (
                        <ListPicker
                          items={[
                            {id: 'transcript', label: 'View transcript'},
                            {id: 'stop', label: 'Stop agent', disabled: c().status !== 'running'},
                            {id: 'back', label: 'Back to agents'},
                          ]}
                          visibleRows={3}
                          hint={
                            props.embedded
                              ? children().length > 1 && siblingIndex() >= 0
                                ? `←/→ sibling (${siblingIndex() + 1}/${children().length}) · Enter select · Esc back`
                                : 'Enter select · Esc back'
                              : false
                          }
                          onCancel={returnToRoot}
                          onSelect={item => {
                            if (item.id === 'back') returnToRoot();
                            else if (item.id === 'transcript') setTranscript(true);
                            else stopRun(c());
                          }}
                        />
                      )}
                    </Show>
                  </Box>
                )}
                detail={detailWidth => {
                  const run = c();
                  const elapsed = formatElapsed(
                    run.createdAt,
                    run.finishedAt,
                    run.status === 'running' ? now() : undefined,
                  );
                  const tokens = tokenTotal(run.usage);
                  const mode = run.background ? 'bg' : 'fg';
                  const detailMetaRows = buildRunMetaRows(run, elapsed, {omitHeaderDuplicates: true});
                  const visibleMetaCount = detailMetaRows.filter(row => row.value.trim().length > 0).length;
                  const chromeRows = 6 + (task.message() ? 1 : 0) + (fillViewport() && effectiveRows() >= 18 ? 1 : 0);
                  const detailBudget = Math.max(10, effectiveRows() - chromeRows);
                  const showDivider = detailBudget >= 28;
                  const headerRows = 2 + (tokens > 0 ? 1 : 0) + (run.errorCode ? 1 : 0);
                  const sectionChrome = 2 + (showDivider ? 1 : 0);
                  const basePreview = effectiveRows() >= 36 ? 14 : 12;
                  const maxPreviewLines = Math.max(
                    4,
                    Math.min(
                      basePreview,
                      detailBudget - headerRows - (sectionChrome + visibleMetaCount) - sectionChrome,
                    ),
                  );
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0} overflow="hidden">
                      <Box flexDirection="column" flexShrink={0} minWidth={0}>
                        <Text bold color={ui.color('rule')} wrap="truncate-end">
                          {safeText(run.description)}
                        </Text>
                        <TextLine color={theme.color(colorKey())}>
                          {`${agentStatusGlyph(run.status)} ${run.status} · ${mode}${elapsed ? ` · ${elapsed}` : ''}`}
                        </TextLine>
                        <Show when={tokens > 0}>
                          <TextLine color={theme.color('foregroundMuted')}>
                            {`Tokens: ${tokens}${run.usage ? ` (${run.usage.inputTokens} in / ${run.usage.outputTokens} out)` : ''}`}
                          </TextLine>
                        </Show>
                        <Show when={run.errorCode}>
                          {code => <TextLine color={theme.color('error')}>{`Error: ${safeText(code())}`}</TextLine>}
                        </Show>
                      </Box>
                      <Box flexDirection="column" flexShrink={0} minWidth={0}>
                        <StudioSection title="Run details" width={detailWidth} divider={showDivider} marginTop={1}>
                          <StudioMetaGrid width={detailWidth} rows={detailMetaRows} />
                        </StudioSection>
                      </Box>
                      <Box flexDirection="column" flexShrink={0} minWidth={0}>
                        <StudioSection title="Summary & output" width={detailWidth} divider={showDivider} marginTop={1}>
                          <For each={formatRunPreviewLines(run, detailWidth, maxPreviewLines)}>
                            {line => <TextLine>{line}</TextLine>}
                          </For>
                        </StudioSection>
                      </Box>
                    </Box>
                  );
                }}
              />
            </Box>
          );
          return (
            <Show
              when={!props.embedded}
              fallback={
                <Box flexDirection="column" width="100%" minWidth={0}>
                  <Text bold color={ui.color('rule')} wrap="truncate-end">
                    {`Agent · ${safeText(c().id)}`}
                  </Text>
                  {body()}
                  <Show when={task.message()}>
                    {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
                  </Show>
                </Box>
              }
            >
              <Dialog
                title={`Agent · ${c().id}`}
                width={size.width}
                visibleRows={size.visibleRows}
                message={task.message()}
                onClose={closeDialog}
                footer={<ClickableFooterBar items={childDetailFooterItems()} wrap />}
              >
                {body()}
              </Dialog>
            </Show>
          );
        }}
      </Match>
    </Switch>
  );
}
