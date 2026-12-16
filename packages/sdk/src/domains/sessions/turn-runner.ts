import {
  CosmewError,
  type CommandOutputChunk,
  type CompactionOutcome,
  type LessonLearnedEvent,
  type ModelEvent,
  type ToolResult,
} from '@cosmew/contracts';
import {committedSessionMessages} from '../types/helpers';
import {rememberObservedContext} from './context-and-usage';
import {rememberSessionMode} from './turn-state-and-mode';
import type {SessionTurnState, SessionTurnsHost} from './types';

/**
 * Chạy lệnh `!command` người dùng gõ qua tool exec_command của workspace. Không có nhánh shell
 * thứ hai: thiếu đồng thuận thư mục, backend hay sandbox khả dụng thì không chạy gì cả.
 */
export async function runShellCommand(
  host: SessionTurnsHost,
  state: SessionTurnState,
  command: string,
  options: {signal?: AbortSignal; onOutput?: (chunk: CommandOutputChunk) => void; callId?: string} = {},
): Promise<ToolResult & {learnedLesson?: LessonLearnedEvent}> {
  if (state.currentModeValue !== 'chat' || state.sending) throw new CosmewError('POLICY');
  if (!host.toolsEnabled() || !host.ports.runShellCommand) throw new CosmewError('UNSUPPORTED');
  if (!command.trim()) throw new CosmewError('INVALID_INPUT');
  if (!state.currentSessionState) {
    const session = host.ports.startSession();
    rememberSessionMode(host, session.id, state.currentModeValue);
    host.adoptPendingFastMode(session);
    state.currentSessionState = session;
  }
  const session = state.currentSessionState;
  host.resetSandboxStats();
  state.sending = true;
  const shellAbort = new AbortController();
  state.sendAbort = shellAbort;
  const shellSignal = options.signal ? AbortSignal.any([options.signal, shellAbort.signal]) : shellAbort.signal;
  try {
    const result = await host.ports.runShellCommand(command, shellSignal, options.onOutput, {
      sessionId: session.id,
      callId: options.callId ?? `shell-${crypto.randomUUID()}`,
    });
    host.recordSandboxDenied(result);
    if (result.learnedLesson) host.notify('lesson.learned', result.learnedLesson.message);
    return result;
  } finally {
    state.sending = false;
    state.sendAbort = undefined;
    const stored = host.ports.getSession(session.id);
    if (stored) session.messages = committedSessionMessages(stored);
    host.notifyStateChange();
  }
}

export async function* sendMessage(
  host: SessionTurnsHost,
  state: SessionTurnState,
  content: string,
  options?: {signal?: AbortSignal; maxOutputTokens?: number; maxEstimatedCostUSD?: number; projectScoped?: boolean},
): AsyncIterable<ModelEvent> {
  const trimmed = [content.trim(), ...host.pendingImages().map(i => i.view.label)].filter(Boolean).join('\n');
  if (!trimmed) throw new CosmewError('INVALID_INPUT');
  if (state.sending) throw new CosmewError('POLICY');
  if (!state.currentSessionState) {
    const session = host.ports.startSession(
      options?.projectScoped ? host.ports.workspace : undefined,
      state.sessionSelectionState ?? undefined,
    );
    rememberSessionMode(host, session.id, state.currentModeValue);
    host.adoptPendingFastMode(session);
    state.currentSessionState = session;
    state.sessionSelectionState = null;
    host.adoptPendingEffort(session);
  }
  if (!host.ports.skipAdvisoryMetadataOnSend) host.refreshModelMetadata();
  const images = host.drainAttachmentsForSend();
  const session = state.currentSessionState;
  const claimed = state.claimedNextTurn.get(session.id);
  const queuedInputId = claimed?.content === trimmed ? claimed.id : undefined;
  host.resetSandboxStats();
  state.sending = true;
  const sendAbort = new AbortController();
  state.sendAbort = sendAbort;
  const turnSignal = options?.signal ? AbortSignal.any([options.signal, sendAbort.signal]) : sendAbort.signal;
  state.streamingText = '';
  state.streamingSteps = [];
  state.lastUsageValue = null;
  state.activeTurnId = undefined;
  host.emitReactiveEvent('thinking', 'Preparing request');
  let assistantText = '';
  let responseStart = 0;
  let completed = false;
  let usageRefresh: ReturnType<typeof setTimeout> | undefined;
  const flushUsage = () => {
    clearTimeout(usageRefresh);
    usageRefresh = undefined;
    state.statusUsageValue = null;
  };
  try {
    await host.awaitWorkspacePrep(turnSignal);
    const {reasoningEffort, fastMode} = host.status();
    for await (const event of host.ports.sendTurn(
      session.id,
      trimmed,
      turnSignal,
      options?.maxOutputTokens,
      options?.maxEstimatedCostUSD,
      reasoningEffort ?? undefined,
      queuedInputId,
      images.length ? images : undefined,
      fastMode || undefined,
    )) {
      switch (event.type) {
        case 'started':
          state.activeTurnId ??= event.requestId;
          responseStart = assistantText.length;
          host.emitReactiveEvent('waiting', 'Waiting for provider');
          break;
        case 'textDelta':
          assistantText += event.text;
          state.streamingText = assistantText;
          host.emitReactiveEvent('streaming');
          break;
        case 'reasoningDelta':
          host.emitReactiveEvent('reasoning', 'Provider thinking');
          break;
        case 'context':
          rememberObservedContext(host, session.selection, event.context);
          host.notifyStateChange();
          break;
        case 'usage':
          state.lastUsageValue = event.usage;
          usageRefresh ??= setTimeout(() => {
            usageRefresh = undefined;
            host.notifyStateChange();
          }, 100);
          break;
        case 'context.compacted':
          flushUsage();
          host.notifyStateChange();
          break;
        case 'toolCallComplete':
          state.streamingSteps.push({role: 'assistant', content: '', toolCalls: [event.call]});
          host.emitReactiveEvent('tool', event.call.name);
          break;
        case 'toolResult':
          host.recordSandboxDenied(event.result);
          state.streamingSteps.push({
            role: 'tool',
            content: event.result.content,
            toolCallId: event.result.callId,
            toolName: event.result.name,
          });
          host.notifyStateChange();
          break;
        case 'responseDiscarded':
          // Văn bản tạm của phản hồi bị thử lại hoặc bị ngắt ưu tiên sẽ bị huỷ bỏ (ADR 0033).
          assistantText = assistantText.slice(0, responseStart);
          state.streamingText = assistantText;
          host.notifyStateChange();
          break;
        case 'inputDeferred':
          host.emitReactiveEvent(
            'thinking',
            `${event.steerIds.length} accepted instruction(s) deferred to the next turn (${event.reason})`,
          );
          break;
        case 'steered':
          // Tin nhắn steering bắt đầu hiển thị với mô hình tại đây; phần văn bản trước thuộc phản hồi cũ.
          if (assistantText) state.streamingSteps.push({role: 'assistant', content: assistantText});
          state.streamingSteps.push({role: 'user', content: event.content});
          assistantText = '';
          state.streamingText = '';
          host.notifyStateChange();
          break;
        case 'hook.ran':
          host.emitHookRan(event);
          break;
        case 'lesson.learned':
          host.notify('lesson.learned', event.message);
          break;
        case 'subagent.started':
        case 'subagent.progress':
        case 'subagent.finished':
          host.handleSubagentEvent(session.id, event);
          break;
        case 'completed': {
          completed = event.endTurn !== false;
          flushUsage();
          state.lastUsageValue = event.usage;
          state.streamingText = '';
          state.streamingSteps = [];
          const stored = host.ports.getSession(session.id);
          if (stored) session.messages = committedSessionMessages(stored);
          else session.messages.push({role: 'user', content: trimmed}, {role: 'assistant', content: assistantText});
          if (state.currentModeValue === 'chat' && !turnSignal.aborted && host.ports.afterTurnCompleted) {
            try {
              const savedMemories = await host.ports.afterTurnCompleted(
                {sessionId: session.id, selection: session.selection, messages: session.messages},
                turnSignal,
              );
              if (Array.isArray(savedMemories) && savedMemories.length) {
                const labels = savedMemories.map(name => host.ports.sanitizeText(name)).join(', ');
                host.notify('memory.extracted', `Auto-saved ${savedMemories.length} memory entry: ${labels}`);
              }
            } catch {
              /* Trích xuất auto-memory chạy cố gắng tối đa và không bao giờ làm lỗi turn đã hoàn tất. */
            }
          }
          host.emitReactiveEvent('done', event.finishReason);
          break;
        }
      }
      yield event;
    }
    if (completed && !turnSignal.aborted) {
      host.notifyDesktop({
        id: `turn:${state.activeTurnId ?? crypto.randomUUID()}:completed`,
        kind: 'turn_completed',
        sessionId: session.id,
        body: 'Turn completed',
      });
    }
  } catch (err) {
    try {
      const stored = host.ports.getSession(session.id);
      if (stored?.recovery) {
        session.messages = stored.recovery.messages;
      }
    } catch {
      /* Giữ nguyên lỗi gốc của turn nếu kho lưu session không khả dụng lúc dọn dẹp. */
    }
    const code = err instanceof CosmewError ? err.code : 'ERROR';
    host.emitReactiveEvent('error', code);
    if (code !== 'CANCELLED' && !turnSignal.aborted) {
      host.notifyDesktop({
        id: `turn:${state.activeTurnId ?? crypto.randomUUID()}:failed`,
        kind: 'turn_failed',
        sessionId: session.id,
        body: `Turn failed [${code}]`,
      });
    }
    throw err;
  } finally {
    flushUsage();
    // Lượt đặt chỗ chỉ là tạm thời; dòng inbox được backend xác nhận nguyên tử.
    state.claimedNextTurn.delete(session.id);
    state.sending = false;
    state.sendAbort = undefined;
    state.activeTurnId = undefined;
    state.streamingText = '';
    state.streamingSteps = [];
    host.ports.notifyScheduledIdle?.(session.id);
  }
}

/**
 * `/compact [instructions]` (ADR 0054): thay lịch sử cũ hiển thị với mô hình bằng bản tóm tắt
 * bàn giao do mô hình viết kèm các tin nhắn người dùng gần đây.
 */
export async function compact(
  host: SessionTurnsHost,
  state: SessionTurnState,
  instructions?: string,
  options?: {signal?: AbortSignal},
): Promise<CompactionOutcome> {
  if (state.sending) throw new CosmewError('POLICY');
  if (!host.ports.compactSession) throw new CosmewError('UNSUPPORTED');
  const session = state.currentSessionState;
  if (!session) return {compacted: false, tokensBefore: 0, tokensAfter: 0, usage: null, reason: 'empty'};
  host.resetSandboxStats();
  state.sending = true; // chặn sendMessage và đổi session trong lúc đang ghi checkpoint
  host.emitReactiveEvent('thinking', 'Compacting context');
  try {
    const outcome = await host.ports.compactSession(session.id, instructions?.trim() || undefined, options?.signal);
    if (outcome.usage) state.lastUsageValue = outcome.usage;
    return outcome;
  } finally {
    state.sending = false;
    state.statusUsageValue = null;
    host.emitReactiveEvent('idle');
    host.notifyStateChange();
  }
}

/** Quyết định tường minh từ người dùng/host. Mã yêu cầu gắn phạm vi với hội thoại hiện tại. */
export async function supersedeRequirement(
  host: SessionTurnsHost,
  state: SessionTurnState,
  id: string,
  byId: string,
): Promise<void> {
  if (state.sending) throw new CosmewError('POLICY');
  if (!host.ports.supersedeRequirement) throw new CosmewError('UNSUPPORTED');
  if (!state.currentSessionState) throw new CosmewError('NOT_FOUND');
  host.ports.supersedeRequirement(state.currentSessionState.id, id, byId);
  host.notifyStateChange();
}
