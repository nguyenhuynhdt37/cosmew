import {
  EMPTY_TOKEN_OPTIMIZATION_AUDIT,
  auditTokenOptimization,
  effectiveAutoCompactThreshold,
  type Message,
  type ModelEvent,
  type Selection,
  type SessionRecord,
  type TokenOptimizationAudit,
} from '@cosmew/contracts';
import {summarizeUsage} from '../../telemetry';
import type {SessionTurnState, SessionTurnsHost} from './types';

/** Ghi nhớ kích thước cửa sổ ngữ cảnh mà runtime thực sự báo cáo, chỉ cho đúng tài khoản và mô hình này. */
export function rememberObservedContext(
  host: SessionTurnsHost,
  selection: Selection,
  context: Extract<ModelEvent, {type: 'context'}>['context'],
): void {
  if (context.source === 'estimate' || context.limitTokens == null) return;
  host.ports.settings.update(settings => {
    const signedIn = settings.accounts.some(a => a.id === selection.accountId && a.status !== 'logged-out');
    if (!signedIn) return;
    const model = settings.catalogs
      .find(cache => cache.accountId === selection.accountId)
      ?.models.find(m => m.id === selection.modelId);
    // Không bao giờ ghi đè giới hạn do danh mục provider công bố; chỉ làm mới các quan sát trước đó.
    if (model && (model.contextLimit == null || model.metadataSource?.endsWith(':observed-context'))) {
      model.contextLimit = context.limitTokens;
      model.metadataSource = `${context.source}:observed-context`;
      model.metadataFetchedAt = context.measuredAt;
    }
  });
}

export function usage(host: SessionTurnsHost, state: SessionTurnState) {
  return usageFromRecord(state.currentSessionState ? host.ports.getSession(state.currentSessionState.id) : undefined);
}

function usageFromRecord(record?: SessionRecord) {
  const turns = record?.turns ?? [];
  const completed = turns.filter(t => t.outcome === 'completed').length;
  // Steering gửi vào giữa turn là tin nhắn người dùng của chính turn đó, không phải một turn mới.
  const steered =
    record?.recovery?.turns.reduce(
      (n, turn) => n + turn.events.filter(e => e.data.type === 'user.steered').length,
      0,
    ) ?? 0;
  return summarizeUsage(
    turns,
    Math.max(
      0,
      (record?.messages.filter(m => m.role === 'user' && m.state === 'committed').length ?? 0) - completed - steered,
    ),
    record?.additionalUsage,
    record?.recovery?.compaction,
  );
}

function auditContext(state: SessionTurnState, history: readonly Message[]): TokenOptimizationAudit {
  if (!history.length) return EMPTY_TOKEN_OPTIMIZATION_AUDIT;
  const lastMessage = history.at(-1);
  const cached = state.contextAuditCache.get(history);
  if (cached && cached.length === history.length && cached.lastMessage === lastMessage) {
    return cached.audit;
  }
  const audit = auditTokenOptimization(history);
  state.contextAuditCache.set(history, {length: history.length, lastMessage, audit});
  return audit;
}

export function computeContext(host: SessionTurnsHost, state: SessionTurnState, draft = '') {
  const status = host.status();
  const history = state.currentSessionState?.messages ?? [];
  const record = state.currentSessionState ? host.ports.getSession(state.currentSessionState.id) : undefined;
  const pending = state.sending ? record?.messages.filter(message => message.state === 'pending').at(-1) : undefined;
  const trimmedDraft = draft.trim();
  const requestDraft = /^[\/!]/.test(trimmedDraft) ? '' : trimmedDraft;
  const images = host.pendingImages();
  const draftContent = [requestDraft, ...images.map(image => image.view.label)].filter(Boolean).join('\n');
  const draftMessage: Message | undefined = draftContent
    ? {
        role: 'user',
        content: draftContent,
        ...(images.length ? {attachments: images.map(image => image.attachment)} : {}),
      }
    : undefined;
  const preview = host.ports.previewContext?.(
    status.selection,
    state.currentSessionState?.id,
    pending ? {role: pending.role, content: pending.content} : draftMessage,
  );
  const tail: Message[] = [
    ...(pending ? [{role: pending.role, content: pending.content}] : []),
    ...(pending ? state.streamingSteps : []),
    ...(pending && state.streamingText ? [{role: 'assistant' as const, content: state.streamingText}] : []),
    ...(requestDraft ? [{role: 'user' as const, content: requestDraft}] : []),
  ];
  // Với mảng JSON, số byte UTF-8 là tổng cộng dồn của các phần tử đã tuần tự hoá và dấu phẩy.
  const count = history.length + tail.length;
  let bytes = 2 + Math.max(0, count - 1);
  for (const message of preview ? [] : [...history, ...tail]) {
    let length = state.contextMessageBytes.get(message);
    if (length === undefined) {
      length = Buffer.byteLength(JSON.stringify(message), 'utf8');
      state.contextMessageBytes.set(message, length);
    }
    bytes += length;
  }
  const instructionBytes = host.projectContext()?.usedBytes ?? 0;
  const messageCount = preview?.messages ?? count + (instructionBytes ? 1 : 0);
  const estimate =
    preview?.estimateTokens ?? (messageCount ? Math.ceil((bytes + instructionBytes) / 4) + messageCount * 16 + 64 : 0);
  const latest = record?.turns?.findLast(turn => turn.kind !== 'user-shell');
  const observation = record?.turns?.findLast(
    turn =>
      turn.accountId === status.selection?.accountId &&
      turn.modelId === status.selection?.modelId &&
      turn.context &&
      turn.context.source !== 'estimate',
  );
  const last = observation?.context ?? null;
  const limit = preview?.limitTokens ?? last?.limitTokens ?? status.activeModel?.contextLimit ?? null;
  const reserve = preview?.outputReserve ?? 0;
  const usableWindow = limit != null ? Math.max(0, limit - reserve) : 0;
  const autoCompactThresholdTokens =
    preview?.autoCompactThresholdTokens ?? (limit != null ? effectiveAutoCompactThreshold(usableWindow) : null);
  const tokenOptimization =
    preview?.tokenOptimization ??
    (state.currentSessionState ? auditContext(state, history) : EMPTY_TOKEN_OPTIMIZATION_AUDIT);
  return {
    autoCompact: host.userPreferences().autoCompact,
    autoCompactThresholdTokens,
    estimateTokens: estimate,
    estimateMethod: preview
      ? 'Cosmew request estimate (about 3 UTF-8 bytes/token)'
      : 'UTF-8 bytes / 4 + message overhead; no exact tokenizer',
    estimateSource: preview?.prepared ? 'prepared' : preview ? 'preview' : 'history',
    limitTokens: limit,
    outputReserve: reserve,
    outputLimit: status.activeModel?.outputLimit ?? null,
    estimatedPercent: limit ? Math.round((estimate / limit) * 1000) / 10 : null,
    measuredCurrentHistory:
      !preview &&
      !!observation &&
      observation?.requestId === latest?.requestId &&
      !requestDraft.trim() &&
      (!state.sending || latest?.outcome === 'pending') &&
      last?.usedTokens != null &&
      last.limitTokens != null,
    lastMeasured: last,
    metadataSource: status.activeModel?.metadataSource ?? null,
    metadataAt: status.activeModel?.metadataFetchedAt ?? null,
    projectInstructionBytes: instructionBytes,
    messages: messageCount,
    tokenOptimization,
  };
}
