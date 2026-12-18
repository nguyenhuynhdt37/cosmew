import type {Message} from '@cosmew/contracts';
import {normalizeHistory} from '../context/builder';
import {deriveContinuationLedger, type LedgerFrame} from '../context/continuation-ledger';
import {autoCompactThreshold} from '../context/model-compaction';
import {
  assemblePreparedRequest,
  assertLedgerRequirementsFit,
  enforceContextBudgetAndReserve,
  hostInstructions,
  resolveFinalHeader,
  resolveOfferedSchemas,
  resolveToolOffers,
} from './projector/header-policy';
import {TurnTrailingNotices} from './projector/post-append-notices';
import {
  buildProjectedHistoryState,
  buildTruncationPolicy,
  createPruningArchiveLookup,
} from './projector/projection-policy';
import {interleavePriorNotices, recordTurnAnchoredNotices} from './projector/session-projections';
import {TokenBudgetAccountant} from './projector/token-accounting';
import {ToolOutputProjections} from './projector/tool-output-projections';
import {TurnCompactor} from './projector/turn-compactor';
import {TurnContextLoader} from './projector/turn-context-loader';
import {interleaveRuntimeNotices, type ProjectedHistoryState, type TurnProjectorContext} from './projector/types';
import {requestInstructions} from './request-context';
import type {PreparedRequest, TurnToolHeader} from './turn-types';

export type {ProjectedHistoryState, TurnProjectorContext};

/**
 * Dựng từng request model giữ ổn định tiền tố KV-cache qua 5 module miền:
 * `TokenBudgetAccountant`, `TurnContextLoader`, `ToolOutputProjections`, `TurnCompactor`
 * và `TurnTrailingNotices`.
 */
export class TurnProjector {
  private readonly accountant: TokenBudgetAccountant;
  private readonly contextLoader: TurnContextLoader;
  private readonly projections: ToolOutputProjections;
  private readonly compactor: TurnCompactor;
  private readonly trailingNotices: TurnTrailingNotices;

  /** Header lấy mẫu gần nhất kèm tool thực thi, giữ lại cho phản hồi cuối không dùng tool. */
  private toolHeader?: TurnToolHeader;
  /** Khi tool schema chiếm gần hết cửa sổ nhỏ, giữ hướng dẫn host ngắn gọn. */
  private compactGuidance = false;
  /** Mốc `priorVisible` và revision snapshot đầu turn để neo notice bền vững sau khi turn hoàn tất. */
  private lastPriorVisibleLength?: number;
  private lastSnapshotThroughRevision = 0;

  constructor(private readonly ctx: TurnProjectorContext) {
    this.accountant = new TokenBudgetAccountant(ctx.request.maxOutputTokens);
    this.contextLoader = new TurnContextLoader(ctx);
    this.projections = new ToolOutputProjections(ctx);
    this.compactor = new TurnCompactor(ctx, this.accountant, this.contextLoader, this.projections);
    this.trailingNotices = new TurnTrailingNotices(ctx, this.accountant);
  }

  get maxOutputTokenLimit(): number | undefined {
    return this.accountant.maxOutputTokenLimit;
  }

  get modelWindowSize(): number | null {
    return this.accountant.modelWindowSize;
  }

  get usableWindow(): number {
    return this.accountant.usableWindow;
  }

  noteMeasuredUsage(
    inputTokens: number | null | undefined,
    outputTokens: number | null | undefined,
    cacheReadTokens?: number | null,
  ): void {
    this.accountant.noteMeasuredUsage(inputTokens, outputTokens, cacheReadTokens);
  }

  noteToolHeader(header: TurnToolHeader): void {
    this.toolHeader = header;
  }

  estimate(value: unknown): number {
    return this.accountant.estimate(value);
  }

  /** Ghi nhận checkpoint khôi phục, ngữ cảnh dự án, tiền tố fork và skill/hook cấp turn. */
  async initializeContext(recoveryNeeded: boolean, userIsSynthetic: boolean): Promise<{promptHookBlocked?: string}> {
    const result = await this.contextLoader.initialize(recoveryNeeded, userIsSynthetic);
    const {host} = this.ctx;
    this.accountant.initializeLimits(host.options.contextLimit?.(), host.options.outputLimit?.());
    return result;
  }

  /**
   * Lưu bền vững bản compaction trong turn mới nhất sau khi turn đã commit.
   * Chỉ gọi từ `TurnRun.complete()` sau `store.complete(...)`, không gọi khi lỗi hoặc huỷ.
   */
  commitMidTurnCompaction(committedMessages: readonly Message[], carriedCount: number): void {
    this.compactor.commitPending(committedMessages, carriedCount);
  }

  /**
   * Lưu các thông báo neo lịch sử (`integrity`, `prune_recall`, `lesson`) của turn vừa hoàn tất
   * vào `SessionProjections` cấp hội thoại. Chỉ gọi từ `TurnSettlement.complete()` sau khi turn
   * đã commit xong; bỏ qua nếu turn có mid-turn compaction đã thay thế nền lịch sử.
   */
  commitTurnProjections(carriedCount: number): void {
    const sessionProjections = this.ctx.host.sessionProjections;
    if (!sessionProjections || this.compactor.activeBase !== undefined || this.lastPriorVisibleLength === undefined) {
      return;
    }
    recordTurnAnchoredNotices({
      sessionProjections,
      user: this.ctx.user,
      steps: this.ctx.steps,
      runtimeNotices: this.ctx.runtimeNotices,
      priorVisibleLength: this.lastPriorVisibleLength,
      carriedCount,
      snapshotThroughRevision: this.lastSnapshotThroughRevision,
    });
  }

  /**
   * Cửa sổ ngữ cảnh (ADR 0030): lấy mức lớn hơn giữa input đo ở vòng trước và ước lượng an toàn.
   * Gần giới hạn, model trả lời không dùng tool; vượt ngưỡng thì turn báo lỗi trung thực.
   * Lịch sử bền vững giữ nguyên; các checkpoint hiển thị cho model đều tường minh.
   */
  async prepareRequest(round: number, recoveringOverflow: boolean): Promise<PreparedRequest> {
    const {ctx, accountant, contextLoader, projections, compactor, trailingNotices} = this;
    const {host, tools, flags, lessons} = ctx;
    const window = accountant.usableWindow;
    const recovery = host.store.recover?.(host.id);
    const ledger = recovery && deriveContinuationLedger(recovery, Infinity, ctx.deliveredSteering);
    if (recovery && ledger && lessons && !host.options.analysisOnly?.()) {
      lessons.update(recovery, ledger);
      ctx.pushNotices(...lessons.drainNotices());
    }

    const withdrawTools = ctx.getStop() !== undefined;
    await contextLoader.ensureForkArchives(!withdrawTools, () => {
      this.toolHeader = undefined;
      accountant.resetMeasuredPrefix();
    });
    let cacheKey = contextLoader.forkArchiveUnavailable ? host.id : host.options.cacheKey?.() || host.id;
    const previousSample = host.cacheTracker.lastSample(host.selection, cacheKey);
    if (flags.cacheAwarePrune) {
      accountant.setReplayProfile(previousSample?.replay ?? {...host.selection, replayReasoning: false});
    }
    const offerState = resolveToolOffers(ctx, contextLoader, this.toolHeader, withdrawTools);
    const safeArchiveId = flags.cacheAwarePrune
      ? createPruningArchiveLookup(ctx, recovery, !withdrawTools && offerState.liveNames.has('tool_output'))
      : undefined;
    let sourceReadOffered: boolean | undefined;
    const canReadSource = () =>
      (sourceReadOffered ??=
        !withdrawTools &&
        offerState.liveNames.has('read') &&
        !!host.tools?.descriptors().some(tool => tool.name === 'read'));
    const normalized = contextLoader.normalizedDurableMessages();
    const taskMessage = contextLoader.initialRecoveryMessage;
    const ephemeral = new Set([...ctx.runtimeNotices.map(notice => notice.message), ...taskMessage]);
    const current = [
      ...contextLoader.openingRequestMessages(),
      ...normalizeHistory(interleaveRuntimeNotices(ctx.steps, ctx.runtimeNotices, 0), ephemeral),
    ];
    const checkpoint = () => contextLoader.resolvePriorVisible(normalized, recovery, ledger, window);
    const rawPriorVisible = contextLoader.inheritedHistory
      ? {messages: contextLoader.inheritedHistory.slice(contextLoader.projectMessages.length), frame: undefined}
      : checkpoint();
    let exactPrefixLength = contextLoader.inheritedHistory?.length ?? 0;
    let priorIntegrityFrames: LedgerFrame[] = [];
    let priorRecalledKeys = new Set<string>();
    let priorRecallMessages = new Set<Message>();
    let visible = rawPriorVisible;
    if (!contextLoader.inheritedHistory && !compactor.activeBase) {
      const snapshotRevision = host.state.snapshot?.throughRevision ?? 0;
      this.lastPriorVisibleLength = rawPriorVisible.messages.length;
      this.lastSnapshotThroughRevision = snapshotRevision;
      if (host.sessionProjections) {
        const activeArchivedIds = projections.resolveActiveArchivedIds(
          rawPriorVisible.messages,
          safeArchiveId,
          canReadSource,
        );
        const resolved = host.sessionProjections.resolveAnchoredNotices(
          rawPriorVisible.messages,
          snapshotRevision,
          activeArchivedIds,
        );
        if (resolved.length > 0) {
          const interleaved = interleavePriorNotices(rawPriorVisible.messages, resolved);
          visible = {messages: interleaved.messages, frame: rawPriorVisible.frame};
          for (const message of interleaved.ephemeral) ephemeral.add(message);
          priorIntegrityFrames = interleaved.integrityFrames;
          priorRecalledKeys = interleaved.recalledKeys;
          priorRecallMessages = interleaved.recallMessages;
        }
      }
    }
    const compose = (priorVisible = visible) =>
      contextLoader.composeSource(priorVisible, compactor.activeBase, current, ephemeral);
    const updateProjection = (raw: Message[], prefixLen: number) =>
      buildProjectedHistoryState(
        flags.readElision ? host.readVisibility : undefined,
        accountant.replayProfile,
        raw,
        prefixLen,
      );
    let source = compose();
    let projected = updateProjection(
      projections.applyModelVisible(source, exactPrefixLength, safeArchiveId, canReadSource),
      exactPrefixLength,
    );
    const offeredSchemas = resolveOfferedSchemas(offerState);
    const extra = offerState.cachedHeader
      ? offerState.cachedHeader.additionalInstructions
      : host.options.additionalInstructions?.();
    const baseInstructions = () =>
      offerState.cachedHeader?.instructions ??
      offerState.forked?.instructions ??
      hostInstructions(ctx, this.compactGuidance, offerState.guidanceNames);
    const guidance = () => requestInstructions(baseInstructions(), extra);
    const offeredTokens = accountant.toolsTokenCount(offeredSchemas);
    const initialGuidanceText = guidance();
    const initialGuidanceTokens = accountant.instructionsTokenCount(initialGuidanceText);

    const cacheState = flags.cacheAwarePrune ? host.cacheTracker.cacheState(host.selection, cacheKey) : 'absent';
    const economics = flags.cacheAwarePrune
      ? host.cacheTracker.effectiveEconomics(host.selection, cacheKey)
      : undefined;
    const truncationPolicy = buildTruncationPolicy({
      ctx,
      ledger,
      recoveringOverflow,
      firstProjection: projected.readProjection,
      economics,
      safeArchiveId,
      canReadSource,
    });
    const pruneStep = projections.applyCachePrune({
      source,
      projected,
      exactPrefixLength,
      round,
      withdrawTools,
      cacheState,
      previousSample,
      economics,
      offeredTokens,
      initialGuidanceTokens,
      safeArchiveId,
      pinned: truncationPolicy.pinned,
      accountant,
      updateProjection,
    });
    let pruning = pruneStep.pruning;
    projected = pruneStep.projected;

    // Giữ request đầu chạy được khi tool schema chiếm phần lớn cửa sổ model nhỏ.
    const requiredTokens = projected.tokens + offeredTokens;
    if (round === 0 && requiredTokens < window && requiredTokens + initialGuidanceTokens >= window) {
      this.compactGuidance = true;
    }
    const measuredInstructions = this.compactGuidance ? guidance() : initialGuidanceText;
    const measuredInstructionsTokens = accountant.instructionsTokenCount(measuredInstructions);
    const measure = () =>
      accountant.calibratedMeasure(projected.tokens + offeredTokens + measuredInstructionsTokens, round);

    assertLedgerRequirementsFit({
      ctx,
      ledger,
      raw: projected.raw,
      frame: compactor.activeBase?.frame ?? visible.frame,
      recordedFrames: [...priorIntegrityFrames, ...trailingNotices.recordedIntegrityFrames],
      usableWindow: window,
    });

    const compactThreshold = autoCompactThreshold(window);
    if ((recoveringOverflow || measure() >= compactThreshold) && host.options.autoCompact?.() !== false) {
      const compacted = await compactor.runAutoCompaction({
        measure,
        recoveringOverflow,
        normalized,
        visibleMessages: rawPriorVisible.messages,
        current,
        ledger,
        source,
        projected,
        pruned: !!pruning,
        cacheKey,
        previousSample,
        measuredInstructions,
        offeredSchemas,
        taskMessage,
        checkpoint,
        compose,
        updateProjection,
        safeArchiveId,
        canReadSource,
      });
      if (compacted) {
        ({visible, source, projected} = compacted);
        exactPrefixLength = 0;
        priorIntegrityFrames = [];
        priorRecalledKeys = new Set();
        priorRecallMessages = new Set();
        if (!compactor.activeBase) {
          this.lastPriorVisibleLength = visible.messages.length;
          this.lastSnapshotThroughRevision = host.state.snapshot?.throughRevision ?? 0;
        } else {
          this.lastPriorVisibleLength = undefined;
        }
      }
    }

    if (recoveringOverflow || measure() >= compactThreshold) {
      projected = projections.applyPressureRecut({
        recoveringOverflow,
        compactThreshold,
        projected,
        source,
        exactPrefixLength,
        offeredSchemas,
        measuredInstructions,
        measuredInstructionsTokens,
        offeredTokens,
        policy: truncationPolicy,
        safeArchiveId,
        accountant,
      });
    }

    enforceContextBudgetAndReserve(ctx, window, measure(), compactThreshold, round);

    const toolsWithdrawn = withdrawTools || ctx.getStop() !== undefined;
    if (toolsWithdrawn) {
      const restoreInherited = contextLoader.inheritedHistory && contextLoader.forked?.archiveOutputIds?.length;
      if (restoreInherited) {
        await contextLoader.restoreForkHistory();
        this.toolHeader = undefined;
        accountant.resetMeasuredPrefix();
        cacheKey = host.id;
        visible = checkpoint();
        exactPrefixLength = 0;
        source = compose();
        if (!compactor.activeBase) {
          this.lastPriorVisibleLength = visible.messages.length;
          this.lastSnapshotThroughRevision = host.state.snapshot?.throughRevision ?? 0;
        }
      }
      const hasRecallToDrop = priorRecallMessages.size > 0;
      if (
        restoreInherited ||
        hasRecallToDrop ||
        (projections.hasProjections && projections.hasRetrievalProjected(source))
      ) {
        if (hasRecallToDrop) {
          source = source.filter(message => !priorRecallMessages.has(message));
          for (const message of priorRecallMessages) ephemeral.delete(message);
          priorRecallMessages = new Set();
          priorRecalledKeys = new Set();
        }
        projected = updateProjection(projections.applyModelVisible(source, exactPrefixLength), exactPrefixLength);
        pruning = undefined;
      }
    }

    const finalHeader = resolveFinalHeader({
      ctx,
      compactGuidance: this.compactGuidance,
      toolHeader: this.toolHeader,
      toolsWithdrawn,
      offerState,
      offeredSchemas,
      extra,
      baseInstructions,
    });
    const baseHistory = projected.messages;
    tools.retainVisibleEvidence(baseHistory);
    const headerTokens =
      accountant.toolsTokenCount(finalHeader.requestToolList) +
      accountant.instructionsTokenCount(
        requestInstructions(finalHeader.instructions, finalHeader.additionalInstructions),
      );
    const {runtimeNotices, prunedHistory, archiveOutputIds} = projections.collectCacheMetadata(
      source,
      baseHistory,
      ephemeral,
      exactPrefixLength,
      contextLoader.forked?.archiveOutputIds,
    );

    const trailing = trailingNotices.finalizeTrailingFrames({
      history: baseHistory,
      historySize: projected.size,
      estimate: projected.tokens + headerTokens,
      headerTokens,
      runtimeNotices,
      ledger,
      checkpointFrame: compactor.activeBase ? compactor.activeBase.frame : visible.frame,
      priorIntegrityFrames,
      priorRecalledKeys,
      round,
      compactThreshold,
      allowPruneRecall: flags.pruneRecall && !toolsWithdrawn && !recoveringOverflow && projections.hasProjections,
      collectRecallEntries: () => projections.collectRecallEntries(source, baseHistory, exactPrefixLength),
    });

    accountant.notePreparedEstimate(trailing.estimate);
    return assemblePreparedRequest({
      ctx,
      accountant,
      contextLoader,
      cacheKey,
      source,
      history: trailing.history,
      projected,
      finalHeader,
      estimate: trailing.estimate,
      headerTokens,
      runtimeNotices,
      prunedHistory,
      archiveOutputIds,
      pruning: pruning ? {trigger: pruning.trigger, savedTokens: pruning.savedTokens} : undefined,
      hasEconomics: Boolean(economics),
      integrity: trailing.integrity,
      lessonNotice: trailing.lessonNotice,
    });
  }
}
