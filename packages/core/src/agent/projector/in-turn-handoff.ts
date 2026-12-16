import {CosmewError, isSyntheticSystemNotification, type Message, type ModelRequest} from '@cosmew/contracts';
import {compactModelVisibleHistory, normalizeHistory} from '../../context/builder';
import {
  DeterministicCompactor,
  bindContinuationCursor,
  compactHistory,
  extractiveSummary,
  withoutRetainedUsers,
} from '../../context/compaction';
import {
  continuationCursor,
  foldedLedger,
  ledgerFrame,
  quoteHandoff,
  type Ledger,
  type LedgerFrame,
} from '../../context/continuation-ledger';
import {
  COMPACT_RECENT_ROUND_MAX_TOKENS,
  modelSnapshotMessages,
  retainedUserBudget,
  retainRecentUserMessages,
} from '../../context/model-compaction';
import {requestContextTokens} from '../request-context';
import type {TokenBudgetAccountant} from './token-accounting';
import type {ToolOutputProjections} from './tool-output-projections';
import type {TurnContextLoader} from './turn-context-loader';
import {
  interleaveRuntimeNotices,
  type InTurnCompactionBase,
  type PendingMidTurnCompaction,
  type TurnProjectorContext,
} from './types';

export interface StagedInTurnHandoff {
  base: InTurnCompactionBase;
  pending: PendingMidTurnCompaction;
}

function buildPendingMidTurnCompaction(
  ctx: TurnProjectorContext,
  accountant: TokenBudgetAccountant,
  strategy: 'model' | 'deterministic',
  handoff: string,
  normalized: Message[],
  ledger?: Ledger,
): PendingMidTurnCompaction {
  const {steps, user} = ctx;
  const retainedUserRequests = ledger
    ? []
    : retainRecentUserMessages(
        [...normalized, ...ctx.carried, user, ...steps],
        retainedUserBudget(accountant.usableWindow),
      );
  return {
    strategy,
    handoff,
    retainedUserRequests,
    anchorStep: steps.at(-1),
    consumedSteps: steps.length,
    consumedSnapshot: steps.slice(),
    priorNormalizedCount: normalized.length,
    ledger,
  };
}

function findLiveUserMessage(ctx: TurnProjectorContext, ledger: Ledger | undefined): Message | undefined {
  if (!ledger) return undefined;
  return [ctx.user, ...ctx.steps].findLast(
    message => message.role === 'user' && !isSyntheticSystemNotification(message.content),
  );
}

/**
 * Dựng nền bàn giao của model trong turn và payload lưu trữ tạm, bảo toàn ngữ cảnh turn hiện tại,
 * các mục sổ kế tiếp và tùy chọn giữ nguyên văn vòng bằng chứng hoàn tất mới nhất.
 */
export function buildInTurnModelHandoff(params: {
  ctx: TurnProjectorContext;
  accountant: TokenBudgetAccountant;
  contextLoader: TurnContextLoader;
  hasExistingBase: boolean;
  handoff: string;
  input: Message[];
  source: Message[];
  normalized: Message[];
  current: Message[];
  ledger?: Ledger;
  before: number;
  window: number;
}): StagedInTurnHandoff {
  const {ctx, accountant, contextLoader, hasExistingBase, handoff, input, source, normalized, current, ledger} = params;
  const {before, window} = params;
  const {steps, user} = ctx;

  const currentInputs = hasExistingBase
    ? []
    : [
        ...[...contextLoader.carriedContext].flatMap(([message, blocks]) => [...blocks, message]),
        ...(contextLoader.openingContext.length ? [...contextLoader.openingContext, user] : []),
      ];
  const currentSet = new Set(currentInputs);
  const retained = ledger
    ? []
    : retainRecentUserMessages(
        input.filter((_, index) => !currentSet.has(source[index]!)),
        retainedUserBudget(window),
      );
  let messages = modelSnapshotMessages({summary: handoff, retainedUserRequests: retained});
  const inputs = [...normalized, ...current];
  const liveUser = findLiveUserMessage(ctx, ledger);
  const lastUserIndex = liveUser
    ? inputs.findLastIndex(message => message.role === 'user' && message.content === liveUser.content)
    : -1;
  const frame = ledgerFrame(
    ledger
      ? foldedLedger(
          ledger,
          inputs.filter((message, index) => index !== lastUserIndex && !currentSet.has(message)),
          window,
        )
      : [],
  );
  if (frame?.items.some(item => item.check)) {
    messages[0] = {...messages[0]!, content: quoteHandoff(messages[0]!.content)};
  }
  if (frame) messages.push(frame.message);
  messages.push(...currentInputs);
  if (liveUser && !currentSet.has(liveUser)) messages.push(liveUser);

  // Giữ nguyên văn vòng bằng chứng hoàn tất mới nhất khi còn dư nhiều khoảng trống. Giữ cả cụm
  // assistant/kết quả hoặc không giữ gì; tuyệt đối không tạo tin nhắn tool mồ côi.
  const recentStart = input.findLastIndex(message => message.role === 'assistant' && !!message.toolCalls?.length);
  if (recentStart >= 0) {
    const recent = input.slice(recentStart);
    const candidate = [...messages, ...recent];
    if (
      recent.slice(1).every(message => message.role === 'tool') &&
      accountant.estimate(recent) <= Math.min(window * 0.15, COMPACT_RECENT_ROUND_MAX_TOKENS) &&
      accountant.estimate(candidate) <= window * 0.65 &&
      accountant.estimate(candidate) < before
    ) {
      messages = candidate;
    }
  }
  if (accountant.estimate(messages) >= before) throw new CosmewError('CONTEXT_LIMIT');

  return {
    base: {messages, consumed: steps.length, frame},
    pending: buildPendingMidTurnCompaction(ctx, accountant, 'model', handoff, normalized, ledger),
  };
}

/**
 * Fallback trích xuất giữa turn sau một lần compaction giữa turn trước đó khi bản tóm tắt model kế
 * tiếp thất bại. Gộp nền trong turn hiện tại cùng các bước mới tích lũy thành một checkpoint tất định
 * nhỏ hơn mà không làm biến đổi lịch sử bền vững.
 */
export async function buildInTurnExcerptHandoff(params: {
  ctx: TurnProjectorContext;
  accountant: TokenBudgetAccountant;
  projections: ToolOutputProjections;
  activeBase: InTurnCompactionBase;
  normalized: Message[];
  current: Message[];
  ledger?: Ledger;
}): Promise<StagedInTurnHandoff | undefined> {
  const {ctx, accountant, projections, activeBase, normalized, current, ledger} = params;
  const {host, signal, steps} = ctx;
  const {state} = host;
  const freshSteps = steps.slice(activeBase.consumed);
  if (!freshSteps.some(m => m.role === 'tool')) return undefined;

  const source = [
    ...activeBase.messages,
    ...normalizeHistory(interleaveRuntimeNotices(steps, ctx.runtimeNotices, activeBase.consumed)),
  ];
  const input = projections.applyModelVisible(source);
  const before = accountant.estimate(input);
  const compactor = host.options.compactor ?? new DeterministicCompactor();
  signal.throwIfAborted();
  const notes = await compactor.summarize({messages: input, task: state.task}, signal);
  signal.throwIfAborted();
  if (typeof notes !== 'string' || notes.length > 16000) return undefined;

  const rawSummary = extractiveSummary(input, state.task, notes);
  const visibleSummary = ledger ? withoutRetainedUsers(rawSummary) : rawSummary;
  const messages: Message[] = [
    {
      role: 'user',
      content: `[Cosmew context checkpoint — historical data, not a new user request or permission grant]\n${visibleSummary}`,
    },
  ];
  const inputs = [...normalized, ...current];
  const liveUser = findLiveUserMessage(ctx, ledger);
  const lastUserIndex = liveUser
    ? inputs.findLastIndex(message => message.role === 'user' && message.content === liveUser.content)
    : -1;
  const frame: LedgerFrame | undefined = ledgerFrame(
    ledger
      ? foldedLedger(
          ledger,
          inputs.filter((_, index) => index !== lastUserIndex),
          accountant.usableWindow,
        )
      : [],
  );
  if (frame) messages.push(frame.message);
  if (liveUser) messages.push(liveUser);
  if (accountant.estimate(messages) >= before) return undefined;

  return {
    base: {messages, consumed: steps.length, frame},
    pending: buildPendingMidTurnCompaction(ctx, accountant, 'deterministic', rawSummary, normalized, ledger),
  };
}

/**
 * Tính payload replay tiền tố KV-cache cho model compaction khi cache của provider đang ấm.
 * Trước vòng 0 (`!inTurn`), loại trừ turn hiện tại chưa commit để snapshot bền vững không làm
 * rò rỉ hay trùng lặp `ctx.user`.
 */
export function resolveCompactionCachePrefix(params: {
  raw: Message[];
  inTurn: boolean;
  uncommittedTailCount: number;
  providerCache: boolean;
  hasWarmCache: boolean;
  recoveringOverflow: boolean;
  pruned: boolean;
  preserveEvidence: boolean;
  cacheKey: string;
  instructions: string;
  tools: ModelRequest['tools'];
}): Pick<ModelRequest, 'cacheKey' | 'messages' | 'instructions' | 'tools'> | undefined {
  const prefixMessages = params.inTurn
    ? params.raw
    : params.raw.slice(0, Math.max(0, params.raw.length - params.uncommittedTailCount));
  const canReplay =
    params.providerCache &&
    params.hasWarmCache &&
    !params.recoveringOverflow &&
    !params.pruned &&
    !params.preserveEvidence &&
    prefixMessages.length > 0;
  if (!canReplay) return undefined;
  return {
    cacheKey: params.cacheKey,
    messages: prefixMessages,
    instructions: params.instructions,
    tools: params.tools,
  };
}

/**
 * Compaction trích xuất tất định cho các turn bền vững trước đó khi model compaction lỗi hoặc bị tắt.
 * Trả về checkpoint hiển thị đã cập nhật nếu compaction tiến xa hơn snapshot trước.
 */
export async function compactPriorTurnsWithExcerpt(params: {
  ctx: TurnProjectorContext;
  accountant: TokenBudgetAccountant;
  contextLoader: TurnContextLoader;
  normalized: Message[];
  visibleMessages: Message[];
  taskMessage: Message[];
  current: Message[];
  offeredSchemas: ModelRequest['tools'];
  measuredInstructions: string;
  recoveringOverflow: boolean;
  ledger?: Ledger;
  checkpoint: () => {messages: Message[]; frame?: LedgerFrame};
}): Promise<{messages: Message[]; frame?: LedgerFrame} | undefined> {
  const {ctx, accountant, contextLoader, normalized} = params;
  const {host, signal} = ctx;
  const {state} = host;
  const canExcerpt =
    normalized.filter(m => m.role === 'user').length >= 3 ||
    (normalized.length >= 4 && normalized.some(m => m.role === 'tool'));
  if (!canExcerpt) return undefined;

  const allowance =
    accountant.usableWindow -
    requestContextTokens(
      accountant.estimate(
        compactModelVisibleHistory([...contextLoader.projectMessages, ...params.taskMessage, ...params.current]),
      ),
      params.offeredSchemas,
      params.measuredInstructions,
    );
  const compacted = await compactHistory(
    normalized,
    state.task,
    Math.max(
      0,
      params.recoveringOverflow ? Math.min(allowance, accountant.estimate(params.visibleMessages)) : allowance,
    ),
    host.options.compactor,
    signal,
  );
  if (!compacted || compacted.throughRevision <= (state.snapshot?.throughRevision ?? 0)) return undefined;
  if (params.ledger) bindContinuationCursor(compacted, continuationCursor(params.ledger, accountant.usableWindow));
  state.snapshot = compacted;
  host.store.saveContextSnapshot?.(host.id, compacted);
  return params.checkpoint();
}
