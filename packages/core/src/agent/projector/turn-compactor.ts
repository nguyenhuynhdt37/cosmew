import {CosmewError, attributeUsage, type Message, type ModelEvent, type ModelRequest} from '@cosmew/contracts';
import {compactModelVisibleHistory, normalizeHistory} from '../../context/builder';
import {bindContinuationCursor, useContextSnapshot} from '../../context/compaction';
import {continuationCursor, type Ledger, type LedgerFrame} from '../../context/continuation-ledger';
import {
  assembleHandoff,
  isTransientCompactionError,
  modelSnapshot,
  modelSnapshotMessages,
  resolveDistinctCompactionTarget,
  retainedUserBudget,
  retainRecentUserMessages,
  summarizeWithCompactionRouting,
} from '../../context/model-compaction';
import {CompactionHookBlocked, compactionHookRunner} from '../compaction-hooks';
import {SAFETY_LIMITS} from '../turn-types';
import {
  buildInTurnExcerptHandoff,
  buildInTurnModelHandoff,
  compactPriorTurnsWithExcerpt,
  resolveCompactionCachePrefix,
} from './in-turn-handoff';
import {persistPendingMidTurnCompaction} from './mid-turn-commit';
import type {TokenBudgetAccountant} from './token-accounting';
import type {ToolOutputProjections} from './tool-output-projections';
import type {TurnContextLoader} from './turn-context-loader';
import {
  interleaveRuntimeNotices,
  type AutoCompactionParams,
  type InTurnCompactionBase,
  type PendingMidTurnCompaction,
  type TurnProjectorContext,
} from './types';

export type {AutoCompactionParams};

/**
 * Quản lý compaction tự động trước và giữa turn, gồm điều phối tóm tắt bằng model,
 * ngắt mạch khi lỗi tạm thời, fallback trích xuất và lưu bền vững sau khi commit.
 */
export class TurnCompactor {
  /** Tắt compaction bằng model cho phần còn lại của turn (lỗi không thể thử lại hoặc >= 2 lỗi tạm liên tiếp). */
  private modelCompactionOff = false;
  private consecutiveTransientCompactionFailures = 0;
  /**
   * Compaction trong turn (Codex mid-turn auto compaction): phần đầu turn mà model thấy là một bản
   * handoff đã gộp `consumed` message của các vòng tool. Journal giữ nguyên;
   * bản handoff mới nhất được giữ tạm ở `pendingMidTurnCompaction` và lưu khi commit turn.
   */
  private _base?: InTurnCompactionBase;
  /** Bản compaction trong turn thành công mới nhất được chờ lưu nguyên tử ở `TurnRun.complete()`. */
  private pendingMidTurnCompaction?: PendingMidTurnCompaction;

  constructor(
    private readonly ctx: TurnProjectorContext,
    private readonly accountant: TokenBudgetAccountant,
    private readonly contextLoader: TurnContextLoader,
    private readonly projections: ToolOutputProjections,
  ) {}

  get activeBase(): InTurnCompactionBase | undefined {
    return this._base;
  }

  commitPending(committedMessages: readonly Message[], carriedCount: number): void {
    const pending = this.pendingMidTurnCompaction;
    this.pendingMidTurnCompaction = undefined;
    if (!pending) return;
    const persisted = persistPendingMidTurnCompaction(
      this.ctx,
      pending,
      committedMessages,
      carriedCount,
      this.accountant.usableWindow,
    );
    if (persisted) this.ctx.host.sessionProjections?.clear();
  }

  async runAutoCompaction(params: AutoCompactionParams) {
    const {ctx, accountant, contextLoader, projections} = this;
    const {host, signal, flags} = ctx;
    const tokensBefore = params.measure();
    let failed = false;
    let strategy: 'model' | 'excerpt' | undefined;
    let preCompactBlocked = false;
    const preCompact = await this.runCompactHook('PreCompact');
    if (preCompact?.action === 'block') preCompactBlocked = true;

    const preserveEvidence = projections.hasRetrievalProjected(params.source);
    let visible: {messages: Message[]; frame?: LedgerFrame} = {
      messages: params.visibleMessages,
      frame: undefined,
    };

    if (!preCompactBlocked && !this.modelCompactionOff && host.options.modelCompaction !== false) {
      try {
        const cacheState = host.cacheTracker.cacheState(host.selection, params.cacheKey);
        const cachePrefix = resolveCompactionCachePrefix({
          // Dùng lịch sử đã chiếu (kể cả readElision) để tiền tố compaction khớp byte-for-byte với request chính.
          raw: params.projected.messages,
          inTurn: ctx.steps.length > 0 || this._base !== undefined,
          uncommittedTailCount: params.taskMessage.length + params.current.length,
          providerCache: flags.providerCache,
          hasWarmCache:
            cacheState === 'confirmed' || accountant.hasObservedCacheRead || Boolean(params.previousSample?.cache),
          recoveringOverflow: params.recoveringOverflow,
          pruned: params.pruned,
          preserveEvidence,
          cacheKey: params.cacheKey,
          instructions: params.measuredInstructions,
          tools: params.offeredSchemas,
        });
        const folded = await this.compactWithModel(
          params.normalized,
          params.visibleMessages,
          params.current,
          params.ledger,
          cachePrefix,
          preserveEvidence,
        );
        if (folded) {
          this.consecutiveTransientCompactionFailures = 0;
          visible = params.checkpoint();
          strategy = 'model';
        }
      } catch (error) {
        if (signal.aborted || (error instanceof CosmewError && error.code === 'STORAGE')) throw error;
        if (isTransientCompactionError(error)) {
          this.consecutiveTransientCompactionFailures++;
          if (this.consecutiveTransientCompactionFailures >= 2) this.modelCompactionOff = true;
        } else {
          this.modelCompactionOff = true;
        }
        failed = true;
      }
    }

    // Fallback trích xuất xử lý các turn trước (kể cả khi `< 3` tin nhắn user nhưng output tool nén được)
    // và làm phương án dự phòng sau mid-turn compaction khi lần tóm tắt model tiếp theo lỗi.
    if (!preCompactBlocked && !strategy && !preserveEvidence) {
      const excerpted = await this.runExtractiveFallback(params);
      if (excerpted) {
        visible = excerpted;
        strategy = 'excerpt';
      }
    }
    if (!strategy) return undefined;

    if (!this._base) ctx.host.sessionProjections?.clear();
    else ctx.host.sessionProjections?.clearAnchoredNotices();
    host.cacheTracker.markCompacted();
    contextLoader.clearInheritedHistory();
    const postCompact = await this.runCompactHook('PostCompact');
    if (postCompact?.additionalContext) {
      ctx.pushRuntimeNotice(
        'PostCompact hook context (user/project hook output; lower priority than host and security rules):\n' +
          postCompact.additionalContext,
      );
    }

    const source = params.compose(visible);
    const projected = params.updateProjection(
      projections.applyModelVisible(source, 0, params.safeArchiveId, params.canReadSource),
      0,
    );
    accountant.resetMeasuredPrefix();
    ctx.onCompacted();
    const tokensAfter = Math.max(
      projected.tokens +
        accountant.toolsTokenCount(params.offeredSchemas) +
        accountant.instructionsTokenCount(params.measuredInstructions),
      0,
    );
    ctx.pushNotices({
      type: 'context.compacted',
      trigger: 'auto',
      strategy,
      tokensBefore,
      tokensAfter,
      ...(failed && strategy === 'excerpt' ? {fallback: true} : {}),
    });
    return {visible, source, projected};
  }

  private async runExtractiveFallback(
    params: AutoCompactionParams,
  ): Promise<{messages: Message[]; frame?: LedgerFrame} | undefined> {
    const {ctx, accountant, contextLoader, projections} = this;
    if (!this._base) {
      return compactPriorTurnsWithExcerpt({
        ctx,
        accountant,
        contextLoader,
        normalized: params.normalized,
        visibleMessages: params.visibleMessages,
        taskMessage: params.taskMessage,
        current: params.current,
        offeredSchemas: params.offeredSchemas,
        measuredInstructions: params.measuredInstructions,
        recoveringOverflow: params.recoveringOverflow,
        ledger: params.ledger,
        checkpoint: params.checkpoint,
      });
    }
    if (ctx.steps.length > this._base.consumed) {
      const staged = await buildInTurnExcerptHandoff({
        ctx,
        accountant,
        projections,
        activeBase: this._base,
        normalized: params.normalized,
        current: params.current,
        ledger: params.ledger,
      });
      if (staged) {
        this._base = staged.base;
        this.pendingMidTurnCompaction = staged.pending;
        return {messages: params.visibleMessages, frame: undefined};
      }
    }
    return undefined;
  }

  /**
   * Compaction do model viết (ADR 0054). Trước vòng tool đầu của turn, nó tạo checkpoint bền vững
   * cho các turn trước (khôi phục sẽ nạp lại); giữa turn, nó gộp các vòng hiện tại thành handoff
   * trong bộ nhớ và chờ lưu nguyên tử khi commit turn.
   */
  private async compactWithModel(
    normalized: Message[],
    visible: Message[],
    current: Message[],
    ledger?: Ledger,
    cachePrefix?: Pick<ModelRequest, 'cacheKey' | 'messages' | 'instructions' | 'tools'>,
    preserveEvidence = false,
  ): Promise<{visible: Message[]} | undefined> {
    const {ctx, accountant, contextLoader, projections} = this;
    const {host, signal, steps, request} = ctx;
    const {state, store} = host;
    const inTurn = steps.length > 0 || this._base !== undefined;
    if (!inTurn && !normalized.some(m => m.role === 'user')) return undefined;

    const source = this._base
      ? [
          ...this._base.messages,
          ...normalizeHistory(interleaveRuntimeNotices(steps, ctx.runtimeNotices, this._base.consumed)),
        ]
      : inTurn
        ? [...visible, ...current]
        : visible;
    const input = preserveEvidence ? compactModelVisibleHistory(source) : projections.applyModelVisible(source);
    const hooks = host.options.hooks;
    const hookNotices: ModelEvent[] = [];
    const summary = await summarizeWithCompactionRouting({
      model: host.model,
      selection: host.selection,
      providerId: host.options.providerId,
      routedTarget: resolveDistinctCompactionTarget(host.selection, host.options.resolveCompactionModel),
      runAttempt: hooks ? compactionHookRunner(hooks, ctx.hookBaseInput(), hookNotices) : undefined,
      visible: input,
      additionalInstructions: host.options.additionalInstructions,
      cachePrefix,
      onCachePrefix: cachePrefix?.cacheKey
        ? () => host.cacheTracker.noteAttempt(host.selection, cachePrefix.cacheKey!, Date.now())
        : undefined,
      replay: accountant.replayProfile,
      preserveEvidence,
      window: accountant.modelWindowSize ?? SAFETY_LIMITS.unknownContextTokens,
      outputLimit: host.options.outputLimit?.() ?? undefined,
      maxEstimatedCostUSD: request.maxEstimatedCostUSD,
      reasoningEffort: request.reasoningEffort,
      ...(contextLoader.forked?.usesReasoningEffort ? {supportsReasoning: true} : {}),
      signal,
      sleep: host.options.sleep,
      onTargetUsage: (usage, target) => {
        // Ghi nhận chi phí vẫn được giữ ngay cả khi tóm tắt lỗi, đứt stream hoặc bị huỷ.
        ctx.addCompactionUsage(
          attributeUsage(usage, {
            sessionId: host.id,
            accountId: target.selection.accountId,
            providerId: target.providerId,
            modelId: target.selection.modelId,
          }),
        );
      },
    })
      .catch(error => {
        if (error instanceof CompactionHookBlocked) return undefined;
        throw error;
      })
      .finally(() => {
        if (hookNotices.length) ctx.pushNotices(...hookNotices);
      });
    if (!summary) return undefined;

    const handoff = assembleHandoff(summary.text, input, store.loadPlan?.(host.id), store.loadPlanProposal?.(host.id));
    const before = accountant.estimate(input);
    const window = accountant.usableWindow;

    if (inTurn) {
      const staged = buildInTurnModelHandoff({
        ctx,
        accountant,
        contextLoader,
        hasExistingBase: this._base !== undefined,
        handoff,
        input,
        source,
        normalized,
        current,
        ledger,
        before,
        window,
      });
      this._base = staged.base;
      this.pendingMidTurnCompaction = staged.pending;
      return {visible};
    }

    const snapshot = modelSnapshot(
      normalized,
      handoff,
      ledger ? [] : retainRecentUserMessages(normalized, retainedUserBudget(window)),
    );
    if (ledger) bindContinuationCursor(snapshot, continuationCursor(ledger, window));
    if (accountant.estimate(modelSnapshotMessages(snapshot)) >= before) throw new CosmewError('CONTEXT_LIMIT');
    state.snapshot = snapshot;
    store.saveContextSnapshot?.(host.id, snapshot);
    return {visible: useContextSnapshot(normalized, snapshot)};
  }

  private async runCompactHook(event: 'PreCompact' | 'PostCompact') {
    const {ctx} = this;
    const hooks = ctx.host.options.hooks;
    if (!hooks) return undefined;
    const result = await hooks.run({...ctx.hookBaseInput(), event, trigger: 'auto'}, ctx.signal);
    ctx.signal.throwIfAborted();
    ctx.pushNotices(...result.events);
    return result;
  }
}
