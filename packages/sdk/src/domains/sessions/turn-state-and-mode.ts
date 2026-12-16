import {
  CosmewError,
  turnBudgetSchema,
  type PromptHistoryEntry,
  type PromptHistoryScope,
  type QueuedInputEntry,
  type RetractQueuedOptions,
  type SteerOutcome,
  type TurnBudget,
} from '@cosmew/contracts';
import type {AgentMode} from '../types/client-types';
import type {SessionTurnState, SessionTurnsHost} from './types';

/** Tuỳ chọn người dùng chỉ ràng buộc phạm vi xử lý, không cấp quyền tool hay khôi phục grant phiên. */
export function defaultTurnBudget(host: SessionTurnsHost): {value: TurnBudget | undefined; source: 'default' | 'user'} {
  const value = host.ports.settings.read().agentPreferences?.turnBudget;
  return {value: value ? {...value} : undefined, source: value ? 'user' : 'default'};
}

/** Lưu bền vững ngân sách được chọn tường minh và áp dụng cho các turn sau của client này. */
export function setDefaultTurnBudget(host: SessionTurnsHost, state: SessionTurnState, budget: TurnBudget | null): void {
  if (state.sending) throw new CosmewError('POLICY');
  const parsed = budget === null ? undefined : turnBudgetSchema.safeParse(budget);
  if (parsed && !parsed.success) throw new CosmewError('INVALID_INPUT');
  const value = parsed?.success && Object.keys(parsed.data).length ? parsed.data : undefined;
  host.ports.settings.update(settings => {
    settings.agentPreferences ??= {};
    if (value) settings.agentPreferences.turnBudget = value;
    else delete settings.agentPreferences.turnBudget;
  });
  state.turnBudgetValue = value;
  host.notifyStateChange();
}

/** Chế độ chỉ giới hạn hành vi; khác với grant phiên, có thể khôi phục an toàn cùng session. */
export function rememberSessionMode(host: SessionTurnsHost, sessionId: string, mode: AgentMode): void {
  host.ports.settings.update(settings => {
    settings.sessionModes ??= {};
    settings.sessionModes[sessionId] = mode;
  });
}

export function setMode(host: SessionTurnsHost, state: SessionTurnState, mode: AgentMode): AgentMode {
  if (!['chat', 'plan', 'review'].includes(mode)) throw new CosmewError('INVALID_INPUT');
  if (state.sending) throw new CosmewError('POLICY');
  if (mode !== 'plan' && host.permissionMode() !== 'plan') host.cancelPlanApproval();
  if (state.currentSessionState) rememberSessionMode(host, state.currentSessionState.id, mode);
  if (state.currentSessionState) state.transientSessionModes.delete(state.currentSessionState.id);
  state.currentModeValue = mode;
  host.notifyStateChange();
  return state.currentModeValue;
}

export function cycleMode(host: SessionTurnsHost, state: SessionTurnState): AgentMode {
  const order: AgentMode[] = ['chat', 'plan', 'review'];
  const idx = order.indexOf(state.currentModeValue);
  return setMode(host, state, order[(idx + 1) % order.length]!);
}

/** Ngân sách thực thi người dùng đặt cho mỗi turn, hoặc undefined khi không giới hạn. */
export function turnBudget(state: SessionTurnState): TurnBudget | undefined {
  return state.turnBudgetValue ? {...state.turnBudgetValue} : undefined;
}

export function setAdditionalInstructions(
  host: SessionTurnsHost,
  state: SessionTurnState,
  text: string | undefined,
): void {
  if (text === undefined || !text.trim()) {
    state.extraInstructionsValue = undefined;
    host.notifyStateChange();
    return;
  }
  const trimmed = text.trim();
  if (Buffer.byteLength(trimmed, 'utf8') > 16384 || trimmed.includes('\0')) throw new CosmewError('INVALID_INPUT');
  state.extraInstructionsValue = trimmed;
  host.notifyStateChange();
}

export function setTurnBudget(
  host: SessionTurnsHost,
  state: SessionTurnState,
  budget: TurnBudget | null,
): TurnBudget | undefined {
  if (budget === null) state.turnBudgetValue = undefined;
  else {
    const parsed = turnBudgetSchema.safeParse(budget);
    if (!parsed.success) throw new CosmewError('INVALID_INPUT');
    state.turnBudgetValue = Object.keys(parsed.data).length ? parsed.data : undefined;
  }
  host.notifyStateChange();
  return turnBudget(state);
}

export function submitWhileBusy(
  host: SessionTurnsHost,
  state: SessionTurnState,
  content: string,
):
  | {disposition: 'steered'; steerId: string}
  | {disposition: 'queued'; position: number}
  | {disposition: 'rejected'; reason: 'not_steerable' | 'empty_input' | 'idle' | 'queue_unavailable'} {
  const trimmed = content.trim();
  if (!trimmed) return {disposition: 'rejected', reason: 'empty_input'};
  if (!state.sending || !state.currentSessionState) return {disposition: 'rejected', reason: 'idle'};
  const outcome = steerMessage(host, state, trimmed);
  if (outcome.accepted) return {disposition: 'steered', steerId: outcome.steerId};
  if (outcome.reason === 'no_active_turn' || outcome.reason === 'turn_mismatch') {
    if (!host.ports.enqueueNextTurn || !host.ports.listNextTurn)
      return {disposition: 'rejected', reason: 'queue_unavailable'};
    host.ports.enqueueNextTurn(state.currentSessionState.id, trimmed);
    host.notifyStateChange();
    return {disposition: 'queued', position: queuedMessages(host, state).length};
  }
  return {disposition: 'rejected', reason: outcome.reason};
}

/** Giữ chỗ tin nhắn tiếp theo cho session này; chỉ xoá khi có xác nhận chấp nhận bền vững từ người dùng. */
export function takeQueuedMessage(host: SessionTurnsHost, state: SessionTurnState): string | undefined {
  const id = state.currentSessionState?.id;
  if (state.sending || !id || state.claimedNextTurn.has(id)) return undefined;
  const next = host.ports.listNextTurn?.(id)[0];
  if (!next) return undefined;
  state.claimedNextTurn.set(id, next);
  host.notifyStateChange();
  return next.content;
}

/** Giải phóng quyền giữ tin nhắn hàng đợi chưa tiêu thụ nếu lượt gửi bị huỷ trước khi `sendMessage()` chạy. */
export function releaseQueuedMessage(host: SessionTurnsHost, state: SessionTurnState, sessionId?: string): void {
  const id = sessionId ?? state.currentSessionState?.id;
  if (!id || !state.claimedNextTurn.has(id)) return;
  state.claimedNextTurn.delete(id);
  host.notifyStateChange();
}

export function queuedMessages(host: SessionTurnsHost, state: SessionTurnState): readonly string[] {
  return state.currentSessionState
    ? (host.ports.listNextTurn?.(state.currentSessionState.id) ?? []).map(input => input.content)
    : [];
}

/** Các chỉ dẫn đã chấp nhận mà turn trước chưa kịp xử lý; tin nhắn gửi kế tiếp sẽ chuyển chúng trước. */
export function queuedInput(
  host: SessionTurnsHost,
  state: SessionTurnState,
): readonly {steerId: string; content: string}[] {
  if (!state.currentSessionState) return [];
  const id = state.currentSessionState.id;
  return [
    ...(host.ports.queuedInput?.(id) ?? []),
    ...(host.ports.listNextTurn?.(id) ?? []).map(p => ({steerId: p.id, content: p.content})),
  ].map(p => ({...p}));
}

/** Chuyển lease shell khi có thể; ngược lại ngắt ngang. Hộp thư bền vững sẽ chuyển tiếp lượt sau. */
export function sendQueuedNow(
  host: SessionTurnsHost,
  state: SessionTurnState,
): 'backgrounded' | 'interrupted' | 'idle' {
  if (!state.sending) return 'idle';
  const sessionId = state.currentSessionState?.id;
  if (sessionId) host.ports.queueSteeringForNextTurn?.(sessionId);
  if (host.backgroundCurrentTask()) return 'backgrounded';
  state.sendAbort?.abort();
  return 'interrupted';
}

export function retractQueuedInput(host: SessionTurnsHost, state: SessionTurnState): string {
  const id = state.currentSessionState?.id;
  if (!id) return '';
  if (host.ports.retractQueuedEntries)
    return retractQueuedEntries(host, state)
      .map(entry => entry.content)
      .join('\n');
  // Backend cũ không thể loại trừ dữ liệu đầu vào đã bàn giao cho bên gọi.
  if (state.claimedNextTurn.has(id)) throw new CosmewError('POLICY');
  if (!host.ports.retractQueuedInput) throw new CosmewError('UNSUPPORTED');
  const text = host.ports.retractQueuedInput(id);
  host.notifyStateChange();
  return host.ports.sanitizeText(text);
}

/** Thu hồi có chọn lọc theo kiểu nguyên tử. Snapshot không bao giờ là thẩm quyền bàn giao hay thu hồi. */
export function retractQueuedEntries(
  host: SessionTurnsHost,
  state: SessionTurnState,
  options: RetractQueuedOptions = {},
): QueuedInputEntry[] {
  const id = state.currentSessionState?.id;
  if (!id) return [];
  if (!host.ports.retractQueuedEntries) throw new CosmewError('UNSUPPORTED');
  const claimed = state.claimedNextTurn.get(id);
  const entries = host.ports.retractQueuedEntries(id, {
    ...options,
    // Chỉ client này sở hữu lượt giữ chỗ. Bên gọi không thể thay thế hay che giấu danh tính đó.
    claimedIds: claimed ? [claimed.id] : [],
  });
  host.notifyStateChange();
  return entries.map(e => ({...e, content: host.ports.sanitizeText(e.content)}));
}

export function promptHistory(
  host: SessionTurnsHost,
  state: SessionTurnState,
  input: {scope: PromptHistoryScope; limit?: number} = {scope: 'everywhere'},
): PromptHistoryEntry[] {
  if (
    !['session', 'project', 'everywhere'].includes(input.scope) ||
    (input.limit !== undefined && (!Number.isFinite(input.limit) || input.limit < 1))
  )
    throw new CosmewError('INVALID_INPUT');
  if (!host.ports.promptHistory) throw new CosmewError('UNSUPPORTED');
  const limit = Math.min(200, Math.floor(input.limit ?? 100));
  return host.ports
    .promptHistory({...input, limit, workspace: host.ports.workspace, sessionId: state.currentSessionState?.id})
    .slice(0, limit)
    .map(e => ({...e, content: host.ports.sanitizeText(e.content).slice(0, 16000)}));
}

export function steerMessage(host: SessionTurnsHost, state: SessionTurnState, content: string): SteerOutcome {
  const trimmed = content.trim();
  if (!trimmed) return {accepted: false, reason: 'empty_input'};
  if (!state.sending || !state.currentSessionState) return {accepted: false, reason: 'no_active_turn'};
  if (state.currentModeValue === 'review' || !host.ports.steerTurn) return {accepted: false, reason: 'not_steerable'};
  const outcome = host.ports.steerTurn(state.currentSessionState.id, trimmed, state.activeTurnId);
  host.emitReactiveEvent(
    'thinking',
    outcome.accepted ? 'Steering queued for the next model request' : `Steering not accepted: ${outcome.reason}`,
  );
  return outcome;
}
