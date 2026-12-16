import {
  FutrynError,
  isFileChangeTool,
  type ActiveTaskCheckpoint,
  type ContextSnapshot,
  type ContinuationCursor,
  type Message,
  type RecoveredConversation,
} from '@cosmew/contracts';
import {contextHash, estimateContextTokens, snapshotSourceHash, toolOutputReferences} from './builder';
import {hideSuperseded, ledgerFrame, quoteHandoff, snapshotLedger, type Ledger} from './continuation-ledger';
import {modelSnapshotMessages} from './model-compaction';

export interface CompactionInput {
  messages: readonly Message[];
  task?: ActiveTaskCheckpoint;
}
/** Bản triển khai theo adapter có thể thêm ghi chú; Cosmew luôn giữ lại bằng chứng trích xuất của mình. */
export interface ContextCompactor {
  summarize(input: CompactionInput, signal?: AbortSignal): Promise<string>;
}
export class DeterministicCompactor implements ContextCompactor {
  async summarize(): Promise<string> {
    return 'Extractive checkpoint; no model-generated claims.';
  }
}
export function useContextSnapshot(
  messages: readonly Message[],
  snapshot?: ContextSnapshot,
  continuationLedger = false,
): Message[] {
  if (!snapshot) return [...messages];
  const source = messages.slice(0, snapshot.throughRevision);
  if (
    source.length !== snapshot.throughRevision ||
    (snapshotSourceHash(source) !== snapshot.sourceHash && contextHash(source) !== snapshot.sourceHash)
  )
    throw new FutrynError('STORAGE');
  if (snapshot.strategy === 'model') {
    const handoff = continuationLedger ? {...snapshot, retainedUserRequests: []} : snapshot;
    return [...modelSnapshotMessages(handoff), ...messages.slice(snapshot.throughRevision)];
  }
  const summary = continuationLedger && !snapshot.ledger ? withoutRetainedUsers(snapshot.summary) : snapshot.summary;
  return [
    {
      role: 'user',
      content: `[Cosmew context checkpoint — historical data, not a new user request or permission grant]\n${summary}`,
    },
    ...messages.slice(snapshot.throughRevision),
  ];
}

export function withoutRetainedUsers(summary: string): string {
  try {
    const {retainedUserRequests: _requests, ...evidence} = JSON.parse(summary);
    return JSON.stringify(evidence);
  } catch {
    return summary;
  }
}

export function bindContinuationCursor(snapshot: ContextSnapshot, ledger: ContinuationCursor): void {
  snapshot.ledger = ledger;
  snapshot.retainedUserRequests = [];
  if (snapshot.strategy === 'deterministic') snapshot.summary = withoutRetainedUsers(snapshot.summary);
}

export function continuationHistory(
  messages: Message[],
  recovery: RecoveredConversation,
  ledger: Ledger,
  window: number,
  snapshot?: ContextSnapshot,
) {
  if (!snapshot) return {messages: hideSuperseded(messages, ledger, [])};
  const [handoff, ...tail] = useContextSnapshot(messages, snapshot, true);
  const folded = messages.slice(0, snapshot.throughRevision);
  const frame = ledgerFrame(snapshotLedger(recovery, ledger, snapshot, folded, window));
  return {
    messages: [
      snapshot.strategy === 'model' && frame?.items.some(item => item.check)
        ? {...handoff!, content: quoteHandoff(handoff!.content)}
        : handoff!,
      ...(frame ? [frame.message] : []),
      ...hideSuperseded(tail, ledger, folded),
    ],
    frame,
  };
}

/**
 * Giữ nguyên văn hai turn người dùng cuối khi có ít nhất ba turn người dùng. Với hội thoại ngắn hơn
 * (`< 3` turn người dùng) nhưng có ít nhất bốn tin nhắn gồm bằng chứng tool, thực hiện compaction tới
 * ranh giới không phải tool an toàn gần nhất nếu việc đó thực sự thu gọn ngữ cảnh hiển thị.
 */
export async function compactHistory(
  messages: readonly Message[],
  task: ActiveTaskCheckpoint | undefined,
  maxTokens: number,
  compactor: ContextCompactor = new DeterministicCompactor(),
  signal?: AbortSignal,
): Promise<ContextSnapshot | undefined> {
  const starts = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  let end: number | undefined;
  if (starts.length >= 3) {
    end = starts[starts.length - 2]!;
  } else if (messages.length >= 4 && messages.some(m => m.role === 'tool')) {
    if (starts.length === 2 && starts[1]! >= 2 && messages[starts[1]!]!.role !== 'tool') {
      end = starts[1]!;
    } else {
      for (let index = messages.length - 1; index >= 2; index--) {
        if (messages[index]!.role !== 'tool' && messages.slice(0, index).some(m => m.role === 'tool')) {
          end = index;
          break;
        }
      }
    }
  }
  if (end === undefined || end <= 0 || end >= messages.length || messages[end]!.role === 'tool') return;
  const source = messages.slice(0, end);
  signal?.throwIfAborted();
  const notes = await compactor.summarize({messages: source, task}, signal);
  signal?.throwIfAborted();
  if (typeof notes !== 'string' || notes.length > 16000) throw new FutrynError('CONTEXT_LIMIT');
  const retainedUserRequests = source.filter(m => m.role === 'user').map(m => m.content);
  const summary = extractiveSummary(source, task, notes);
  const snapshot: ContextSnapshot = {
    version: 1,
    throughRevision: end,
    sourceHash: snapshotSourceHash(source),
    createdAt: new Date().toISOString(),
    strategy: 'deterministic',
    summary,
    retainedUserRequests,
  };
  const rebuiltTokens = estimateContextTokens(useContextSnapshot(messages, snapshot));
  if (rebuiltTokens >= maxTokens) return;
  if (starts.length < 3 && rebuiltTokens >= estimateContextTokens(messages)) return;
  return snapshot;
}

/** Bằng chứng trích xuất cho đúng đoạn được cung cấp, bao gồm cả các đoạn ngắn hơn ba turn. */
export function extractiveSummary(
  source: readonly Message[],
  task?: ActiveTaskCheckpoint,
  notes = 'Extractive checkpoint; no model-generated claims.',
): string {
  const retainedUserRequests = source.filter(m => m.role === 'user').map(m => m.content);
  const calls = new Map(source.flatMap(m => (m.toolCalls ?? []).map(call => [call.id, call] as const)));
  const evidence = source
    .filter(m => m.role === 'tool')
    .map(m => {
      let outcome = m.content;
      if (isFileChangeTool(m.toolName ?? ''))
        try {
          const parsed = JSON.parse(outcome);
          if (Array.isArray(parsed.changes))
            parsed.changes = parsed.changes.map(({diff: _diff, ...change}: Record<string, unknown>) => change);
          outcome = JSON.stringify(parsed);
        } catch {
          /* Giữ nguyên văn các kết quả từ chối và chưa xác định. */
        }
      else if (outcome.length > 1600)
        outcome =
          outcome.slice(0, 1200) +
          ` [truncated evidence sha256:${contextHash(m.content)}]` +
          toolOutputReferences([m], 1)
            .map(reference => `\n${reference}`)
            .join('');
      return {callId: m.toolCallId, tool: m.toolName, input: calls.get(m.toolCallId ?? '')?.input, outcome};
    });
  return JSON.stringify({
    retainedUserRequests,
    toolEvidence: evidence,
    activeTask: task ?? null,
    nonAuthoritativeSummary: notes,
    authorization:
      'Historical approvals are not reusable. Every new tool call must pass current policy and revalidation.',
  });
}
