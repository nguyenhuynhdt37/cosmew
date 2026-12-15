import {
  FutrynError,
  type GoalView,
  type HookPort,
  type Message,
  type PlanState,
  type Selection,
  type SubagentEvent,
  type SubagentNotice,
} from '@cosmew/contracts';
import type {LspManager} from '@cosmew/code-intel';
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
import type {AccountVerificationFailure, FutrynClient} from '@cosmew/sdk';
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
import type {createProjectInstructionsRuntime} from '../config/project-instructions';
import type {FileAppearanceStore} from '../config/user-settings';
import type {WorkspaceRootEntry} from '../mcp/interactions-roots';
import type {McpManager} from '../mcp/main';
import {toolPermissionRequest} from '../permissions/approvals';
import type {CommandRuntimes, LaunchPermissionFlags} from '../permissions/commands';
import type {FilePermissionSettings} from '../permissions/main';
import type {PluginManager} from '../plugins/manager/main';
import type {ChatGPTOAuth} from '../providers/chatgpt-oauth-flow';
import type {createHostProviderSync} from '../providers/host-provider-sync';
import type {createProviderRuntime} from '../providers/main';
import type {BackgroundTasks} from '../runtime/background-tasks';
import {createHistoryController, type WorkspaceDiffTracker} from '../runtime/rewind-diff/main';
import {createConversationWiring, createSessionLifecycleHelpers, type WorkspaceCatalogs} from '../runtime/session/main';
import {createHooksAndAutomationRuntime, type ConversationWiring} from '../runtime/subagent/main';
import {createRootToolsWiring} from './workspace-client-tools';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
type HostProviderSync = ReturnType<typeof createHostProviderSync>;
type ProviderRuntime = ReturnType<typeof createProviderRuntime>;
type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;

export interface WorkspaceClientFactoryDeps {
  directory: string;
  db: PersistenceDb;
  settings: SqliteSettings;
  accountVerifications: SqliteAccountVerifications;
  appearanceStore: FileAppearanceStore;
  customThemes: FileCustomThemeStore;
  redactor: Redactor;
  webSearch: WebSearchClient;
  mcpClients: Set<FutrynClient>;
  workspaceRootEntries: Set<WorkspaceRootEntry>;
  syncMcpRoots: () => void;
  pluginReloadListeners: Set<() => void>;
  pluginConfigChangeListeners: Set<(event: {source: 'plugin_settings'; filePath: string}) => void>;
  pluginManager: PluginManager;
  mcpManager: McpManager;
  mcpHub: McpHub;
  userMcp: NonNullable<ToolDispatcherOptions['mcp']>;
  commandRuntimes: CommandRuntimes;
  runtimeWarmupAbort: AbortController;
  runtimeWarmups: Set<Promise<void>>;
  backgroundTaskRegistries: Set<BackgroundTasks>;
  languageServerManagers: Set<LspManager>;
  sandboxProxies: Set<SandboxProxy>;
  subagentShutdowns: Set<() => Promise<void>>;
  sessionHookShutdowns: Set<() => Promise<void>>;
  conversations: SqliteConversations;
  goalStore: SqliteGoalStore;
  activeGoalRuns: Map<string, Promise<GoalView>>;
  activeGoalRunners: Map<string, GoalRunner>;
  runningScheduledSessions: Set<string>;
  checkpointStore: CheckpointStore;
  historyTransitions: Set<string>;
  workspaceTurns: Map<string, number>;
  toolAudit: ToolAuditStore;
  outputArchive: SqliteToolOutputArchive;
  oauth: OpenRouterPKCE;
  chatgpt: ChatGPTOAuth;
  registry: ProviderRegistry;
  hostConfig: HostConfigStore;
  integrations: IntegrationRegistry;
  accounts: AccountManager;
  router: ModelRouter;
  hostSync: HostProviderSync;
  providerRuntime: ProviderRuntime;
  assertSessionWorkspace: (id: string, workspace: string) => void;
  createConversationForSelection: (
    selection: Selection,
    existingSession?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
  services: {
    skillsHome?: string;
    memoriesHome?: string;
    openMemoryFolder?: (path: string) => Promise<void>;
    commands?: (workspaceRoot: string, stateDirectory: string) => CommandRuntime;
    permissions?: LaunchPermissionFlags;
  };
}

export function assembleWorkspaceRuntime(params: {
  deps: WorkspaceClientFactoryDeps;
  workspaceRoot: string;
  canonicalWorkspace: string;
  stateDirectory: string;
  execOptions?: {onFirstModelFailure: (failure: AccountVerificationFailure) => FutrynError | undefined};
  hostLoadedNow: ReturnType<HostConfigStore['load']>;
  getClient: () => FutrynClient | undefined;
  toolsEnabled: () => boolean;
  isDiscoveryReady: () => boolean;
  markDiscoveryReady: () => void;
  permissionSettings: FilePermissionSettings;
  sandboxConfigNow: () => SandboxConfig;
  sandboxProxy: SandboxProxy;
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
  catalogs: WorkspaceCatalogs;
  diffTracker: WorkspaceDiffTracker;
  projectInstructions: ProjectInstructionsRuntime;
}) {
  const {deps} = params;
  const {cachedModel, modelPort, requireSessionSelection, resolveSubagentModel} = deps.providerRuntime;
  const subagentConversationIds = new Set<string>();
  let firstExecModelError: FutrynError | undefined;

  const automation = createHooksAndAutomationRuntime({
    directory: deps.directory,
    workspaceRoot: params.workspaceRoot,
    canonicalWorkspace: params.canonicalWorkspace,
    stateDirectory: params.stateDirectory,
    permissionSettings: params.permissionSettings,
    redactor: deps.redactor,
    conversations: deps.conversations,
    goalStore: deps.goalStore,
    router: deps.router,
    outputArchive: deps.outputArchive,
    toolAudit: deps.toolAudit,
    grants: params.grants,
    sandboxProxy: params.sandboxProxy,
    webSearch: deps.webSearch,
    userMcp: deps.userMcp,
    activeHooksRef: params.activeHooksRef,
    activeConversations: params.activeConversations,
    subagentConversationIds,
    subagentNoticeListeners: params.subagentNoticeListeners,
    subagentEventListeners: params.subagentEventListeners,
    languageServerManagers: deps.languageServerManagers,
    backgroundTasks: params.catalogs.backgroundTasks,
    activeGoalRuns: deps.activeGoalRuns,
    activeGoalRunners: deps.activeGoalRunners,
    runningScheduledSessions: deps.runningScheduledSessions,
    subagentShutdowns: deps.subagentShutdowns,
    sessionHookShutdowns: deps.sessionHookShutdowns,
    workspaceTree: params.workspaceTree,
    skills: params.catalogs.skills,
    agentDefinitions: params.catalogs.agentDefinitions,
    discoveryReady: params.isDiscoveryReady,
    hasAgentCatalog: params.catalogs.hasAgentCatalog,
    commands: params.catalogs.commands,
    commandRuntimesClosed: () => deps.commandRuntimes.closed,
    customCommandFactory: deps.services.commands,
    languageServers: params.catalogs.languageServers,
    lspServers: () => params.hostLoadedNow.lspServers,
    currentAgentsConfig: params.catalogs.currentAgentsConfig,
    currentModelRouting: params.catalogs.currentModelRouting,
    extraHooks: () => deps.pluginManager.activeHooks(),
    extraUntrustedHooksCount: () => deps.pluginManager.untrustedHooksCount(),
    extraInstalledHooksByEvent: () => deps.pluginManager.installedHooksByEvent(),
    extraHookDiagnostics: () => deps.pluginManager.hookDiagnostics(),
    sandboxConfigNow: params.sandboxConfigNow,
    formatterConfig: params.catalogs.formatterConfig,
    autoFormatPreference: () => deps.appearanceStore.readPreferences().autoFormat,
    untrackedEffect: params.untrackedEffect,
    toolsEnabled: params.toolsEnabled,
    getMode: () => params.getClient()?.mode() ?? 'chat',
    getPermissionMode: () => params.getClient()?.permissionMode() ?? 'default',
    getPermissionRules: () => params.getClient()?.permissionRules(),
    activeSession: () => params.getClient()?.activeSession() ?? null,
    currentTurnId: () => params.getClient()?.currentTurnId(),
    isClientSending: () => Boolean(params.getClient()?.isSending()),
    pendingPermissionsCount: () => params.getClient()?.listPendingPermissions().length ?? 0,
    pendingQuestionsCount: () => params.getClient()?.listPendingQuestions().length ?? 0,
    sessionCostUSD: () => params.getClient()?.status().usage?.costUSD ?? 0,
    statusReasoningEffort: () => params.getClient()?.status().reasoningEffort ?? undefined,
    executeScheduledTurn: (job, iteration, signal) => {
      const client = params.getClient();
      if (!client) throw new FutrynError('UNSUPPORTED');
      return client.executeScheduledTurn(job, iteration, signal);
    },
    executeGoalTurn: (prompt, context, signal) => {
      const client = params.getClient();
      if (!client) throw new FutrynError('POLICY');
      return client.executeGoalTurn(prompt, context, signal);
    },
    getFirstExecModelError: () => firstExecModelError,
    requestClientPermission: (request, signal, onPromptUnavailable, attribution) => {
      const client = params.getClient();
      if (client)
        return client.requestPermission(toolPermissionRequest(request, attribution), signal, onPromptUnavailable);
      onPromptUnavailable?.();
      return Promise.resolve('deny');
    },
    resolveRootConversation: params.catalogs.resolveRootConversation,
    resolveSubagentModel,
    availableSubagentModels: params.catalogs.availableSubagentModels,
    requireSessionSelection,
    modelPort: (account, selection, info) => modelPort(account, selection, info),
    projectContext: params.projectInstructions.projectContext,
    skillPort: params.projectInstructions.skillPort,
    withNestedInstructions: params.projectInstructions.withNestedInstructions,
    createConversationForSelection: deps.createConversationForSelection,
  });

  const rootTools = createRootToolsWiring({
    workspaceTree: params.workspaceTree,
    stateDirectory: params.stateDirectory,
    canonicalWorkspace: params.canonicalWorkspace,
    getClient: params.getClient,
    toolsEnabled: params.toolsEnabled,
    catalogs: params.catalogs,
    outputArchive: deps.outputArchive,
    checkpointStore: deps.checkpointStore,
    getActiveCheckpoint: params.getActiveCheckpoint,
    getCheckpointRestore: params.getCheckpointRestore,
    untrackedEffect: params.untrackedEffect,
    grants: params.grants,
    mcpManager: deps.mcpManager,
    sandboxConfigNow: params.sandboxConfigNow,
    sandboxProxy: params.sandboxProxy,
    commandRuntimes: deps.commandRuntimes,
    webSearch: deps.webSearch,
    userMcp: deps.userMcp,
    conversations: deps.conversations,
    plans: params.plans,
    rootSubagents: automation.rootSubagents,
    activeHooks: automation.activeHooks,
    redactor: deps.redactor,
    toolAudit: deps.toolAudit,
    projectInstructions: params.projectInstructions,
  });

  const wiring = createConversationWiring({
    canonicalWorkspace: params.canonicalWorkspace,
    workspaceRoot: params.workspaceRoot,
    toolPort: rootTools.toolPort,
    skillPort: params.projectInstructions.skillPort,
    projectContext: params.projectInstructions.projectContext,
    memoriesEnabled: params.catalogs.memoriesEnabled,
    lessons: params.catalogs.lessons,
    lessonsEnabled: params.catalogs.lessonsEnabled,
    memories: params.catalogs.memories,
    toolsEnabled: params.toolsEnabled,
    redactor: deps.redactor,
    rootSubagents: automation.rootSubagents,
    activeHooks: automation.activeHooks,
    getClient: params.getClient,
    execOptions: params.execOptions,
    setFirstExecModelError: err => {
      firstExecModelError = err;
    },
    getFirstExecModelError: () => firstExecModelError,
  });

  const sessionHelpers = createSessionLifecycleHelpers({
    db: deps.db,
    canonicalWorkspace: params.canonicalWorkspace,
    conversations: deps.conversations,
    checkpointStore: deps.checkpointStore,
    redactor: deps.redactor,
    toolPort: rootTools.toolPort,
    activeConversations: params.activeConversations,
    workspaceTurns: deps.workspaceTurns,
    historyTransitions: deps.historyTransitions,
    toolsEnabled: params.toolsEnabled,
    lessons: params.catalogs.lessons,
    lessonsEnabled: params.catalogs.lessonsEnabled,
    getDispatcher: rootTools.getDispatcher,
    getCurrentTurnConversation: params.getCurrentTurnConversation,
    setCurrentTurnConversation: params.setCurrentTurnConversation,
    setActiveCheckpoint: params.setActiveCheckpoint,
    markDiscoveryReady: params.markDiscoveryReady,
    activeSessionId: () => params.getClient()?.activeSession()?.id,
    assertSessionWorkspace: id => deps.assertSessionWorkspace(id, params.canonicalWorkspace),
    captureSessionSnapshot: params.diffTracker.captureSessionSnapshot,
    ensureTurnSnapshot: params.diffTracker.ensureTurnSnapshot,
    persistTurnSnapshot: params.diffTracker.persistTurnSnapshot,
    restoreSavedSnapshot: params.diffTracker.restoreSavedSnapshot,
    createConversationForSelection: deps.createConversationForSelection,
    wiring,
  });

  const history = createHistoryController({
    db: deps.db,
    canonicalWorkspace: params.canonicalWorkspace,
    checkpointStore: deps.checkpointStore,
    conversations: deps.conversations,
    accounts: deps.accounts,
    cachedModel,
    modelPort: (account, selection, info) => modelPort(account, selection, info),
    requireSessionSelection,
    redactor: deps.redactor,
    tools: rootTools.tools,
    toolsEnabled: params.toolsEnabled,
    lessons: params.catalogs.lessons,
    lessonsEnabled: params.catalogs.lessonsEnabled,
    assertSessionWorkspace: id => deps.assertSessionWorkspace(id, params.canonicalWorkspace),
    workspaceTurns: deps.workspaceTurns,
    historyTransitions: deps.historyTransitions,
    hasRunningTasksOrSubagents: sessionId =>
      params.catalogs.backgroundTasks.list(sessionId).some(task => task.status === 'running') ||
      automation.rootSubagents.listSubagents(sessionId).some(agent => agent.status === 'running'),
    getCheckpointRestore: params.getCheckpointRestore,
    setCheckpointRestore: params.setCheckpointRestore,
  });

  return {automation, rootTools, wiring, sessionHelpers, history};
}
