import type {
  Account,
  AgentTypesReport,
  AppearanceConfig,
  Attachment,
  BackgroundTask,
  BackgroundTaskEvent,
  BackgroundTaskStopOptions,
  BatchRunRequest,
  BatchRunResult,
  BatchTaskItemView,
  CheckpointView,
  CommandOutputChunk,
  CompactionOutcome,
  CredentialRef,
  ErrorCode,
  GoalEvent,
  GoalHostEvidence,
  GoalStartSpec,
  GoalView,
  HookNotificationType,
  HooksSnapshot,
  Integration,
  Lesson,
  LessonAction,
  LessonLearnedEvent,
  McpConnectionState,
  McpManagementAction,
  McpManagementResult,
  McpManagerSnapshot,
  McpPromptResolution,
  McpPromptView,
  McpServersSnapshot,
  MemoryInfo,
  MemoryWrite,
  Message,
  ModelEvent,
  ModelInfo,
  PartialAppearanceConfig,
  PermissionMode,
  PermissionSettingsPort,
  PlanProposal,
  PlanState,
  PluginManagementAction,
  PluginManagementResult,
  PluginSnapshot,
  ProjectContextReport,
  PromptHistoryEntry,
  PromptHistoryScope,
  Provider,
  ProviderAuthChallenge,
  ProviderAuthProgress,
  QueuedInputEntry,
  RequestContext,
  RetractQueuedOptions,
  RewindOutcome,
  RewindScope,
  SandboxDependenciesReport,
  ScheduledJobEvent,
  ScheduledJobSpec,
  ScheduledJobView,
  Selection,
  SessionRecord,
  SessionSummary,
  SettingsStore,
  SkillsReport,
  SkillVisibility,
  SteerOutcome,
  SubagentEvent,
  SubagentNotice,
  SubagentSummaryView,
  ThemeManifest,
  TokenOptimizationAudit,
  ToolResult,
  UndoInput,
  UndoPreview,
  UndoRedoOutcome,
  Usage,
  UsageBreakdown,
  VerificationBrowserConfigResult,
  VerificationBrowserServer,
  VerificationCoverage,
  VerificationFreshness,
  VerificationMode,
  VerificationQaBrowser,
  VerificationSettings,
  VerificationVerdict,
  WorkspaceDiffOptions,
  WorkspaceDiffReport,
} from '@cosmew/contracts';
import {CosmewError, ProviderBillingError} from '@cosmew/contracts';
import type {FetchAccountLimits} from '../limits';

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

/** Sanitized host management failure; arbitrary transport errors never become UI messages. */
export class McpManagementError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type AccountVerificationFailure =
  | {ok: false; reason: 'no-account' | 'auth' | 'network' | 'model'}
  | {ok: false; reason: 'billing'; providerHint?: string};

export type AccountVerification = {ok: true; cached?: true} | AccountVerificationFailure;
export interface VerifyAccountOptions {
  /** Opt in to reusing a recent durable verification of the current selection. */
  reuseRecent?: boolean;
}

/** Provider errors that invalidate a previously verified account or model. */
export function accountVerificationFailure(error: unknown): AccountVerificationFailure | undefined {
  if (!(error instanceof CosmewError)) return;
  if (error.code === 'AUTH' || error.code === 'FORBIDDEN') return {ok: false, reason: 'auth'};
  if (error.code === 'NOT_FOUND') return {ok: false, reason: 'model'};
  if (error.code === 'PROVIDER_BILLING') {
    const providerHint = error instanceof ProviderBillingError ? error.providerHint : undefined;
    return {ok: false, reason: 'billing', ...(providerHint ? {providerHint} : {})};
  }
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

export function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'fullscreen' || value === 'inline';
}

export const DEFAULT_USER_PREFERENCES = Object.freeze({
  autoCompact: true,
  autoFormat: true,
  verbose: false,
  showTurnDuration: true,
  learnFromMistakes: true,
  desktopNotifications: true,
  displayMode: 'fullscreen' as DisplayMode,
});

export interface UserPreferences {
  autoCompact: boolean;
  autoFormat: boolean;
  verbose: boolean;
  showTurnDuration: boolean;
  learnFromMistakes?: boolean;
  desktopNotifications: boolean;
  displayMode?: DisplayMode;
}

export interface UserPreferencesStore {
  readPreferences(): UserPreferences;
  writePreferences(patch: Partial<UserPreferences>): void;
  readVerification?(): VerificationSettings;
  writeVerificationMode?(mode: VerificationMode): void;
  writeVerification?(settings: VerificationSettings): void;
  readSessionVerificationModes?(): Record<string, VerificationMode>;
  writeSessionVerificationMode?(sessionId: string, mode?: VerificationMode): void;
}

export interface GoalTurnExecutionResult {
  text: string;
  costUSD?: number;
  evidence?: GoalHostEvidence;
  errorCode?: ErrorCode;
}

export interface CosmewBackendPorts {
  /** User-only preferences; embeddings without a store apply changes in memory. */
  userPreferencesStore?: UserPreferencesStore;
  /** The Cosmew host accepts mechanical verification options and reads historical QA verdicts. */
  mechanicalVerificationOnly?: true;
  checkVerificationFreshness?(
    input: {
      workspaceDigest: string;
      pinnedOracles: string[];
      coverage?: VerificationCoverage;
      hasRuntimeEvidence?: boolean;
    },
    signal: AbortSignal,
  ): Promise<VerificationFreshness>;
  recheckVerification?(
    input: {sessionId: string; verdict: VerificationVerdict; criterionId?: string},
    signal?: AbortSignal,
  ): Promise<{verdict: VerificationVerdict; ran: number; skippedReason?: string; freshness?: VerificationFreshness}>;
  redactText?(text: string): string;
  /** Host-owned user appearance storage; absent ports retain legacy embedding behavior. */
  appearanceStore?: AppearanceStore;
  workspace: string;
  createCommandFile?(filename: string, content: string, signal?: AbortSignal): Promise<ToolResult>;
  renameSession?(id: string, title: string): boolean;
  generateSessionTitle?(id: string, signal?: AbortSignal): Promise<string>;
  checkpoints?(sessionId: string): CheckpointView[];
  previewUndo?(sessionId: string): UndoPreview | null;
  undoLast?(sessionId: string, input: UndoInput, signal?: AbortSignal): Promise<UndoRedoOutcome>;
  redo?(sessionId: string, signal?: AbortSignal): Promise<UndoRedoOutcome>;
  rewindCheckpoint?(
    sessionId: string,
    id: string,
    scope: RewindScope,
    signal?: AbortSignal,
    instructions?: string,
  ): Promise<RewindOutcome>;
  prepareImage?(input: ImageAttachmentInput): Promise<Attachment>;
  skills?(): SkillsReport;
  reloadSkills?(): SkillsReport;
  saveSkillOverrides?(changes: Readonly<Record<string, SkillVisibility>>): void;
  /** Inspect configured lifecycle hooks (ADR 0120). */
  hooks?(): HooksSnapshot;
  /** Dispatches `Notification` lifecycle hooks whenever a host status notification is created. */
  onNotificationHook?(event: {
    notificationType: HookNotificationType;
    sessionId: string;
    title: string;
    message: string;
  }): void;
  /** User-scoped plugin host (ADR 0125). Absent means the plugin host is not wired. */
  plugins?(): PluginSnapshot;
  managePlugin?(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult>;
  reloadPlugins?(signal?: AbortSignal): Promise<PluginSnapshot>;
  /** In-session autonomous loop & scheduler (ADR 0125). */
  scheduledJobs?(sessionId?: string): ScheduledJobView[];
  startScheduledJob?(sessionId: string, spec: ScheduledJobSpec): ScheduledJobView;
  stopScheduledJob?(idOrAll: string, sessionId?: string, reason?: string): ScheduledJobView[];
  observeScheduledJobs?(listener: (event: ScheduledJobEvent) => void): () => void;
  notifyScheduledIdle?(sessionId: string): void;
  goal?(sessionId?: string): GoalView | null;
  startGoal?(sessionId: string, spec: GoalStartSpec): GoalView;
  pauseGoal?(sessionId: string, reason?: string): GoalView | null;
  resumeGoal?(sessionId: string): GoalView;
  clearGoal?(sessionId: string): boolean;
  waitForGoal?(sessionId: string, signal?: AbortSignal): Promise<GoalView | null>;
  observeGoal?(listener: (event: GoalEvent) => void): () => void;
  /** Parallel multi-subagent fan-out (`/batch`, ADR 0125). */
  runBatch?(
    request: BatchRunRequest,
    options?: {signal?: AbortSignal; onProgress?: (items: readonly BatchTaskItemView[]) => void},
  ): Promise<BatchRunResult>;
  /** Ephemeral side question (`/btw`) using current context without tools or durable history mutation. */
  askSideQuestion?(
    input: {selection: Selection; messages: readonly Message[]; question: string},
    signal?: AbortSignal,
  ): Promise<{text: string; usage?: Usage}>;
  /** Optional post-turn hook for gated host background work such as auto-memory extraction (ADR 0124). */
  afterTurnCompleted?(
    input: {sessionId: string; selection: Selection; messages: readonly Message[]},
    signal?: AbortSignal,
  ): Promise<string[] | void>;
  memories?(): MemoryInfo[];
  lessons?(): Lesson[];
  lessonAction?(id: string, action: LessonAction): void;
  memoryDirectory?(): string | null;
  openMemoryDirectory?(): Promise<void>;
  memoryAction?(action: 'read' | 'delete' | 'write', name: string, entry?: MemoryWrite): Promise<ToolResult>;
  terminalRuntime?(): TerminalRuntimeReport;
  sandboxDependencies?(): Promise<SandboxDependenciesReport>;
  /** Names of the Cosmew tools actually offered now (folder consent + runtime availability). */
  availableTools?(): string[];
  /**
   * Optional background preparation kicked off when workspace tools are enabled (e.g. MCP connect,
   * skill/agent discovery, sandbox self-test). Must not block `setToolsEnabled(true)` or
   * `trustWorkspace()`; `sendMessage` awaits it before starting a turn.
   */
  prepareWorkspace?(signal?: AbortSignal, onUpdate?: () => void): Promise<void>;
  /**
   * User MCP servers (ADR 0068). Present when this process can connect `mcp.json`.
   * Absent means the integration is not wired, which status reports as `not-implemented`.
   */
  mcpStatus?(): McpStatusReport;
  listVerificationBrowserServers?(): VerificationBrowserServer[];
  applyVerificationBrowserConfig?(
    config: VerificationQaBrowser,
    server?: string,
  ): Promise<Omit<VerificationBrowserConfigResult, 'snapshot'>>;
  mcpManagerSnapshot?(): Promise<McpManagerSnapshot>;
  manageMcp?(action: McpManagementAction, signal?: AbortSignal): Promise<McpManagementResult>;
  searchMcpStatus?(): McpServersSnapshot['servers'];
  /** Discovered prompts exposed by connected user MCP servers (ADR 0121). */
  mcpPrompts?(): McpPromptView[];
  /** Expand a user MCP prompt via `prompts/get` (ADR 0121). */
  getMcpPrompt?(
    qualifiedName: string,
    args: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<McpPromptResolution>;
  /** `!command` shell mode (ADR 0034): the same exec_command dispatcher, approval and sandbox as model calls. */
  runShellCommand?(
    command: string,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    context?: {sessionId: string; callId: string},
  ): Promise<ToolResult & {learnedLesson?: LessonLearnedEvent}>;
  getProjectContext?(): ProjectContextReport | null;
  previewContext?(
    selection: Selection | null,
    sessionId: string | undefined,
    draft?: Message,
  ): (RequestContext & {prepared?: true; tokenOptimization?: TokenOptimizationAudit}) | undefined;
  /**
   * Mode this launch starts in (`--permission-mode`, `--dangerously-skip-permissions`). Without it
   * `permissions.defaultMode` of the settings applies, else `default` (ADR 0061).
   */
  permissionMode?: PermissionMode;
  /**
   * Claude Code style settings (user, project, local), merged and trust-filtered by the
   * composition root. Without a port the client keeps rules in memory only (tests, embedding).
   */
  permissionSettings?: PermissionSettingsPort;
  /**
   * The domain-filtering proxy asks the user about new network domains; headless runs turn this off
   * together with prompts. Repository settings trust prompts follow the same switch.
   */
  interactivePermissions?: boolean;
  /** Durable plan of a session (ADR 0042). */
  getPlan?(sessionId: string): PlanState | null;
  savePlanProposal?(sessionId: string, proposal: PlanProposal): PlanProposal | void;
  getPlanProposal?(sessionId: string): PlanProposal | null;
  /** Subagents spawned in `sessionId` (Wave 2 S5a), including recovered ones from persistence. */
  subagents?(sessionId?: string): SubagentSummaryView[];
  /** Inspect a specific subagent by its conversation ID. */
  inspectSubagent?(agentId: string): SubagentSummaryView | undefined;
  /** Agent types (built-in + custom definitions) with source and tools (S5b `/agents`). */
  agentTypes?(): AgentTypesReport;
  /** Abort a running subagent on the user's behalf; false when it is not running. */
  stopSubagent?(agentId: string): boolean;
  /** Explicit user follow-up, mediated by agent_message under the owning active parent. */
  sendSubagentMessage?(sessionId: string, agentId: string, message: string, signal?: AbortSignal): Promise<ToolResult>;
  /** Out-of-turn notices of background subagents (S5b); returns the unsubscribe function. */
  observeSubagentNotices?(listener: (notice: SubagentNotice) => void): () => void;
  /** Background child lifecycle independent of the parent's send iterator. */
  observeSubagentEvents?(listener: (notice: {parentSessionId: string; event: SubagentEvent}) => void): () => void;
  backgroundTasks?(sessionId: string): BackgroundTask[];
  stopBackgroundTask?(id: string, sessionId: string, options?: BackgroundTaskStopOptions): Promise<boolean>;
  backgroundCurrentTask?(sessionId: string): BackgroundTask | undefined;
  observeBackgroundTasks?(listener: (event: BackgroundTaskEvent) => void): () => void;
  settings: SettingsStore;
  listIntegrations?(): Integration[];
  beginProviderAuth?(providerId: string, methodId?: string, signal?: AbortSignal): Promise<ProviderAuthChallenge>;
  /** Finish an OAuth sign-in that runs a local callback; resolves to the secret the keyring stores (ADR 0047). */
  completeOAuthSignIn?(providerId: string, challengeId: string, signal?: AbortSignal): Promise<string>;
  completeProviderAuth?(providerId: string, challengeId: string, code: string, signal?: AbortSignal): Promise<string>;
  cancelProviderAuth?(challengeId: string): void | Promise<void>;
  providerAuthProgress?(challengeId: string): ProviderAuthProgress;
  listProviders(): Provider[];
  listProviderPresets(): Provider[];
  addProvider(provider: Provider): Provider;
  updateProvider?(previousId: string, provider: Provider): Provider;
  removeProvider(id: string): void;
  /** Non-billable `GET {base}/models` lookup for custom provider setup/edit (ADR 0135). */
  fetchCustomModels?(input: FetchCustomModelsInput, signal?: AbortSignal): Promise<ModelInfo[]>;
  /** Quick third-party provider login: auto-probe `/models`, wire protocol and metadata, save config + keyring (ADR 0113). */
  quickConnectProvider?(input: QuickConnectProviderInput, signal?: AbortSignal): Promise<QuickConnectProviderResult>;
  /** Problems found in the user-level host config (ADR 0046); empty when it is fine or absent. */
  hostConfigDiagnostics?(): string[];
  /** Passive runtime diagnostics (sandbox/permissions, extensions, MCP) appended to `/doctor`. */
  runtimeDiagnostics?(): string[];
  /** Why a custom provider would be refused by the host config rules, or null when it is fine. */
  validateHostProvider?(provider: Provider): string | null;
  listAccounts(): Account[];
  getAccount(idOrAlias: string): Account;
  addAccount(providerId: string, alias: string, credential: CredentialRef, secret?: string): Promise<Account>;
  reauthenticateAccount(id: string, credential: CredentialRef, secret?: string): Promise<Account>;
  useAccount(idOrAlias: string): Account;
  renameAccount(idOrAlias: string, newAlias: string): Account;
  logoutAccount(idOrAlias: string, remove?: boolean): Promise<void>;
  hasRecentAccountVerification?(key: import('@cosmew/contracts').AccountVerificationKey): boolean;
  validateAccount(
    account: Account,
    signal?: AbortSignal,
    generate?: boolean,
    nonBillable?: boolean,
  ): Promise<{models: number; validation: string}>;
  /** Optional: session-scoped tool grants ('Allow for session'), as workspace-relative targets. */
  toolGrants?: {list(): string[]; clear(capability?: string): void};
  /** Optional: live balance/quota from providers that expose one (e.g. OpenRouter key credit). */
  fetchAccountLimits?: FetchAccountLimits;
  /** Quota-bearing sources from this workspace's turn receipts and standalone usage. */
  listQuotaSources?(): Pick<UsageBreakdown, 'accountId' | 'providerId' | 'modelId' | 'quota'>[];
  discoverModels(
    account: Account,
    signal?: AbortSignal,
  ): Promise<{models: ModelInfo[]; stale: boolean; warning?: string}>;
  /** Advisory refresh; undefined when fresh, offline, unavailable or already attempted. */
  refreshModelMetadata?(account: Account, modelId: string): Promise<void> | undefined;
  /** The host resolves any required metadata explicitly before submitting a turn. */
  skipAdvisoryMetadataOnSend?: boolean;
  cachedModels(account: Account): ModelInfo[];
  addManualModel(account: Account, modelId: string): ModelInfo;
  selectModel(account: Account, model: ModelInfo, project?: string): Selection;
  resolveSelection(project?: string): Selection | null;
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

export interface ClientSessionState {
  id: string;
  selection: Selection;
  messages: Message[];
  title?: string;
}

/** Provider continuation is private model state; UI/session exports receive only visible messages. */
export function visibleMessage<T extends Message>(message: T): Omit<T, 'providerReplay'> {
  const {providerReplay: _providerReplay, ...visible} = message;
  return visible;
}

/** The committed history of a stored session: the journal reconstruction when present. */
export function committedSessionMessages(stored: SessionRecord): Message[] {
  if (stored.recovery?.messages) return stored.recovery.messages;
  return stored.messages
    .filter(m => m.state === 'committed')
    .map(({role, content, toolCalls, toolCallId, toolName, attachments}) => ({
      role,
      content,
      toolCalls,
      toolCallId,
      toolName,
      ...(attachments ? {attachments} : {}),
    }));
}

/** Sync-with-system fields present in an appearance patch (contract 1.72, ADR 0127). */
export function pickSync(patch: PartialAppearanceConfig): PartialAppearanceConfig {
  return {
    ...(patch.syncWithSystem !== undefined ? {syncWithSystem: patch.syncWithSystem} : {}),
    ...(patch.lightTheme !== undefined ? {lightTheme: patch.lightTheme} : {}),
    ...(patch.darkTheme !== undefined ? {darkTheme: patch.darkTheme} : {}),
  };
}
