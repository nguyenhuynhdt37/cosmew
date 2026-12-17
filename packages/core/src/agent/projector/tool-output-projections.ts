import {estimateUtf8Tokens, type Message, type ModelRequest, type PromptCacheEconomics} from '@cosmew/contracts';
import {compactModelVisibleHistory, contextSize, truncateToolResults} from '../../context/builder';
import {planCachePrune, type CachePressureOnlyPolicy, type CachePrunePolicy} from '../../context/cache-pruning';
import type {RecallEntry} from '../../context/prune-recall';
import type {CacheObservationState} from '../cache-telemetry';
import type {TurnHost} from '../turn-types';
import {buildProjectedHistoryState, computePressureRecutLimit, type TruncationPolicy} from './projection-policy';
import type {TokenBudgetAccountant} from './token-accounting';
import type {ArchiveLookup, ProjectedHistoryState, ToolOutputProjection, TurnProjectorContext} from './types';

/**
 * Quản lý các bản chiếu output tool chỉ dành cho model trong một turn: thay thế tỉa có nhận thức cache,
 * cắt bớt khi áp lực ngữ cảnh cao, cổng kiểm tra khả năng truy xuất archive và tìm mục recall.
 */
export class ToolOutputProjections {
  /** Các bản thay thế chỉ dành cho model được giữ ổn định sau mỗi lượt tỉa. */
  private readonly prunedToolOutputs = new WeakMap<Message, ToolOutputProjection>();
  /** Bản ghi đè chỉ dành cho model đối với kết quả tool bị cắt khi áp lực ngữ cảnh tăng. */
  private readonly truncatedToolOutputs = new WeakMap<Message, ToolOutputProjection>();
  /** Compaction vẫn cần kết quả gốc ngay cả khi bản chiếu phụ thuộc truy xuất đã bị huỷ. */
  private readonly retrievalProjectedOutputs = new WeakSet<Message>();
  /** Bằng true ngay khi có bất kỳ bản chiếu output tool nào được ghi nhận trong turn này. */
  private _hasProjections = false;

  constructor(private readonly ctx: TurnProjectorContext) {}

  get hasProjections(): boolean {
    return this._hasProjections;
  }

  hasRetrievalProjected(source: readonly Message[]): boolean {
    return source.some(message => this.retrievalProjectedOutputs.has(message));
  }

  applyModelVisible(
    messages: Message[],
    exactPrefixLength = 0,
    archiveLookup?: ArchiveLookup,
    canReadSource?: () => boolean,
  ): Message[] {
    const history = exactPrefixLength
      ? [
          ...messages.slice(0, exactPrefixLength).map(message => ({...message})),
          ...compactModelVisibleHistory(messages.slice(exactPrefixLength)),
        ]
      : compactModelVisibleHistory(messages);
    if (!this._hasProjections) return history;
    // normalizeHistory giữ nguyên đối tượng message tool thực tế qua các vòng. Dùng định danh của chúng
    // để nội dung giống nhau hoặc call ID tái dùng ở vòng khác không kế thừa nhầm vết cắt.
    for (let index = exactPrefixLength; index < messages.length; index++) {
      const message = messages[index]!;
      const projection = this.prunedToolOutputs.get(message) ?? this.truncatedToolOutputs.get(message);
      if (!projection) continue;
      if (
        (projection.archiveId && archiveLookup?.(message) !== projection.archiveId) ||
        (projection.requiresSourceRead && !canReadSource?.())
      ) {
        this.prunedToolOutputs.delete(message);
        this.truncatedToolOutputs.delete(message);
        continue;
      }
      history[index]!.content = projection.content;
    }
    return history;
  }

  applyCachePrune(params: {
    source: readonly Message[];
    projected: ProjectedHistoryState;
    exactPrefixLength: number;
    round: number;
    withdrawTools: boolean;
    cacheState: CacheObservationState;
    previousSample: ReturnType<TurnHost['cacheTracker']['lastSample']>;
    economics: PromptCacheEconomics | undefined;
    offeredTokens: number;
    initialGuidanceTokens: number;
    safeArchiveId: ArchiveLookup | undefined;
    pinned: ((message: Message) => boolean) | undefined;
    accountant: TokenBudgetAccountant;
    updateProjection: (raw: Message[], exactPrefixLength: number) => ProjectedHistoryState;
  }) {
    const {ctx} = this;
    const {projected, exactPrefixLength, accountant, safeArchiveId} = params;
    if (ctx.flags.cacheAwarePrune && params.cacheState !== 'absent' && !safeArchiveId) {
      return {pruning: undefined, projected};
    }
    const inputTokens = accountant.calibratedMeasure(
      projected.tokens + params.offeredTokens + params.initialGuidanceTokens,
      params.round,
    );
    let policy: CachePrunePolicy | CachePressureOnlyPolicy | undefined;
    if (params.economics && params.previousSample && safeArchiveId) {
      const prevSample = params.previousSample;
      policy = {
        economics: params.economics,
        usableWindow: accountant.usableWindow,
        inputTokens,
        previousInputTokens: prevSample.inputTokens,
        elapsedMs: Math.max(0, Date.now() - prevSample.sampledAt),
        remainingRounds: params.withdrawTools
          ? 0
          : Math.min(
              Math.max(1, Math.min(8, params.round)),
              (ctx.budget.maxSteps ?? Infinity) - params.round,
              (ctx.budget.maxToolCalls ?? Infinity) - ctx.tools.executed,
            ),
        unchangedPrefixTokens: index => {
          const rawPrefix =
            accountant.estimate(projected.messages.slice(0, exactPrefixLength + index)) +
            params.offeredTokens +
            params.initialGuidanceTokens;
          // Hiệu chỉnh cùng thang đo với `previousInputTokens` theo tỷ lệ của lần lấy mẫu trước,
          // tránh gọi trực tiếp `calibratedMeasure` (vốn kẹp cận dưới ở tổng `lastInput + lastOutput`).
          return prevSample.estimate > 0
            ? Math.min(prevSample.inputTokens, Math.ceil(prevSample.inputTokens * (rawPrefix / prevSample.estimate)))
            : rawPrefix;
        },
        archiveId: safeArchiveId,
      };
    } else if (ctx.flags.cacheAwarePrune && params.cacheState !== 'absent' && safeArchiveId) {
      policy = {
        pressureOnly: true,
        usableWindow: accountant.usableWindow,
        inputTokens,
        archiveId: safeArchiveId,
      };
    }
    const pruning = planCachePrune(projected.raw.slice(exactPrefixLength), policy, params.pinned, safeArchiveId);
    if (!pruning) return {pruning: undefined, projected};

    this._hasProjections = true;
    for (const [index, content] of pruning.pruned) {
      const message = params.source[index + exactPrefixLength]!;
      if (!this.truncatedToolOutputs.has(message)) {
        const archiveId = safeArchiveId?.(message);
        if (archiveId) this.retrievalProjectedOutputs.add(message);
        this.prunedToolOutputs.set(message, {content, archiveId});
      }
    }
    const nextRaw = exactPrefixLength
      ? [...projected.raw.slice(0, exactPrefixLength), ...pruning.messages]
      : pruning.messages;
    accountant.resetMeasuredPrefix();
    return {pruning, projected: params.updateProjection(nextRaw, exactPrefixLength)};
  }

  applyPressureRecut(params: {
    recoveringOverflow: boolean;
    compactThreshold: number;
    projected: ProjectedHistoryState;
    source: readonly Message[];
    exactPrefixLength: number;
    offeredSchemas: ModelRequest['tools'];
    measuredInstructions: string;
    measuredInstructionsTokens: number;
    offeredTokens: number;
    policy: TruncationPolicy;
    safeArchiveId: ArchiveLookup | undefined;
    accountant: TokenBudgetAccountant;
  }): ProjectedHistoryState {
    const {ctx} = this;
    const readVisibility = ctx.flags.readElision ? ctx.host.readVisibility : undefined;
    const {projected, exactPrefixLength, accountant, policy} = params;
    const window = accountant.usableWindow;
    const suffix = projected.raw.slice(exactPrefixLength);
    const limit = computePressureRecutLimit({
      recoveringOverflow: params.recoveringOverflow,
      compactThreshold: params.compactThreshold,
      raw: projected.raw,
      suffix,
      exactPrefixLength,
      offeredSchemas: params.offeredSchemas,
      measuredInstructions: params.measuredInstructions,
      policy,
      accountant,
    });
    const recut = (eligible: TruncationPolicy['canTruncateWithReadPins']) => {
      const truncated = truncateToolResults(suffix, limit, eligible);
      const combined = exactPrefixLength ? [...projected.raw.slice(0, exactPrefixLength), ...truncated] : truncated;
      const reads = readVisibility?.project(combined, exactPrefixLength);
      const size = contextSize(reads?.messages ?? combined, accountant.replayProfile);
      return {truncated, combined, reads, size, reduced: estimateUtf8Tokens(size.bytes) + size.media};
    };
    let {truncated, combined, reads: recutReads, size: recutSize, reduced} = recut(policy.canTruncateWithReadPins);
    // Nếu việc ghim làm cạn cửa sổ, cho phép cắt bình thường. Thông báo phụ thuộc của nó
    // sẽ fallback về trang gốc đã cấp quyền hoặc bản cắt ngữ cảnh thông thường.
    if (
      policy.readPins?.size &&
      Math.min(reduced, projected.tokens) + params.offeredTokens + params.measuredInstructionsTokens >= window
    ) {
      const fallback = recut(policy.basePinned ? policy.canTruncate : undefined);
      if (fallback.reduced < reduced) ({truncated, combined, reads: recutReads, size: recutSize, reduced} = fallback);
    }
    if (reduced >= projected.tokens) return projected;

    this._hasProjections = true;
    for (const [index, message] of truncated.entries()) {
      const offset = exactPrefixLength + index;
      if (message.content !== projected.raw[offset]!.content) {
        const original = params.source[offset]!;
        const archiveId = params.safeArchiveId?.(original);
        const requiresSourceRead = params.safeArchiveId && !archiveId ? true : undefined;
        if (archiveId || requiresSourceRead) this.retrievalProjectedOutputs.add(original);
        this.truncatedToolOutputs.set(original, {content: message.content, archiveId, requiresSourceRead});
      }
    }
    // Mức dùng của provider phản ánh request lớn hơn nên không còn là cận dưới nữa.
    accountant.resetMeasuredPrefix();
    return buildProjectedHistoryState(readVisibility, accountant.replayProfile, combined, exactPrefixLength, {
      reads: recutReads,
      size: recutSize,
      tokens: reduced,
    });
  }

  collectCacheMetadata(
    source: readonly Message[],
    history: readonly Message[],
    ephemeral: ReadonlySet<Message>,
    exactPrefixLength: number,
    forkedArchiveOutputIds: readonly string[] | undefined,
  ): {runtimeNotices: Set<number>; prunedHistory: Set<number>; archiveOutputIds: Set<string>} {
    const runtimeNotices = new Set<number>();
    const prunedHistory = new Set<number>();
    const archiveOutputIds = new Set(exactPrefixLength ? forkedArchiveOutputIds : undefined);
    if (ephemeral.size > 0 || this._hasProjections) {
      for (let index = 0; index < source.length; index++) {
        const message = source[index]!;
        if (ephemeral.has(message)) runtimeNotices.add(index);
        if (this._hasProjections) {
          const projection = this.prunedToolOutputs.get(message) ?? this.truncatedToolOutputs.get(message);
          if (projection) {
            prunedHistory.add(index);
            if (projection.archiveId && history[index]?.content === projection.content) {
              archiveOutputIds.add(projection.archiveId);
            }
          }
        }
      }
    }
    return {runtimeNotices, prunedHistory, archiveOutputIds};
  }

  collectRecallEntries(
    source: readonly Message[],
    history: readonly Message[],
    exactPrefixLength: number,
  ): RecallEntry[] {
    const entries: RecallEntry[] = [];
    for (let index = exactPrefixLength; index < source.length; index++) {
      const message = source[index]!;
      const projection = this.prunedToolOutputs.get(message) ?? this.truncatedToolOutputs.get(message);
      if (!projection?.archiveId || history[index]?.content !== projection.content) continue;
      entries.push({index, message, archiveId: projection.archiveId});
    }
    return entries;
  }
}
