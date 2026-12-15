import type {AgentTypeView, SubagentSummaryView, Usage} from '@cosmew/contracts';

export function tokenTotal(usage: Usage | null): number {
  return (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
    : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

export function typeRow(type: AgentTypeView): string {
  const tools = type.tools ? type.tools.join(',') || 'no tools' : 'all tools';
  const source = type.source === 'builtin' ? 'built-in' : type.source;
  return `${type.name} (${source}) [${tools}] ${type.description.length > 90 ? `${type.description.slice(0, 89)}…` : type.description}`;
}

export function agentStatusGlyph(status: SubagentSummaryView['status']): string {
  switch (status) {
    case 'completed':
      return '✔';
    case 'running':
      return '●';
    case 'failed':
      return '✘';
    default:
      return '■';
  }
}

export function agentStatusTone(status: SubagentSummaryView['status']): 'success' | 'warning' | 'error' | 'dim' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'warning';
    case 'failed':
      return 'error';
    default:
      return 'dim';
  }
}

export function formatElapsed(createdAt: string, finishedAt?: string | null, now = Date.now()): string {
  const start = Date.parse(createdAt);
  if (!Number.isFinite(start)) return '';
  const end = finishedAt ? Date.parse(finishedAt) : now;
  if (!Number.isFinite(end)) return '';
  return formatDuration(end - start);
}

export function childRow(child: SubagentSummaryView, selected: boolean, now = Date.now()): string {
  const end = child.finishedAt ? Date.parse(child.finishedAt) : now;
  const elapsedMs =
    Number.isFinite(Date.parse(child.createdAt)) && Number.isFinite(end) ? end - Date.parse(child.createdAt) : 0;
  const elapsed = formatDuration(elapsedMs);
  const tokens = tokenTotal(child.usage);
  const mode = child.background ? 'bg' : 'fg';
  const toolWord = child.toolCount === 1 ? 'tool' : 'tools';
  return `${selected ? '>' : ' '} ${child.id.slice(0, 8)} [${child.agentType}] ${child.description} · ${child.status} · ${mode} · ${child.toolCount} ${toolWord} · ${tokens} tokens · ${elapsed}`;
}

export function transcriptLines(child: SubagentSummaryView): string[] {
  const lines = [
    `[${child.agentType}] ${child.description}`,
    `id ${child.id} · ${child.status}${child.errorCode ? ` (${child.errorCode})` : ''}`,
    '',
  ];
  for (const step of child.steps) {
    if (step.kind === 'tool') {
      lines.push(`⏺ ${step.toolName}${step.target ? ` ${step.target}` : ''} [${step.status ?? 'ok'}]`);
      if (step.output) for (const line of step.output.split('\n').slice(0, 6)) lines.push(`  ⎿ ${line}`);
    } else if (step.text) {
      lines.push('', ...step.text.split('\n'));
    }
  }
  return lines;
}
