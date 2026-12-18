import type {ContextIntegrityCounts, Message, ModelEvent, ModelRequest, Usage} from '@cosmew/contracts';
import type {Ledger, LedgerFrame} from '../../context/continuation-ledger';
import type {LessonTurn} from '../../context/lesson-turn';
import type {ReadVisibility} from '../../context/read-visibility';
import type {TurnTools} from '../turn-tools';
import type {RuntimeNoticeEntry, TurnHost, TurnSharedContext} from '../turn-types';
import type {PersistentNoticeMeta, ToolOutputProjection} from './session-projections';

export type {ToolOutputProjection};

export type ArchiveLookup = (message: Message) => string | undefined;

export interface AutoCompactionParams {
  measure: () => number;
  recoveringOverflow: boolean;
  normalized: Message[];
  visibleMessages: Message[];
  current: Message[];
  ledger: Ledger | undefined;
  source: Message[];
  projected: ProjectedHistoryState;
  pruned: boolean;
  cacheKey: string;
  previousSample: ReturnType<TurnHost['cacheTracker']['lastSample']>;
  measuredInstructions: string;
  offeredSchemas: ModelRequest['tools'];
  taskMessage: Message[];
  checkpoint: () => {messages: Message[]; frame?: LedgerFrame};
  compose: (priorVisible?: {messages: Message[]; frame?: LedgerFrame}) => Message[];
  updateProjection: (raw: Message[], exactPrefixLength: number) => ProjectedHistoryState;
  safeArchiveId: ArchiveLookup | undefined;
  canReadSource: () => boolean;
}

export interface TrailingNoticesResult {
  history: Message[];
  estimate: number;
  integrity: ContextIntegrityCounts | undefined;
  lessonNotice: {message: Message; ids: string[]; correction: boolean} | undefined;
}

export type ReadProjectionResult = ReturnType<ReadVisibility['project']>;

export interface PendingMidTurnCompaction {
  strategy: 'model' | 'deterministic';
  handoff: string;
  retainedUserRequests: string[];
  anchorStep: Message | undefined;
  consumedSteps: number;
  consumedSnapshot: Message[];
  priorNormalizedCount: number;
  ledger?: Ledger;
}

export interface InTurnCompactionBase {
  messages: Message[];
  consumed: number;
  frame?: LedgerFrame;
}

/**
 * Snapshot hợp nhất của lịch sử request đã chiếu cùng các chỉ số lược đọc và kích thước chính xác.
 * Mọi thay đổi trong `prepareRequest()` đều đi qua `updateProjection()` để 5 giá trị này không bị lệch.
 */
export interface ProjectedHistoryState {
  raw: Message[];
  readProjection: ReadProjectionResult | undefined;
  messages: Message[];
  size: {bytes: number; media: number};
  tokens: number;
}

export interface TurnProjectorContext extends TurnSharedContext {
  tools: TurnTools;
  lessons?: LessonTurn;
  readonly carried: readonly Message[];
  readonly steps: readonly Message[];
  readonly runtimeNotices: readonly RuntimeNoticeEntry[];
  readonly deliveredSteering: ReadonlySet<string>;
  anchorNotice(message: Message, persist?: PersistentNoticeMeta): void;
  pushNotices(...events: ModelEvent[]): void;
  getLessonCorrection(): string | undefined;
  clearLessonCorrection(): void;
  addCompactionUsage(usage: Usage): void;
  onCompacted(): void;
}

/** Chèn xen kẽ thông báo runtime đã neo vào `steps.slice(from)` mà không sửa các bước bền vững. */
export function interleaveRuntimeNotices(
  steps: readonly Message[],
  runtimeNotices: readonly RuntimeNoticeEntry[],
  from: number,
): Message[] {
  if (!runtimeNotices.length) return steps.slice(from);
  const out: Message[] = [];
  let noticeIndex = 0;
  while (noticeIndex < runtimeNotices.length && runtimeNotices[noticeIndex]!.afterStep < from) noticeIndex++;
  for (let stepIndex = from; stepIndex <= steps.length; stepIndex++) {
    while (noticeIndex < runtimeNotices.length && runtimeNotices[noticeIndex]!.afterStep === stepIndex) {
      out.push(runtimeNotices[noticeIndex]!.message);
      noticeIndex++;
    }
    if (stepIndex < steps.length) out.push(steps[stepIndex]!);
  }
  return out;
}
