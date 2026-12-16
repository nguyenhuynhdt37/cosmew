import type {
  Account,
  AccountVerificationKey,
  AgentTypesReport,
  Attachment,
  BackgroundTask,
  BackgroundTaskEvent,
  BackgroundTaskStopOptions,
  BatchRunRequest,
  BatchRunResult,
  BatchTaskItemView,
  CheckpointView,
  CommandOutputChunk,
  CredentialRef,
  GoalEvent,
  GoalStartSpec,
  GoalView,
  HookManagementAction,
  HookManagementResult,
  HookNotificationType,
  HooksManagerSnapshot,
  HooksSnapshot,
  ImageModelStatus,
  Integration,
  Lesson,
  LessonAction,
  LessonLearnedEvent,
  McpManagementAction,
  McpManagementResult,
  McpManagerSnapshot,
  McpPromptResolution,
  McpPromptView,
  McpServersSnapshot,
  MemoryInfo,
  MemoryWrite,
  Message,
  ModelInfo,
  PermissionMode,
  PermissionSettingsPort,
  PlanProposal,
  PlanState,
  PluginManagementAction,
  PluginManagementResult,
  PluginSnapshot,
  ProjectContextReport,
  Provider,
  ProviderAuthChallenge,
  ProviderAuthProgress,
  RequestContext,
  RewindOutcome,
  RewindScope,
  SandboxDependenciesReport,
  ScheduledJobEvent,
  ScheduledJobSpec,
  ScheduledJobView,
  Selection,
  SettingsStore,
  SkillsReport,
  SkillVisibility,
  SubagentEvent,
  SubagentNotice,
  SubagentSummaryView,
  TokenOptimizationAudit,
  ToolResult,
  UndoInput,
  UndoPreview,
  UndoRedoOutcome,
  Usage,
  UsageBreakdown,
} from '@cosmew/contracts';
import type {FetchAccountLimits} from '../../limits';
import type {
  AppearanceStore,
  CosmewSessionAndWorkspacePorts,
  FetchCustomModelsInput,
  ImageAttachmentInput,
  McpStatusReport,
  QuickConnectProviderInput,
  QuickConnectProviderResult,
  TerminalRuntimeReport,
  UserPreferencesStore,
} from './client-types';

export interface CosmewBackendPorts extends CosmewSessionAndWorkspacePorts {
  /** User-only preferences; embeddings without a store apply changes in memory. */
  userPreferencesStore?: UserPreferencesStore;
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
  /** Full managed lifecycle hooks snapshot across user/project/local/plugin sources (ADR 0184). */
  hooksManagerSnapshot?(): Promise<HooksManagerSnapshot> | HooksManagerSnapshot;
  /** Executes a lifecycle hook management, template, import, or test action on backend (ADR 0184). */
  manageHooks?(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult>;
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
  hasRecentAccountVerification?(key: AccountVerificationKey): boolean;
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
  /** Prioritized multi-account image generation model status and pin selection (ADR 0200). */
  imageModels?: {
    status(): ImageModelStatus;
    select(selection: Selection | null): ImageModelStatus;
  };
}
