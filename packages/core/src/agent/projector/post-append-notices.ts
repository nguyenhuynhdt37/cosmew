import {CosmewError, estimateUtf8Tokens, type ContextIntegrityCounts, type Message} from '@cosmew/contracts';
import {appendMessageContextSize} from '../../context/builder';
import {ledgerFrame, missingLedgerItems, type Ledger, type LedgerFrame} from '../../context/continuation-ledger';
import {PruneRecall, type RecallEntry} from '../../context/prune-recall';
import {artifactWork} from '../progress';
import type {PreparedRequest} from '../turn-types';
import type {TokenBudgetAccountant} from './token-accounting';
import type {TrailingNoticesResult, TurnProjectorContext} from './types';

/**
 * Quản lý các khung đuôi theo request gắn ở CUỐI lịch sử để tiền tố KV-cache ấm giữ nguyên từng
 * byte: khung toàn vẹn sổ kế tiếp, gợi ý/đính chính bài học và trích đoạn gọi lại dữ liệu đã cắt
 * tỉa một cách tất định (ADR 0195).
 */
export class TurnTrailingNotices {
  private readonly integrityFrames: LedgerFrame[] = [];
  /** Gọi lại tất định phần đầu ra đã cắt tỉa mà bằng chứng mới hơn phụ thuộc vào (ADR 0195). */
  private pruneRecall?: PruneRecall;

  constructor(
    private readonly ctx: TurnProjectorContext,
    private readonly accountant: TokenBudgetAccountant,
  ) {}

  get recordedIntegrityFrames(): readonly LedgerFrame[] {
    return this.integrityFrames;
  }

  appendIntegrityAndLessons(params: {
    history: Message[];
    historySize: {bytes: number; media: number};
    estimate: number;
    headerTokens: number;
    runtimeNotices: Set<number>;
    ledger: Ledger | undefined;
    checkpointFrame: LedgerFrame | undefined;
    priorIntegrityFrames?: readonly LedgerFrame[];
    measureEstimate: (rawEstimate: number) => number;
  }): {
    history: Message[];
    historySize: {bytes: number; media: number};
    estimate: number;
    integrity: ContextIntegrityCounts | undefined;
    lessonNotice: PreparedRequest['lessonNotice'];
  } {
    const {ctx, accountant} = this;
    const {host, lessons} = ctx;
    const window = accountant.usableWindow;
    const replayProfile = accountant.replayProfile;
    let {history, historySize, estimate} = params;
    const {headerTokens, runtimeNotices, ledger, checkpointFrame, priorIntegrityFrames, measureEstimate} = params;

    let integrity: ContextIntegrityCounts | undefined;
    if (ledger) {
      const frames = [
        ...(checkpointFrame ? [checkpointFrame] : []),
        ...(priorIntegrityFrames ?? []),
        ...this.integrityFrames,
      ];
      const {items, counts} = missingLedgerItems(history, ledger, frames, window);
      let restored = ledgerFrame(items);
      let restoredSize = restored
        ? appendMessageContextSize(historySize, history.length, restored.message, replayProfile)
        : historySize;
      let size = restored ? estimateUtf8Tokens(restoredSize.bytes) + restoredSize.media + headerTokens : estimate;
      if (restored && measureEstimate(size) >= window) {
        // Giữ lại các tiêu đề kiểm tra bắt buộc và chỉ cắt giảm chi tiết chẩn đoán có thể phân trang.
        restored = ledgerFrame(missingLedgerItems(history, ledger, frames, window, 0).items);
        restoredSize = restored
          ? appendMessageContextSize(historySize, history.length, restored.message, replayProfile)
          : historySize;
        size = restored ? estimateUtf8Tokens(restoredSize.bytes) + restoredSize.media + headerTokens : estimate;
      }
      if (measureEstimate(size) >= window) {
        ctx.record({type: 'context.integrity', counts});
        ctx.setStop('context_window');
        throw new CosmewError('CONTEXT_LIMIT');
      }
      integrity = {...counts, restored: items.length, missing: 0};
      if (restored) {
        runtimeNotices.add(history.length);
        history = [...history, restored.message];
        historySize = restoredSize;
        estimate = size;
        this.integrityFrames.push(restored);
        ctx.anchorNotice(restored.message, {kind: 'integrity', ledgerFrame: restored});
      }
    }

    let lessonNotice: PreparedRequest['lessonNotice'];
    if (lessons && !host.options.analysisOnly?.()) {
      if (ctx.getLessonCorrection() !== undefined && !lessons.hasActiveCorrection()) ctx.clearLessonCorrection();
      const correction = ctx.getLessonCorrection();
      const planned = host.state.task && artifactWork(host.state.task) ? host.state.task.artifactTargets : [];
      const hints = correction !== undefined ? {text: correction, ids: []} : lessons.hints(planned);
      if (hints) {
        const message: Message = {role: 'user', content: hints.text};
        const nextSize = appendMessageContextSize(historySize, history.length, message, replayProfile);
        const size = estimateUtf8Tokens(nextSize.bytes) + nextSize.media + headerTokens;
        if (measureEstimate(size) < window) {
          runtimeNotices.add(history.length);
          lessonNotice = {message, ids: hints.ids, correction: correction !== undefined};
          history = [...history, message];
          historySize = nextSize;
          estimate = size;
        }
      }
    }
    return {history, historySize, estimate, integrity, lessonNotice};
  }

  /**
   * Nối thêm các trích đoạn của đầu ra đã cắt tỉa mà bằng chứng mới nhất phụ thuộc vào. Thông báo nằm
   * ở cuối request và neo sau bước hiện tại để mọi tin nhắn trước đó giữ nguyên từng byte và không
   * làm xáo trộn prefix cache của provider.
   */
  appendPruneRecall(params: {
    entries: readonly RecallEntry[];
    history: Message[];
    historySize: {bytes: number; media: number};
    estimate: number;
    headerTokens: number;
    runtimeNotices: Set<number>;
    ceiling: number;
    priorRecalledKeys?: ReadonlySet<string>;
    measureEstimate: (rawEstimate: number) => number;
  }): {history: Message[]; estimate: number} {
    const {entries, history, historySize, estimate, headerTokens, runtimeNotices, ceiling, measureEstimate} = params;
    if (!entries.length) return {history, estimate};

    const window = this.accountant.usableWindow;
    this.pruneRecall ??= new PruneRecall(Math.floor(window * 0.06), params.priorRecalledKeys);
    const frame = this.pruneRecall.plan({
      entries,
      history,
      frameBudgetTokens: Math.floor(window * 0.025),
    });
    if (!frame) return {history, estimate};

    const size = appendMessageContextSize(historySize, history.length, frame.message, this.accountant.replayProfile);
    const next = estimateUtf8Tokens(size.bytes) + size.media + headerTokens;
    // Việc gọi lại không bao giờ được là nguyên nhân đẩy request vào compaction hay vượt quá cửa sổ.
    if (measureEstimate(next) >= ceiling) return {history, estimate};

    frame.commit();
    runtimeNotices.add(history.length);
    this.ctx.anchorNotice(frame.message, {
      kind: 'prune_recall',
      recall: {keys: frame.keys, archiveIds: frame.archiveIds},
    });
    return {history: [...history, frame.message], estimate: next};
  }

  /** Nối các thông báo toàn vẹn, bài học và gọi lại dữ liệu cắt tỉa tùy chọn, đồng thời cưỡng chế trần cửa sổ cuối. */
  finalizeTrailingFrames(params: {
    history: Message[];
    historySize: {bytes: number; media: number};
    estimate: number;
    headerTokens: number;
    runtimeNotices: Set<number>;
    ledger: Ledger | undefined;
    checkpointFrame: LedgerFrame | undefined;
    priorIntegrityFrames?: readonly LedgerFrame[];
    priorRecalledKeys?: ReadonlySet<string>;
    round: number;
    compactThreshold: number;
    allowPruneRecall: boolean;
    collectRecallEntries: () => readonly RecallEntry[];
  }): TrailingNoticesResult {
    const measureEstimate = (rawEstimate: number) => this.accountant.calibratedMeasure(rawEstimate, params.round);
    const appended = this.appendIntegrityAndLessons({
      history: params.history,
      historySize: params.historySize,
      estimate: params.estimate,
      headerTokens: params.headerTokens,
      runtimeNotices: params.runtimeNotices,
      ledger: params.ledger,
      checkpointFrame: params.checkpointFrame,
      priorIntegrityFrames: params.priorIntegrityFrames,
      measureEstimate,
    });
    let {history, estimate} = appended;
    if (params.allowPruneRecall) {
      ({history, estimate} = this.appendPruneRecall({
        entries: params.collectRecallEntries(),
        history,
        historySize: appended.historySize,
        estimate,
        headerTokens: params.headerTokens,
        runtimeNotices: params.runtimeNotices,
        ceiling: params.compactThreshold * 0.95,
        priorRecalledKeys: params.priorRecalledKeys,
        measureEstimate,
      }));
    }
    if (measureEstimate(estimate) >= this.accountant.usableWindow) {
      this.ctx.setStop('context_window');
      throw new CosmewError('CONTEXT_LIMIT');
    }
    return {history, estimate, integrity: appended.integrity, lessonNotice: appended.lessonNotice};
  }
}
