import type {
  Attachment,
  BackgroundTask,
  DesktopNotificationEvent,
  Message,
  ModelEvent,
  ModelInfo,
  PermissionMode,
  ProjectContextReport,
  Selection,
  SubagentEvent,
  TokenOptimizationAudit,
  ToolResult,
  TurnBudget,
  Usage,
} from '@cosmew/contracts';
import type {summarizeUsage} from '../../telemetry';
import type {
  AgentMode,
  ClientSessionState,
  ImageAttachmentView,
  ReactiveAgentEventKind,
  UserPreferences,
} from '../types/client-types';
import type {CosmewBackendPorts} from '../types/ports';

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

export interface SessionTurnState {
  currentSessionState: ClientSessionState | null;
  sessionSelectionState: Selection | null;
  readonly transientSessionModes: Map<string, AgentMode>;
  currentModeValue: AgentMode;
  turnBudgetValue: TurnBudget | undefined;
  extraInstructionsValue: string | undefined;
  lastUsageValue: Usage | null;
  statusUsageValue: ReturnType<typeof summarizeUsage> | null;
  sending: boolean;
  sendAbort: AbortController | undefined;
  activeTurnId: string | undefined;
  readonly claimedNextTurn: Map<string, {id: string; content: string}>;
  streamingText: string;
  streamingSteps: Message[];
  readonly contextMessageBytes: WeakMap<Message, number>;
  readonly contextAuditCache: WeakMap<
    readonly Message[],
    {length: number; lastMessage: Message | undefined; audit: TokenOptimizationAudit}
  >;
}
