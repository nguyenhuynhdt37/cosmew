import type {LspManager} from '@cosmew/code-intel';
import type {
  CosmewError,
  CredentialVault,
  GoalView,
  HookPort,
  Message,
  PlanState,
  Selection,
  SubagentEvent,
  SubagentNotice,
} from '@cosmew/contracts';
import type {Conversation, GoalRunner} from '@cosmew/core';
import type {McpHub, WebSearchClient} from '@cosmew/mcp';
import type {AccountManager, IntegrationRegistry, ModelRouter, ProviderRegistry} from '@cosmew/models';
import type {
  CheckpointStore,
  FileCustomThemeStore,
  SqliteAccountVerifications,
  SqliteConversations,
  SqliteGoalStore,
  SqliteSettings,
  SqliteToolOutputArchive,
  ToolAuditStore,
  openPrivateDatabase,
} from '@cosmew/persistence';
import type {AccountVerificationFailure, CosmewClient} from '@cosmew/sdk';
import type {OpenRouterPKCE, Redactor, SessionGrants} from '@cosmew/security';
import type {
  CheckpointRestore,
  CommandRuntime,
  SandboxConfig,
  SandboxProxy,
  ToolDispatcherOptions,
} from '@cosmew/tools';
import type {WorkspaceRoot} from '@cosmew/workspace';
import type {HostConfigStore} from '../config/host-config-store';
import type {FileAppearanceStore} from '../config/user-settings';
import type {ManagedMcpInstallRunner} from '../mcp/install';
import type {WorkspaceRootEntry} from '../mcp/interactions/roots';
import type {McpManager} from '../mcp/main';
import type {CommandRuntimes, LaunchPermissionFlags} from '../permissions/commands';
import type {FilePermissionSettings} from '../permissions/main';
import type {PluginManager} from '../plugins/manager/main';
import type {ChatGPTOAuth} from '../providers/chatgpt-oauth/flow';
import type {ChatGPTOAuthOptions} from '../providers/chatgpt-oauth/types';
import type {createHostProviderSync} from '../providers/host-provider-sync';
import type {ImageGenerationService} from '../providers/image-generation';
import type {createProviderRuntime} from '../providers/main';
import type {VoiceTranscriptionService} from '../providers/voice-transcription';
import type {WebSearchService} from '../providers/web-search-service';
import type {BackgroundTasks} from '../runtime/background-tasks';
import type {createProjectInstructionsRuntime} from '../runtime/instructions/main';
import type {ConversationWiring} from '../runtime/subagent/types';
import type {ExecTimings} from '../shared/exec-timings';

export type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
export type HostProviderSync = ReturnType<typeof createHostProviderSync>;
export type ProviderRuntime = ReturnType<typeof createProviderRuntime>;
export type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;
export type HostLoadedState = ReturnType<HostConfigStore['load']>;

export type PluginConfigChangeEvent = {source: 'plugin_settings'; filePath: string};

export type CreateConversationForSelection = (
  selection: Selection,
  existingSession?: {id: string; messages: Message[]},
  wiring?: ConversationWiring,
) => Conversation;

export interface StartupServices {
  vault?: CredentialVault;
  /** Metadata khuyến nghị bị tắt khi ngoại tuyến và trong test trừ khi được truyền vào tường minh. */
  offline?: boolean;
  modelsDevFetch?: typeof fetch;
  fetch?: typeof fetch;
  /** Điểm móc test (test seams) cho luồng đăng nhập ChatGPT (issuer, trình mở trình duyệt, đồng hồ). */
  chatgpt?: ChatGPTOAuthOptions;
  /** Điểm móc test cho bước tìm skill người dùng; bản production dùng thư mục home của hệ điều hành. */
  skillsHome?: string;
  /** Thư mục home tách biệt cho fixture bộ nhớ; bản production dùng ~/.cosmew. */
  memoriesHome?: string;
  /** Trình mở phía host cho thao tác /memory open tường minh, không bao giờ là tool của model. */
  openMemoryFolder?: (path: string) => Promise<void>;
  openMcpURL?: (url: string) => Promise<void>;
  mcpInstallRunner?: ManagedMcpInstallRunner;
  commands?: (workspaceRoot: string, stateDirectory: string) => CommandRuntime;
  /** Các ghi đè quyền khởi chạy CLI chỉ có hiệu lực trong phiên hiện tại (ADR 0061). */
  permissions?: LaunchPermissionFlags;
  execTimings?: ExecTimings;
}

export interface AppStorageContext {
  db: PersistenceDb;
  settings: SqliteSettings;
  accountVerifications: SqliteAccountVerifications;
  appearanceStore: FileAppearanceStore;
  customThemes: FileCustomThemeStore;
  conversations: SqliteConversations;
  goalStore: SqliteGoalStore;
  checkpointStore: CheckpointStore;
  toolAudit: ToolAuditStore;
  outputArchive: SqliteToolOutputArchive;
}

export interface AppSecurityContext {
  redactor: Redactor;
  vault: CredentialVault;
  webSearch: WebSearchClient;
  webSearchService: WebSearchService;
  oauth: OpenRouterPKCE;
  chatgpt: ChatGPTOAuth;
  sandboxProxies: Set<SandboxProxy>;
}

export interface AppProvidersContext {
  registry: ProviderRegistry;
  integrations: IntegrationRegistry;
  accounts: AccountManager;
  router: ModelRouter;
  hostConfig: HostConfigStore;
  hostSync: HostProviderSync;
  providerRuntime: ProviderRuntime;
  imageGeneration: ImageGenerationService;
  voiceTranscription: VoiceTranscriptionService;
}

export interface AppExtensionsContext {
  mcpClients: Set<CosmewClient>;
  workspaceRootEntries: Set<WorkspaceRootEntry>;
  syncMcpRoots: () => void;
  pluginReloadListeners: Set<() => void>;
  pluginConfigChangeListeners: Set<(event: PluginConfigChangeEvent) => void>;
  pluginManager: PluginManager;
  mcpManager: McpManager;
  mcpHub: McpHub;
  userMcp: NonNullable<ToolDispatcherOptions['mcp']>;
}

export interface AppRuntimeStateContext {
  commandRuntimes: CommandRuntimes;
  runtimeWarmupAbort: AbortController;
  runtimeWarmups: Set<Promise<void>>;
  backgroundTaskRegistries: Set<BackgroundTasks>;
  languageServerManagers: Set<LspManager>;
  subagentShutdowns: Set<() => Promise<void>>;
  sessionHookShutdowns: Set<() => Promise<void>>;
  activeGoalRuns: Map<string, Promise<GoalView>>;
  activeGoalRunners: Map<string, GoalRunner>;
  runningScheduledSessions: Set<string>;
  historyTransitions: Set<string>;
  workspaceTurns: Map<string, number>;
}

export interface WorkspaceClientFactoryDeps {
  directory: string;
  storage: AppStorageContext;
  security: AppSecurityContext;
  providers: AppProvidersContext;
  extensions: AppExtensionsContext;
  runtimeState: AppRuntimeStateContext;
  assertSessionWorkspace: (id: string, workspace: string) => void;
  createConversationForSelection: CreateConversationForSelection;
  services: StartupServices;
}

export interface CreateClientOptions {
  deferWorkspaceDiscovery?: boolean;
  migrateLegacyRules?: 'overlay';
  waitForMcp?: (signal?: AbortSignal) => Promise<void>;
  exec?: {onFirstModelFailure: (failure: AccountVerificationFailure) => CosmewError | undefined};
}

export interface WorkspaceSecurityState {
  permissionSettings: FilePermissionSettings;
  sandboxConfigNow: () => SandboxConfig;
  sandboxProxy: SandboxProxy;
}

export interface WorkspaceSessionState {
  workspaceRoot: string;
  canonicalWorkspace: string;
  stateDirectory: string;
  hostLoadedNow: HostLoadedState;
  getClient: () => CosmewClient | undefined;
  setClient: (client: CosmewClient) => void;
  toolsEnabled: () => boolean;
  isDiscoveryReady: () => boolean;
  markDiscoveryReady: () => void;
  activeHooksRef: {current: HookPort | undefined};
  grants: SessionGrants;
  activeConversations: Map<string, Conversation>;
  getCurrentTurnConversation: () => Conversation | undefined;
  setCurrentTurnConversation: (conv: Conversation | undefined) => void;
  getActiveCheckpoint: () => string | undefined;
  setActiveCheckpoint: (id: string | undefined) => void;
  getCheckpointRestore: () => {id: string; request: CheckpointRestore} | undefined;
  setCheckpointRestore: (value: {id: string; request: CheckpointRestore} | undefined) => void;
  untrackedEffect: () => void;
  workspaceTree: () => WorkspaceRoot;
  plans: Map<string, PlanState | null>;
  subagentNoticeListeners: Set<(notice: SubagentNotice) => void>;
  subagentEventListeners: Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>;
}
