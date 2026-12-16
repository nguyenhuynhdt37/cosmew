import type {ContextSnapshot, Message, RecoveredConversation} from '@cosmew/contracts';
import {deriveContinuationLedger} from './ledger/derive';
import {
  assertRequirementsFit,
  checkItems,
  foldedLedger,
  ledgerFrame,
  quoteHandoff,
  requirementItem,
  requirementsInMessages,
} from './ledger/render';
import {
  evidenceDetailBudget,
  inheritedSequence,
  openCheck,
  type Check,
  type Ledger,
  type LedgerFrame,
  type LedgerItem,
} from './ledger/types';
import {continuationCursor, hideSuperseded, missingLedgerItems} from './ledger/visibility';

export {
  assertRequirementsFit,
  continuationCursor,
  deriveContinuationLedger,
  evidenceDetailBudget,
  foldedLedger,
  hideSuperseded,
  ledgerFrame,
  missingLedgerItems,
  quoteHandoff,
  type Check,
  type Ledger,
  type LedgerFrame,
  type LedgerItem,
};

/**
 * Tổng hợp các mục sổ cái thuộc phạm vi snapshot bao gồm yêu cầu đã gộp và các bước kiểm tra
 * còn mở mà biên nhận đã được gộp vào `snapshot`.
 */
export function snapshotLedger(
  recovery: RecoveredConversation,
  current: Ledger,
  snapshot: ContextSnapshot,
  folded: readonly Message[],
  window: number,
): LedgerItem[] {
  const foldedEventSeq = (recovery.messageSources ?? []).reduce(
    (max, source) => ('seq' in source && source.index < snapshot.throughRevision ? Math.max(max, source.seq) : max),
    0,
  );
  const cutoff = foldedEventSeq ? (snapshot.ledger?.eventSeq ?? foldedEventSeq) : 0;
  const ledger = deriveContinuationLedger(recovery, cutoff);
  const superseded = new Set(
    current.requirements.filter(entry => entry.status === 'superseded').map(entry => entry.id),
  );
  const key = (message: Message) => JSON.stringify([message.toolCallId, message.toolName, message.content]);
  const foldedResults = new Map<string, number>();
  for (const message of folded)
    if (message.role === 'tool') {
      const id = key(message);
      foldedResults.set(id, (foldedResults.get(id) ?? 0) + 1);
    }
  const foldedSeqs = new Set<number>();
  for (const source of recovery.messageSources ?? []) {
    const message = recovery.messages[source.index]!;
    if (message.role !== 'tool') continue;
    const id = key(message);
    const remaining = foldedResults.get(id) ?? 0;
    if (remaining > 0) {
      foldedResults.set(id, remaining - 1);
      foldedSeqs.add('seq' in source ? source.seq : inheritedSequence(source.index));
    }
  }
  return [
    ...requirementsInMessages(folded, ledger)
      .filter(entry => entry.status === 'active' && !superseded.has(entry.id))
      .map(requirementItem),
    ...checkItems(
      ledger.checks.filter(check => openCheck(check) && foldedSeqs.has(check.seq)),
      snapshot.ledger?.detailTokens ?? evidenceDetailBudget(window),
    ),
  ];
}
