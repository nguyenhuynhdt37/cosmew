import {PERMISSION_MODE_LABELS} from '@cosmew/contracts';
import type {CosmewClient, UiLanguage} from '@cosmew/sdk';
import {
  CONTEXT_COLUMNS,
  CONTEXT_GLYPH,
  CONTEXT_ROWS,
  compactContextRows,
  contextBlock,
  contextDisplay,
  contextText,
  contextTokens,
  detailedContextRows,
  formatTokenOptimizationSummary,
  type ContextBlock,
  type ContextCategory,
  type ContextCellKind,
} from './context-report';
import type {ReportKind} from './types';
import {
  compactTokens,
  compactUsage,
  count,
  field,
  formatInterventions,
  hasInterventions,
  isHistoricalLimit,
  limitItemSnapshotText,
  limitItemText,
  limitKindLabel,
  limitRows,
  limitSnapshotText,
  limitValueLabel,
  limitWindowLabel,
  money,
  resetLabel,
  sessionDisplayCost,
  short,
  tokens,
  usageBreakdownRows,
  usageReportRows,
  type SessionUsageDisplay,
} from './usage-report';

const PHASE_LABELS: Record<string, string> = {
  idle: 'Ready',
  thinking: 'Preparing request',
  waiting: 'Waiting for provider',
  reasoning: 'Reasoning summary',
  streaming: 'Replying',
  done: 'Finished',
  error: 'Failed',
  tool: 'Tool request',
  permission: 'Awaiting approval',
};

function compactStatusRows(
  status: ReturnType<CosmewClient['status']>,
  usage: ReturnType<CosmewClient['usage']>,
  context: ReturnType<CosmewClient['context']>,
  git: ReturnType<CosmewClient['getWorkspaceDiff']> | null,
): string[] {
  const display = contextDisplay(context);
  const phase = PHASE_LABELS[status.phase] ?? status.phase;
  return [
    field('Workspace', `${status.workspace}${git?.branch ? ` · ${git.branch}` : ''}`),
    field('Session', status.activeSessionId ?? 'Not started'),
    field('Account', `${status.activeAccount?.alias ?? 'Not connected'} · ${status.activeProvider?.name ?? '—'}`),
    field('Model', status.selection?.modelId ?? 'Not selected'),
    field('Mode', status.mode),
    field(
      'Permissions',
      `${PERMISSION_MODE_LABELS[status.permissionMode]} (sandbox ${status.sandbox.enabled ? 'on' : 'off'}) · ${status.pendingPermissions} pending`,
    ),
    field('Backend', status.executionBackend?.label ?? 'No model selected'),
    field(
      'Terminal',
      status.terminalRuntime.available
        ? status.terminalRuntime.label
        : (status.terminalRuntime.reason ?? 'Unavailable'),
    ),
    field(
      'Sandbox',
      `${status.terminalRuntime.sandbox} · unsandboxed escape ${status.terminalRuntime.unsandboxedAllowed ? 'asks' : 'refused'}`,
    ),
    field('Request', `${phase} · effort ${status.reasoningEffort ?? 'provider default'}`),
    field('Context', `~${short(display.used)} / ${short(display.total)} local`),
    field(
      'Session usage',
      `${tokens(usage.inputTokens, usage.outputTokens)}${usage.costUSD != null ? ` · USD subtotal ${money(usage.costUSD)}` : ''}`,
    ),
  ];
}

function detailedStatusRows(
  status: ReturnType<CosmewClient['status']>,
  usage: ReturnType<CosmewClient['usage']>,
  context: ReturnType<CosmewClient['context']>,
  git: ReturnType<CosmewClient['getWorkspaceDiff']> | null,
): string[] {
  return [
    'CONNECTION & SESSION',
    `Workspace: ${status.workspace}`,
    `Git: ${git?.state === 'ready' ? `${git.branch ?? 'branch unknown'} · ${git.files.length} change entries +${git.totalAdditions} -${git.totalDeletions}${git.truncated ? ' (bounded)' : ''}` : (git?.message ?? 'Not inspected; folder consent is required.')}`,
    `Mode: ${status.mode} · Permission mode: ${PERMISSION_MODE_LABELS[status.permissionMode]} · Pending approvals: ${status.pendingPermissions}`,
    `Sandbox: ${status.sandbox.enabled ? 'on' : 'OFF'} · auto-allow sandboxed commands: ${status.sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · network: through the proxy, ${status.sandbox.allowedDomains} allowed domain(s) · excluded commands: ${status.sandbox.excludedCommands}`,
    `Terminal runtime: ${status.terminalRuntime.label} · ${status.terminalRuntime.available ? 'available' : (status.terminalRuntime.reason ?? 'unavailable')}`,
    `Terminal sandbox: ${status.terminalRuntime.sandbox} · dangerouslyDisableSandbox: ${status.terminalRuntime.unsandboxedAllowed ? 'asks' : 'refused'}`,
    ...status.terminalRuntime.limitations,
    `Provider: ${status.activeProvider?.name ?? 'None'} · Account: ${status.activeAccount?.alias ?? 'None'}`,
    `Authentication: ${status.activeProvider?.auth === 'oauth' ? 'oauth' : (status.activeAccount?.credential.kind ?? 'None')}`,
    `Model: ${status.selection?.modelId ?? 'None'}`,
    `Workspace reading: ${status.workspaceReadStatus === 'read-only' ? 'read/glob/grep through Cosmew permissions' : status.workspaceReadStatus}`,
    `Session: ${status.activeSessionId ?? 'None'} · Messages: ${status.messageCount}`,
    `Account state: ${status.activeAccount?.status ?? 'None'}`,
    `Connectivity: historical validation at ${status.activeAccount?.validatedAt ?? 'never'}`,
    '/doctor performs a live check; /status itself does not send a request.',
    '',
    'REQUEST & REASONING',
    `Phase: ${status.phase === 'thinking' ? 'preparing request' : status.phase} · Effort: ${status.reasoningEffort ?? 'Provider default / not advertised'}`,
    `Available efforts: ${status.activeModel?.reasoningEfforts?.join(', ') || 'Not advertised'}`,
    'Only provider-supplied reasoning summaries are displayed. Ctrl+O expands/collapses.',
    '',
    `Usage: in ${count(usage.inputTokens)} · out ${count(usage.outputTokens)} · USD subtotal ${money(usage.costUSD)}`,
    `Usage coverage: ${usage.reportedTurns}/${usage.turns + usage.historicalTurns} turns. /usage shows details.`,
    `Context: local estimate ~${count(context.estimateTokens)} / ${count(context.limitTokens)}`,
    `Output reserve: ${count(context.outputReserve)} · /context shows source and limitations.`,
    '',
    '/login manages provider accounts; /model selects the active model.',
    '/model selects a model · /effort <level> sets an advertised effort.',
    '',
    'BACKEND CAPABILITIES',
    ...Object.entries(status.capabilities).map(([name, value]) => `${name}: ${value}`),
  ];
}

export function reportRows(
  client: CosmewClient,
  kind: ReportKind,
  draft = '',
  details = false,
  language: UiLanguage = 'en',
): string[] {
  const usage = client.usage();
  if (kind === 'usage')
    return usageReportRows(usage, limitRows(client.limits()), details, client.sessionInterventions?.());
  const status = client.status();
  const context = client.context(draft);
  const project = client.projectContext();
  const git = client.toolsEnabled() ? client.getWorkspaceDiff() : null;
  if (!details) {
    if (kind === 'context') return compactContextRows(context, project);
    return compactStatusRows(status, usage, context, git);
  }
  if (kind === 'context') return detailedContextRows(status, context, project, language);
  return detailedStatusRows(status, usage, context, git);
}

export {
  CONTEXT_COLUMNS,
  CONTEXT_GLYPH,
  CONTEXT_ROWS,
  compactTokens,
  compactUsage,
  contextBlock,
  contextDisplay,
  contextText,
  contextTokens,
  count,
  formatInterventions,
  formatTokenOptimizationSummary,
  hasInterventions,
  isHistoricalLimit,
  limitItemSnapshotText,
  limitItemText,
  limitKindLabel,
  limitRows,
  limitSnapshotText,
  limitValueLabel,
  limitWindowLabel,
  money,
  resetLabel,
  sessionDisplayCost,
  usageBreakdownRows,
  type ContextBlock,
  type ContextCategory,
  type ContextCellKind,
  type SessionUsageDisplay,
};
