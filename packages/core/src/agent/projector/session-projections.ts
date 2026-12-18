import {createHash} from 'node:crypto';
import type {Message} from '@cosmew/contracts';
import {normalizeHistory} from '../../context/builder';
import type {LedgerFrame} from '../../context/continuation-ledger';

/** Trần phòng vệ Tail-stop cho bảng bản chiếu output tool cấp hội thoại (tuyệt đối không đẩy mục đầu tiền tố). */
export const MAX_TOOL_PROJECTIONS = 2_048;

/** Trần phòng vệ Tail-stop cho các thông báo neo lịch sử xuyên turn (tuyệt đối không đẩy mục đầu tiền tố). */
export const MAX_ANCHORED_NOTICES = 256;

export type PersistentNoticeKind = 'integrity' | 'prune_recall' | 'lesson';

export interface ToolOutputProjection {
  content: string;
  archiveId?: string;
  requiresSourceRead?: true;
}

export interface RecallAnchorMeta {
  keys: readonly string[];
  archiveIds: readonly string[];
}

export interface PersistentNoticeMeta {
  kind: PersistentNoticeKind;
  ledgerFrame?: LedgerFrame;
  recall?: RecallAnchorMeta;
}

export interface AnchoredHistoryNotice {
  snapshotThroughRevision: number;
  visibleAnchorIndex: number;
  anchorHash: string;
  message: Message;
  kind: PersistentNoticeKind;
  ledgerFrame?: LedgerFrame;
  recall?: RecallAnchorMeta;
}

export interface InterleavedNoticesResult {
  messages: Message[];
  ephemeral: Set<Message>;
  integrityFrames: LedgerFrame[];
  recalledKeys: Set<string>;
  recallMessages: Set<Message>;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function extractCallIdFromKey(key: string): string {
  const sep = key.indexOf('\0');
  return sep > 0 ? key.slice(0, sep) : '';
}

/** Băm SHA-256 chỉ trên các trường bền vững của message để phát hiện chính xác rewind/lịch sử đổi. */
export function messageAnchorHash(message: Message): string {
  return sha256Hex(
    JSON.stringify({
      role: message.role,
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      content: message.content,
      toolCalls: message.toolCalls,
    }),
  );
}

/**
 * Chèn từng thông báo neo hợp lệ vào ngay sau `priorVisible[visibleAnchorIndex]` (giữ đúng thứ tự
 * nếu nhiều thông báo cùng neo sau một vị trí), giữ nguyên mọi reference của `priorVisible`.
 */
export function interleavePriorNotices(
  priorVisible: readonly Message[],
  notices: readonly AnchoredHistoryNotice[],
): InterleavedNoticesResult {
  const ephemeral = new Set<Message>();
  const integrityFrames: LedgerFrame[] = [];
  const recalledKeys = new Set<string>();
  const recallMessages = new Set<Message>();
  if (!notices.length) {
    return {messages: [...priorVisible], ephemeral, integrityFrames, recalledKeys, recallMessages};
  }

  const byAnchor = new Map<number, AnchoredHistoryNotice[]>();
  for (const notice of notices) {
    const group = byAnchor.get(notice.visibleAnchorIndex);
    if (group) group.push(notice);
    else byAnchor.set(notice.visibleAnchorIndex, [notice]);
  }

  const messages: Message[] = [];
  for (let index = 0; index < priorVisible.length; index++) {
    messages.push(priorVisible[index]!);
    const group = byAnchor.get(index);
    if (!group) continue;
    for (const notice of group) {
      messages.push(notice.message);
      ephemeral.add(notice.message);
      if (notice.ledgerFrame) integrityFrames.push(notice.ledgerFrame);
      if (notice.kind === 'prune_recall') {
        recallMessages.add(notice.message);
        for (const key of notice.recall?.keys ?? []) recalledKeys.add(key);
      }
    }
  }
  return {messages, ephemeral, integrityFrames, recalledKeys, recallMessages};
}

/**
 * Trạng thái bản chiếu chỉ dành cho model sống cấp `Conversation` (RAM).
 * Giúp loại bỏ Pruning Rebound và giữ tiền tố KV-cache byte-for-byte qua nhiều turn mà không ghi
 * dữ liệu giả vào SQLite; quản lý bộ nhớ bằng Clear khi compact + Reachability Sweep + Tail-stop.
 */
export class SessionProjections {
  private readonly prunedToolOutputs = new Map<string, ToolOutputProjection>();
  private readonly truncatedToolOutputs = new Map<string, ToolOutputProjection>();
  private readonly retrievalProjectedKeys = new Set<string>();
  private readonly knownToolCallIds = new Set<string>();
  private readonly contentHashCache = new WeakMap<Message, string>();
  private readonly anchoredNotices: AnchoredHistoryNotice[] = [];

  get hasActiveToolProjections(): boolean {
    return this.prunedToolOutputs.size > 0 || this.truncatedToolOutputs.size > 0;
  }

  get hasAnyRetrievalProjected(): boolean {
    return this.retrievalProjectedKeys.size > 0;
  }

  get anchoredNoticeCount(): number {
    return this.anchoredNotices.length;
  }

  get toolProjectionCount(): number {
    if (this.prunedToolOutputs.size === 0 && this.truncatedToolOutputs.size === 0) {
      return this.retrievalProjectedKeys.size;
    }
    if (this.truncatedToolOutputs.size === 0 && this.retrievalProjectedKeys.size === 0) {
      return this.prunedToolOutputs.size;
    }
    if (this.prunedToolOutputs.size === 0 && this.retrievalProjectedKeys.size === 0) {
      return this.truncatedToolOutputs.size;
    }
    const keys = new Set<string>();
    for (const key of this.prunedToolOutputs.keys()) keys.add(key);
    for (const key of this.truncatedToolOutputs.keys()) keys.add(key);
    for (const key of this.retrievalProjectedKeys) keys.add(key);
    return keys.size;
  }

  get needsToolSweep(): boolean {
    return (
      this.prunedToolOutputs.size + this.truncatedToolOutputs.size + this.retrievalProjectedKeys.size >=
      MAX_TOOL_PROJECTIONS
    );
  }

  hasKnownToolCallId(toolCallId: string | undefined): boolean {
    return Boolean(toolCallId && this.knownToolCallIds.has(toolCallId));
  }

  hasPruned(key: string): boolean {
    return this.prunedToolOutputs.has(key);
  }

  hasTruncated(key: string): boolean {
    return this.truncatedToolOutputs.has(key);
  }

  getActiveProjection(key: string): ToolOutputProjection | undefined {
    return this.prunedToolOutputs.get(key) ?? this.truncatedToolOutputs.get(key);
  }

  hasRetrievalProjectedKey(key: string): boolean {
    return this.retrievalProjectedKeys.has(key);
  }

  /**
   * Tạo khóa định danh bền vững cho message `role === 'tool'`:
   * `${toolCallId}\0${occurrence}\0${toolName ?? ''}\0${sha256(content)}`.
   */
  buildKey(message: Message, occurrence: number): string | undefined {
    if (message.role !== 'tool' || !message.toolCallId) return undefined;
    let digest = this.contentHashCache.get(message);
    if (digest === undefined) {
      digest = sha256Hex(message.content);
      this.contentHashCache.set(message, digest);
    }
    return `${message.toolCallId}\0${occurrence}\0${message.toolName ?? ''}\0${digest}`;
  }

  hasRetrievalProjected(messages: readonly Message[]): boolean {
    if (this.retrievalProjectedKeys.size === 0 || this.knownToolCallIds.size === 0) return false;
    const counts = new Map<string, number>();
    for (const message of messages) {
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const occurrence = counts.get(message.toolCallId) ?? 0;
      counts.set(message.toolCallId, occurrence + 1);
      if (!this.knownToolCallIds.has(message.toolCallId)) continue;
      const key = this.buildKey(message, occurrence);
      if (key !== undefined && this.retrievalProjectedKeys.has(key)) return true;
    }
    return false;
  }

  setPruned(
    key: string,
    projection: ToolOutputProjection,
    toolCallId?: string,
    visibleMessages?: readonly Message[],
  ): boolean {
    if (!this.canAcceptToolKey(key, visibleMessages)) return false;
    this.prunedToolOutputs.set(key, projection);
    this.rememberToolCallId(key, toolCallId);
    return true;
  }

  setTruncated(
    key: string,
    projection: ToolOutputProjection,
    toolCallId?: string,
    visibleMessages?: readonly Message[],
  ): boolean {
    if (!this.canAcceptToolKey(key, visibleMessages)) return false;
    this.truncatedToolOutputs.set(key, projection);
    this.rememberToolCallId(key, toolCallId);
    return true;
  }

  markRetrievalProjected(key: string, toolCallId?: string, visibleMessages?: readonly Message[]): boolean {
    if (!this.canAcceptToolKey(key, visibleMessages)) return false;
    this.retrievalProjectedKeys.add(key);
    this.rememberToolCallId(key, toolCallId);
    return true;
  }

  /** Xóa bản chiếu hiển thị khi mất quyền/archive hết hạn nhưng vẫn giữ `retrievalProjectedKeys` (ADR 0156). */
  revokeToolProjection(key: string): void {
    this.prunedToolOutputs.delete(key);
    this.truncatedToolOutputs.delete(key);
  }

  appendAnchoredNotice(notice: AnchoredHistoryNotice, visibleMessages?: readonly Message[]): boolean {
    if (this.anchoredNotices.length >= MAX_ANCHORED_NOTICES) {
      if (visibleMessages) this.sweepUnreachable(visibleMessages);
      if (this.anchoredNotices.length >= MAX_ANCHORED_NOTICES) return false;
    }
    this.anchoredNotices.push(notice);
    return true;
  }

  /** Đối chiếu và chỉ trả về các thông báo neo còn hợp lệ với snapshot, hash vị trí và archive hiện hành. */
  resolveAnchoredNotices(
    priorVisible: readonly Message[],
    snapshotThroughRevision: number,
    activeArchivedIds: ReadonlySet<string>,
  ): AnchoredHistoryNotice[] {
    if (!this.anchoredNotices.length) return [];
    if (this.anchoredNotices.some(notice => notice.snapshotThroughRevision !== snapshotThroughRevision)) {
      const kept = this.anchoredNotices.filter(notice => notice.snapshotThroughRevision === snapshotThroughRevision);
      this.anchoredNotices.splice(0, this.anchoredNotices.length, ...kept);
      if (!this.anchoredNotices.length) return [];
    }

    const resolved: AnchoredHistoryNotice[] = [];
    for (const notice of this.anchoredNotices) {
      const anchor =
        notice.visibleAnchorIndex >= 0 && notice.visibleAnchorIndex < priorVisible.length
          ? priorVisible[notice.visibleAnchorIndex]
          : undefined;
      if (!anchor || messageAnchorHash(anchor) !== notice.anchorHash) {
        // Dừng ngay khi một mốc neo lệch hash (do rewind/sửa lịch sử) để không bao giờ chèn lệch vị trí.
        break;
      }
      if (notice.kind === 'prune_recall') {
        const archiveIds = notice.recall?.archiveIds;
        if (!archiveIds?.length || !archiveIds.every(id => activeArchivedIds.has(id))) continue;
      }
      resolved.push(notice);
    }
    return resolved;
  }

  clear(): void {
    this.prunedToolOutputs.clear();
    this.truncatedToolOutputs.clear();
    this.retrievalProjectedKeys.clear();
    this.knownToolCallIds.clear();
    this.anchoredNotices.length = 0;
  }

  clearAnchoredNotices(): void {
    this.anchoredNotices.length = 0;
  }

  clearLedgerNotices(): void {
    const kept = this.anchoredNotices.filter(notice => notice.kind !== 'integrity');
    this.anchoredNotices.splice(0, this.anchoredNotices.length, ...kept);
  }

  /** Dọn các bản chiếu tool mồ côi theo lịch sử nguồn hiện tại mà không chạm tọa độ `anchoredNotices`. */
  sweepToolProjections(messages: readonly Message[]): void {
    if (
      !this.knownToolCallIds.size &&
      !this.prunedToolOutputs.size &&
      !this.truncatedToolOutputs.size &&
      !this.retrievalProjectedKeys.size
    ) {
      return;
    }
    const reachableKeys = new Set<string>();
    const counts = new Map<string, number>();
    for (const message of messages) {
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const occurrence = counts.get(message.toolCallId) ?? 0;
      counts.set(message.toolCallId, occurrence + 1);
      if (!this.knownToolCallIds.has(message.toolCallId)) continue;
      const key = this.buildKey(message, occurrence);
      if (key !== undefined) reachableKeys.add(key);
    }

    for (const key of this.prunedToolOutputs.keys()) {
      if (!reachableKeys.has(key)) this.prunedToolOutputs.delete(key);
    }
    for (const key of this.truncatedToolOutputs.keys()) {
      if (!reachableKeys.has(key)) this.truncatedToolOutputs.delete(key);
    }
    for (const key of this.retrievalProjectedKeys) {
      if (!reachableKeys.has(key)) this.retrievalProjectedKeys.delete(key);
    }
    this.rebuildKnownToolCallIds();
  }

  /** Xóa toàn bộ bản chiếu tool và thông báo neo không còn khớp với `visibleMessages` hiện tại. */
  sweepUnreachable(visibleMessages: readonly Message[]): void {
    this.sweepToolProjections(visibleMessages);
    if (!this.anchoredNotices.length) return;
    const kept = this.anchoredNotices.filter(
      notice =>
        notice.visibleAnchorIndex >= 0 &&
        notice.visibleAnchorIndex < visibleMessages.length &&
        messageAnchorHash(visibleMessages[notice.visibleAnchorIndex]!) === notice.anchorHash,
    );
    this.anchoredNotices.splice(0, this.anchoredNotices.length, ...kept);
  }

  private canAcceptToolKey(key: string, visibleMessages?: readonly Message[]): boolean {
    if (this.prunedToolOutputs.has(key) || this.truncatedToolOutputs.has(key) || this.retrievalProjectedKeys.has(key)) {
      return true;
    }
    if (!this.needsToolSweep) return true;
    if (this.toolProjectionCount < MAX_TOOL_PROJECTIONS) return true;
    if (visibleMessages) {
      this.sweepToolProjections(visibleMessages);
      if (this.toolProjectionCount < MAX_TOOL_PROJECTIONS) return true;
    }
    return false;
  }

  private rememberToolCallId(key: string, toolCallId?: string): void {
    const id = toolCallId || extractCallIdFromKey(key);
    if (id) this.knownToolCallIds.add(id);
  }

  private rebuildKnownToolCallIds(): void {
    this.knownToolCallIds.clear();
    for (const key of this.prunedToolOutputs.keys()) {
      const id = extractCallIdFromKey(key);
      if (id) this.knownToolCallIds.add(id);
    }
    for (const key of this.truncatedToolOutputs.keys()) {
      const id = extractCallIdFromKey(key);
      if (id) this.knownToolCallIds.add(id);
    }
    for (const key of this.retrievalProjectedKeys) {
      const id = extractCallIdFromKey(key);
      if (id) this.knownToolCallIds.add(id);
    }
  }
}

/** Ghi lại các thông báo neo lịch sử (`integrity`, `prune_recall`, `lesson`) của một turn đã commit xong. */
export function recordTurnAnchoredNotices(params: {
  sessionProjections: SessionProjections;
  user: Message;
  steps: readonly Message[];
  runtimeNotices: readonly {afterStep: number; message: Message; persist?: PersistentNoticeMeta}[];
  priorVisibleLength: number;
  carriedCount: number;
  snapshotThroughRevision: number;
}): void {
  const {sessionProjections, user, steps, runtimeNotices, priorVisibleLength, carriedCount, snapshotThroughRevision} =
    params;
  const persistable = runtimeNotices.filter(notice => notice.persist !== undefined);
  if (!persistable.length) return;
  const safeCarriedCount = Math.max(0, carriedCount);
  const normalizedSteps = normalizeHistory(steps);
  for (const notice of persistable) {
    const persist = notice.persist!;
    let anchorMessage: Message | undefined;
    let visibleAnchorIndex: number;
    if (notice.afterStep === 0) {
      anchorMessage = user;
      visibleAnchorIndex = priorVisibleLength + safeCarriedCount;
    } else if (notice.afterStep > 0 && notice.afterStep <= normalizedSteps.length) {
      anchorMessage = normalizedSteps[notice.afterStep - 1];
      visibleAnchorIndex = priorVisibleLength + safeCarriedCount + notice.afterStep;
    } else {
      continue;
    }
    if (!anchorMessage) continue;
    sessionProjections.appendAnchoredNotice({
      snapshotThroughRevision,
      visibleAnchorIndex,
      anchorHash: messageAnchorHash(anchorMessage),
      message: notice.message,
      kind: persist.kind,
      ...(persist.ledgerFrame ? {ledgerFrame: persist.ledgerFrame} : {}),
      ...(persist.recall ? {recall: persist.recall} : {}),
    });
  }
}
