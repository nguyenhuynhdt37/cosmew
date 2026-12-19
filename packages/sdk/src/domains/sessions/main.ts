import type {
  CheckpointView,
  CommandOutputChunk,
  CompactionOutcome,
  LessonLearnedEvent,
  Message,
  ModelEvent,
  PromptHistoryEntry,
  PromptHistoryScope,
  QueuedInputEntry,
  RequestContext,
  RetractQueuedOptions,
  RewindOutcome,
  RewindScope,
  Selection,
  SessionInterventionStats,
  SessionRecord,
  SessionSummary,
  SteerOutcome,
  ToolResult,
  TurnBudget,
  UndoInput,
  UndoPreview,
  UndoRedoOutcome,
  Usage,
} from '@cosmew/contracts';
import type {AgentMode, ClientSessionState} from '../types/client-types';
import {computeContext, usage} from './context-and-usage';
import {
  activeSession,
  checkpoints,
  clearSessionView,
  createCommandFile,
  createSession,
  deleteSession,
  forkSession,
  getSession,
  listAllSessions,
  listSessions,
  previewUndo,
  redo,
  renameCurrentSession,
  resumeSession,
  rewind,
  undoLast,
} from './store-ops';
import {compact, runShellCommand, sendMessage, supersedeRequirement} from './turn-runner';
import {
  cycleMode,
  defaultTurnBudget,
  promptHistory,
  queuedInput,
  queuedMessages,
  releaseQueuedMessage,
  rememberSessionMode,
  retractQueuedEntries,
  retractQueuedInput,
  sendQueuedNow,
  setAdditionalInstructions,
  setDefaultTurnBudget,
  setMode,
  setTurnBudget,
  steerMessage,
  submitWhileBusy,
  takeQueuedMessage,
  turnBudget,
} from './turn-state-and-mode';
import type {SessionTurnState, SessionTurnStatusView, SessionTurnsHost} from './types';

export type {RequestContext, SessionTurnStatusView, SessionTurnsHost};

/**
 * Quản lý trạng thái session hiện tại, thực thi turn, buffer streaming, hoàn tác/làm lại/quay lui,
 * steering/hàng đợi, compaction, tóm tắt mức dùng và ước lượng ngân sách ngữ cảnh.
 */
export class SessionTurnsController {
  private readonly state: SessionTurnState;

  constructor(private readonly host: SessionTurnsHost) {
    this.state = {
      currentSessionState: null,
      sessionSelectionState: null,
      transientSessionModes: new Map(),
      currentModeValue: 'chat',
      turnBudgetValue: host.ports.settings.read().agentPreferences?.turnBudget,
      extraInstructionsValue: undefined,
      lastUsageValue: null,
      statusUsageValue: null,
      sending: false,
      sendAbort: undefined,
      activeTurnId: undefined,
      claimedNextTurn: new Map(),
      streamingText: '',
      streamingSteps: [],
      contextMessageBytes: new WeakMap(),
      contextAuditCache: new WeakMap(),
    };
  }

  currentSession(): ClientSessionState | null {
    return this.state.currentSessionState;
  }

  setCurrentSession(session: ClientSessionState | null): void {
    this.state.currentSessionState = session;
  }

  sessionSelection(): Selection | null {
    return this.state.sessionSelectionState;
  }

  setSessionSelection(selection: Selection | null): void {
    this.state.sessionSelectionState = selection;
  }

  lastUsage(): Usage | null {
    return this.state.lastUsageValue;
  }

  clearLastUsage(): void {
    this.state.lastUsageValue = null;
  }

  clearStatusUsage(): void {
    this.state.statusUsageValue = null;
  }

  getOrComputeStatusUsage() {
    return (this.state.statusUsageValue ??= this.usage());
  }

  isSending(): boolean {
    return this.state.sending;
  }

  currentTurnId(): string | undefined {
    return this.state.sending ? this.state.activeTurnId : undefined;
  }

  defaultTurnBudget(): {value: TurnBudget | undefined; source: 'default' | 'user'} {
    return defaultTurnBudget(this.host);
  }

  setDefaultTurnBudget(budget: TurnBudget | null): void {
    setDefaultTurnBudget(this.host, this.state, budget);
  }

  mode(): AgentMode {
    return this.state.currentModeValue;
  }

  setCurrentModeRaw(mode: AgentMode): void {
    this.state.currentModeValue = mode;
  }

  setTransientSessionMode(sessionId: string, mode: AgentMode): void {
    this.state.transientSessionModes.set(sessionId, mode);
  }

  deleteTransientSessionMode(sessionId: string): void {
    this.state.transientSessionModes.delete(sessionId);
  }

  setMode(mode: AgentMode): AgentMode {
    return setMode(this.host, this.state, mode);
  }

  cycleMode(): AgentMode {
    return cycleMode(this.host, this.state);
  }

  rememberSessionMode(sessionId: string, mode: AgentMode): void {
    rememberSessionMode(this.host, sessionId, mode);
  }

  turnBudget(): TurnBudget | undefined {
    return turnBudget(this.state);
  }

  additionalInstructions(): string | undefined {
    return this.state.extraInstructionsValue;
  }

  setAdditionalInstructions(text: string | undefined): void {
    setAdditionalInstructions(this.host, this.state, text);
  }

  setTurnBudget(budget: TurnBudget | null): TurnBudget | undefined {
    return setTurnBudget(this.host, this.state, budget);
  }

  runShellCommand(
    command: string,
    options: {signal?: AbortSignal; onOutput?: (chunk: CommandOutputChunk) => void; callId?: string} = {},
  ): Promise<ToolResult & {learnedLesson?: LessonLearnedEvent}> {
    return runShellCommand(this.host, this.state, command, options);
  }

  listSessions(): SessionSummary[] {
    return listSessions(this.host);
  }

  listAllSessions(): SessionSummary[] {
    return listAllSessions(this.host);
  }

  getSession(id: string): SessionRecord | undefined {
    return getSession(this.host, id);
  }

  createSession(projectScoped = false): {id: string; selection: Selection; messages: Message[]} {
    return createSession(this.host, this.state, projectScoped);
  }

  resumeSession(id: string): {id: string; selection: Selection; messages: Message[]} {
    return resumeSession(this.host, this.state, id);
  }

  forkSession(id = this.state.currentSessionState?.id): {id: string; selection: Selection; messages: Message[]} {
    return forkSession(this.host, this.state, id);
  }

  deleteSession(id: string): boolean {
    return deleteSession(this.host, this.state, id);
  }

  clearSessionView(): void {
    clearSessionView(this.host, this.state);
  }

  activeSession(): {id: string; selection: Selection; messages: Message[]} | null {
    return activeSession(this.state);
  }

  checkpoints(): CheckpointView[] {
    return checkpoints(this.host, this.state);
  }

  createCommandFile(filename: string, content: string, signal?: AbortSignal): Promise<ToolResult> {
    return createCommandFile(this.host, this.state, filename, content, signal);
  }

  renameCurrentSession(name?: string, signal?: AbortSignal): Promise<string> {
    return renameCurrentSession(this.host, this.state, name, signal);
  }

  previewUndo(): Promise<UndoPreview | null> {
    return previewUndo(this.host, this.state);
  }

  undoLast(input: UndoInput = {}, signal?: AbortSignal): Promise<UndoRedoOutcome> {
    return undoLast(this.host, this.state, input, signal);
  }

  redo(signal?: AbortSignal): Promise<UndoRedoOutcome> {
    return redo(this.host, this.state, signal);
  }

  rewind(
    input: {checkpointId: string; scope: RewindScope; instructions?: string},
    signal?: AbortSignal,
  ): Promise<RewindOutcome> {
    return rewind(this.host, this.state, input, signal);
  }

  sendMessage(
    content: string,
    options?: {signal?: AbortSignal; maxOutputTokens?: number; maxEstimatedCostUSD?: number; projectScoped?: boolean},
  ): AsyncIterable<ModelEvent> {
    return sendMessage(this.host, this.state, content, options);
  }

  submitWhileBusy(content: string) {
    return submitWhileBusy(this.host, this.state, content);
  }

  takeQueuedMessage(): string | undefined {
    return takeQueuedMessage(this.host, this.state);
  }

  releaseQueuedMessage(sessionId?: string): void {
    releaseQueuedMessage(this.host, this.state, sessionId);
  }

  queuedMessages(): readonly string[] {
    return queuedMessages(this.host, this.state);
  }

  queuedInput(): readonly {steerId: string; content: string}[] {
    return queuedInput(this.host, this.state);
  }

  sendQueuedNow(): 'backgrounded' | 'interrupted' | 'idle' {
    return sendQueuedNow(this.host, this.state);
  }

  retractQueuedInput(): string {
    return retractQueuedInput(this.host, this.state);
  }

  retractQueuedEntries(options: RetractQueuedOptions = {}): QueuedInputEntry[] {
    return retractQueuedEntries(this.host, this.state, options);
  }

  promptHistory(input: {scope: PromptHistoryScope; limit?: number} = {scope: 'everywhere'}): PromptHistoryEntry[] {
    return promptHistory(this.host, this.state, input);
  }

  steerMessage(content: string): SteerOutcome {
    return steerMessage(this.host, this.state, content);
  }

  compact(instructions?: string, options?: {signal?: AbortSignal}): Promise<CompactionOutcome> {
    return compact(this.host, this.state, instructions, options);
  }

  supersedeRequirement(id: string, byId: string): Promise<void> {
    return supersedeRequirement(this.host, this.state, id, byId);
  }

  usage() {
    return usage(this.host, this.state);
  }

  sessionInterventions(): SessionInterventionStats {
    const id = this.state.currentSessionState?.id;
    if (!id || !this.host.ports.getSessionInterventions) return {rejected: 0, cancelled: 0, reverted: 0};
    try {
      return this.host.ports.getSessionInterventions(id);
    } catch {
      return {rejected: 0, cancelled: 0, reverted: 0};
    }
  }

  context(draft = '') {
    return computeContext(this.host, this.state, draft);
  }
}
