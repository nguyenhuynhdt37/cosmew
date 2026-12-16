import type {
  ContextSnapshot,
  ConversationStore,
  Message,
  TokenOptimizationAudit,
  ToolDescriptor,
} from '@cosmew/contracts';
import {auditTokenOptimization, compactModelVisibleHistory, contextSize} from '../context/builder';
import {continuationHistory, useContextSnapshot} from '../context/compaction';
import {deriveContinuationLedger} from '../context/continuation-ledger';
import type {ReadVisibility} from '../context/read-visibility';
import {estimateInitialContext} from './request-context';
import {SAFETY_LIMITS, type ActiveTurn, type ConversationOptions, type ConversationState} from './turn-types';

export function isLiveToolOffer({name}: ToolDescriptor): boolean {
  // MCP, khám phá skill, chuyển chế độ plan động và trạng thái UI tương tác vẫn giữ khả năng dùng trực tiếp.
  return (
    name.startsWith('mcp__') ||
    name === 'tool_search' ||
    name === 'mcp_resource' ||
    name === 'skill' ||
    name === 'enter_plan_mode' ||
    name === 'write_plan' ||
    name === 'request_user_input' ||
    name === 'exit_plan_mode'
  );
}

/**
 * Cache kích thước ngữ cảnh của session rảnh và kiểm toán tối ưu token để các lời gọi `previewContext`
 * lặp lại không phải tính lại phép chiếu snapshot hay kiểm toán khả năng đọc trên lịch sử không đổi.
 */
export class ContextPreviewCache {
  private previewHistory?: {
    source: readonly Message[];
    length: number;
    snapshot?: ContextSnapshot;
    count: number;
    bytes: number;
    media: number;
  };
  private lastTokenAudit?: {
    source: readonly Message[];
    length: number;
    lastMessage: Message | undefined;
    audit: TokenOptimizationAudit;
  };

  recordTurnAudit(messages: readonly Message[], audit: TokenOptimizationAudit | undefined): void {
    if (!audit) return;
    this.lastTokenAudit = {
      source: messages,
      length: messages.length,
      lastMessage: messages.at(-1),
      audit,
    };
  }

  invalidateAudit(): void {
    this.lastTokenAudit = undefined;
  }

  preview(input: {
    active: ActiveTurn | undefined;
    state: ConversationState;
    store: ConversationStore;
    sessionId: string;
    readVisibility: ReadVisibility;
    draft: Message | undefined;
    projectBytes: number;
    descriptors: () => ToolDescriptor[];
    options: ConversationOptions;
    modelId: string;
  }) {
    const {active, state, store, sessionId, readVisibility, draft, projectBytes, descriptors, options, modelId} = input;
    if (active?.requestContext) {
      return {
        ...active.requestContext,
        prepared: true as const,
        ...(active.tokenOptimization ? {tokenOptimization: active.tokenOptimization} : {}),
      };
    }
    const {messages, snapshot} = state;
    let prefix = this.previewHistory;
    let resolvedHistory: Message[] | undefined;
    if (prefix?.source !== messages || prefix.length !== messages.length || prefix.snapshot !== snapshot) {
      resolvedHistory = this.resolveHistory(messages, snapshot, store, sessionId, options);
      prefix = {
        source: messages,
        length: messages.length,
        snapshot,
        count: resolvedHistory.length,
        ...contextSize(resolvedHistory),
      };
      this.previewHistory = prefix;
    }
    const lastMessage = messages.at(-1);
    let tokenOptimization: TokenOptimizationAudit;
    if (
      this.lastTokenAudit &&
      this.lastTokenAudit.source === messages &&
      this.lastTokenAudit.length === messages.length &&
      this.lastTokenAudit.lastMessage === lastMessage
    ) {
      tokenOptimization = this.lastTokenAudit.audit;
    } else {
      const history = resolvedHistory ?? this.resolveHistory(messages, snapshot, store, sessionId, options);
      const compacted = compactModelVisibleHistory(history);
      tokenOptimization = auditTokenOptimization(history, readVisibility.project(compacted, 0).messages);
      this.lastTokenAudit = {source: messages, length: messages.length, lastMessage, audit: tokenOptimization};
    }
    const queued = state.pendingInput.map(entry => entry.message);
    return {
      ...estimateInitialContext(
        [...queued, ...(draft ? [draft] : [])],
        {descriptors},
        options,
        projectBytes,
        prefix,
        modelId,
      ),
      tokenOptimization,
    };
  }

  private resolveHistory(
    messages: Message[],
    snapshot: ContextSnapshot | undefined,
    store: ConversationStore,
    sessionId: string,
    options: ConversationOptions,
  ): Message[] {
    const recovered = snapshot ? store.recover?.(sessionId) : undefined;
    return recovered
      ? continuationHistory(
          messages,
          recovered,
          deriveContinuationLedger(recovered),
          options.contextLimit?.() ?? SAFETY_LIMITS.unknownContextTokens,
          snapshot,
        ).messages
      : useContextSnapshot(messages, snapshot);
  }
}
