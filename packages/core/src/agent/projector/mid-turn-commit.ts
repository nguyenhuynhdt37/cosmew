import type {ContextSnapshot, Message} from '@cosmew/contracts';
import {normalizeHistory, snapshotSourceHash} from '../../context/builder';
import {bindContinuationCursor, useContextSnapshot} from '../../context/compaction';
import {continuationCursor} from '../../context/continuation-ledger';
import {modelSnapshot} from '../../context/model-compaction';
import type {PendingMidTurnCompaction, TurnProjectorContext} from './types';

export function matchesAnchorStep(candidate: Message | undefined, anchor: Message): boolean {
  if (!candidate || candidate.role !== anchor.role) return false;
  if (anchor.role === 'tool') {
    return candidate.toolCallId === anchor.toolCallId && candidate.toolName === anchor.toolName;
  }
  if (anchor.role === 'user') return candidate.content === anchor.content;
  return candidate.content === anchor.content && (candidate.toolCalls?.length ?? 0) === (anchor.toolCalls?.length ?? 0);
}

export function findUniqueToolResultIndex(
  messages: readonly Message[],
  from: number,
  exclusiveEnd: number,
  toolCallId: string,
): number | undefined {
  let match: number | undefined;
  for (let i = from; i < exclusiveEnd; i++) {
    const message = messages[i]!;
    if (message.role === 'tool' && message.toolCallId === toolCallId) {
      if (match !== undefined) return undefined;
      match = i;
    }
  }
  return match;
}

/**
 * Xác định chính xác tiền tố lịch sử chuẩn hóa được phủ bởi compaction giữa turn đã dựng tạm, xử lý
 * căn chỉnh lại khi tái dựng journal mà tin nhắn chỉ ở bộ nhớ bị lược bỏ hoặc đổi thứ tự.
 */
export function resolveCoveredCount(
  normalizedAll: readonly Message[],
  pending: PendingMidTurnCompaction,
  carriedCount: number,
  carried: readonly Message[],
  user: Message,
): number | undefined {
  const turnBodyStart = pending.priorNormalizedCount + carriedCount + 1;
  // Chừa lại ít nhất câu trả lời cuối cùng của assistant chưa bị phủ (chỉ số `normalizedAll.length - 1`).
  const maxCovered = normalizedAll.length - 1;
  if (turnBodyStart > maxCovered) return undefined;

  let normalizedTurnPrefixLen: number;
  try {
    normalizedTurnPrefixLen = normalizeHistory([...carried, user, ...pending.consumedSnapshot]).length;
  } catch {
    normalizedTurnPrefixLen = carriedCount + 1 + pending.consumedSteps;
  }
  const expectedCount = pending.priorNormalizedCount + normalizedTurnPrefixLen;
  const anchor = pending.anchorStep;

  if (!anchor) {
    if (
      expectedCount === turnBodyStart &&
      expectedCount <= maxCovered &&
      normalizedAll[expectedCount - 1]?.role === 'user' &&
      normalizedAll[expectedCount - 1]?.content === user.content
    ) {
      return expectedCount;
    }
    return undefined;
  }

  if (expectedCount >= turnBodyStart && expectedCount <= maxCovered) {
    if (matchesAnchorStep(normalizedAll[expectedCount - 1], anchor)) return expectedCount;
  }

  if (anchor.role === 'tool' && anchor.toolCallId) {
    const idx = findUniqueToolResultIndex(normalizedAll, turnBodyStart, maxCovered, anchor.toolCallId);
    if (idx !== undefined) return idx + 1;
  }

  // Fallback căn chỉnh lại khi tái dựng journal bỏ qua tin nhắn chỉ ở bộ nhớ (vd nội dung skill điều hướng
  // hay văn bản sửa sai bị loại) hoặc `popLastAssistantStep()` đã di chuyển bước chỉ có văn bản.
  for (let stepIdx = pending.consumedSnapshot.length - 1; stepIdx >= 0; stepIdx--) {
    const step = pending.consumedSnapshot[stepIdx]!;
    if (step.role === 'tool' && step.toolCallId) {
      const idx = findUniqueToolResultIndex(normalizedAll, turnBodyStart, maxCovered, step.toolCallId);
      if (idx !== undefined) return idx + 1;
    } else if (stepIdx === pending.consumedSnapshot.length - 1) {
      let searchFrom = turnBodyStart;
      let countFrom = 0;
      for (let prevIdx = stepIdx - 1; prevIdx >= 0; prevIdx--) {
        const prev = pending.consumedSnapshot[prevIdx]!;
        if (prev.role === 'tool' && prev.toolCallId) {
          const prevPos = findUniqueToolResultIndex(normalizedAll, turnBodyStart, maxCovered, prev.toolCallId);
          if (prevPos !== undefined) {
            searchFrom = prevPos + 1;
            countFrom = prevIdx + 1;
            break;
          }
        }
      }
      let targetOccurrence = 0;
      for (let k = countFrom; k <= stepIdx; k++) {
        if (matchesAnchorStep(pending.consumedSnapshot[k], step)) targetOccurrence++;
      }
      let seen = 0;
      for (let idx = searchFrom; idx < maxCovered; idx++) {
        if (matchesAnchorStep(normalizedAll[idx], step)) {
          if (++seen === targetOccurrence) return idx + 1;
        }
      }
    }
  }

  return undefined;
}

/**
 * Lưu bền vững snapshot compaction giữa turn đã dựng tạm sau khi turn commit bền vững xong.
 * Chỉ gọi từ `TurnRun.complete()` sau `store.complete(...)` — không bao giờ gọi khi lỗi hay hủy.
 */
export function persistPendingMidTurnCompaction(
  ctx: TurnProjectorContext,
  pending: PendingMidTurnCompaction,
  committedMessages: readonly Message[],
  carriedCount: number,
  usableWindow: number,
): boolean {
  const {host, carried, user} = ctx;
  const {state, store} = host;
  const minThrough = state.snapshot?.throughRevision ?? 0;
  const safeCarriedCount = Math.max(0, carriedCount);

  // Ưu tiên tin nhắn khôi phục sau commit khi store hỗ trợ khôi phục để thứ tự khóa và cấu trúc
  // tái dựng khớp từng byte với `cleanup()` và các lần nạp `--resume` về sau.
  const recovery = store.recover?.(host.id);
  const durableSource = recovery?.messages.length ? recovery.messages : committedMessages;
  let normalizedAll: Message[];
  try {
    normalizedAll = normalizeHistory(durableSource);
  } catch {
    return false;
  }

  const coveredCount = resolveCoveredCount(normalizedAll, pending, safeCarriedCount, carried, user);
  if (
    coveredCount === undefined ||
    coveredCount <= minThrough ||
    coveredCount >= normalizedAll.length ||
    normalizedAll[coveredCount]?.role === 'tool'
  ) {
    return false;
  }

  const covered = normalizedAll.slice(0, coveredCount);
  const tail = normalizedAll.slice(coveredCount);
  const snapshot: ContextSnapshot =
    pending.strategy === 'deterministic'
      ? {
          version: 1,
          throughRevision: covered.length,
          sourceHash: snapshotSourceHash(covered),
          createdAt: new Date().toISOString(),
          strategy: 'deterministic',
          summary: pending.handoff,
          retainedUserRequests: pending.retainedUserRequests,
        }
      : modelSnapshot(covered, pending.handoff, pending.retainedUserRequests);
  if (pending.ledger) {
    bindContinuationCursor(snapshot, continuationCursor(pending.ledger, usableWindow));
  }
  if (snapshot.throughRevision <= minThrough) return false;

  let projected: Message[];
  try {
    projected = useContextSnapshot(normalizedAll, snapshot);
  } catch {
    return false;
  }
  if (
    projected.length < tail.length ||
    !tail.every((message, index) => projected[projected.length - tail.length + index] === message)
  ) {
    return false;
  }

  store.saveContextSnapshot?.(host.id, snapshot);
  state.snapshot = snapshot;
  return true;
}
