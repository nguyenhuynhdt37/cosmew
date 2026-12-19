import type {
  Account,
  CosmewError,
  GoalView,
  HookPort,
  HookSessionStartSource,
  Message,
  ModelInfo,
  PermissionMode,
  PlanState,
  Provider,
  Selection,
  SessionRecord,
  SubagentEvent,
  SubagentNotice,
  ToolPort,
  VoiceTranscriptionPort,
  WebSearchPort,
} from '@cosmew/contracts';
import type {BatchRunner, SubagentManager} from '@cosmew/agents';
import type {Conversation, GoalRunner, SessionScheduler} from '@cosmew/core';
import type {McpHub} from '@cosmew/mcp';
import type {
  AccountManager,
  HostProviderEntry,
  IntegrationRegistry,
  ModelCatalog,
  ModelRouter,
  ProviderRegistry,
} from '@cosmew/models';
import type {
  CheckpointStore,
  FileCustomThemeStore,
  FileLessons,
  FileMemories,
  SqliteAccountVerifications,
  SqliteConversations,
  SqliteSettings,
  openPrivateDatabase,
} from '@cosmew/persistence';
import type {AccountVerificationFailure, CosmewBackendPorts, CosmewClient, FetchCustomModelsInput} from '@cosmew/sdk';
import type {OpenRouterPKCE, Redactor, SessionGrants} from '@cosmew/security';
import type {HookExecutor, SandboxConfig, ToolDispatcher} from '@cosmew/tools';
import type {WorkspaceRoot} from '@cosmew/workspace';
import type {HostConfigStore} from '../../config/host-config-store';
import type {FileAppearanceStore} from '../../config/user-settings';
import type {McpManager} from '../../mcp/main';
import type {FilePermissionSettings} from '../../permissions/main';
import type {PluginManager} from '../../plugins/manager/main';
import type {ChatGPTOAuth} from '../../providers/chatgpt-oauth/flow';
import type {createProjectInstructionsRuntime} from '../instructions/main';
import type {WorkspaceDiffTracker} from '../rewind-diff/diff-tracker';
import type {HistoryController} from '../rewind-diff/main';
import type {ConversationWiring} from '../subagent/types';
import type {WorkspaceCatalogs} from './workspace-catalogs';

export type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
export type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;

export interface SessionLifecycleHelpers {
  openConversation: (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    sessionStartSource?: HookSessionStartSource,
  ) => Conversation;
  openStoredConversation: (id: string) => {conv: Conversation; record: SessionRecord; messages: Message[]};
  runShellCommand: NonNullable<CosmewBackendPorts['runShellCommand']>;
  sendTurn: CosmewBackendPorts['sendTurn'];
}

export interface SessionLifecycleDeps {
  db: PersistenceDb;
  canonicalWorkspace: string;
  conversations: SqliteConversations;
  plans: Map<string, PlanState | null>;
  getClient: () => CosmewClient | undefined;
  checkpointStore: CheckpointStore;
  redactor: Redactor;
  toolPort: ToolPort;
  activeConversations: Map<string, Conversation>;
  workspaceTurns: Map<string, number>;
  historyTransitions: Set<string>;
  toolsEnabled: () => boolean;
  lessons: () => FileLessons;
  lessonsEnabled: () => boolean;
  getDispatcher: () => ToolDispatcher | undefined;
  getCurrentTurnConversation: () => Conversation | undefined;
  setCurrentTurnConversation: (conv: Conversation | undefined) => void;
  setActiveCheckpoint: (id: string | undefined) => void;
  markDiscoveryReady: () => void;
  activeSessionId: () => string | undefined;
  assertSessionWorkspace: (id: string) => void;
  captureSessionSnapshot: (sessionId: string) => void;
  ensureTurnSnapshot: (sessionId: string, stored: SessionRecord | undefined) => void;
  persistTurnSnapshot: (checkpoint: string, sessionId: string) => void;
  restoreSavedSnapshot: (sessionId: string) => void;
  createConversationForSelection: (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
  wiring: ConversationWiring;
}

export interface ConversationWiringDeps {
  canonicalWorkspace: string;
  workspaceRoot: string;
  toolPort: ToolPort;
  skillPort: ProjectInstructionsRuntime['skillPort'];
  projectContext: ProjectInstructionsRuntime['projectContext'];
  memoriesEnabled: boolean;
  lessons: () => FileLessons;
  lessonsEnabled: () => boolean;
  memories: () => FileMemories;
  toolsEnabled: () => boolean;
  redactor: Redactor;
  rootSubagents: SubagentManager;
  activeHooks: HookPort;
  getClient: () => CosmewClient | undefined;
  execOptions?: {onFirstModelFailure: (failure: AccountVerificationFailure) => CosmewError | undefined};
  setFirstExecModelError: (error: CosmewError | undefined) => void;
  getFirstExecModelError: () => CosmewError | undefined;
}

export interface WorkspacePortsDeps {
  getClient: () => CosmewClient | undefined;
  workspaceRoot: string;
  canonicalWorkspace: string;
  redactor: Redactor;
  settings: SqliteSettings;
  conversations: SqliteConversations;
  accounts: AccountManager;
  grants: SessionGrants;
  workspaceTree: () => WorkspaceRoot;
  permissionSettings: FilePermissionSettings;
  syncMcpRoots: () => void;
  launchPermissionMode?: PermissionMode;
  deferWorkspaceDiscovery?: boolean;
  waitForMcp?: (signal?: AbortSignal) => Promise<void>;
  openMemoryFolder?: (path: string) => Promise<void>;
  toolsEnabled: () => boolean;
  catalogs: WorkspaceCatalogs;
  isDiscoveryReady: () => boolean;
  markDiscoveryReady: () => void;
  tools: () => ToolDispatcher;
  toolPort: ToolPort;
  wiring: ConversationWiring;
  projectInstructions: ProjectInstructionsRuntime;
  diffTracker: WorkspaceDiffTracker;
  ephemeralTasks: {
    askSideQuestion: NonNullable<CosmewBackendPorts['askSideQuestion']>;
    afterTurnCompleted: NonNullable<CosmewBackendPorts['afterTurnCompleted']>;
  };
  sessionHelpers: SessionLifecycleHelpers;
  activeConversations: Map<string, Conversation>;
  pluginManager: PluginManager;
  plans: Map<string, PlanState | null>;
  sandboxConfigNow: () => SandboxConfig;
  withSession: <T>(id: string, action: () => T) => T;
  assertSessionWorkspace: (id: string) => void;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  modelTools: (account: Account, modelId: string, tools: ToolPort | undefined) => ToolPort | undefined;
}

export interface SessionPortsDeps {
  getClient: () => CosmewClient | undefined;
  canonicalWorkspace: string;
  conversations: SqliteConversations;
  checkpointStore: CheckpointStore;
  accounts: AccountManager;
  router: ModelRouter;
  toolsEnabled: () => boolean;
  catalogs: WorkspaceCatalogs;
  toolPort: ToolPort;
  projectInstructions: ProjectInstructionsRuntime;
  diffTracker: WorkspaceDiffTracker;
  ephemeralTasks: {
    generateSessionTitle: NonNullable<CosmewBackendPorts['generateSessionTitle']>;
  };
  history: HistoryController;
  sessionHelpers: SessionLifecycleHelpers;
  automation: {rootSubagents: SubagentManager};
  activeConversations: Map<string, Conversation>;
  getCurrentTurnConversation: () => Conversation | undefined;
  historyTransitions: Set<string>;
  withSession: <T>(id: string, action: () => T) => T;
  assertSessionWorkspace: (id: string) => void;
  assertSubagentWorkspace: (agentId: string) => void;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  createConversationForSelection: (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
}

export interface HookPortsDeps {
  canonicalWorkspace: string;
  permissionSettings: FilePermissionSettings;
  hookExecutor: HookExecutor;
  pluginManager: PluginManager;
  redactor: Redactor;
  toolsEnabled: () => boolean;
  getMode: () => string;
  getPermissionMode: () => PermissionMode;
  activeSessionId: () => string | undefined;
  currentTurnId: () => string | undefined;
}

export interface AutomationAndMcpPortsDeps {
  canonicalWorkspace: string;
  historyTransitions: Set<string>;
  untrackedEffect: () => void;
  redactor: Redactor;
  sessionScheduler: SessionScheduler;
  goalRunner: GoalRunner;
  runnerFor: (sessionId: string) => GoalRunner;
  launchGoal: (sessionId: string, run: () => Promise<GoalView>) => GoalView;
  assertGoalIdle: (sessionId: string) => void;
  activeGoalRuns: Map<string, Promise<GoalView>>;
  batchRunner: BatchRunner;
  withSession: <T>(id: string, action: () => T) => T;
  activeSessionId: () => string | undefined;
  resumeSession: (id: string) => void;
  mcpHub: McpHub;
  mcpManager: McpManager;
  webSearch: {status: NonNullable<CosmewBackendPorts['searchMcpStatus']>};
  webSearchPort: WebSearchPort;
  voicePort: VoiceTranscriptionPort;
  pluginManager: PluginManager;
  reloadCatalogs: () => void;
  rootSubagents: SubagentManager;
  assertSubagentWorkspace: (agentId: string) => void;
  toolPort: ToolPort;
  subagentNoticeListeners: Set<(notice: SubagentNotice) => void>;
  subagentEventListeners: Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>;
}

export interface ProviderPortsDeps {
  getClient: () => CosmewClient | undefined;
  canonicalWorkspace: string;
  redactor: Redactor;
  settings: SqliteSettings;
  appearanceStore: FileAppearanceStore;
  customThemes: FileCustomThemeStore;
  conversations: SqliteConversations;
  accountVerifications: SqliteAccountVerifications;
  accounts: AccountManager;
  registry: ProviderRegistry;
  integrations: IntegrationRegistry;
  router: ModelRouter;
  oauth: OpenRouterPKCE;
  chatgpt: ChatGPTOAuth;
  permissionSettings: FilePermissionSettings;
  skipAdvisoryMetadataOnSend: boolean;
  automation: {hookExecutor: HookExecutor};
  mcpHub: McpHub;
  pluginManager: PluginManager;
  catalog: (account: Account) => ModelCatalog;
  cachedModels: (account: Account) => ModelInfo[];
  validateAccount: CosmewBackendPorts['validateAccount'];
  discoverModels: CosmewBackendPorts['discoverModels'];
  refreshModelMetadata: CosmewBackendPorts['refreshModelMetadata'];
  fetchAccountLimits: CosmewBackendPorts['fetchAccountLimits'];
  fetchCustomModels: (input: FetchCustomModelsInput, signal?: AbortSignal) => Promise<ModelInfo[]>;
  quickConnectProvider: CosmewBackendPorts['quickConnectProvider'];
  validateHostProvider: CosmewBackendPorts['validateHostProvider'];
  addHostProvider: (entry: HostProviderEntry) => Provider;
  updateHostProvider: (previousId: string, entry: HostProviderEntry) => Provider;
  removeProvider: (id: string) => void;
  getHostLoaded: () => ReturnType<HostConfigStore['load']>;
  imageModels?: CosmewBackendPorts['imageModels'];
}
