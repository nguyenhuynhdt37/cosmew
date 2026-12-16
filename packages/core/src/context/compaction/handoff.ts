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

/** Biên nhận đổi file mới nhất của `messages` không kèm diff dưới dạng dòng thuần (Codex giữ trạng thái tool). */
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
      /* Biên nhận văn bản thuần và thông báo từ chối không phải danh sách file. */
    }
  }
  return [...new Set(lines)].slice(-100);
}

/** Các phần không thể tin cậy model tái tạo chính xác sẽ do host nối vào, không để bộ tóm tắt sinh. */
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
 * Các tin nhắn user gần đây, lấy từ mới nhất trong hạn mức `maxTokens` rồi khôi phục thứ tự thời gian.
 * Tin nhắn đầu tiên không vừa sẽ được cắt theo phần ngân sách còn lại (Codex build_compacted_history).
 */
export function retainRecentUserMessages(
  messages: readonly Message[],
  maxTokens = COMPACT_USER_MESSAGE_MAX_TOKENS,
): string[] {
  const kept: string[] = [];
  let remaining = maxTokens;
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const message = messages[i]!;
    // Bản handoff trước đó sẽ được tóm tắt lại, không bao giờ giữ nguyên như lời người dùng viết.
    if (message.role !== 'user' || message.content.startsWith(SUMMARY_PREFIX)) continue;
    const tokens = estimateContextTokens(message.content);
    if (tokens <= remaining) {
      kept.push(message.content);
      remaining -= tokens;
    } else {
      // Ước lượng ~3 byte UTF-8 mỗi token và cắt đúng ranh giới code-point UTF-8 hợp lệ.
      const suffixBytes = Buffer.byteLength(TRUNCATED_USER_SUFFIX, 'utf8');
      const maxBytes = Math.max(1, remaining * 3 - suffixBytes - 4);
      kept.push(sliceUtf8Prefix(message.content, maxBytes) + TRUNCATED_USER_SUFFIX);
      remaining = 0;
    }
  }
  return kept.reverse();
}

/** Snapshot thay `source.length` tin nhắn đầu bằng các tin nhắn user giữ lại và bản handoff. */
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

/** Bản thay thế hiển thị cho model của đoạn snapshot `model`: các tin nhắn user gần đây rồi đến handoff. */
export function modelSnapshotMessages(snapshot: Pick<ContextSnapshot, 'summary' | 'retainedUserRequests'>): Message[] {
  return [
    ...snapshot.retainedUserRequests.map(content => ({role: 'user' as const, content})),
    {role: 'user', content: `${SUMMARY_PREFIX}\n${snapshot.summary}`},
  ];
}
