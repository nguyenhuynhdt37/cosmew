import {
  estimateTextTokens,
  estimateUtf8Tokens,
  type Message,
  type ModelRequest,
  type PromptCacheEconomics,
} from '@cosmew/contracts';
import {compactModelVisibleHistory, contextSize, truncateToolResults} from '../../context/builder';
import {planCachePrune, type CachePressureOnlyPolicy, type CachePrunePolicy} from '../../context/cache-pruning';
import type {RecallEntry} from '../../context/prune-recall';
import type {CacheObservationState} from '../cache-telemetry';
import type {TurnHost} from '../turn-types';
import {buildProjectedHistoryState, computePressureRecutLimit, type TruncationPolicy} from './projection-policy';
import {SessionProjections} from './session-projections';
import type {TokenBudgetAccountant} from './token-accounting';
import type {ArchiveLookup, ProjectedHistoryState, TurnProjectorContext} from './types';

/**
 * Quản lý các bản chiếu output tool chỉ dành cho model qua `SessionProjections` cấp hội thoại:
 * thay thế tỉa có nhận thức cache, cắt bớt khi áp lực ngữ cảnh cao, cổng kiểm tra truy xuất archive
 * và thu thập mục recall xuyên turn.
 */
export class ToolOutputProjections {
  private readonly store: SessionProjections;

  constructor(private readonly ctx: TurnProjectorContext) {
    this.store = ctx.host?.sessionProjections ?? new SessionProjections();
  }

  get hasProjections(): boolean {
    return this.store.hasActiveToolProjections;
  }

  hasRetrievalProjected(source: readonly Message[]): boolean {
    return this.store.hasRetrievalProjected(source);
  }

  /**
   * Thu thập tập `archiveId` thực sự còn đang bị chiếu ẩn trong `messages` sau khi đối chiếu cổng
   * quyền hiện hành (`archiveLookup` & `canReadSource`), dùng để lọc `AnchoredHistoryNotice` loại `prune_recall`.
   */
  resolveActiveArchivedIds(
    messages: readonly Message[],
    archiveLookup?: ArchiveLookup,
    canReadSource?: () => boolean,
  ): Set<string> {
    const active = new Set<string>();
    if (!this.store.hasActiveToolProjections) return active;
    const counts = new Map<string, number>();
    for (const message of messages) {
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const occurrence = counts.get(message.toolCallId) ?? 0;
      counts.set(message.toolCallId, occurrence + 1);
      if (!this.store.hasKnownToolCallId(message.toolCallId)) continue;
      const key = this.store.buildKey(message, occurrence);
      if (!key) continue;
      const projection = this.store.getActiveProjection(key);
      if (!projection) continue;
      if (
        (projection.archiveId && archiveLookup?.(message) !== projection.archiveId) ||
        (projection.requiresSourceRead && !canReadSource?.())
      ) {
        continue;
      }
      if (projection.archiveId) active.add(projection.archiveId);
    }
    return active;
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
    if (!this.store.hasActiveToolProjections) return history;
    // Khóa bền vững `(toolCallId, occurrence, toolName, sha256(content))` đảm bảo đối tượng phục hồi từ
    // SQLite giữ nguyên vết cắt xuyên turn mà vẫn không va chạm khi nội dung giống nhau hoặc call ID tái dùng.
    const counts = new Map<string, number>();
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]!;
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const occurrence = counts.get(message.toolCallId) ?? 0;
      counts.set(message.toolCallId, occurrence + 1);
      if (index < exactPrefixLength || !this.store.hasKnownToolCallId(message.toolCallId)) continue;
      const key = this.store.buildKey(message, occurrence);
      if (!key) continue;
      const projection = this.store.getActiveProjection(key);
      if (!projection) continue;
      if (
        (projection.archiveId && archiveLookup?.(message) !== projection.archiveId) ||
        (projection.requiresSourceRead && !canReadSource?.())
      ) {
        this.store.revokeToolProjection(key);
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
    if (params.cacheState !== 'absent' && params.economics && params.previousSample && safeArchiveId) {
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

    const targets = new Set<number>();
    for (const index of pruning.pruned.keys()) targets.add(index + exactPrefixLength);
    const keys = this.keysForTargets(params.source, targets);
    if (this.store.needsToolSweep) this.store.sweepToolProjections(params.source);

    let savedTokens = pruning.savedTokens;
    for (const [index, content] of [...pruning.pruned.entries()]) {
      const sourceIndex = index + exactPrefixLength;
      const message = params.source[sourceIndex]!;
      const key = keys.get(sourceIndex);
      if (!key) continue;
      if (!this.store.hasTruncated(key)) {
        const archiveId = safeArchiveId?.(message);
        if (!this.store.setPruned(key, {content, archiveId}, message.toolCallId)) {
          pruning.pruned.delete(index);
          pruning.messages[index] = projected.raw[sourceIndex]!;
          savedTokens -= Math.max(0, estimateTextTokens(message.content) - estimateTextTokens(content));
          continue;
        }
        if (archiveId) this.store.markRetrievalProjected(key, message.toolCallId);
      }
    }
    if (!pruning.pruned.size) return {pruning: undefined, projected};
    pruning.savedTokens = Math.max(0, savedTokens);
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

    const changedOffsets = new Set<number>();
    for (const [index, message] of truncated.entries()) {
      const offset = exactPrefixLength + index;
      if (message.content !== projected.raw[offset]!.content) changedOffsets.add(offset);
    }
    const keys = this.keysForTargets(params.source, changedOffsets);
    if (this.store.needsToolSweep) this.store.sweepToolProjections(params.source);

    for (const offset of changedOffsets) {
      const original = params.source[offset]!;
      const message = truncated[offset - exactPrefixLength]!;
      const key = keys.get(offset);
      if (!key) continue;
      const archiveId = params.safeArchiveId?.(original);
      const requiresSourceRead = params.safeArchiveId && !archiveId ? true : undefined;
      const stored = this.store.setTruncated(
        key,
        {content: message.content, archiveId, requiresSourceRead},
        original.toolCallId,
      );
      if (stored && (archiveId || requiresSourceRead)) {
        this.store.markRetrievalProjected(key, original.toolCallId);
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
    const hasProjections = this.hasProjections;
    if (ephemeral.size > 0 || hasProjections) {
      const counts = hasProjections ? new Map<string, number>() : undefined;
      for (let index = 0; index < source.length; index++) {
        const message = source[index]!;
        if (ephemeral.has(message)) runtimeNotices.add(index);
        if (counts && message.role === 'tool' && message.toolCallId) {
          const occurrence = counts.get(message.toolCallId) ?? 0;
          counts.set(message.toolCallId, occurrence + 1);
          if (!this.store.hasKnownToolCallId(message.toolCallId)) continue;
          const key = this.store.buildKey(message, occurrence);
          const projection = key ? this.store.getActiveProjection(key) : undefined;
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
    if (!this.hasProjections) return entries;
    const counts = new Map<string, number>();
    for (let index = 0; index < source.length; index++) {
      const message = source[index]!;
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const occurrence = counts.get(message.toolCallId) ?? 0;
      counts.set(message.toolCallId, occurrence + 1);
      if (index < exactPrefixLength || !this.store.hasKnownToolCallId(message.toolCallId)) continue;
      const key = this.store.buildKey(message, occurrence);
      if (!key) continue;
      const projection = this.store.getActiveProjection(key);
      if (!projection?.archiveId || history[index]?.content !== projection.content) continue;
      entries.push({index, message, archiveId: projection.archiveId, key});
    }
    return entries;
  }

  private keysForTargets(messages: readonly Message[], targets: ReadonlySet<number>): Map<number, string> {
    const keys = new Map<number, string>();
    if (!targets.size) return keys;
    const counts = new Map<string, number>();
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]!;
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const occurrence = counts.get(message.toolCallId) ?? 0;
      counts.set(message.toolCallId, occurrence + 1);
      if (!targets.has(index)) continue;
      const key = this.store.buildKey(message, occurrence);
      if (key) keys.set(index, key);
    }
    return keys;
  }
}
