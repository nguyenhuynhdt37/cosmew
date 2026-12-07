import {isFileChangeTool, type ToolCall} from '@cosmew/contracts';
import {changeReceipt} from '../diff/logic';
import {diffStats} from '../../ui/diff-logic';
import {safeText, truncateText} from '../../ui/text-layout';
import type {TranscriptItem} from './logic';
import {toolArgument} from './tool-display';

export interface ActiveProgressDescription {
  verb: string;
  activeTools: number;
}

export interface TurnFileChangeSummary {
  files: readonly string[];
  additions: number;
  deletions: number;
}

function compactArg(raw: string, maxChars = 34): string {
  const clean = safeText(raw).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return truncateText(clean, maxChars);
}

function compactPath(raw: string, maxChars = 32): string {
  const clean = safeText(raw).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return truncateText(clean, maxChars);
  const tail = parts.slice(-2).join('/');
  return tail.length <= maxChars - 2 ? `…/${tail}` : truncateText(parts.at(-1)!, maxChars);
}

function formatSingleToolProgress(call: ToolCall): string {
  const arg = toolArgument(call);
  switch (call.name) {
    case 'read':
      return arg ? `Reading ${compactPath(arg)}` : 'Reading file';
    case 'edit':
    case 'apply_patch':
      return arg ? `Editing ${compactPath(arg)}` : 'Editing file';
    case 'write':
      return arg ? `Writing ${compactPath(arg)}` : 'Writing file';
    case 'exec_command':
    case 'write_stdin':
      return arg ? `Running ${compactArg(arg, 30)}` : 'Running command';
    case 'grep':
      return arg ? `Searching ${compactArg(arg, 28)}` : 'Searching codebase';
    case 'glob':
      return arg ? `Finding ${compactArg(arg, 28)}` : 'Finding files';
    case 'web_search':
      return arg ? `Searching web: ${compactArg(arg, 24)}` : 'Searching web';
    case 'web_fetch':
      return arg ? `Fetching ${compactArg(arg, 28)}` : 'Fetching page';
    case 'agent':
      return arg ? `Subagent: ${compactArg(arg, 28)}` : 'Running subagent';
    case 'lsp':
    case 'lsp_rename':
      return arg ? `Analyzing ${compactPath(arg)}` : 'Analyzing code';
    case 'update_plan':
      return 'Updating plan';
    default: {
      if (call.name.startsWith('mcp__')) {
        const segments = call.name.split('__').filter(Boolean);
        const shortName = segments.length >= 3 ? `${segments[1]}:${segments.slice(2).join('_')}` : call.name;
        return `Running ${compactArg(shortName, 30)}`;
      }
      return arg ? `Running ${call.name} (${compactArg(arg, 22)})` : `Running ${call.name}`;
    }
  }
}

/** Derive concrete, truthful activity labels directly from active tool calls and provider phase. */
export function describeActiveProgress(
  item: TranscriptItem | undefined,
  phase: string | undefined,
  thinking: boolean,
): ActiveProgressDescription {
  const calls = item?.toolCalls;
  if (calls?.length) {
    const completed = new Set((item?.toolResults ?? []).map(result => result.callId));
    const pending = calls.filter(call => !completed.has(call.id));
    if (pending.length === 1) {
      return {verb: formatSingleToolProgress(pending[0]!), activeTools: 1};
    }
    if (pending.length > 1) {
      return {
        verb: `${formatSingleToolProgress(pending[0]!)} (+${pending.length - 1} more)`,
        activeTools: pending.length,
      };
    }
  }
  if (phase === 'streaming') return {verb: 'Responding', activeTools: 0};
  if (phase === 'reasoning' || thinking) return {verb: 'Thinking', activeTools: 0};
  if (phase === 'tool') return {verb: 'Running tools', activeTools: 0};
  return {verb: 'Working', activeTools: 0};
}

/** Aggregate real file modifications committed during a completed assistant turn. */
export function summarizeTurnFileChanges(item: TranscriptItem): TurnFileChangeSummary | undefined {
  if (item.role !== 'assistant' || item.streaming || !item.toolResults?.length) return undefined;
  const files: string[] = [];
  const seen = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const result of item.toolResults) {
    if (!isFileChangeTool(result.name)) continue;
    if (result.status !== 'ok' && result.code !== 'PARTIAL_APPLY') continue;
    const receipt = changeReceipt(result);
    for (const change of receipt.changes) {
      const path = safeText(change.path).trim();
      if (path && !seen.has(path)) {
        seen.add(path);
        files.push(path);
      }
      const stats = diffStats(change.diff);
      additions += stats.added;
      deletions += stats.removed;
    }
  }
  if (!files.length) return undefined;
  return {files, additions, deletions};
}

/** Format a compact, scannable file-change summary strip with discoverable next actions. */
export function formatTurnFileChanges(summary: TurnFileChangeSummary, width: number): string {
  const countLabel = `${summary.files.length} ${summary.files.length === 1 ? 'file' : 'files'}`;
  const statLabel = `+${summary.additions} -${summary.deletions}`;
  const header = `Changed ${countLabel} (${statLabel})`;
  const actions = width >= 62 ? ' · /diff to review · /undo to revert' : width >= 44 ? ' · /diff · /undo' : '';
  if (width < 52) return truncateText(`${header}${actions}`, Math.max(1, width));
  const maxShown = summary.files.length <= 3 ? summary.files.length : 2;
  const listed = summary.files.slice(0, maxShown).map(file => compactPath(file, 26));
  const extra = summary.files.length - listed.length;
  const filePart = extra > 0 ? `${listed.join(', ')} +${extra} more` : listed.join(', ');
  const full = `${header}: ${filePart}${actions}`;
  if (Bun.stringWidth(full) <= width) return full;
  return truncateText(`${header}${actions}`, Math.max(1, width));
}
