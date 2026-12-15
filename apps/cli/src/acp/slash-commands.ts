import type {WorkspaceDiffBase, WorkspaceDiffFile} from '@cosmew/contracts';
import {isSlashCommandInput, parseSlashCommand, type FutrynClient} from '@cosmew/sdk';
import {runWithMcpClient} from '../mcp/interactions/roots';
import {formatAcpContext, formatAcpHelp, formatAcpModel, formatAcpStatus, formatAcpUsage} from './formatters';
import {ACP_COMMAND_SET, DIFF_BASES, MAX_ACP_DIFF_CHARS, raceWithAbort, type AcpSession} from './types';

function appendDiffFile(file: WorkspaceDiffFile, append: (line: string) => boolean): boolean {
  if (!append('')) return false;
  const oldHeader =
    file.status === 'added' || file.status === 'untracked' ? '--- /dev/null' : `--- a/${file.oldPath ?? file.path}`;
  const newHeader = file.status === 'deleted' ? '+++ /dev/null' : `+++ b/${file.path}`;
  if (!append(oldHeader) || !append(newHeader)) return false;
  if (file.binary) return append('Binary file changed');
  for (const line of file.lines) {
    const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '';
    if (!append(`${prefix}${line.content}`)) return false;
  }
  return true;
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
  if (report.state !== 'ready') return redact(report.message ?? 'Workspace diff is unavailable.');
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
    if (!appendDiffFile(file, append) || budgetExhausted) break;
  }
  if (reportTruncated || budgetExhausted) out.push('[Diff truncated]');
  return redact(out.join('\n'));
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
  if (!ACP_COMMAND_SET.has(name)) {
    if (command.definition.handler === 'unavailable') {
      return command.definition.unavailable ?? `${name} is not available in Cosmew yet.`;
    }
    return `${name} is only available in the Cosmew TUI or CLI, not in ACP editor sessions. Type /help to see commands available here.`;
  }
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
      if (!argsText) return formatAcpDiff(client, redact, undefined, signal);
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
