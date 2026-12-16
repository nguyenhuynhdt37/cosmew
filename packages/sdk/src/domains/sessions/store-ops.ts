import {
  CosmewError,
  isSessionInScope,
  type CheckpointView,
  type Message,
  type RewindOutcome,
  type RewindScope,
  type Selection,
  type SessionRecord,
  type SessionSummary,
  type ToolResult,
  type UndoInput,
  type UndoPreview,
  type UndoRedoOutcome,
} from '@cosmew/contracts';
import {visibleMessage} from '../types/helpers';
import {rememberSessionMode} from './turn-state-and-mode';
import type {SessionTurnState, SessionTurnsHost} from './types';

/** Các session của dự án này cùng cuộc chat Chung độc lập dự án; tập session mà client có thể tiếp tục. */
export function listSessions(host: SessionTurnsHost): SessionSummary[] {
  return listAllSessions(host).filter(session => isSessionInScope(session, host.ports.workspace));
}

/** Mọi session đã lưu kèm `scope`/`workspace` cho lịch sử theo nhóm. Các dòng thuộc dự án khác không thể tiếp tục. */
export function listAllSessions(host: SessionTurnsHost): SessionSummary[] {
  return host.ports.listSessions();
}

export function getSession(host: SessionTurnsHost, id: string): SessionRecord | undefined {
  const stored = host.ports.getSession(id);
  if (!stored) return undefined;
  return {
    ...stored,
    messages: stored.messages.map(visibleMessage),
    ...(stored.recovery
      ? {recovery: {...stored.recovery, messages: stored.recovery.messages.map(visibleMessage)}}
      : {}),
  };
}

export function createSession(
  host: SessionTurnsHost,
  state: SessionTurnState,
  projectScoped = false,
): {id: string; selection: Selection; messages: Message[]} {
  if (state.sending) throw new CosmewError('POLICY');
  if (state.currentSessionState) {
    host.pauseActiveGoal('Session changed.');
    host.ports.stopScheduledJob?.('all', state.currentSessionState.id, 'Session changed');
  }
  const session = host.ports.startSession(
    projectScoped ? host.ports.workspace : undefined,
    !state.currentSessionState ? (state.sessionSelectionState ?? undefined) : undefined,
  );
  rememberSessionMode(host, session.id, state.currentModeValue);
  host.clearSessionAuthorization();
  if (!state.currentSessionState) {
    host.adoptPendingEffort(session);
    host.adoptPendingFastMode(session);
  }
  state.currentSessionState = session;
  state.sessionSelectionState = null;
  state.lastUsageValue = null;
  host.notifyStateChange();
  return {
    id: state.currentSessionState.id,
    selection: {...state.currentSessionState.selection},
    messages: state.currentSessionState.messages.map(visibleMessage),
  };
}

export function resumeSession(
  host: SessionTurnsHost,
  state: SessionTurnState,
  id: string,
): {id: string; selection: Selection; messages: Message[]} {
  if (state.sending) throw new CosmewError('POLICY');
  if (state.currentSessionState && state.currentSessionState.id !== id) {
    host.pauseActiveGoal('Session switched.');
    host.ports.stopScheduledJob?.('all', state.currentSessionState.id, 'Session switched');
  }
  const mode = state.transientSessionModes.get(id) ?? host.ports.settings.read().sessionModes?.[id] ?? 'chat';
  const stored = host.ports.getSession(id);
  const session = host.ports.resumeSession(id);
  if (state.currentSessionState) state.claimedNextTurn.delete(state.currentSessionState.id);
  host.clearSessionAuthorization();
  host.clearPendingFastMode();
  state.currentSessionState = {...session, title: stored?.title};
  state.sessionSelectionState = null;
  state.currentModeValue = mode;
  state.lastUsageValue = stored?.turns?.at(-1)?.usage ?? null;
  host.notifyStateChange();
  return {
    id: state.currentSessionState.id,
    selection: {...state.currentSessionState.selection},
    messages: state.currentSessionState.messages.map(visibleMessage),
  };
}

/** Sao chép lịch sử hội thoại đã commit; cổng persistence không bao giờ phát lại tool hay grant. */
export function forkSession(
  host: SessionTurnsHost,
  state: SessionTurnState,
  id = state.currentSessionState?.id,
): {id: string; selection: Selection; messages: Message[]} {
  if (state.sending) throw new CosmewError('POLICY');
  if (!host.ports.forkSession) throw new CosmewError('UNSUPPORTED');
  if (!id) throw new CosmewError('NOT_FOUND');
  const source = host.ports.getSession(id);
  if (!source) throw new CosmewError('NOT_FOUND');
  // Kiểm tra và tạo bản sao trước để mục tiêu không hợp lệ vẫn giữ nguyên hội thoại hiện tại.
  const mode =
    id === state.currentSessionState?.id
      ? state.currentModeValue
      : (state.transientSessionModes.get(id) ?? host.ports.settings.read().sessionModes?.[id] ?? 'chat');
  const fork = host.ports.forkSession(id, source.selection);
  rememberSessionMode(host, fork.id, mode);
  host.pauseActiveGoal('Session changed.');
  host.clearSessionAuthorization();
  host.clearPendingFastMode();
  state.currentSessionState = fork;
  state.currentModeValue = mode;
  state.lastUsageValue = null;
  host.notifyStateChange();
  return {id: fork.id, selection: {...fork.selection}, messages: fork.messages.map(visibleMessage)};
}

export function deleteSession(host: SessionTurnsHost, state: SessionTurnState, id: string): boolean {
  if (state.currentSessionState?.id === id && state.sending) throw new CosmewError('POLICY');
  if (state.currentSessionState?.id === id) host.pauseActiveGoal('Session deleted.');
  const deleted = host.ports.deleteSession(id);
  if (!deleted) return false;
  state.claimedNextTurn.delete(id);
  host.deletePlanTitle(id);
  host.deleteSessionQuestions(id);
  host.deleteSessionPermissions(id);
  host.deleteSessionFastMode(id);
  state.transientSessionModes.delete(id);
  if (state.currentSessionState?.id === id) {
    host.clearSessionAuthorization();
    state.currentSessionState = null;
    state.lastUsageValue = null;
  }
  try {
    host.ports.settings.update(settings => {
      delete settings.sessionModes?.[id];
    });
  } finally {
    host.notifyStateChange();
  }
  return true;
}

export function clearSessionView(host: SessionTurnsHost, state: SessionTurnState): void {
  if (state.sending) throw new CosmewError('POLICY');
  host.pauseActiveGoal('Session cleared.');
  if (state.currentSessionState) state.claimedNextTurn.delete(state.currentSessionState.id);
  host.clearSessionAuthorization();
  state.currentSessionState = null;
  state.sessionSelectionState = null;
  host.clearAllSessionModelState();
  state.lastUsageValue = null;
  host.notifyStateChange();
}

export function activeSession(state: SessionTurnState): {id: string; selection: Selection; messages: Message[]} | null {
  if (!state.currentSessionState) return null;
  return {
    id: state.currentSessionState.id,
    selection: {...state.currentSessionState.selection},
    messages: state.currentSessionState.messages.map(visibleMessage),
  };
}

export function checkpoints(host: SessionTurnsHost, state: SessionTurnState): CheckpointView[] {
  return state.currentSessionState ? (host.ports.checkpoints?.(state.currentSessionState.id) ?? []) : [];
}

export async function createCommandFile(
  host: SessionTurnsHost,
  state: SessionTurnState,
  filename: string,
  content: string,
  signal?: AbortSignal,
): Promise<ToolResult> {
  if (state.sending || !host.toolsEnabled()) throw new CosmewError('POLICY');
  if (!host.ports.createCommandFile) throw new CosmewError('UNSUPPORTED');
  if (
    filename.length > 240 ||
    filename.split('/').some(part => !/^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,119}$/u.test(part) || part.endsWith(' ')) ||
    Buffer.byteLength(content) > 512 * 1024
  )
    throw new CosmewError('INVALID_INPUT');
  signal?.throwIfAborted();
  return host.ports.createCommandFile(filename, host.ports.sanitizeText(content), signal);
}

export async function renameCurrentSession(
  host: SessionTurnsHost,
  state: SessionTurnState,
  name?: string,
  signal?: AbortSignal,
): Promise<string> {
  if (state.sending) throw new CosmewError('POLICY');
  const session = state.currentSessionState;
  if (!session) throw new CosmewError('NOT_FOUND');
  if (!host.ports.renameSession) throw new CosmewError('UNSUPPORTED');
  if (name === undefined && !host.ports.generateSessionTitle) throw new CosmewError('UNSUPPORTED');
  signal?.throwIfAborted();
  const source = name ?? (await host.ports.generateSessionTitle!(session.id, signal));
  signal?.throwIfAborted();
  if (state.currentSessionState !== session || state.sending) throw new CosmewError('POLICY');
  const title = [
    ...host.ports
      .sanitizeText(source)
      .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]+/gu, ' ')
      .trim(),
  ]
    .slice(0, 200)
    .join('');
  if (!title) throw new CosmewError('INVALID_INPUT');
  if (!host.ports.renameSession(session.id, title)) throw new CosmewError('NOT_FOUND');
  state.currentSessionState = {...session, title};
  host.notifyStateChange();
  return title;
}

export async function previewUndo(host: SessionTurnsHost, state: SessionTurnState): Promise<UndoPreview | null> {
  if (state.sending) throw new CosmewError('POLICY');
  return state.currentSessionState ? (host.ports.previewUndo?.(state.currentSessionState.id) ?? null) : null;
}

export async function undoLast(
  host: SessionTurnsHost,
  state: SessionTurnState,
  input: UndoInput = {},
  signal?: AbortSignal,
): Promise<UndoRedoOutcome> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    (input.checkpointId !== undefined &&
      (typeof input.checkpointId !== 'string' || input.checkpointId.length < 1 || input.checkpointId.length > 128)) ||
    (input.scope !== undefined && !['both', 'conversation'].includes(input.scope))
  )
    throw new CosmewError('INVALID_INPUT');
  if (!state.currentSessionState) return {restored: false, code: 'NOTHING_TO_UNDO', message: 'Nothing to undo yet.'};
  const undo = host.ports.undoLast;
  if (!undo) throw new CosmewError('UNSUPPORTED');
  const outcome = await changeHistory(host, state, sessionId => undo.call(host.ports, sessionId, input, signal), true);
  if (outcome.learnedLesson) host.notify('lesson.learned', outcome.learnedLesson.message);
  return outcome.draft === undefined ? outcome : {...outcome, draft: host.ports.sanitizeText(outcome.draft)};
}

export async function redo(
  host: SessionTurnsHost,
  state: SessionTurnState,
  signal?: AbortSignal,
): Promise<UndoRedoOutcome> {
  if (!state.currentSessionState) return {restored: false, code: 'NOTHING_TO_REDO', message: 'Nothing to redo yet.'};
  const redoFn = host.ports.redo;
  if (!redoFn) throw new CosmewError('UNSUPPORTED');
  return changeHistory(host, state, sessionId => redoFn.call(host.ports, sessionId, signal), true);
}

export async function rewind(
  host: SessionTurnsHost,
  state: SessionTurnState,
  input: {checkpointId: string; scope: RewindScope; instructions?: string},
  signal?: AbortSignal,
): Promise<RewindOutcome> {
  const {checkpointId: id, scope} = input;
  if (input.instructions !== undefined && (typeof input.instructions !== 'string' || input.instructions.length > 4000))
    throw new CosmewError('INVALID_INPUT');
  if (
    !['conversation', 'code', 'both', 'summarize'].includes(scope) ||
    !state.currentSessionState ||
    !host.ports.rewindCheckpoint
  )
    throw new CosmewError('INVALID_INPUT');
  const rewindFn = host.ports.rewindCheckpoint;
  return changeHistory(host, state, sessionId =>
    rewindFn.call(
      host.ports,
      sessionId,
      id,
      scope,
      signal,
      input.instructions === undefined ? undefined : host.ports.sanitizeText(input.instructions.trim()),
    ),
  );
}

async function changeHistory<T extends {restored: boolean; sessionId?: string}>(
  host: SessionTurnsHost,
  state: SessionTurnState,
  change: (sessionId: string) => Promise<T>,
  keepPermissionMode = false,
): Promise<T> {
  if (state.sending || host.hasRunningBackgroundTasks()) throw new CosmewError('POLICY');
  const session = state.currentSessionState;
  if (!session) throw new CosmewError('NOT_FOUND');
  state.sending = true;
  try {
    const outcome = await change(session.id);
    if (outcome.restored && outcome.sessionId && outcome.sessionId !== session.id) {
      const next = host.ports.resumeSession(outcome.sessionId);
      const mode = host.permissionMode();
      host.pauseActiveGoal('Session changed.');
      host.clearSessionAuthorization();
      if (keepPermissionMode) host.restorePermissionMode(mode);
      state.currentSessionState = next;
      state.lastUsageValue = null;
      rememberSessionMode(host, next.id, state.currentModeValue);
    }
    host.notifyStateChange();
    return outcome;
  } finally {
    state.sending = false;
  }
}
