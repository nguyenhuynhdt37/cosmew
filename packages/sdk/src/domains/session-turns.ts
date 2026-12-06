import {
  CosmewError,
  EMPTY_TOKEN_OPTIMIZATION_AUDIT,
  auditTokenOptimization,
  turnBudgetSchema,
  type Attachment,
  type BackgroundTask,
  type CheckpointView,
  type CommandOutputChunk,
  type CompactionOutcome,
  type DesktopNotificationEvent,
  type LessonLearnedEvent,
  type Message,
  type ModelEvent,
  type ModelInfo,
  type PermissionMode,
  type ProjectContextReport,
  type PromptHistoryEntry,
  type PromptHistoryScope,
  type QueuedInputEntry,
  type RecoveredConversation,
  type RequestContext,
  type RetractQueuedOptions,
  type RewindOutcome,
  type RewindScope,
  type Selection,
  type SessionRecord,
  type SessionSummary,
  type SteerOutcome,
  type SubagentEvent,
  type TokenOptimizationAudit,
  type ToolResult,
  type TurnBudget,
  type UndoInput,
  type UndoPreview,
  type UndoRedoOutcome,
  type Usage,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {summarizeUsage} from '../telemetry';
import {
  committedSessionMessages,
  visibleMessage,
  type AgentMode,
  type ClientSessionState,
  type CosmewBackendPorts,
  type ImageAttachmentView,
  type ReactiveAgentEventKind,
  type UserPreferences,
} from './types';

export interface SessionTurnStatusView {
  activeModel: ModelInfo | null;
  selection: Selection | null;
  reasoningEffort: string | null;
  fastMode: boolean;
}

export interface SessionTurnsHost {
  readonly ports: CosmewBackendPorts;
  toolsEnabled(): boolean;
  permissionMode(): PermissionMode;
  restorePermissionMode(mode: PermissionMode): void;
  clearSessionAuthorization(): void;
  awaitWorkspacePrep(signal: AbortSignal): Promise<void>;
  resetSandboxStats(): void;
  recordSandboxDenied(result: ToolResult): void;
  pendingImages(): readonly {view: ImageAttachmentView; attachment: Attachment}[];
  drainAttachmentsForSend(): Attachment[];
  refreshModelMetadata(): Promise<void> | undefined;
  adoptPendingEffort(session: {id: string; selection: Selection}): void;
  adoptPendingFastMode(session: {id: string; selection: Selection}): void;
  clearPendingFastMode(): void;
  deleteSessionFastMode(sessionId: string): void;
  clearAllSessionModelState(): void;
  cancelPlanApproval(): void;
  deletePlanTitle(sessionId: string): void;
  deleteSessionQuestions(sessionId: string): void;
  deleteSessionPermissions(sessionId: string): void;
  pauseActiveGoal(reason: string): void;
  isVerificationRechecking(): boolean;
  hasVerificationRecord(sessionId: string): boolean;
  invalidateVerificationFreshness(sessionId: string): void;
  carryVerificationMode(sessionId: string): void;
  carryVerificationOnFork(fromId: string, toId: string): void;
  deleteVerificationState(sessionId: string): void;
  recordVerification(sessionId: string, verdict: VerificationVerdict): void;
  restoreVerification(sessionId: string, recovery?: RecoveredConversation, resumed?: boolean): void;
  settleInterruptedVerification(sessionId: string, getRecovery: () => RecoveredConversation | undefined): boolean;
  hasRunningBackgroundTasks(): boolean;
  backgroundCurrentTask(): BackgroundTask | undefined;
  handleSubagentEvent(parentSessionId: string, event: SubagentEvent): void;
  emitHookRan(event: Extract<ModelEvent, {type: 'hook.ran'}>): void;
  projectContext(): ProjectContextReport | null;
  userPreferences(): UserPreferences;
  status(): SessionTurnStatusView;
  notify(kind: ReactiveAgentEventKind, detail?: string): void;
  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): void;
  notifyDesktop(input: Pick<DesktopNotificationEvent, 'id' | 'kind' | 'sessionId' | 'body'>): void;
  notifyStateChange(): void;
}

/**
 * Owns active session state, turn execution, streaming buffers, undo/redo/rewind,
 * steering/queueing, compaction, usage summaries, and context budget estimation.
 */
export class SessionTurnsController {
  private currentSessionState: ClientSessionState | null = null;
  private sessionSelectionState: Selection | null = null;
  private readonly transientSessionModes = new Map<string, AgentMode>();
  private currentModeValue: AgentMode = 'chat';
  /** Optional per-turn work budget (ADR 0030); undefined means no limit. Session-only. */
  private turnBudgetValue: TurnBudget | undefined;
  private extraInstructionsValue: string | undefined;
  private lastUsageValue: Usage | null = null;
  /** Status is read on every UI frame; explicit usage reports remain fresh reads. */
  private statusUsageValue: ReturnType<SessionTurnsController['usage']> | null = null;
  private sending = false;
  private sendAbort?: AbortController;
  /** Turn identity of the running send, used to reject stale steering. */
  private activeTurnId: string | undefined;
  /** Messages submitted while a turn was finishing, in order. */
  private readonly claimedNextTurn = new Map<string, {id: string; content: string}>();
  private streamingText = '';
  private streamingSteps: Message[] = [];
  private readonly contextMessageBytes = new WeakMap<Message, number>();
  private readonly contextAuditCache = new WeakMap<
    readonly Message[],
    {length: number; lastMessage: Message | undefined; audit: TokenOptimizationAudit}
  >();

  constructor(private readonly host: SessionTurnsHost) {
    this.turnBudgetValue = host.ports.settings.read().agentPreferences?.turnBudget;
  }

  currentSession(): ClientSessionState | null {
    return this.currentSessionState;
  }

  setCurrentSession(session: ClientSessionState | null): void {
    this.currentSessionState = session;
  }

  sessionSelection(): Selection | null {
    return this.sessionSelectionState;
  }

  setSessionSelection(selection: Selection | null): void {
    this.sessionSelectionState = selection;
  }

  lastUsage(): Usage | null {
    return this.lastUsageValue;
  }

  clearLastUsage(): void {
    this.lastUsageValue = null;
  }

  clearStatusUsage(): void {
    this.statusUsageValue = null;
  }

  getOrComputeStatusUsage() {
    return (this.statusUsageValue ??= this.usage());
  }

  isSending(): boolean {
    return this.sending;
  }

  currentTurnId(): string | undefined {
    return this.sending ? this.activeTurnId : undefined;
  }

  /** User preferences constrain work, never authorize tools or restore session grants. */
  defaultTurnBudget(): {value: TurnBudget | undefined; source: 'default' | 'user'} {
    const value = this.host.ports.settings.read().agentPreferences?.turnBudget;
    return {value: value ? {...value} : undefined, source: value ? 'user' : 'default'};
  }

  /** Persist an explicitly chosen budget and apply it to subsequent turns of this client. */
  setDefaultTurnBudget(budget: TurnBudget | null): void {
    if (this.sending) throw new CosmewError('POLICY');
    const parsed = budget === null ? undefined : turnBudgetSchema.safeParse(budget);
    if (parsed && !parsed.success) throw new CosmewError('INVALID_INPUT');
    const value = parsed?.success && Object.keys(parsed.data).length ? parsed.data : undefined;
    this.host.ports.settings.update(settings => {
      settings.agentPreferences ??= {};
      if (value) settings.agentPreferences.turnBudget = value;
      else delete settings.agentPreferences.turnBudget;
    });
    this.turnBudgetValue = value;
    this.host.notifyStateChange();
  }

  mode(): AgentMode {
    return this.currentModeValue;
  }

  setCurrentModeRaw(mode: AgentMode): void {
    this.currentModeValue = mode;
  }

  setTransientSessionMode(sessionId: string, mode: AgentMode): void {
    this.transientSessionModes.set(sessionId, mode);
  }

  deleteTransientSessionMode(sessionId: string): void {
    this.transientSessionModes.delete(sessionId);
  }

  setMode(mode: AgentMode): AgentMode {
    if (!['chat', 'plan', 'review'].includes(mode)) throw new CosmewError('INVALID_INPUT');
    if (this.sending) throw new CosmewError('POLICY');
    if (mode !== 'plan' && this.host.permissionMode() !== 'plan') this.host.cancelPlanApproval();
    if (this.currentSessionState) this.rememberSessionMode(this.currentSessionState.id, mode);
    if (this.currentSessionState) this.transientSessionModes.delete(this.currentSessionState.id);
    this.currentModeValue = mode;
    this.host.notifyStateChange();
    return this.currentModeValue;
  }

  cycleMode(): AgentMode {
    const order: AgentMode[] = ['chat', 'plan', 'review'];
    const idx = order.indexOf(this.currentModeValue);
    return this.setMode(order[(idx + 1) % order.length]!);
  }

  /** Modes restrict behavior; unlike session grants, they are safe to restore with a session. */
  rememberSessionMode(sessionId: string, mode: AgentMode): void {
    this.host.ports.settings.update(settings => {
      settings.sessionModes ??= {};
      settings.sessionModes[sessionId] = mode;
    });
  }

  /** The user's work budget for each turn, or undefined when no limit is set. */
  turnBudget(): TurnBudget | undefined {
    return this.turnBudgetValue ? {...this.turnBudgetValue} : undefined;
  }

  additionalInstructions(): string | undefined {
    return this.extraInstructionsValue;
  }

  setAdditionalInstructions(text: string | undefined): void {
    if (text === undefined || !text.trim()) {
      this.extraInstructionsValue = undefined;
      this.host.notifyStateChange();
      return;
    }
    const trimmed = text.trim();
    if (Buffer.byteLength(trimmed, 'utf8') > 16384 || trimmed.includes('\0')) throw new CosmewError('INVALID_INPUT');
    this.extraInstructionsValue = trimmed;
    this.host.notifyStateChange();
  }

  setTurnBudget(budget: TurnBudget | null): TurnBudget | undefined {
    if (budget === null) this.turnBudgetValue = undefined;
    else {
      const parsed = turnBudgetSchema.safeParse(budget);
      if (!parsed.success) throw new CosmewError('INVALID_INPUT');
      this.turnBudgetValue = Object.keys(parsed.data).length ? parsed.data : undefined;
    }
    this.host.notifyStateChange();
    return this.turnBudget();
  }

  /**
   * Run a user-typed `!command` through the workspace exec_command tool. There is no second shell
   * path: without folder consent, a backend or an available sandbox, nothing runs.
   */
  async runShellCommand(
    command: string,
    options: {signal?: AbortSignal; onOutput?: (chunk: CommandOutputChunk) => void; callId?: string} = {},
  ): Promise<ToolResult & {learnedLesson?: LessonLearnedEvent}> {
    if (this.currentModeValue !== 'chat' || this.sending) throw new CosmewError('POLICY');
    if (!this.host.toolsEnabled() || !this.host.ports.runShellCommand) throw new CosmewError('UNSUPPORTED');
    if (!command.trim()) throw new CosmewError('INVALID_INPUT');
    if (!this.currentSessionState) {
      const session = this.host.ports.startSession();
      this.rememberSessionMode(session.id, this.currentModeValue);
      this.host.adoptPendingFastMode(session);
      this.host.carryVerificationMode(session.id);
      this.currentSessionState = session;
    }
    const session = this.currentSessionState;
    this.host.resetSandboxStats();
    this.sending = true;
    const shellAbort = new AbortController();
    this.sendAbort = shellAbort;
    const shellSignal = options.signal ? AbortSignal.any([options.signal, shellAbort.signal]) : shellAbort.signal;
    try {
      const result = await this.host.ports.runShellCommand(command, shellSignal, options.onOutput, {
        sessionId: session.id,
        callId: options.callId ?? `shell-${crypto.randomUUID()}`,
      });
      this.host.recordSandboxDenied(result);
      if (result.learnedLesson) this.host.notify('lesson.learned', result.learnedLesson.message);
      return result;
    } finally {
      this.sending = false;
      this.sendAbort = undefined;
      const stored = this.host.ports.getSession(session.id);
      if (stored) session.messages = committedSessionMessages(stored);
      this.host.notifyStateChange();
    }
  }

  listSessions(): SessionSummary[] {
    return this.host.ports.listSessions();
  }

  getSession(id: string): SessionRecord | undefined {
    const stored = this.host.ports.getSession(id);
    if (!stored) return undefined;
    return {
      ...stored,
      messages: stored.messages.map(visibleMessage),
      ...(stored.recovery
        ? {recovery: {...stored.recovery, messages: stored.recovery.messages.map(visibleMessage)}}
        : {}),
    };
  }

  createSession(projectScoped = false): {id: string; selection: Selection; messages: Message[]} {
    if (this.sending || this.host.isVerificationRechecking()) throw new CosmewError('POLICY');
    if (this.currentSessionState) {
      this.host.pauseActiveGoal('Session changed.');
      this.host.ports.stopScheduledJob?.('all', this.currentSessionState.id, 'Session changed');
    }
    const session = this.host.ports.startSession(
      projectScoped ? this.host.ports.workspace : undefined,
      !this.currentSessionState ? (this.sessionSelectionState ?? undefined) : undefined,
    );
    this.rememberSessionMode(session.id, this.currentModeValue);
    this.host.clearSessionAuthorization();
    if (!this.currentSessionState) {
      this.host.adoptPendingEffort(session);
      this.host.adoptPendingFastMode(session);
    }
    this.host.carryVerificationMode(session.id);
    this.currentSessionState = session;
    this.sessionSelectionState = null;
    this.lastUsageValue = null;
    this.host.notifyStateChange();
    return {
      id: this.currentSessionState.id,
      selection: {...this.currentSessionState.selection},
      messages: this.currentSessionState.messages.map(visibleMessage),
    };
  }

  resumeSession(id: string): {id: string; selection: Selection; messages: Message[]} {
    if (this.sending || this.host.isVerificationRechecking()) throw new CosmewError('POLICY');
    if (this.currentSessionState && this.currentSessionState.id !== id) {
      this.host.pauseActiveGoal('Session switched.');
      this.host.ports.stopScheduledJob?.('all', this.currentSessionState.id, 'Session switched');
    }
    const mode = this.transientSessionModes.get(id) ?? this.host.ports.settings.read().sessionModes?.[id] ?? 'chat';
    const stored = this.host.ports.getSession(id);
    const session = this.host.ports.resumeSession(id);
    if (this.currentSessionState) this.claimedNextTurn.delete(this.currentSessionState.id);
    this.host.clearSessionAuthorization();
    this.host.clearPendingFastMode();
    this.currentSessionState = {...session, title: stored?.title};
    this.host.restoreVerification(id, stored?.recovery, true);
    this.sessionSelectionState = null;
    this.currentModeValue = mode;
    this.lastUsageValue = stored?.turns?.at(-1)?.usage ?? null;
    this.host.notifyStateChange();
    return {
      id: this.currentSessionState.id,
      selection: {...this.currentSessionState.selection},
      messages: this.currentSessionState.messages.map(visibleMessage),
    };
  }

  /** Copy committed conversation history; the persistence port never replays tools or grants. */
  forkSession(id = this.currentSessionState?.id): {id: string; selection: Selection; messages: Message[]} {
    if (this.sending || this.host.isVerificationRechecking()) throw new CosmewError('POLICY');
    if (!this.host.ports.forkSession) throw new CosmewError('UNSUPPORTED');
    if (!id) throw new CosmewError('NOT_FOUND');
    const source = this.host.ports.getSession(id);
    if (!source) throw new CosmewError('NOT_FOUND');
    // Validate/create the copy first, so an invalid target leaves the active conversation intact.
    const mode =
      id === this.currentSessionState?.id
        ? this.currentModeValue
        : (this.transientSessionModes.get(id) ?? this.host.ports.settings.read().sessionModes?.[id] ?? 'chat');
    const fork = this.host.ports.forkSession(id, source.selection);
    this.rememberSessionMode(fork.id, mode);
    this.host.carryVerificationOnFork(id, fork.id);
    this.host.pauseActiveGoal('Session changed.');
    this.host.clearSessionAuthorization();
    this.host.clearPendingFastMode();
    this.currentSessionState = fork;
    this.host.restoreVerification(fork.id, this.host.ports.getSession(fork.id)?.recovery, true);
    this.currentModeValue = mode;
    this.lastUsageValue = null;
    this.host.notifyStateChange();
    return {id: fork.id, selection: {...fork.selection}, messages: fork.messages.map(visibleMessage)};
  }

  deleteSession(id: string): boolean {
    if (this.currentSessionState?.id === id && (this.sending || this.host.isVerificationRechecking()))
      throw new CosmewError('POLICY');
    if (this.currentSessionState?.id === id) this.host.pauseActiveGoal('Session deleted.');
    const deleted = this.host.ports.deleteSession(id);
    if (!deleted) return false;
    this.claimedNextTurn.delete(id);
    this.host.deletePlanTitle(id);
    this.host.deleteSessionQuestions(id);
    this.host.deleteSessionPermissions(id);
    this.host.deleteSessionFastMode(id);
    this.transientSessionModes.delete(id);
    this.host.deleteVerificationState(id);
    if (this.currentSessionState?.id === id) {
      this.host.clearSessionAuthorization();
      this.currentSessionState = null;
      this.lastUsageValue = null;
    }
    try {
      this.host.ports.settings.update(settings => {
        delete settings.sessionModes?.[id];
      });
    } finally {
      this.host.notifyStateChange();
    }
    return true;
  }

  clearSessionView(): void {
    if (this.sending || this.host.isVerificationRechecking()) throw new CosmewError('POLICY');
    this.host.pauseActiveGoal('Session cleared.');
    if (this.currentSessionState) this.claimedNextTurn.delete(this.currentSessionState.id);
    this.host.clearSessionAuthorization();
    this.currentSessionState = null;
    this.sessionSelectionState = null;
    this.host.clearAllSessionModelState();
    this.lastUsageValue = null;
    this.host.notifyStateChange();
  }

  activeSession(): {id: string; selection: Selection; messages: Message[]} | null {
    if (!this.currentSessionState) return null;
    return {
      id: this.currentSessionState.id,
      selection: {...this.currentSessionState.selection},
      messages: this.currentSessionState.messages.map(visibleMessage),
    };
  }

  checkpoints(): CheckpointView[] {
    return this.currentSessionState ? (this.host.ports.checkpoints?.(this.currentSessionState.id) ?? []) : [];
  }

  async createCommandFile(filename: string, content: string, signal?: AbortSignal): Promise<ToolResult> {
    if (this.sending || !this.host.toolsEnabled()) throw new CosmewError('POLICY');
    if (!this.host.ports.createCommandFile) throw new CosmewError('UNSUPPORTED');
    if (
      filename.length > 240 ||
      filename.split('/').some(part => !/^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,119}$/u.test(part) || part.endsWith(' ')) ||
      Buffer.byteLength(content) > 512 * 1024
    )
      throw new CosmewError('INVALID_INPUT');
    signal?.throwIfAborted();
    return this.host.ports.createCommandFile(filename, this.host.ports.sanitizeText(content), signal);
  }

  async renameCurrentSession(name?: string, signal?: AbortSignal): Promise<string> {
    if (this.sending) throw new CosmewError('POLICY');
    const session = this.currentSessionState;
    if (!session) throw new CosmewError('NOT_FOUND');
    if (!this.host.ports.renameSession) throw new CosmewError('UNSUPPORTED');
    if (name === undefined && !this.host.ports.generateSessionTitle) throw new CosmewError('UNSUPPORTED');
    signal?.throwIfAborted();
    const source = name ?? (await this.host.ports.generateSessionTitle!(session.id, signal));
    signal?.throwIfAborted();
    if (this.currentSessionState !== session || this.sending) throw new CosmewError('POLICY');
    const title = [
      ...this.host.ports
        .sanitizeText(source)
        .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]+/gu, ' ')
        .trim(),
    ]
      .slice(0, 200)
      .join('');
    if (!title) throw new CosmewError('INVALID_INPUT');
    if (!this.host.ports.renameSession(session.id, title)) throw new CosmewError('NOT_FOUND');
    this.currentSessionState = {...session, title};
    this.host.notifyStateChange();
    return title;
  }

  async previewUndo(): Promise<UndoPreview | null> {
    if (this.sending) throw new CosmewError('POLICY');
    return this.currentSessionState ? (this.host.ports.previewUndo?.(this.currentSessionState.id) ?? null) : null;
  }

  async undoLast(input: UndoInput = {}, signal?: AbortSignal): Promise<UndoRedoOutcome> {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      (input.checkpointId !== undefined &&
        (typeof input.checkpointId !== 'string' || input.checkpointId.length < 1 || input.checkpointId.length > 128)) ||
      (input.scope !== undefined && !['both', 'conversation'].includes(input.scope))
    )
      throw new CosmewError('INVALID_INPUT');
    if (!this.currentSessionState) return {restored: false, code: 'NOTHING_TO_UNDO', message: 'Nothing to undo yet.'};
    const undo = this.host.ports.undoLast;
    if (!undo) throw new CosmewError('UNSUPPORTED');
    const outcome = await this.changeHistory(sessionId => undo.call(this.host.ports, sessionId, input, signal), true);
    if (outcome.learnedLesson) this.host.notify('lesson.learned', outcome.learnedLesson.message);
    return outcome.draft === undefined ? outcome : {...outcome, draft: this.host.ports.sanitizeText(outcome.draft)};
  }

  async redo(signal?: AbortSignal): Promise<UndoRedoOutcome> {
    if (!this.currentSessionState) return {restored: false, code: 'NOTHING_TO_REDO', message: 'Nothing to redo yet.'};
    const redo = this.host.ports.redo;
    if (!redo) throw new CosmewError('UNSUPPORTED');
    return this.changeHistory(sessionId => redo.call(this.host.ports, sessionId, signal), true);
  }

  async rewind(
    input: {checkpointId: string; scope: RewindScope; instructions?: string},
    signal?: AbortSignal,
  ): Promise<RewindOutcome> {
    const {checkpointId: id, scope} = input;
    if (
      input.instructions !== undefined &&
      (typeof input.instructions !== 'string' || input.instructions.length > 4000)
    )
      throw new CosmewError('INVALID_INPUT');
    if (
      !['conversation', 'code', 'both', 'summarize'].includes(scope) ||
      !this.currentSessionState ||
      !this.host.ports.rewindCheckpoint
    )
      throw new CosmewError('INVALID_INPUT');
    const rewind = this.host.ports.rewindCheckpoint;
    return this.changeHistory(sessionId =>
      rewind.call(
        this.host.ports,
        sessionId,
        id,
        scope,
        signal,
        input.instructions === undefined ? undefined : this.host.ports.sanitizeText(input.instructions.trim()),
      ),
    );
  }

  private async changeHistory<T extends {restored: boolean; sessionId?: string}>(
    change: (sessionId: string) => Promise<T>,
    keepPermissionMode = false,
  ): Promise<T> {
    if (this.sending || this.host.isVerificationRechecking() || this.host.hasRunningBackgroundTasks())
      throw new CosmewError('POLICY');
    const session = this.currentSessionState;
    if (!session) throw new CosmewError('NOT_FOUND');
    this.sending = true;
    try {
      const outcome = await change(session.id);
      if (outcome.restored && outcome.sessionId && outcome.sessionId !== session.id) {
        const next = this.host.ports.resumeSession(outcome.sessionId);
        const mode = this.host.permissionMode();
        this.host.pauseActiveGoal('Session changed.');
        this.host.clearSessionAuthorization();
        if (keepPermissionMode) this.host.restorePermissionMode(mode);
        this.currentSessionState = next;
        this.lastUsageValue = null;
        this.rememberSessionMode(next.id, this.currentModeValue);
      }
      if (outcome.restored && this.host.hasVerificationRecord(session.id)) {
        const current = this.currentSessionState?.id;
        if (current) this.host.restoreVerification(current, this.host.ports.getSession(current)?.recovery);
      }
      this.host.notifyStateChange();
      return outcome;
    } finally {
      this.sending = false;
    }
  }

  async *sendMessage(
    content: string,
    options?: {signal?: AbortSignal; maxOutputTokens?: number; maxEstimatedCostUSD?: number; projectScoped?: boolean},
  ): AsyncIterable<ModelEvent> {
    const trimmed = [content.trim(), ...this.host.pendingImages().map(i => i.view.label)].filter(Boolean).join('\n');
    if (!trimmed) throw new CosmewError('INVALID_INPUT');
    if (this.sending || this.host.isVerificationRechecking()) throw new CosmewError('POLICY');
    if (!this.currentSessionState) {
      const session = this.host.ports.startSession(
        options?.projectScoped ? this.host.ports.workspace : undefined,
        this.sessionSelectionState ?? undefined,
      );
      this.rememberSessionMode(session.id, this.currentModeValue);
      this.host.adoptPendingFastMode(session);
      this.host.carryVerificationMode(session.id);
      this.currentSessionState = session;
      this.sessionSelectionState = null;
      this.host.adoptPendingEffort(session);
    }
    if (!this.host.ports.skipAdvisoryMetadataOnSend) this.host.refreshModelMetadata();
    const images = this.host.drainAttachmentsForSend();
    const session = this.currentSessionState;
    const claimed = this.claimedNextTurn.get(session.id);
    const queuedInputId = claimed?.content === trimmed ? claimed.id : undefined;
    this.host.resetSandboxStats();
    this.host.invalidateVerificationFreshness(session.id);
    this.sending = true;
    const sendAbort = new AbortController();
    this.sendAbort = sendAbort;
    const turnSignal = options?.signal ? AbortSignal.any([options.signal, sendAbort.signal]) : sendAbort.signal;
    this.streamingText = '';
    this.streamingSteps = [];
    this.lastUsageValue = null;
    this.activeTurnId = undefined;
    this.host.emitReactiveEvent('thinking', 'Preparing request');
    let assistantText = '';
    let responseStart = 0;
    let completed = false;
    let usageRefresh: ReturnType<typeof setTimeout> | undefined;
    const flushUsage = () => {
      clearTimeout(usageRefresh);
      usageRefresh = undefined;
      this.statusUsageValue = null;
    };
    try {
      await this.host.awaitWorkspacePrep(turnSignal);
      const {reasoningEffort, fastMode} = this.host.status();
      for await (const event of this.host.ports.sendTurn(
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
            this.activeTurnId ??= event.requestId;
            responseStart = assistantText.length;
            this.host.emitReactiveEvent('waiting', 'Waiting for provider');
            break;
          case 'textDelta':
            assistantText += event.text;
            this.streamingText = assistantText;
            this.host.emitReactiveEvent('streaming');
            break;
          case 'reasoningDelta':
            this.host.emitReactiveEvent('reasoning', 'Provider thinking');
            break;
          case 'context':
            this.rememberObservedContext(session.selection, event.context);
            this.host.notifyStateChange();
            break;
          case 'usage':
            this.lastUsageValue = event.usage;
            usageRefresh ??= setTimeout(() => {
              usageRefresh = undefined;
              this.host.notifyStateChange();
            }, 100);
            break;
          case 'context.compacted':
            flushUsage();
            this.host.notifyStateChange();
            break;
          case 'toolCallComplete':
            this.streamingSteps.push({role: 'assistant', content: '', toolCalls: [event.call]});
            this.host.emitReactiveEvent('tool', event.call.name);
            break;
          case 'toolResult':
            this.host.recordSandboxDenied(event.result);
            this.streamingSteps.push({
              role: 'tool',
              content: event.result.content,
              toolCallId: event.result.callId,
              toolName: event.result.name,
            });
            this.host.notifyStateChange();
            break;
          case 'responseDiscarded':
            // Provisional text of a retried or preempted response is void (ADR 0033).
            assistantText = assistantText.slice(0, responseStart);
            this.streamingText = assistantText;
            this.host.notifyStateChange();
            break;
          case 'inputDeferred':
            this.host.emitReactiveEvent(
              'thinking',
              `${event.steerIds.length} accepted instruction(s) deferred to the next turn (${event.reason})`,
            );
            break;
          case 'steered':
            // The steering message became model-visible here; text before it belongs to the earlier response.
            if (assistantText) this.streamingSteps.push({role: 'assistant', content: assistantText});
            this.streamingSteps.push({role: 'user', content: event.content});
            assistantText = '';
            this.streamingText = '';
            this.host.notifyStateChange();
            break;
          case 'hook.ran':
            this.host.emitHookRan(event);
            break;
          case 'verification.started':
          case 'verification.updated':
          case 'verification.completed':
            this.host.recordVerification(session.id, event.verdict);
            this.host.notifyStateChange();
            break;
          case 'lesson.learned':
            this.host.notify('lesson.learned', event.message);
            break;
          case 'subagent.started':
          case 'subagent.progress':
          case 'subagent.finished':
            this.host.handleSubagentEvent(session.id, event);
            break;
          case 'completed': {
            completed = event.endTurn !== false;
            flushUsage();
            this.lastUsageValue = event.usage;
            this.streamingText = '';
            this.streamingSteps = [];
            const stored = this.host.ports.getSession(session.id);
            if (stored) session.messages = committedSessionMessages(stored);
            else session.messages.push({role: 'user', content: trimmed}, {role: 'assistant', content: assistantText});
            if (this.currentModeValue === 'chat' && !turnSignal.aborted && this.host.ports.afterTurnCompleted) {
              try {
                const savedMemories = await this.host.ports.afterTurnCompleted(
                  {sessionId: session.id, selection: session.selection, messages: session.messages},
                  turnSignal,
                );
                if (Array.isArray(savedMemories) && savedMemories.length) {
                  const labels = savedMemories.map(name => this.host.ports.sanitizeText(name)).join(', ');
                  this.host.notify('memory.extracted', `Auto-saved ${savedMemories.length} memory entry: ${labels}`);
                }
              } catch {
                /* Auto-memory extraction is best-effort and never fails the completed turn. */
              }
            }
            this.host.emitReactiveEvent('done', event.finishReason);
            break;
          }
        }
        yield event;
      }
      if (completed && !turnSignal.aborted) {
        this.host.notifyDesktop({
          id: `turn:${this.activeTurnId ?? crypto.randomUUID()}:completed`,
          kind: 'turn_completed',
          sessionId: session.id,
          body: 'Turn completed',
        });
      }
    } catch (err) {
      try {
        const stored = this.host.ports.getSession(session.id);
        if (stored?.recovery) {
          session.messages = stored.recovery.messages;
          if (this.host.hasVerificationRecord(session.id)) this.host.restoreVerification(session.id, stored.recovery);
        }
      } catch {
        /* Preserve the original turn error if session storage is unavailable during teardown. */
      }
      const code = err instanceof CosmewError ? err.code : 'ERROR';
      this.host.emitReactiveEvent('error', code);
      if (code !== 'CANCELLED' && !turnSignal.aborted) {
        this.host.notifyDesktop({
          id: `turn:${this.activeTurnId ?? crypto.randomUUID()}:failed`,
          kind: 'turn_failed',
          sessionId: session.id,
          body: `Turn failed [${code}]`,
        });
      }
      throw err;
    } finally {
      flushUsage();
      const unsettled = this.host.settleInterruptedVerification(
        session.id,
        () => this.host.ports.getSession(session.id)?.recovery,
      );
      // Reservations are transient; the inbox row is acknowledged atomically by the backend.
      this.claimedNextTurn.delete(session.id);
      this.sending = false;
      this.sendAbort = undefined;
      this.activeTurnId = undefined;
      this.streamingText = '';
      this.streamingSteps = [];
      this.host.ports.notifyScheduledIdle?.(session.id);
      if (unsettled) this.host.notifyStateChange();
    }
  }

  /** Remember a context window the runtime actually reported, for this exact account and model only. */
  private rememberObservedContext(
    selection: Selection,
    context: Extract<ModelEvent, {type: 'context'}>['context'],
  ): void {
    if (context.source === 'estimate' || context.limitTokens == null) return;
    this.host.ports.settings.update(settings => {
      const signedIn = settings.accounts.some(a => a.id === selection.accountId && a.status !== 'logged-out');
      if (!signedIn) return;
      const model = settings.catalogs
        .find(cache => cache.accountId === selection.accountId)
        ?.models.find(m => m.id === selection.modelId);
      // Never override a limit the provider's catalog reported; only refresh earlier observations.
      if (model && (model.contextLimit == null || model.metadataSource?.endsWith(':observed-context'))) {
        model.contextLimit = context.limitTokens;
        model.metadataSource = `${context.source}:observed-context`;
        model.metadataFetchedAt = context.measuredAt;
      }
    });
  }

  submitWhileBusy(
    content: string,
  ):
    | {disposition: 'steered'; steerId: string}
    | {disposition: 'queued'; position: number}
    | {disposition: 'rejected'; reason: 'not_steerable' | 'empty_input' | 'idle' | 'queue_unavailable'} {
    const trimmed = content.trim();
    if (!trimmed) return {disposition: 'rejected', reason: 'empty_input'};
    if (!this.sending || !this.currentSessionState) return {disposition: 'rejected', reason: 'idle'};
    const outcome = this.steerMessage(trimmed);
    if (outcome.accepted) return {disposition: 'steered', steerId: outcome.steerId};
    if (outcome.reason === 'no_active_turn' || outcome.reason === 'turn_mismatch') {
      if (!this.host.ports.enqueueNextTurn || !this.host.ports.listNextTurn)
        return {disposition: 'rejected', reason: 'queue_unavailable'};
      this.host.ports.enqueueNextTurn(this.currentSessionState.id, trimmed);
      this.host.notifyStateChange();
      return {disposition: 'queued', position: this.queuedMessages().length};
    }
    return {disposition: 'rejected', reason: outcome.reason};
  }

  /** Reserve the next message for this session; deletion happens only with durable user acceptance. */
  takeQueuedMessage(): string | undefined {
    const id = this.currentSessionState?.id;
    if (this.sending || !id || this.claimedNextTurn.has(id)) return undefined;
    const next = this.host.ports.listNextTurn?.(id)[0];
    if (!next) return undefined;
    this.claimedNextTurn.set(id, next);
    this.host.notifyStateChange();
    return next.content;
  }

  /** Release an unconsumed queued-message claim if submission aborted before `sendMessage()` began. */
  releaseQueuedMessage(sessionId?: string): void {
    const id = sessionId ?? this.currentSessionState?.id;
    if (!id || !this.claimedNextTurn.has(id)) return;
    this.claimedNextTurn.delete(id);
    this.host.notifyStateChange();
  }

  queuedMessages(): readonly string[] {
    return this.currentSessionState
      ? (this.host.ports.listNextTurn?.(this.currentSessionState.id) ?? []).map(input => input.content)
      : [];
  }

  /** Accepted instructions the last turn could not process; the next sent message delivers them first. */
  queuedInput(): readonly {steerId: string; content: string}[] {
    if (!this.currentSessionState) return [];
    const id = this.currentSessionState.id;
    return [
      ...(this.host.ports.queuedInput?.(id) ?? []),
      ...(this.host.ports.listNextTurn?.(id) ?? []).map(p => ({steerId: p.id, content: p.content})),
    ].map(p => ({...p}));
  }

  /** Move the shell lease when possible; otherwise interrupt. The durable inbox delivers next. */
  sendQueuedNow(): 'backgrounded' | 'interrupted' | 'idle' {
    if (!this.sending) return 'idle';
    const sessionId = this.currentSessionState?.id;
    if (sessionId) this.host.ports.queueSteeringForNextTurn?.(sessionId);
    if (this.host.backgroundCurrentTask()) return 'backgrounded';
    this.sendAbort?.abort();
    return 'interrupted';
  }

  retractQueuedInput(): string {
    const id = this.currentSessionState?.id;
    if (!id) return '';
    if (this.host.ports.retractQueuedEntries)
      return this.retractQueuedEntries()
        .map(entry => entry.content)
        .join('\n');
    // A legacy backend cannot exclude the input already handed to its delivery caller.
    if (this.claimedNextTurn.has(id)) throw new CosmewError('POLICY');
    if (!this.host.ports.retractQueuedInput) throw new CosmewError('UNSUPPORTED');
    const text = this.host.ports.retractQueuedInput(id);
    this.host.notifyStateChange();
    return this.host.ports.sanitizeText(text);
  }

  /** Atomic selective take-back. A snapshot is never delivery or retraction authority. */
  retractQueuedEntries(options: RetractQueuedOptions = {}): QueuedInputEntry[] {
    const id = this.currentSessionState?.id;
    if (!id) return [];
    if (!this.host.ports.retractQueuedEntries) throw new CosmewError('UNSUPPORTED');
    const claimed = this.claimedNextTurn.get(id);
    const entries = this.host.ports.retractQueuedEntries(id, {
      ...options,
      // Only this client owns the reservation. Callers cannot replace or hide its identity.
      claimedIds: claimed ? [claimed.id] : [],
    });
    this.host.notifyStateChange();
    return entries.map(e => ({...e, content: this.host.ports.sanitizeText(e.content)}));
  }

  promptHistory(input: {scope: PromptHistoryScope; limit?: number} = {scope: 'everywhere'}): PromptHistoryEntry[] {
    if (
      !['session', 'project', 'everywhere'].includes(input.scope) ||
      (input.limit !== undefined && (!Number.isFinite(input.limit) || input.limit < 1))
    )
      throw new CosmewError('INVALID_INPUT');
    if (!this.host.ports.promptHistory) throw new CosmewError('UNSUPPORTED');
    const limit = Math.min(200, Math.floor(input.limit ?? 100));
    return this.host.ports
      .promptHistory({...input, limit, workspace: this.host.ports.workspace, sessionId: this.currentSessionState?.id})
      .slice(0, limit)
      .map(e => ({...e, content: this.host.ports.sanitizeText(e.content).slice(0, 16000)}));
  }

  steerMessage(content: string): SteerOutcome {
    const trimmed = content.trim();
    if (!trimmed) return {accepted: false, reason: 'empty_input'};
    if (!this.sending || !this.currentSessionState) return {accepted: false, reason: 'no_active_turn'};
    if (this.mode() === 'review' || !this.host.ports.steerTurn) return {accepted: false, reason: 'not_steerable'};
    const outcome = this.host.ports.steerTurn(this.currentSessionState.id, trimmed, this.activeTurnId);
    this.host.emitReactiveEvent(
      'thinking',
      outcome.accepted ? 'Steering queued for the next model request' : `Steering not accepted: ${outcome.reason}`,
    );
    return outcome;
  }

  /**
   * `/compact [instructions]` (ADR 0054): replace older model-visible history by a model-written
   * handoff summary plus recent user messages.
   */
  async compact(instructions?: string, options?: {signal?: AbortSignal}): Promise<CompactionOutcome> {
    if (this.sending) throw new CosmewError('POLICY');
    if (!this.host.ports.compactSession) throw new CosmewError('UNSUPPORTED');
    const session = this.currentSessionState;
    if (!session) return {compacted: false, tokensBefore: 0, tokensAfter: 0, usage: null, reason: 'empty'};
    this.host.resetSandboxStats();
    this.sending = true; // blocks sendMessage and session changes while the checkpoint is written
    this.host.emitReactiveEvent('thinking', 'Compacting context');
    try {
      const outcome = await this.host.ports.compactSession(
        session.id,
        instructions?.trim() || undefined,
        options?.signal,
      );
      if (outcome.usage) this.lastUsageValue = outcome.usage;
      return outcome;
    } finally {
      this.sending = false;
      this.statusUsageValue = null;
      this.host.emitReactiveEvent('idle');
      this.host.notifyStateChange();
    }
  }

  /** Explicit user/host decision. Requirement IDs are scoped to the active conversation. */
  async supersedeRequirement(id: string, byId: string): Promise<void> {
    if (this.sending) throw new CosmewError('POLICY');
    if (!this.host.ports.supersedeRequirement) throw new CosmewError('UNSUPPORTED');
    if (!this.currentSessionState) throw new CosmewError('NOT_FOUND');
    this.host.ports.supersedeRequirement(this.currentSessionState.id, id, byId);
    this.host.notifyStateChange();
  }

  usage() {
    return this.usageFromRecord(
      this.currentSessionState ? this.host.ports.getSession(this.currentSessionState.id) : undefined,
    );
  }

  private usageFromRecord(record?: SessionRecord) {
    const turns = record?.turns ?? [];
    const completed = turns.filter(t => t.outcome === 'completed').length;
    // Steering delivered inside a turn is a user message of that turn, not another turn.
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

  private auditContext(history: readonly Message[]): TokenOptimizationAudit {
    if (!history.length) return EMPTY_TOKEN_OPTIMIZATION_AUDIT;
    const lastMessage = history.at(-1);
    const cached = this.contextAuditCache.get(history);
    if (cached && cached.length === history.length && cached.lastMessage === lastMessage) {
      return cached.audit;
    }
    const audit = auditTokenOptimization(history);
    this.contextAuditCache.set(history, {length: history.length, lastMessage, audit});
    return audit;
  }

  context(draft = '') {
    const status = this.host.status();
    const history = this.currentSessionState?.messages ?? [];
    const record = this.currentSessionState ? this.host.ports.getSession(this.currentSessionState.id) : undefined;
    const pending = this.sending ? record?.messages.filter(message => message.state === 'pending').at(-1) : undefined;
    const trimmedDraft = draft.trim();
    const requestDraft = /^[\/!]/.test(trimmedDraft) ? '' : trimmedDraft;
    const images = this.host.pendingImages();
    const draftContent = [requestDraft, ...images.map(image => image.view.label)].filter(Boolean).join('\n');
    const draftMessage: Message | undefined = draftContent
      ? {
          role: 'user',
          content: draftContent,
          ...(images.length ? {attachments: images.map(image => image.attachment)} : {}),
        }
      : undefined;
    const preview = this.host.ports.previewContext?.(
      status.selection,
      this.currentSessionState?.id,
      pending ? {role: pending.role, content: pending.content} : draftMessage,
    );
    const tail: Message[] = [
      ...(pending ? [{role: pending.role, content: pending.content}] : []),
      ...(pending ? this.streamingSteps : []),
      ...(pending && this.streamingText ? [{role: 'assistant' as const, content: this.streamingText}] : []),
      ...(requestDraft ? [{role: 'user' as const, content: requestDraft}] : []),
    ];
    // For a JSON array, UTF-8 byte counts are additive across its serialized entries and commas.
    const count = history.length + tail.length;
    let bytes = 2 + Math.max(0, count - 1);
    for (const message of preview ? [] : [...history, ...tail]) {
      let length = this.contextMessageBytes.get(message);
      if (length === undefined) {
        length = Buffer.byteLength(JSON.stringify(message), 'utf8');
        this.contextMessageBytes.set(message, length);
      }
      bytes += length;
    }
    const instructionBytes = this.host.projectContext()?.usedBytes ?? 0;
    const messageCount = preview?.messages ?? count + (instructionBytes ? 1 : 0);
    const estimate =
      preview?.estimateTokens ??
      (messageCount ? Math.ceil((bytes + instructionBytes) / 4) + messageCount * 16 + 64 : 0);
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
    const tokenOptimization =
      preview?.tokenOptimization ??
      (this.currentSessionState ? this.auditContext(history) : EMPTY_TOKEN_OPTIMIZATION_AUDIT);
    return {
      autoCompact: this.host.userPreferences().autoCompact,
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
        (!this.sending || latest?.outcome === 'pending') &&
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
}

export type {RequestContext};
