import type {
  Account,
  AppearanceConfig,
  Attachment,
  CompactionOutcome,
  CredentialRef,
  ErrorCode,
  GoalHostEvidence,
  McpConnectionState,
  Message,
  ModelEvent,
  ModelInfo,
  PartialAppearanceConfig,
  PromptHistoryEntry,
  PromptHistoryScope,
  Provider,
  QueuedInputEntry,
  RetractQueuedOptions,
  Selection,
  SessionRecord,
  SessionSummary,
  SteerOutcome,
  ThemeManifest,
  WorkspaceDiffOptions,
  WorkspaceDiffReport,
} from '@cosmew/contracts';

export type ImageAttachmentInput = {mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'} & (
  {data: string; path?: never} | {path: string; data?: never}
);

export interface ImageAttachmentView {
  id: string;
  label: string;
  mediaType: ImageAttachmentInput['mediaType'];
}

export type AgentMode = 'chat' | 'plan' | 'review';

export type ReactiveAgentEventKind =
  | 'idle'
  | 'thinking'
  | 'waiting'
  | 'reasoning'
  | 'streaming'
  | 'tool'
  | 'permission'
  | 'error'
  | 'done'
  /** Wave 1 notifications (contract 1.19); they never replace the current activity state. */
  | 'plan.updated'
  | 'plan.proposed'
  | 'plan.resolved'
  | 'question.asked'
  | 'question.answered'
  /** Wave 2 S5a subagent notifications (contract 1.32); they never replace the current activity state. */
  | 'subagent.started'
  | 'subagent.progress'
  | 'subagent.finished'
  | 'task.started'
  | 'task.updated'
  | 'task.finished'
  | 'hook.ran'
  | 'memory.extracted'
  | 'lesson.learned';

export interface ReactiveAgentEvent {
  seq: number;
  kind: ReactiveAgentEventKind;
  detail?: string;
  timestamp: number;
}

export interface BackendCapabilitiesReport {
  providerAuth: 'implemented';
  streamingChat: 'implemented';
  sessionPersistence: 'implemented';
  themesAndWallpapers: 'implemented';
  workspaceDiff: 'implemented';
  permissionDialog: 'implemented';
  generalToolsExecution: 'implemented' | 'not-implemented';
  mcpIntegration: 'partial' | 'not-implemented';
  hooks: 'implemented' | 'not-implemented';
  pluginHost: 'implemented' | 'not-implemented';
  delegatedSubagents: 'implemented' | 'not-implemented';
}

export interface ConnectAccountInput {
  providerId: string;
  alias: string;
  credential: CredentialRef;
  secret?: string;
  manualModelId?: string;
  /** Save the account without switching away from the current conversation. */
  activate?: boolean;
  reauthenticateAccountId?: string;
  validate?: boolean | 'non-billable';
  authChallengeId?: string;
  authorizationCode?: string;
}

export interface FetchCustomModelsInput {
  baseURL: string;
  protocol: 'chat' | 'responses' | 'anthropic';
  apiKey?: string;
  envKey?: string;
  accountId?: string;
}

export interface QuickConnectProviderInput {
  /** One-line format: `https://host/v1 | api-key | model (optional)`. */
  raw?: string;
  baseURL?: string;
  apiKey?: string;
  modelId?: string;
  alias?: string;
  project?: string;
  /** Choose a model before generation or storage. An empty list allows a manual ID. */
  chooseModel?: (models: readonly ModelInfo[], signal?: AbortSignal) => Promise<string>;
}

export interface QuickConnectProviderResult {
  provider: Provider;
  account: Account;
  model: ModelInfo;
  modelsCount: number;
  protocol: Provider['protocol'];
  catalog: Provider['catalog'];
  reusedProvider: boolean;
  summary: string;
}

export interface TerminalRuntimeReport {
  label: string;
  available: boolean;
  reason?: string;
  /** `enabled`: OS sandbox with the domain-filtering proxy; `disabled`: `sandbox.enabled` is false in settings. */
  sandbox: 'enabled' | 'disabled' | 'unavailable';
  /** `sandbox.allowUnsandboxedCommands` is not false (the `dangerouslyDisableSandbox` escape hatch exists). */
  unsandboxedAllowed: boolean;
  limitations: string[];
}

/** What `/mcp` may show. No command line, environment, URL or headers. */
export interface McpStatusReport {
  configPath: string;
  servers: {name: string; transport: 'stdio' | 'http'; state: McpConnectionState; tools: number; error?: string}[];
  problems: string[];
}

export type AccountVerificationFailure =
  | {ok: false; reason: 'no-account' | 'auth' | 'network' | 'model'}
  | {ok: false; reason: 'billing'; providerHint?: string};

export type AccountVerification = {ok: true; cached?: true} | AccountVerificationFailure;

export interface VerifyAccountOptions {
  /** Opt in to reusing a recent durable verification of the current selection. */
  reuseRecent?: boolean;
}

export type EditorMode = 'normal' | 'vim';

export interface AppearanceStore {
  read(): AppearanceConfig;
  write(patch: PartialAppearanceConfig): void;
  notices?(): readonly string[];
  readEditorMode?(): EditorMode;
  writeEditorMode?(mode: EditorMode): void;
  onboardingState?(): {completed: readonly string[]; hasStoredTheme: boolean};
  completeOnboardingStep?(id: string): void;
}

export type DisplayMode = 'fullscreen' | 'inline';

export type UiLanguage = 'en' | 'vi';

export interface UserPreferences {
  autoCompact: boolean;
  autoFormat: boolean;
  verbose: boolean;
  showTurnDuration: boolean;
  learnFromMistakes?: boolean;
  desktopNotifications: boolean;
  displayMode?: DisplayMode;
  uiLanguage?: UiLanguage;
}

export interface UserPreferencesStore {
  readPreferences(): UserPreferences;
  writePreferences(patch: Partial<UserPreferences>): void;
}

export interface GoalTurnExecutionResult {
  text: string;
  costUSD?: number;
  evidence?: GoalHostEvidence;
  errorCode?: ErrorCode;
}

export interface ClientSessionState {
  id: string;
  selection: Selection;
  messages: Message[];
  title?: string;
}

/** Session persistence, turn streaming, steering/queueing, theme and diff ports embedded in `CosmewBackendPorts`. */
export interface CosmewSessionAndWorkspacePorts {
  listSessions(): SessionSummary[];
  getSession(id: string): SessionRecord | undefined;
  deleteSession(id: string): boolean;
  setSessionSelection?(id: string, selection: Selection): {id: string; selection: Selection; messages: Message[]};
  forkSession?(id: string, selection: Selection): {id: string; selection: Selection; messages: Message[]};
  startSession(project?: string, selection?: Selection): {id: string; selection: Selection; messages: Message[]};
  resumeSession(id: string): {id: string; selection: Selection; messages: Message[]};
  sendTurn(
    sessionId: string,
    content: string,
    signal?: AbortSignal,
    maxOutputTokens?: number,
    maxEstimatedCostUSD?: number,
    reasoningEffort?: string,
    queuedInputId?: string,
    attachments?: Attachment[],
    fastMode?: boolean,
  ): AsyncIterable<ModelEvent>;
  /** Compact the idle conversation `sessionId` with its current model (ADR 0054). Absent when unsupported. */
  compactSession?(
    sessionId: string,
    instructions: string | undefined,
    signal?: AbortSignal,
  ): Promise<CompactionOutcome>;
  supersedeRequirement?(sessionId: string, id: string, byId: string): void;
  /** Steer the active turn of `sessionId` (ADR 0033). Absent when the backend cannot steer. */
  steerTurn?(sessionId: string, content: string, expectedTurnId?: string): SteerOutcome;
  /** Accepted instructions of `sessionId` that no turn processed yet (durable; they open its next turn). */
  retractQueuedInput?(sessionId: string): string;
  retractQueuedEntries?(
    sessionId: string,
    options: RetractQueuedOptions & {claimedIds?: readonly string[]},
  ): QueuedInputEntry[];
  promptHistory?(input: {
    scope: PromptHistoryScope;
    sessionId?: string;
    workspace: string;
    limit?: number;
  }): PromptHistoryEntry[];
  queueSteeringForNextTurn?(sessionId: string): void;
  queuedInput?(sessionId: string): readonly {steerId: string; content: string}[];
  /** Finishing-turn input is durable before the SDK reports it accepted. */
  enqueueNextTurn?(sessionId: string, content: string): {id: string; content: string};
  listNextTurn?(sessionId: string): readonly {id: string; content: string}[];
  loadCustomThemes(): {themes: ThemeManifest[]; errors: {file: string; message: string}[]};
  saveCustomTheme(manifest: ThemeManifest): ThemeManifest;
  removeCustomTheme(id: string): boolean;
  listWorkspaceFiles(query?: string): string[];
  getWorkspaceDiff(options?: WorkspaceDiffOptions): WorkspaceDiffReport;
  refreshWorkspaceDiff?(options?: WorkspaceDiffOptions): Promise<WorkspaceDiffReport>;
  /** True only when the read policy lets this workspace path's content reach the model without approval. */
  readAllowedWithoutApproval?(relativePath: string): boolean;
  sanitizeText(text: string): string;
}
