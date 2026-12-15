import {
  CONTEXT_COMPACTION_FRACTION,
  FutrynError,
  effectiveAutoCompactThreshold,
  type WorkspaceDiffBase,
} from '@cosmew/contracts';
import {isSlashCommandInput, parseSlashCommand, type FutrynClient} from '@cosmew/sdk';
import {runWithMcpClient} from '../mcp/interactions-roots';
import {invalidParams, RpcError} from './rpc';
import {
  ACP_COMMAND_SET,
  AVAILABLE_COMMANDS,
  DIFF_BASES,
  MAX_ACP_DIFF_CHARS,
  raceWithAbort,
  type AcpSession,
} from './types';

function formatNumber(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : 'n/a';
}

function formatUsd(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'n/a';
  if (value === 0) return '$0.00';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function stopReason(error: unknown) {
  if (!(error instanceof FutrynError)) return;
  switch (error.code) {
    case 'OUTPUT_LIMIT':
    case 'CONTEXT_LIMIT':
      return 'max_tokens';
    case 'BUDGET':
    case 'STALLED':
      return 'max_turn_requests';
    case 'CANCELLED':
      return 'cancelled';
  }
}

export function completedReason(finishReason: string, budgetStop: string | undefined) {
  if (
    ['length', 'max_tokens', 'max_output_tokens'].includes(finishReason) ||
    budgetStop === 'budget_tokens' ||
    budgetStop === 'context_window'
  )
    return 'max_tokens';
  if (
    budgetStop &&
    ['budget_steps', 'budget_tool_calls', 'budget_time', 'budget_cost', 'safety_limit'].includes(budgetStop)
  )
    return 'max_turn_requests';
  if (['content_filter', 'refusal', 'safety', 'blocked'].includes(finishReason)) return 'refusal';
  return 'end_turn';
}

export function formatAcpHelp(): string {
  return [
    ...AVAILABLE_COMMANDS.map(entry => `/${entry.name} — ${entry.description}`),
    '/trust — Request workspace tool access if this session is chat-only',
  ].join('\n');
}

export function formatAcpStatus(session: AcpSession): string {
  const status = session.client.status();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const provider = status.activeProvider?.name ?? status.activeProvider?.id ?? 'none';
  const sandboxState = status.sandbox.enabled
    ? status.sandbox.autoAllowBashIfSandboxed
      ? 'enabled (auto-allow sandboxed Bash)'
      : 'enabled'
    : 'disabled';
  return [
    `Session: ${session.id}${status.sessionTitle ? ` (${status.sessionTitle})` : ''}`,
    `Workspace: ${status.workspace}`,
    `Model: ${modelId} (${provider})`,
    `Permission mode: ${status.permissionMode}`,
    `Tools: ${session.client.toolsEnabled() ? 'enabled' : 'chat-only'}`,
    `Sandbox: ${sandboxState}`,
  ].join('\n');
}

export function formatAcpModel(client: FutrynClient, args: string): string {
  const status = client.status();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const providerId = status.activeProvider?.id ?? 'none';
  const providerName = status.activeProvider?.name ?? providerId;
  const lines = [
    `Model: ${modelId}`,
    `Provider: ${providerName}${providerName !== providerId ? ` (${providerId})` : ''}`,
  ];
  if (status.activeAccount?.alias) lines.push(`Account: ${status.activeAccount.alias}`);
  if (status.activeModel?.contextLimit) {
    lines.push(`Context limit: ${status.activeModel.contextLimit.toLocaleString('en-US')} tokens`);
  }
  if (status.activeModel?.outputLimit) {
    lines.push(`Output limit: ${status.activeModel.outputLimit.toLocaleString('en-US')} tokens`);
  }
  if (status.reasoningEffort) lines.push(`Reasoning effort: ${status.reasoningEffort}`);
  if (status.fastModeSupported) lines.push(`Fast mode: ${status.fastMode ? 'on' : 'off'}`);
  if (args.trim()) {
    lines.push('Note: /model is read-only in ACP. Switch models via session/set_model or the Cosmew TUI/CLI.');
  }
  return lines.join('\n');
}

export function formatAcpUsage(client: FutrynClient): string {
  const status = client.status();
  const usage = client.usage();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const lines = [
    `Session usage (${modelId}):`,
    `Turns: ${usage.turns} (${usage.reportedTurns} with token telemetry)`,
    `Input tokens: ${formatNumber(usage.inputTokens)}`,
    `Output tokens: ${formatNumber(usage.outputTokens)}`,
  ];
  if (usage.totalTokens !== null) {
    lines.push(`Total tokens: ${formatNumber(usage.totalTokens)}`);
  }
  lines.push(`Cache read tokens: ${formatNumber(usage.cacheReadTokens)}`);
  lines.push(`Cache write tokens: ${formatNumber(usage.cacheWriteTokens)}`);
  const costLabel =
    usage.costUSD !== null ? `${formatUsd(usage.costUSD)}${usage.estimatedCost ? ' (estimated)' : ''}` : 'n/a';
  lines.push(`Estimated cost: ${costLabel}`);
  if (usage.premiumRequests !== null && usage.premiumRequests > 0) {
    lines.push(`Premium requests: ${formatNumber(usage.premiumRequests)}`);
  }
  return lines.join('\n');
}

export function formatAcpContext(client: FutrynClient): string {
  const status = client.status();
  const ctx = client.context();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const limit = ctx.limitTokens;
  const usedTokens =
    ctx.measuredCurrentHistory && ctx.lastMeasured?.usedTokens != null
      ? ctx.lastMeasured.usedTokens
      : ctx.estimateTokens;
  const usedKind =
    ctx.measuredCurrentHistory && ctx.lastMeasured?.usedTokens != null
      ? `measured (${ctx.lastMeasured.source})`
      : `estimated (${ctx.estimateSource})`;
  const usedPct = limit && limit > 0 ? `${Math.round((usedTokens / limit) * 1000) / 10}%` : 'n/a';
  const usableWindow = limit != null ? Math.max(0, limit - ctx.outputReserve) : null;
  const compactThreshold =
    usableWindow != null && usableWindow > 0 ? effectiveAutoCompactThreshold(usableWindow) : null;
  const thresholdPct =
    usableWindow && compactThreshold != null
      ? Math.round((compactThreshold / usableWindow) * 100)
      : Math.round(CONTEXT_COMPACTION_FRACTION * 100);
  const lines = [
    `Context window (${modelId}):`,
    `Usage: ${formatNumber(usedTokens)} / ${formatNumber(limit)} tokens (${usedPct}, ${usedKind})`,
    `Messages: ${ctx.messages}`,
    `Output reserve: ${formatNumber(ctx.outputReserve)} tokens${ctx.outputLimit != null ? ` (model output limit: ${formatNumber(ctx.outputLimit)})` : ''}`,
    `Auto-compaction: ${ctx.autoCompact ? 'enabled' : 'disabled'} — threshold: ${
      compactThreshold != null
        ? `${formatNumber(compactThreshold)} tokens (${thresholdPct}% of usable window)`
        : `${thresholdPct}% of usable window`
    }`,
  ];
  if (ctx.projectInstructionBytes > 0) {
    lines.push(`Project instructions: ${formatNumber(ctx.projectInstructionBytes)} bytes`);
  }
  return lines.join('\n');
}

export async function formatAcpDiff(
  client: FutrynClient,
  redact: (text: string) => string,
  base?: WorkspaceDiffBase,
  signal?: AbortSignal,
): Promise<string> {
  if (!client.toolsEnabled()) {
    return 'Workspace diff is unavailable in chat-only mode (workspace access not granted). Run /trust to request workspace access.';
  }
  if (signal?.aborted) return '';
  let report = await raceWithAbort(client.refreshWorkspaceDiff({base: base ?? 'uncommitted'}), signal);
  if (signal?.aborted || !report) return '';
  if (!base && (report.state === 'not-repository' || report.state === 'git-unavailable')) {
    const sessionReport = await raceWithAbort(client.refreshWorkspaceDiff({base: 'session'}), signal);
    if (signal?.aborted) return '';
    if (sessionReport?.state === 'ready') report = sessionReport;
  }
  if (report.state !== 'ready') {
    return redact(report.message ?? 'Workspace diff is unavailable.');
  }
  if (!report.files.length) return 'No workspace changes.';

  const header = `Workspace diff (${report.base ?? base ?? 'uncommitted'}${report.branch ? ` · ${report.branch}` : ''}): ${report.files.length} file(s), +${report.totalAdditions} / -${report.totalDeletions}`;
  const out: string[] = [header];
  let chars = header.length;
  let budgetExhausted = false;
  const reportTruncated = Boolean(report.truncated) || report.files.some(file => Boolean(file.truncated));

  const append = (line: string): boolean => {
    if (chars + line.length + 1 > MAX_ACP_DIFF_CHARS) {
      budgetExhausted = true;
      return false;
    }
    out.push(line);
    chars += line.length + 1;
    return true;
  };

  for (const file of report.files) {
    if (!append('')) break;
    const oldHeader =
      file.status === 'added' || file.status === 'untracked' ? '--- /dev/null' : `--- a/${file.oldPath ?? file.path}`;
    const newHeader = file.status === 'deleted' ? '+++ /dev/null' : `+++ b/${file.path}`;
    if (!append(oldHeader)) break;
    if (!append(newHeader)) break;
    if (file.binary) {
      if (!append('Binary file changed')) break;
      continue;
    }
    for (const line of file.lines) {
      const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '';
      if (!append(`${prefix}${line.content}`)) break;
    }
    if (budgetExhausted) break;
  }

  if (reportTruncated || budgetExhausted) out.push('[Diff truncated]');
  return redact(out.join('\n'));
}

export function mapSdkConfigError(error: unknown, fallbackMessage: string): RpcError {
  if (error instanceof RpcError) return error;
  if (error instanceof FutrynError) {
    switch (error.code) {
      case 'NOT_FOUND':
      case 'INVALID_INPUT':
      case 'UNSUPPORTED':
      case 'POLICY':
        return invalidParams(error.message || fallbackMessage);
      case 'AUTH':
        return new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
      default:
        return new RpcError(-32603, new FutrynError(error.code).message);
    }
  }
  return invalidParams(fallbackMessage);
}

export async function resolveSlashCommandMessage(
  session: AcpSession,
  trimmed: string,
  redact: (text: string) => string,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!isSlashCommandInput(trimmed)) return undefined;
  const command = parseSlashCommand(trimmed);
  if (!command.definition?.command) return undefined;
  const {client} = session;
  const name = command.definition.command;
  const argsText = command.args.trim();
  if (ACP_COMMAND_SET.has(name)) {
    switch (name) {
      case '/help':
        return argsText ? `Usage: /help (takes no arguments).\n\n${formatAcpHelp()}` : formatAcpHelp();
      case '/status':
        return argsText ? 'Usage: /status (takes no arguments).' : formatAcpStatus(session);
      case '/usage':
        return argsText ? 'Usage: /usage (takes no arguments).' : formatAcpUsage(client);
      case '/context':
        return argsText ? 'Usage: /context (takes no arguments).' : formatAcpContext(client);
      case '/model':
        return formatAcpModel(client, command.args);
      case '/diff': {
        if (!argsText) {
          return formatAcpDiff(client, redact, undefined, signal);
        }
        const candidate = argsText.toLowerCase();
        if (DIFF_BASES.has(candidate as WorkspaceDiffBase)) {
          return formatAcpDiff(client, redact, candidate as WorkspaceDiffBase, signal);
        }
        return 'Usage: /diff [uncommitted|session|branch]';
      }
      default:
        return (await runWithMcpClient(client, () => client.compact(command.args, {signal}))).compacted
          ? 'Context compacted.'
          : 'No older context to compact.';
    }
  }
  if (command.definition.handler === 'unavailable') {
    return command.definition.unavailable ?? `${name} is not available in Cosmew yet.`;
  }
  return `${name} is only available in the Cosmew TUI or CLI, not in ACP editor sessions. Type /help to see commands available here.`;
}
