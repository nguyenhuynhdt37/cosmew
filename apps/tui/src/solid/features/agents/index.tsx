/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch} from 'solid-js';
import type {AgentTypeView, SubagentSummaryView} from '@cosmew/contracts';
import {callClient} from '../../hooks/client-call';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {
  OpenDialogErrorDetails,
  OpenDialogSelect,
  OpenDialogTabs,
  openDialogInset,
  safeText,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from '../../ui';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {
  agentStatusGlyph,
  agentStatusTone,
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

type RootOptionValue = {kind: 'run'; run: SubagentSummaryView} | {kind: 'type'; type: AgentTypeView};
type RunActionValue = 'transcript' | 'summary' | 'stop' | 'back';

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

function sourceDisplayLabel(source: AgentTypeView['source']): string {
  return source === 'builtin' ? 'Built-in' : source;
}

function formatWorktreeValue(worktree: ExtendedSubagentView['worktree']): string {
  if (!worktree) return '';
  if (typeof worktree === 'string') return worktree;
  if (worktree.path) return worktree.branch ? `${worktree.path} (${worktree.branch})` : worktree.path;
  return worktree.branch ?? '';
}

function latestRunPreview(run: SubagentSummaryView): string {
  if (run.summary?.trim()) return safeText(run.summary).replace(/\s+/g, ' ').trim();
  for (let i = run.steps.length - 1; i >= 0; i--) {
    const step = run.steps[i]!;
    if (step.kind === 'tool') {
      const target = step.target ? ` ${step.target}` : '';
      return safeText(`⏺ ${step.toolName ?? 'tool'}${target} [${step.status ?? 'ok'}]`);
    }
    if (step.text?.trim()) return safeText(step.text).replace(/\s+/g, ' ').trim();
  }
  return 'No output recorded yet.';
}

function buildRunDetailLines(run: SubagentSummaryView, elapsed: string): OpenDialogErrorLine[] {
  const ext = run as ExtendedSubagentView;
  const tokens = tokenTotal(run.usage);
  const worktree = formatWorktreeValue(ext.worktree);
  const isolation = ext.isolation ?? (run.forkContext ? 'forked context' : '');
  const tone = agentStatusTone(run.status);

  const lines: OpenDialogErrorLine[] = [
    {text: `Description: ${run.description}`, bold: true},
    {
      text: `Status: ${agentStatusGlyph(run.status)} ${run.status} (${run.background ? 'background' : 'foreground'})`,
      tone,
      bold: true,
    },
    {text: `Agent type: ${run.agentType}`},
    {text: `Run ID: ${run.id}`},
  ];
  if (elapsed) lines.push({text: `Duration: ${elapsed}`});
  lines.push({text: `Tool calls: ${run.toolCount}`});
  if (run.selection?.modelId) lines.push({text: `Model: ${run.selection.modelId}`});
  if (tokens > 0) {
    lines.push({
      text: `Tokens: ${tokens}${run.usage ? ` (${run.usage.inputTokens} in / ${run.usage.outputTokens} out)` : ''}`,
    });
  }
  if (isolation) lines.push({text: `Isolation: ${isolation}`});
  if (worktree) lines.push({text: `Worktree: ${worktree}`});
  if (run.errorCode) lines.push({text: `Error: ${run.errorCode}`, tone: 'error', bold: true});

  lines.push({text: ''}, {text: 'Summary & output', bold: true});
  if (run.summary?.trim()) {
    for (const part of safeText(run.summary).split('\n')) {
      lines.push({text: part});
    }
  }
  let emittedStep = false;
  for (const step of run.steps) {
    if (step.kind === 'tool') {
      emittedStep = true;
      const target = step.target ? ` ${step.target}` : '';
      lines.push({text: `⏺ ${step.toolName ?? 'tool'}${target} [${step.status ?? 'ok'}]`, tone: 'accent'});
      if (step.output) {
        for (const out of safeText(step.output).split('\n').slice(0, 6)) {
          if (out.trim()) lines.push({text: `  ⎿ ${out}`});
        }
      }
    } else if (step.text?.trim()) {
      const clean = safeText(step.text).trim();
      if (clean !== run.summary?.trim()) {
        emittedStep = true;
        for (const part of clean.split('\n')) {
          lines.push({text: part});
        }
      }
    }
  }
  if (!run.summary?.trim() && !emittedStep) {
    lines.push({text: 'No output recorded yet.'});
  }
  return lines;
}

function buildAgentTypeDetailLines(
  type: AgentTypeView,
  errors: readonly {code: string; path?: string}[],
  warnings: readonly {code: string; path?: string}[],
): OpenDialogErrorLine[] {
  const lines: OpenDialogErrorLine[] = [
    {text: `Name: ${type.name}`, bold: true},
    {text: `Source: ${sourceDisplayLabel(type.source)}`},
  ];
  if (type.model) {
    lines.push({
      text: `Model: ${type.reasoningEffort ? `${type.model} (${type.reasoningEffort})` : type.model}`,
    });
  }
  lines.push({text: `Tools: ${type.tools ? type.tools.join(', ') || 'none' : 'all tools'}`});
  if (isReadOnlyAgentType(type)) lines.push({text: 'Read-only: Yes', tone: 'path'});
  if (type.path) lines.push({text: `Path: ${type.path}`});
  if (type.pluginId) lines.push({text: `Plugin: ${type.pluginId}`});

  lines.push({text: ''}, {text: 'Description', bold: true});
  lines.push({text: type.description || 'No description provided.'});

  if (errors.length > 0 || warnings.length > 0) {
    lines.push({text: ''}, {text: 'Diagnostics', bold: true});
    for (const err of errors) {
      lines.push({text: `⚠ ${err.code}${err.path ? ` · ${err.path}` : ''}`, tone: 'error'});
    }
    for (const warn of warnings) {
      lines.push({text: `⚠ ${warn.code}${warn.path ? ` · ${warn.path}` : ''}`, tone: 'warning'});
    }
  }
  return lines;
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
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);

  const [tab, setTab] = createSignal<AgentStudioTab>('all');
  const [selectedRunId, setSelectedRunId] = createSignal<string | null>(null);
  const [cachedChild, setCachedChild] = createSignal<SubagentSummaryView | undefined>(undefined);
  const [inspectedTypeName, setInspectedTypeName] = createSignal<string | null>(null);
  const [inspectingRunSummary, setInspectingRunSummary] = createSignal(false);
  const [transcript, setTranscript] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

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
    const id = selectedRunId();
    if (!id) return undefined;
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) return live;
    const cached = cachedChild();
    return cached?.id === id ? cached : undefined;
  });

  createEffect(() => {
    const id = selectedRunId();
    if (!id) {
      setCachedChild(undefined);
      return;
    }
    const listed = children().find(c => c.id === id);
    const live = listed ? (client.inspectSubagent(listed.id) ?? listed) : undefined;
    if (live) setCachedChild(live);
  });

  const inspectedType = createMemo(() => {
    const name = inspectedTypeName();
    return name ? report().types.find(t => t.name === name) : undefined;
  });

  const visibleTask = createMemo(() => {
    const c = child();
    if (!c) return undefined;
    return sessionTasks(client).find(item => item.id === c.id) ?? subagentToVisibleTask(c);
  });

  const siblingIndex = createMemo(() => {
    const id = selectedRunId();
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
      setSelectedRunId(next.id);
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

  createEffect(() => {
    props.onSubflowChange?.(Boolean(selectedRunId() || inspectedType() || transcript() || inspectingRunSummary()));
    props.onFullscreenChange?.(Boolean(child() && transcript() && visibleTask()));
  });

  const returnToRoot = () => {
    setSelectedRunId(null);
    setInspectedTypeName(null);
    setInspectingRunSummary(false);
    setTranscript(false);
  };

  const stopRun = (run: SubagentSummaryView) => {
    if (run.status !== 'running') return;
    void task.run(async () => {
      task.setMessage((await callClient(client, 'stopSubagent', run.id)) ? 'Stopping agent…' : 'Agent is not running.');
      refresh();
    });
  };

  const agentTabs = createMemo<readonly OpenDialogTabItem<AgentStudioTab>[]>(() => {
    const runs = children();
    const types = report().types;
    return [
      {id: 'all', label: 'All', count: runs.length + types.length},
      {id: 'runs', label: 'Runs', count: runs.length},
      {id: 'types', label: 'Agent Types', compactLabel: 'Types', count: types.length},
    ];
  });

  const overviewLine = createMemo(() => {
    const runs = children();
    const types = report().types;
    let running = 0;
    let completed = 0;
    let failed = 0;
    let stopped = 0;
    for (const c of runs) {
      if (c.status === 'running') running++;
      else if (c.status === 'completed') completed++;
      else if (c.status === 'failed') failed++;
      else stopped++;
    }
    const parts = [
      `${runs.length} ${runs.length === 1 ? 'run' : 'runs'}`,
      `${types.length} ${types.length === 1 ? 'type' : 'types'}`,
    ];
    if (running > 0) parts.push(`${running} running`);
    if (completed > 0) parts.push(`${completed} completed`);
    if (failed > 0) parts.push(`${failed} failed`);
    if (stopped > 0) parts.push(`${stopped} stopped`);
    return parts.join(' · ');
  });

  const rootOptions = createMemo<OpenDialogSelectOption<RootOptionValue>[]>(() => {
    const activeTab = tab();
    const runs: OpenDialogSelectOption<RootOptionValue>[] =
      activeTab === 'types'
        ? []
        : children().map(c => {
            const elapsed = formatElapsed(c.createdAt, c.finishedAt, c.status === 'running' ? now() : undefined);
            const tone = agentStatusTone(c.status);
            return {
              id: c.id,
              value: {kind: 'run', run: c},
              current: c.status === 'running',
              title: c.description,
              description: `${c.agentType} · ${c.id.slice(0, 8)}${c.selection?.modelId ? ` · ${c.selection.modelId}` : ''}`,
              category: activeTab === 'all' ? 'Child runs' : undefined,
              footer: `${agentStatusGlyph(c.status)} ${c.status}${elapsed ? ` · ${elapsed}` : ''}`,
              footerTone: tone,
              searchText: `${c.agentType} ${c.id} ${c.status} ${c.summary ?? ''}`,
            };
          });

    const types: OpenDialogSelectOption<RootOptionValue>[] =
      activeTab === 'runs'
        ? []
        : report().types.map(t => {
            const src = sourceDisplayLabel(t.source);
            return {
              id: `type:${t.name}`,
              value: {kind: 'type', type: t},
              title: t.name,
              description: t.description,
              category: activeTab === 'all' ? 'Agent types' : undefined,
              footer: t.model ? `${src} · ${t.model}` : src,
              footerTone: isReadOnlyAgentType(t) ? 'path' : undefined,
              searchText: `${typeRow(t)} ${t.source} ${t.model ?? ''} ${t.path ?? ''} ${t.pluginId ?? ''}`,
            };
          });

    return [...runs, ...types];
  });

  const rootKeybinds = createMemo<readonly OpenDialogSelectKeybind<RootOptionValue>[]>(() => [
    {
      id: 'transcript',
      chord: 'ctrl+t',
      title: 'transcript',
      keybindLabel: 'ctrl+t',
      placement: 'primary',
      hidden: active => active?.value.kind !== 'run',
      onTrigger: active => {
        if (active?.value.kind === 'run') {
          setSelectedRunId(active.value.run.id);
          setInspectingRunSummary(false);
          setTranscript(true);
        }
      },
    },
    {
      id: 'stop',
      chord: 'ctrl+x',
      title: 'stop',
      keybindLabel: 'ctrl+x',
      tone: 'error',
      placement: 'primary',
      hidden: active => active?.value.kind !== 'run' || active.value.run.status !== 'running',
      onTrigger: active => {
        if (active?.value.kind === 'run' && active.value.run.status === 'running') {
          stopRun(active.value.run);
        }
      },
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: 'refresh',
      keybindLabel: 'ctrl+r',
      placement: 'secondary',
      onTrigger: refresh,
    },
  ]);

  const [highlightedRoot, setHighlightedRoot] = createSignal<OpenDialogSelectOption<RootOptionValue> | undefined>();

  const rootNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    revision();
    if (task.message()) {
      return {text: task.message(), tone: 'info'};
    }
    const active = highlightedRoot()?.value;
    if (active?.kind === 'run' && active.run.status === 'failed') {
      const code = active.run.errorCode ? ` (${safeText(active.run.errorCode)})` : '';
      return {
        text: `⚠ Agent failed${code} — press ctrl+t to inspect transcript`,
        tone: 'error',
      };
    }
    if (!client.toolsEnabled()) {
      return {
        text: '⚠ Tools disabled for current model — subagents cannot run or accept messages',
        tone: 'warning',
      };
    }
    const errors = report().errors;
    if (errors.length > 0) {
      return {
        text: `⚠ ${errors.length} agent definition ${errors.length === 1 ? 'error' : 'errors'}: ${errors.map(e => e.code).join(', ')}`,
        tone: 'error',
      };
    }
    const warnings = report().warnings;
    if (warnings.length > 0) {
      return {
        text: `⚠ ${warnings.map(w => w.code).join(', ')}`,
        tone: 'warning',
      };
    }
    return undefined;
  });

  const rootDetailLines = (active: OpenDialogSelectOption<RootOptionValue> | undefined): readonly string[] => {
    const val = active?.value;
    if (!val) {
      return tab() === 'types'
        ? [overviewLine()]
        : ['No child agents in this session. Ask Cosmew to delegate a task.', overviewLine()];
    }
    if (val.kind === 'run') {
      const live = client.inspectSubagent(val.run.id) ?? val.run;
      const ext = live as ExtendedSubagentView;
      const tokens = tokenTotal(live.usage);
      const worktree = formatWorktreeValue(ext.worktree);
      const meta = [
        `${live.agentType} · ${live.id.slice(0, 8)}`,
        `${live.toolCount} tool ${live.toolCount === 1 ? 'call' : 'calls'} (${live.background ? 'bg' : 'fg'})`,
        tokens > 0 ? `${tokens} tokens` : '',
        ext.isolation ? `isolation:${ext.isolation}` : '',
        worktree ? `worktree:${worktree}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return [meta, latestRunPreview(live), overviewLine()];
    }
    const t = val.type;
    const src = sourceDisplayLabel(t.source);
    const meta = [
      `Source: ${src}`,
      t.model ? `Model: ${t.reasoningEffort ? `${t.model} (${t.reasoningEffort})` : t.model}` : '',
      isReadOnlyAgentType(t) ? 'Read-only' : '',
      t.path ? t.path : '',
      t.pluginId ? `plugin:${t.pluginId}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const tools = `Tools: ${t.tools ? t.tools.join(', ') || 'none' : 'all tools'}`;
    const third =
      children().length === 0 && tab() !== 'types'
        ? 'No child agents in this session. Ask Cosmew to delegate a task.'
        : t.description || overviewLine();
    return [meta, tools, third];
  };

  return (
    <Switch
      fallback={
        <OpenDialogSelect
          title="Agents"
          searchInTitle
          placeholder="Search agents…"
          options={rootOptions()}
          tabs={props.embedded ? undefined : agentTabs()}
          selectedTab={props.embedded ? undefined : tab()}
          onSelectTab={props.embedded ? undefined : setTab}
          subheader={
            props.embedded ? (
              <OpenDialogTabs
                tabs={agentTabs()}
                selected={tab()}
                onSelect={setTab}
                width={Math.max(16, size.width - openDialogInset(size.width) * 2)}
                isActive={!selectedRunId() && !inspectedType() && !transcript()}
              />
            ) : undefined
          }
          emptyText={
            tab() === 'types'
              ? 'No agent types available.'
              : 'No child agents in this session. Ask Cosmew to delegate a task.'
          }
          noMatchText="No matching agents"
          notice={rootNotice()}
          detailLines={rootDetailLines}
          selectLabel={active => (active?.value.kind === 'run' ? 'open' : 'profile')}
          keybinds={rootKeybinds()}
          onHighlight={setHighlightedRoot}
          onSelect={opt => {
            if (opt.value.kind === 'run') {
              setSelectedRunId(opt.value.run.id);
              setInspectingRunSummary(false);
            } else {
              setInspectedTypeName(opt.value.type.name);
            }
          }}
          onClose={closeDialog}
          width={size.width}
          embedded={props.embedded}
        />
      }
    >
      <Match when={transcript() && (!child() || !visibleTask())}>
        <OpenDialogErrorDetails
          title="Agent transcript"
          summary={
            !client.toolsEnabled()
              ? 'Transcript unavailable: tools are disabled for the current model.'
              : 'Transcript unavailable: this child agent run is no longer available.'
          }
          summaryTone="warning"
          lines={['Return to agent details or refresh the agents list.']}
          actions={[
            {
              id: 'back',
              title: 'back to agent details',
              keybind: 'enter',
              onTrigger: () => setTranscript(false),
            },
          ]}
          width={size.width}
          embedded={props.embedded}
          onClose={() => setTranscript(false)}
        />
      </Match>

      <Match when={child() && transcript() && visibleTask() ? {child: child()!, task: visibleTask()!} : undefined}>
        {data => (
          <Show when={data().child.id} keyed>
            {_id => (
              <AgentConversation
                task={data().task}
                fallbackChild={data().child}
                width={size.width}
                onBack={() => setTranscript(false)}
                onSwitch={children().length > 1 ? switchSibling : undefined}
                agentPosition={
                  children().length > 0 && siblingIndex() >= 0
                    ? `${siblingIndex() + 1}/${children().length}`
                    : undefined
                }
                message={task.message()}
                onStop={() => stopRun(data().child)}
              />
            )}
          </Show>
        )}
      </Match>

      <Match when={inspectedType()}>
        {type => (
          <OpenDialogErrorDetails
            title={`Agent type · ${type().name}`}
            subtitle={`${sourceDisplayLabel(type().source)}${type().model ? ` · ${type().model}` : ''}`}
            lines={buildAgentTypeDetailLines(type(), report().errors, report().warnings)}
            actions={[
              {
                id: 'back',
                title: 'back to agents',
                keybind: 'enter',
                onTrigger: returnToRoot,
              },
            ]}
            width={size.width}
            embedded={props.embedded}
            onClose={returnToRoot}
          />
        )}
      </Match>

      <Match when={child() && inspectingRunSummary() ? child()! : undefined}>
        {run => {
          const elapsed = () =>
            formatElapsed(run().createdAt, run().finishedAt, run().status === 'running' ? now() : undefined);
          const actions = createMemo<OpenDialogErrorAction[]>(() => {
            const list: OpenDialogErrorAction[] = [
              {
                id: 'transcript',
                title: 'transcript',
                keybind: 'ctrl+t',
                chord: 'ctrl+t',
                tone: 'accent',
                onTrigger: () => {
                  setInspectingRunSummary(false);
                  setTranscript(true);
                },
              },
            ];
            if (run().status === 'running') {
              list.push({
                id: 'stop',
                title: 'stop',
                keybind: 'ctrl+x',
                chord: 'ctrl+x',
                tone: 'error',
                onTrigger: () => stopRun(run()),
              });
            }
            return list;
          });
          return (
            <OpenDialogErrorDetails
              title={`Run details · ${run().id}`}
              subtitle={`${run().agentType} · ${run().description}`}
              lines={buildRunDetailLines(run(), elapsed())}
              actions={actions()}
              width={size.width}
              embedded={props.embedded}
              onClose={() => setInspectingRunSummary(false)}
            />
          );
        }}
      </Match>

      <Match when={child()}>
        {run => {
          const elapsed = () =>
            formatElapsed(run().createdAt, run().finishedAt, run().status === 'running' ? now() : undefined);
          const actionOptions = createMemo<OpenDialogSelectOption<RunActionValue>[]>(() => {
            const c = run();
            const tokens = tokenTotal(c.usage);
            return [
              {
                id: 'transcript',
                value: 'transcript',
                title: 'View transcript',
                description: latestRunPreview(c),
                footer: `${c.steps.length} ${c.steps.length === 1 ? 'step' : 'steps'}`,
                footerTone: 'accent',
              },
              {
                id: 'summary',
                value: 'summary',
                title: 'Inspect run details & output',
                description: `${c.toolCount} tool ${c.toolCount === 1 ? 'call' : 'calls'}${tokens > 0 ? ` · ${tokens} tokens` : ''}`,
              },
              {
                id: 'stop',
                value: 'stop',
                title: 'Stop agent',
                description: 'Send stop signal to this running subagent',
                disabled: c.status !== 'running',
                footer: c.status === 'running' ? 'running' : c.status,
                footerTone: c.status === 'running' ? 'error' : 'dim',
              },
              {
                id: 'back',
                value: 'back',
                title: 'Back to agents',
                description: 'Return to agents list',
              },
            ];
          });

          const actionKeybinds = createMemo<readonly OpenDialogSelectKeybind<RunActionValue>[]>(() => {
            const list: OpenDialogSelectKeybind<RunActionValue>[] = [];
            if (children().length > 1 && siblingIndex() >= 0) {
              list.push({
                id: 'sibling-next',
                chord: 'ctrl+]',
                title: `sibling (${siblingIndex() + 1}/${children().length})`,
                keybindLabel: '←/→',
                placement: 'secondary',
                onTrigger: () => switchSibling(1),
              });
            }
            if (run().status === 'running') {
              list.push({
                id: 'stop-now',
                chord: 'ctrl+x',
                title: 'stop',
                keybindLabel: 'ctrl+x',
                tone: 'error',
                placement: 'secondary',
                onTrigger: () => stopRun(run()),
              });
            }
            return list;
          });

          const actionNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
            if (task.message()) return {text: task.message(), tone: 'info'};
            if (run().errorCode) return {text: `Error: ${run().errorCode}`, tone: 'error'};
            return undefined;
          });

          const actionDetailLines = (): readonly string[] => {
            const c = run();
            const ext = c as ExtendedSubagentView;
            const tokens = tokenTotal(c.usage);
            const worktree = formatWorktreeValue(ext.worktree);
            const isolation = ext.isolation ?? (c.forkContext ? 'forked context' : '');
            const line1 = `${agentStatusGlyph(c.status)} ${c.status} · ${c.background ? 'bg' : 'fg'}${elapsed() ? ` · ${elapsed()}` : ''} · ${c.agentType}${c.selection?.modelId ? ` · ${c.selection.modelId}` : ''}`;
            const line2 = [
              tokens > 0
                ? `Tokens: ${tokens}${c.usage ? ` (${c.usage.inputTokens} in / ${c.usage.outputTokens} out)` : ''}`
                : `Tool calls: ${c.toolCount}`,
              isolation ? `Isolation: ${isolation}` : '',
              worktree ? `Worktree: ${worktree}` : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return [line1, line2, latestRunPreview(c)];
          };

          const subtitle = () => {
            const pos =
              children().length > 1 && siblingIndex() >= 0 ? ` · ${siblingIndex() + 1}/${children().length}` : '';
            return `${run().description}${pos}`;
          };

          return (
            <OpenDialogSelect
              title={`Agent · ${run().id}`}
              subtitle={subtitle()}
              filterable={false}
              options={actionOptions()}
              notice={actionNotice()}
              detailLines={actionDetailLines}
              selectLabel="select"
              closeLabel="esc back"
              keybinds={actionKeybinds()}
              onSelect={opt => {
                if (opt.value === 'back') returnToRoot();
                else if (opt.value === 'transcript') setTranscript(true);
                else if (opt.value === 'summary') setInspectingRunSummary(true);
                else stopRun(run());
              }}
              onClose={returnToRoot}
              width={size.width}
              embedded={props.embedded}
            />
          );
        }}
      </Match>
    </Switch>
  );
}
