import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import type {
  FutrynError,
  HookPort,
  PlanState,
  ProjectContextOptions,
  SubagentEvent,
  SubagentNotice,
} from '@cosmew/contracts';
import type {Conversation} from '@cosmew/core';
import {FutrynClient, type AccountVerificationFailure} from '@cosmew/sdk';
import {SessionGrants} from '@cosmew/security';
import type {CheckpointRestore, ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {createProjectInstructionsRuntime, projectContextOptions} from '../config/project-instructions';
import {createEphemeralTasks} from '../runtime/ephemeral-tasks';
import {createWorkspaceDiffTracker} from '../runtime/rewind-diff/main';
import {buildWorkspaceClientPorts, canonicalWorkspacePath, createWorkspaceCatalogs} from '../runtime/session/main';
import {assembleWorkspaceRuntime, type WorkspaceClientFactoryDeps} from './workspace-client-assembly';
import {createSubagentWorkspaceGuard, createWorkspaceSecurityState} from './workspace-client-tools';

export interface CreateClientOptions {
  deferWorkspaceDiscovery?: boolean;
  migrateLegacyRules?: 'overlay';
  waitForMcp?: (signal?: AbortSignal) => Promise<void>;
  exec?: {onFirstModelFailure: (failure: AccountVerificationFailure) => FutrynError | undefined};
}

export type {WorkspaceClientFactoryDeps};

/** One SDK client per workspace: tools, approvals, project context and sessions for the TUI/CLI. */
export function createWorkspaceClientFactory(deps: WorkspaceClientFactoryDeps) {
  const {
    catalog,
    cachedModels,
    cachedModel,
    refreshModelMetadata,
    modelTools,
    modelPort,
    resolveSubagentModel,
    discoverModels,
    validateAccount,
    quickConnectProvider,
    fetchCustomModels,
    fetchAccountLimits,
  } = deps.providerRuntime;
  const {getHostLoaded, validateHostProvider, addHostProvider, updateHostProvider, removeProvider} = deps.hostSync;

  return (
    workspaceRoot = resolve('.'),
    contextOptions: ProjectContextOptions = {},
    clientOptions: CreateClientOptions = {},
  ): FutrynClient => {
    const contextBudget = projectContextOptions(contextOptions);
    const stateDirectory = realpathSync.native(resolve(deps.directory));
    let discoveryReady = !clientOptions.deferWorkspaceDiscovery;
    const canonicalWorkspace = canonicalWorkspacePath(workspaceRoot);
    const withSession = <T>(id: string, action: () => T): T => {
      deps.assertSessionWorkspace(id, canonicalWorkspace);
      return action();
    };
    const assertSubagentWorkspace = createSubagentWorkspaceGuard(
      deps.conversations,
      deps.assertSessionWorkspace,
      canonicalWorkspace,
    );

    let client: FutrynClient | undefined;
    const activeHooksRef: {current: HookPort | undefined} = {current: undefined};
    const toolsEnabled = () => client?.toolsEnabled() === true;

    const {permissionSettings, sandboxConfigNow, sandboxProxy} = createWorkspaceSecurityState({
      canonicalWorkspace,
      stateDirectory,
      settings: deps.settings,
      migrateLegacyRules: clientOptions.migrateLegacyRules,
      permissions: deps.services.permissions,
      syncMcpRoots: deps.syncMcpRoots,
      toolsEnabled,
      activeHooksRef,
      getClient: () => client,
      pluginConfigChangeListeners: deps.pluginConfigChangeListeners,
      sessionHookShutdowns: deps.sessionHookShutdowns,
      sandboxProxies: deps.sandboxProxies,
      toolAudit: deps.toolAudit,
    });

    const grants = new SessionGrants();
    const activeConversations = new Map<string, Conversation>();
    let currentTurnConversation: Conversation | undefined;
    let activeCheckpoint: string | undefined;
    let checkpointRestore: {id: string; request: CheckpointRestore} | undefined;
    const untrackedEffect = () => {
      if (activeCheckpoint) deps.checkpointStore.markUntrackedEffects(activeCheckpoint);
      deps.checkpointStore.invalidateRedo(canonicalWorkspace);
    };
    let workspace: WorkspaceRoot | undefined;
    const workspaceTree = () => (workspace ??= new WorkspaceRoot(workspaceRoot));
    const plans = new Map<string, PlanState | null>();
    const hostLoadedNow = getHostLoaded();
    const subagentNoticeListeners = new Set<(notice: SubagentNotice) => void>();
    const subagentEventListeners = new Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>();

    const catalogs = createWorkspaceCatalogs({
      db: deps.db,
      settings: deps.settings,
      appearanceStore: deps.appearanceStore,
      hostConfig: deps.hostConfig,
      hostLoadedNow,
      pluginManager: deps.pluginManager,
      pluginReloadListeners: deps.pluginReloadListeners,
      canonicalWorkspace,
      stateDirectory,
      workspaceTree,
      redactor: deps.redactor,
      toolsEnabled,
      getClient: () => client,
      activeConversations,
      getCurrentTurnConversation: () => currentTurnConversation,
      conversations: deps.conversations,
      backgroundTaskRegistries: deps.backgroundTaskRegistries,
      commandRuntimes: deps.commandRuntimes,
      runtimeWarmupAbort: deps.runtimeWarmupAbort,
      runtimeWarmups: deps.runtimeWarmups,
      languageServerManagers: deps.languageServerManagers,
      catalog,
      accounts: deps.accounts,
      services: deps.services,
    });

    const diffTracker = createWorkspaceDiffTracker({
      workspaceRoot,
      canonicalWorkspace,
      stateDirectory,
      workspaceTree,
      permissionRules: () => client?.permissionRules(),
      toolsEnabled,
      isReviewMode: () => client?.mode() === 'review',
      activeSessionId: () => client?.activeSession()?.id,
      checkpointStore: deps.checkpointStore,
      redactor: deps.redactor,
    });

    let resolveTools: (() => ToolDispatcher) | undefined;
    const projectInstructions = createProjectInstructionsRuntime({
      workspaceTree,
      tools: () => resolveTools!(),
      toolsEnabled,
      contextBudget,
      stateDirectory,
      conversations: deps.conversations,
      redactor: deps.redactor,
      skills: catalogs.skills,
      activeSessionId: () => client?.activeSession()?.id,
      permissionRules: () => client?.permissionRules(),
      additionalDirectories: () => sandboxConfigNow().additionalDirectories,
      hasActiveTurnConversation: () => Boolean(currentTurnConversation),
      activeConversations,
    });

    const ephemeralTasks = createEphemeralTasks({
      accounts: deps.accounts,
      cachedModel,
      modelPort: (account, selection, info) => modelPort(account, selection, info),
      redactor: deps.redactor,
      conversations: deps.conversations,
      assertSessionWorkspace: id => deps.assertSessionWorkspace(id, canonicalWorkspace),
      toolsEnabled,
      memoriesAutoExtract: catalogs.memoriesAutoExtract,
      memories: catalogs.memories,
      activeSessionId: () => client?.activeSession()?.id,
      getMode: () => client?.mode() ?? 'chat',
      getPermissionMode: () => client?.permissionMode() ?? 'default',
      getPermissionRules: () => client?.permissionRules(),
      currentModelRouting: catalogs.currentModelRouting,
      resolveSubagentModel,
    });

    const {automation, rootTools, wiring, sessionHelpers, history} = assembleWorkspaceRuntime({
      deps,
      workspaceRoot,
      canonicalWorkspace,
      stateDirectory,
      execOptions: clientOptions.exec,
      hostLoadedNow,
      getClient: () => client,
      toolsEnabled,
      isDiscoveryReady: () => discoveryReady,
      markDiscoveryReady: () => {
        discoveryReady = true;
      },
      permissionSettings,
      sandboxConfigNow,
      sandboxProxy,
      activeHooksRef,
      grants,
      activeConversations,
      getCurrentTurnConversation: () => currentTurnConversation,
      setCurrentTurnConversation: conv => {
        currentTurnConversation = conv;
      },
      getActiveCheckpoint: () => activeCheckpoint,
      setActiveCheckpoint: id => {
        activeCheckpoint = id;
      },
      getCheckpointRestore: () => checkpointRestore,
      setCheckpointRestore: value => {
        checkpointRestore = value;
      },
      untrackedEffect,
      workspaceTree,
      plans,
      subagentNoticeListeners,
      subagentEventListeners,
      catalogs,
      diffTracker,
      projectInstructions,
    });
    resolveTools = rootTools.tools;

    client = new FutrynClient(
      buildWorkspaceClientPorts({
        getClient: () => client,
        workspaceRoot,
        canonicalWorkspace,
        redactor: deps.redactor,
        settings: deps.settings,
        appearanceStore: deps.appearanceStore,
        customThemes: deps.customThemes,
        conversations: deps.conversations,
        checkpointStore: deps.checkpointStore,
        accountVerifications: deps.accountVerifications,
        accounts: deps.accounts,
        registry: deps.registry,
        integrations: deps.integrations,
        router: deps.router,
        oauth: deps.oauth,
        chatgpt: deps.chatgpt,
        grants,
        workspaceTree,
        permissionSettings,
        syncMcpRoots: deps.syncMcpRoots,
        launchPermissionMode: deps.services.permissions?.mode,
        skipAdvisoryMetadataOnSend: !!clientOptions.exec,
        deferWorkspaceDiscovery: clientOptions.deferWorkspaceDiscovery,
        waitForMcp: clientOptions.waitForMcp,
        openMemoryFolder: deps.services.openMemoryFolder,
        toolsEnabled,
        catalogs,
        isDiscoveryReady: () => discoveryReady,
        markDiscoveryReady: () => {
          discoveryReady = true;
        },
        tools: rootTools.tools,
        toolPort: rootTools.toolPort,
        wiring,
        projectInstructions,
        diffTracker,
        ephemeralTasks,
        history,
        sessionHelpers,
        automation,
        activeGoalRuns: deps.activeGoalRuns,
        activeConversations,
        getCurrentTurnConversation: () => currentTurnConversation,
        historyTransitions: deps.historyTransitions,
        untrackedEffect,
        mcpHub: deps.mcpHub,
        mcpManager: deps.mcpManager,
        webSearch: deps.webSearch,
        pluginManager: deps.pluginManager,
        plans,
        sandboxConfigNow,
        subagentNoticeListeners,
        subagentEventListeners,
        withSession,
        assertSessionWorkspace: id => deps.assertSessionWorkspace(id, canonicalWorkspace),
        assertSubagentWorkspace,
        catalog,
        cachedModels,
        cachedModel,
        modelTools,
        validateAccount,
        discoverModels,
        refreshModelMetadata,
        fetchAccountLimits,
        fetchCustomModels,
        quickConnectProvider,
        validateHostProvider,
        addHostProvider,
        updateHostProvider,
        removeProvider,
        getHostLoaded,
        createConversationForSelection: deps.createConversationForSelection,
      }),
    );
    deps.mcpClients.add(client);
    deps.workspaceRootEntries.add({workspace: canonicalWorkspace, stateDirectory, permissionSettings});
    deps.syncMcpRoots();
    return client;
  };
}
