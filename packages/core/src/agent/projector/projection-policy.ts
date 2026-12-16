import {
  estimateUtf8Tokens,
  isFileChangeTool,
  type Message,
  type ModelRequest,
  type PromptReplayProfile,
  type RecoveredConversation,
  type ToolResult,
} from '@cosmew/contracts';
import {canPruneToolOutput, contextSize} from '../../context/builder';
import type {Ledger} from '../../context/continuation-ledger';
import type {ReadVisibility} from '../../context/read-visibility';
import {requestContextTokens} from '../request-context';
import type {TurnHost} from '../turn-types';
import type {TokenBudgetAccountant} from './token-accounting';
import type {ArchiveLookup, ProjectedHistoryState, ReadProjectionResult, TurnProjectorContext} from './types';

export interface TruncationPolicy {
  readPins: ReadonlySet<string> | undefined;
  basePinned: ((message: Message) => boolean) | undefined;
  pinned: ((message: Message) => boolean) | undefined;
  canTruncate: (message: Message) => boolean;
  canTruncateWithReadPins: ((message: Message) => boolean) | undefined;
}

/**
 * Trình cập nhật phép chiếu duy nhất đảm bảo lịch sử thô, khung nhìn bỏ qua lượt đọc, kích thước
 * byte/media và ước lượng token UTF-8 luôn đồng bộ qua khởi tạo, cắt tỉa, compaction, cắt lại và khôi phục.
 */
export function buildProjectedHistoryState(
  readVisibility: ReadVisibility | undefined,
  replayProfile: PromptReplayProfile | undefined,
  raw: Message[],
  exactPrefixLength: number,
  precomputed?: {
    reads?: ReadProjectionResult;
    size?: {bytes: number; media: number};
    tokens?: number;
  },
): ProjectedHistoryState {
  const readProjection =
    precomputed && 'reads' in precomputed ? precomputed.reads : readVisibility?.project(raw, exactPrefixLength);
  const messages = readProjection?.messages ?? raw;
  const size = precomputed?.size ?? contextSize(messages, replayProfile);
  const tokens = precomputed?.tokens ?? estimateUtf8Tokens(size.bytes) + size.media;
  return {raw, readProjection, messages, size, tokens};
}

export function pinnedToolOutputs(ledger: Ledger | undefined): (message: Message) => boolean {
  const protectedCalls = new Set<string>();
  for (const check of ledger?.checks ?? []) if (!check.stale && !check.resolved) protectedCalls.add(check.callId);
  return message => {
    const name = message.toolName ?? '';
    return !!message.attachments?.length || protectedCalls.has(message.toolCallId ?? '') || !canPruneToolOutput(name);
  };
}

export function createPruningArchiveLookup(
  ctx: TurnProjectorContext,
  recovery: RecoveredConversation | undefined,
  canRetrieve: boolean,
): ArchiveLookup {
  const tools = ctx.host.tools;
  if (!canRetrieve || !tools?.outputArchiveAvailable) return () => undefined;
  const collectArchives = () => {
    const entries = new Map<string, Set<string>>();
    const collect = (result: ToolResult) => {
      const id = result.evidenceOutputId;
      if (result.status !== 'ok' || !id) return;
      const ids = entries.get(result.callId) ?? new Set<string>();
      ids.add(id);
      entries.set(result.callId, ids);
    };
    for (const turn of recovery?.turns ?? [])
      for (const {data} of turn.events) if (data.type === 'tool.result') collect(data.result);
    for (const result of ctx.tools.outcomes.values()) collect(result);
    return entries;
  };

  let archives: ReturnType<typeof collectArchives> | undefined;
  let archiveOffered: boolean | undefined;
  const available = new Map<string, boolean>();
  return message => {
    const {toolCallId, content} = message;
    if (!toolCallId || !content.endsWith('; use tool_output to retrieve archived evidence]')) return;
    archives ??= collectArchives();
    const id = [...(archives.get(toolCallId) ?? [])].find(candidate =>
      content.endsWith(`\n\n[tool_output output_id=${candidate}; use tool_output to retrieve archived evidence]`),
    );
    if (!id) return;
    // Descriptor tích hợp có thể được cache để ổn định tiền tố. Cũng cần kiểm tra đang được cung cấp hiện tại.
    archiveOffered ??= tools.descriptors().some(tool => tool.name === 'tool_output');
    if (!archiveOffered) return;
    if (!available.has(id)) {
      try {
        available.set(id, tools.outputArchiveAvailable?.(id) === true);
      } catch {
        available.set(id, false);
      }
    }
    return available.get(id) ? id : undefined;
  };
}

export function buildTruncationPolicy(params: {
  ctx: TurnProjectorContext;
  ledger: Ledger | undefined;
  recoveringOverflow: boolean;
  firstProjection: ReadProjectionResult | undefined;
  economics: NonNullable<ReturnType<TurnHost['cacheTracker']['lastSample']>>['cache'] | undefined;
  safeArchiveId: ArchiveLookup | undefined;
  canReadSource: () => boolean;
}): TruncationPolicy {
  const {flags, tools} = params.ctx;
  const basePinned = flags.cacheAwarePrune ? pinnedToolOutputs(params.ledger) : undefined;
  const readPins = params.recoveringOverflow ? undefined : params.firstProjection?.pinned;
  const isReadPinned = (message: Message) => !!message.toolCallId && !!readPins?.has(message.toolCallId);
  const pinned =
    basePinned || readPins?.size ? (message: Message) => !!basePinned?.(message) || isReadPinned(message) : undefined;
  const canTruncate = (message: Message) => {
    if (basePinned?.(message)) return false;
    if (!params.safeArchiveId || params.safeArchiveId(message)) return true;
    // Khi không có lợi ích cache, giữ fallback chịu áp lực hiện có cho các lượt đọc mới lặp lại được.
    // Một đầu ra từng trỏ tới archive bị thiếu không thể dựa vào fallback đó để làm bằng chứng.
    if (params.economics || message.toolName !== 'read' || !message.toolCallId || !params.canReadSource()) {
      return false;
    }
    const result = tools.outcomes.get(message.toolCallId);
    return (
      result?.status === 'ok' &&
      !result.truncated &&
      !result.evidenceOutputId &&
      !result.content.includes('[tool_output')
    );
  };
  const canTruncateWithReadPins = pinned
    ? (message: Message) => !isReadPinned(message) && canTruncate(message)
    : undefined;
  return {readPins, basePinned, pinned, canTruncate, canTruncateWithReadPins};
}

/**
 * Phân bổ phần cửa sổ ngữ cảnh còn lại cho các đầu ra hậu tố phân trang sau khi dành chỗ cho tiền tố kế thừa.
 */
export function computePressureRecutLimit(params: {
  recoveringOverflow: boolean;
  compactThreshold: number;
  raw: readonly Message[];
  suffix: readonly Message[];
  exactPrefixLength: number;
  offeredSchemas: ModelRequest['tools'];
  measuredInstructions: string;
  policy: TruncationPolicy;
  accountant: TokenBudgetAccountant;
}): number {
  const {accountant, exactPrefixLength, policy, suffix} = params;
  const window = accountant.usableWindow;
  let limit = Math.max(1024, Math.min(params.recoveringOverflow ? 4096 : 24000, Math.floor(window * 0.06) * 3));
  if (!exactPrefixLength) return limit;

  let pageable = 0;
  const fixed = suffix.map(message => {
    if (
      message.role !== 'tool' ||
      isFileChangeTool(message.toolName ?? '') ||
      (policy.canTruncateWithReadPins !== undefined && !policy.canTruncateWithReadPins(message))
    ) {
      return message;
    }
    pageable++;
    return {...message, content: ''};
  });
  if (!pageable) return limit;

  const fixedTokens = requestContextTokens(
    accountant.estimate([...params.raw.slice(0, exactPrefixLength), ...fixed]),
    params.offeredSchemas,
    params.measuredInstructions,
  );
  const availableBytes = Math.floor((params.compactThreshold - fixedTokens) * 3);
  return Math.min(limit, Math.floor(availableBytes / pageable));
}
