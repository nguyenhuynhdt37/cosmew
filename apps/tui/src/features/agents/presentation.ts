import type {AgentTypeView, SubagentSummaryView} from '@cosmew/contracts';
import {safeText} from '../../ui/primitives/text-line';
import type {OpenDialogErrorLine} from '../../ui/dialog/open-dialog-error';
import type {OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import {agentStatusGlyph, agentStatusTone, formatElapsed, tokenTotal, typeRow} from './logic';
import type {VisibleTask} from '../background-tasks/tasks';
import type {AgentStudioTab, ExtendedSubagentView, RootOptionValue, RunActionValue} from './types';

const MUTATING_AGENT_TOOLS = new Set([
  'edit',
  'write',
  'apply_patch',
  'lsp_rename',
  'generate_image',
  'exec_command',
  'bash',
  'write_stdin',
]);

export function isReadOnlyAgentType(type: AgentTypeView): boolean {
  if (type.name === 'explore' || type.name === 'plan') return true;
  return type.tools !== null && type.tools.length > 0 && !type.tools.some(tool => MUTATING_AGENT_TOOLS.has(tool));
}

export function sourceDisplayLabel(source: AgentTypeView['source']): string {
  return source === 'builtin' ? 'Built-in' : source;
}

export function formatWorktreeValue(worktree: ExtendedSubagentView['worktree']): string {
  if (!worktree) return '';
  if (typeof worktree === 'string') return worktree;
  if (worktree.path) return worktree.branch ? `${worktree.path} (${worktree.branch})` : worktree.path;
  return worktree.branch ?? '';
}

export function latestRunPreview(run: SubagentSummaryView): string {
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

export function buildRunDetailLines(run: SubagentSummaryView, elapsed: string): OpenDialogErrorLine[] {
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

export function buildAgentTypeDetailLines(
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

export function subagentToVisibleTask(child: SubagentSummaryView): VisibleTask {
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

export function buildOverviewLine(runs: readonly SubagentSummaryView[], types: readonly AgentTypeView[]): string {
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
}

export function buildRootOptions(
  activeTab: AgentStudioTab,
  children: readonly SubagentSummaryView[],
  types: readonly AgentTypeView[],
  now: number,
): OpenDialogSelectOption<RootOptionValue>[] {
  const runOptions: OpenDialogSelectOption<RootOptionValue>[] =
    activeTab === 'types'
      ? []
      : children.map(c => {
          const elapsed = formatElapsed(c.createdAt, c.finishedAt, c.status === 'running' ? now : undefined);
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

  const typeOptions: OpenDialogSelectOption<RootOptionValue>[] =
    activeTab === 'runs'
      ? []
      : types.map(t => {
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

  return [...runOptions, ...typeOptions];
}

export function buildRootDetailLines(
  active: OpenDialogSelectOption<RootOptionValue> | undefined,
  params: {
    tab: AgentStudioTab;
    overviewLine: string;
    childrenCount: number;
    inspectSubagent: (id: string) => SubagentSummaryView | undefined;
  },
): readonly string[] {
  const val = active?.value;
  if (!val) {
    return params.tab === 'types'
      ? [params.overviewLine]
      : ['No child agents in this session. Ask Cosmew to delegate a task.', params.overviewLine];
  }
  if (val.kind === 'run') {
    const live = params.inspectSubagent(val.run.id) ?? val.run;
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
    return [meta, latestRunPreview(live), params.overviewLine];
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
    params.childrenCount === 0 && params.tab !== 'types'
      ? 'No child agents in this session. Ask Cosmew to delegate a task.'
      : t.description || params.overviewLine;
  return [meta, tools, third];
}

export function buildRunActionOptions(c: SubagentSummaryView): OpenDialogSelectOption<RunActionValue>[] {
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
}

export function buildRunActionDetailLines(c: SubagentSummaryView, elapsed: string): readonly string[] {
  const ext = c as ExtendedSubagentView;
  const tokens = tokenTotal(c.usage);
  const worktree = formatWorktreeValue(ext.worktree);
  const isolation = ext.isolation ?? (c.forkContext ? 'forked context' : '');
  const line1 = `${agentStatusGlyph(c.status)} ${c.status} · ${c.background ? 'bg' : 'fg'}${elapsed ? ` · ${elapsed}` : ''} · ${c.agentType}${c.selection?.modelId ? ` · ${c.selection.modelId}` : ''}`;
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
}
