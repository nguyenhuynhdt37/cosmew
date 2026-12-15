import {
  isFileChangeTool,
  type ContextSnapshot,
  type Message,
  type PlanProposal,
  type PlanState,
} from '@cosmew/contracts';
import {estimateContextTokens, snapshotSourceHash, toolOutputReferences} from '../builder';
import {COMPACT_USER_MESSAGE_MAX_TOKENS, SUMMARY_PREFIX} from './thresholds';

const TRUNCATED_USER_SUFFIX = '\n[user message truncated by compaction]';

function sliceUtf8Prefix(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.byteLength <= maxBytes) return text;
  let end = Math.max(0, maxBytes);
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

/** Latest file-change receipts of `messages`, without diffs, as plain lines (Codex keeps tool state). */
function changeLines(messages: readonly Message[]): string[] {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role !== 'tool' || !isFileChangeTool(message.toolName ?? '')) continue;
    try {
      const parsed = JSON.parse(message.content);
      if (!Array.isArray(parsed.changes)) continue;
      for (const change of parsed.changes as Record<string, unknown>[]) {
        const path = change.path ?? change.file;
        const kind = change.kind ?? change.action ?? change.type ?? change.status;
        lines.push(
          typeof path === 'string'
            ? `${message.toolName}: ${path}${kind ? ` (${String(kind)})` : ''}`
            : JSON.stringify(change).slice(0, 160),
        );
      }
    } catch {
      /* Plain-text receipts and refusals are not file lists. */
    }
  }
  return [...new Set(lines)].slice(-100);
}

/** Parts the model cannot be trusted to reproduce are appended by the host, not by the summarizer. */
export function assembleHandoff(
  summary: string,
  messages: readonly Message[],
  plan: PlanState | null | undefined,
  planProposal?: PlanProposal | null,
): string {
  const parts = [summary.trim()];
  if (planProposal && (planProposal.status === 'approved' || planProposal.status === 'draft')) {
    const label = planProposal.status === 'approved' ? 'Approved plan document' : 'Draft plan document';
    parts.push(
      `${label} (host record${planProposal.path ? `, ${planProposal.path}` : ''}):\n` +
        planProposal.plan.slice(0, 8000),
    );
  }
  if (plan?.items.length)
    parts.push(
      'Current plan (host record):\n' +
        plan.items.map(item => `- [${item.status}] ${item.step}`).join('\n') +
        (plan.explanation ? `\n(${plan.explanation})` : ''),
    );
  const changes = changeLines(messages);
  if (changes.length) parts.push('File changes made so far (host receipts, diffs omitted):\n' + changes.join('\n'));
  const references = toolOutputReferences(messages);
  if (references.length)
    parts.push(
      'Archived evidence references (historical data; retrieval requires current authorization):\n' +
        references.join('\n'),
    );
  return parts.join('\n\n');
}

/**
 * Recent user messages, newest first within `maxTokens`, restored to chronological order. The first
 * message that does not fit is cut to the remaining budget (Codex build_compacted_history).
 */
export function retainRecentUserMessages(
  messages: readonly Message[],
  maxTokens = COMPACT_USER_MESSAGE_MAX_TOKENS,
): string[] {
  const kept: string[] = [];
  let remaining = maxTokens;
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const message = messages[i]!;
    // An earlier handoff is summarized again, never retained as if the user had written it.
    if (message.role !== 'user' || message.content.startsWith(SUMMARY_PREFIX)) continue;
    const tokens = estimateContextTokens(message.content);
    if (tokens <= remaining) {
      kept.push(message.content);
      remaining -= tokens;
    } else {
      // Estimate ~3 UTF-8 bytes per token and cut on a valid UTF-8 code-point boundary.
      const suffixBytes = Buffer.byteLength(TRUNCATED_USER_SUFFIX, 'utf8');
      const maxBytes = Math.max(1, remaining * 3 - suffixBytes - 4);
      kept.push(sliceUtf8Prefix(message.content, maxBytes) + TRUNCATED_USER_SUFFIX);
      remaining = 0;
    }
  }
  return kept.reverse();
}

/** Snapshot that replaces the first `source.length` messages by retained user messages and the handoff. */
export function modelSnapshot(source: readonly Message[], handoff: string, retainedUsers: string[]): ContextSnapshot {
  return {
    version: 1,
    throughRevision: source.length,
    sourceHash: snapshotSourceHash(source),
    createdAt: new Date().toISOString(),
    strategy: 'model',
    summary: handoff,
    retainedUserRequests: retainedUsers,
  };
}

/** Model-visible replacement of a `model` snapshot's span: recent user messages, then the handoff. */
export function modelSnapshotMessages(snapshot: Pick<ContextSnapshot, 'summary' | 'retainedUserRequests'>): Message[] {
  return [
    ...snapshot.retainedUserRequests.map(content => ({role: 'user' as const, content})),
    {role: 'user', content: `${SUMMARY_PREFIX}\n${snapshot.summary}`},
  ];
}
