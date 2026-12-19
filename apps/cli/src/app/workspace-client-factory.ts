import type {ProjectContextOptions} from '@cosmew/contracts';
import {LocalCosmewClient, type CosmewClient} from '@cosmew/sdk';
import type {ToolDispatcher} from '@cosmew/tools';
import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {createEphemeralTasks} from '../runtime/ephemeral/main';
import {createProjectInstructionsRuntime, projectContextOptions} from '../runtime/instructions/main';
import {createWorkspaceDiffTracker} from '../runtime/rewind-diff/main';
import {buildWorkspaceClientPorts, canonicalWorkspacePath, createWorkspaceCatalogs} from '../runtime/session/main';
import type {AppProvidersContext, CreateClientOptions, WorkspaceClientFactoryDeps} from './types';
import {assembleWorkspaceRuntime} from './workspace-client-assembly';
import {
  createSubagentWorkspaceGuard,
  createWorkspaceSecurityState,
  createWorkspaceSessionState,
} from './workspace-client-security';

export type {CreateClientOptions, WorkspaceClientFactoryDeps};

function pickProviderPortDeps(providers: AppProvidersContext) {
  const {providerRuntime, hostSync} = providers;
  return {
    catalog: providerRuntime.catalog,
    cachedModels: providerRuntime.cachedModels,
    cachedModel: providerRuntime.cachedModel,
    modelTools: providerRuntime.modelTools,
    validateAccount: providerRuntime.validateAccount,
    discoverModels: providerRuntime.discoverModels,
    refreshModelMetadata: providerRuntime.refreshModelMetadata,
    fetchAccountLimits: providerRuntime.fetchAccountLimits,
    fetchCustomModels: providerRuntime.fetchCustomModels,
    quickConnectProvider: providerRuntime.quickConnectProvider,
    validateHostProvider: hostSync.validateHostProvider,
    addHostProvider: hostSync.addHostProvider,
    updateHostProvider: hostSync.updateHostProvider,
    removeProvider: hostSync.removeProvider,
    getHostLoaded: hostSync.getHostLoaded,
  };
}

function createWorkspaceClient(
  deps: WorkspaceClientFactoryDeps,
  workspaceRoot: string,
  contextOptions: ProjectContextOptions,
  clientOptions: CreateClientOptions,
): CosmewClient {
  const {storage, security, providers, extensions, runtimeState, services} = deps;
  const {cachedModel, modelPort, resolveSubagentModel} = providers.providerRuntime;
  const stateDirectory = realpathSync.native(resolve(deps.directory));
  const canonicalWorkspace = canonicalWorkspacePath(workspaceRoot);
  const withSession = <T>(id: string, action: () => T): T => {
    deps.assertSessionWorkspace(id, canonicalWorkspace);
    return action();
  };
  const assertSubagentWorkspace = createSubagentWorkspaceGuard(
    storage.conversations,
    deps.assertSessionWorkspace,
    canonicalWorkspace,
  );

  // 1. Trạng thái session & bảo mật
  const session = createWorkspaceSessionState({
    workspaceRoot,
    canonicalWorkspace,
    stateDirectory,
    hostLoadedNow: providers.hostSync.getHostLoaded(),
    checkpointStore: storage.checkpointStore,
    deferWorkspaceDiscovery: clientOptions.deferWorkspaceDiscovery,
  });
  const workspaceSecurity = createWorkspaceSecurityState({
    deps,
    session,
    migrateLegacyRules: clientOptions.migrateLegacyRules,
  });

  // 2. Các phân hệ workspace (danh mục, trình theo dõi diff, chỉ thị, tác vụ tạm thời)
  const catalogs = createWorkspaceCatalogs({
    db: storage.db,
    settings: storage.settings,
    appearanceStore: storage.appearanceStore,
    hostConfig: providers.hostConfig,
    hostLoadedNow: session.hostLoadedNow,
    pluginManager: extensions.pluginManager,
    pluginReloadListeners: extensions.pluginReloadListeners,
    canonicalWorkspace: session.canonicalWorkspace,
    stateDirectory: session.stateDirectory,
    workspaceTree: session.workspaceTree,
    redactor: security.redactor,
    toolsEnabled: session.toolsEnabled,
    getClient: session.getClient,
    activeConversations: session.activeConversations,
    getCurrentTurnConversation: session.getCurrentTurnConversation,
    conversations: storage.conversations,
    backgroundTaskRegistries: runtimeState.backgroundTaskRegistries,
    commandRuntimes: runtimeState.commandRuntimes,
    runtimeWarmupAbort: runtimeState.runtimeWarmupAbort,
    runtimeWarmups: runtimeState.runtimeWarmups,
    languageServerManagers: runtimeState.languageServerManagers,
    catalog: providers.providerRuntime.catalog,
    accounts: providers.accounts,
    services,
  });
  const diffTracker = createWorkspaceDiffTracker({
    workspaceRoot: session.workspaceRoot,
    canonicalWorkspace: session.canonicalWorkspace,
    stateDirectory: session.stateDirectory,
    workspaceTree: session.workspaceTree,
    permissionRules: () => session.getClient()?.permissionRules(),
    toolsEnabled: session.toolsEnabled,
    isReviewMode: () => session.getClient()?.mode() === 'review',
    activeSessionId: () => session.getClient()?.activeSession()?.id,
    checkpointStore: storage.checkpointStore,
    redactor: security.redactor,
  });
  const toolsRef: {current: (() => ToolDispatcher) | undefined} = {current: undefined};
  const projectInstructions = createProjectInstructionsRuntime({
    workspaceTree: session.workspaceTree,
    tools: () => toolsRef.current!(),
    toolsEnabled: session.toolsEnabled,
    contextBudget: projectContextOptions(contextOptions),
    stateDirectory: session.stateDirectory,
    conversations: storage.conversations,
    redactor: security.redactor,
    skills: catalogs.skills,
    activeSessionId: () => session.getClient()?.activeSession()?.id,
    permissionRules: () => session.getClient()?.permissionRules(),
    additionalDirectories: () => workspaceSecurity.sandboxConfigNow().additionalDirectories,
    hasActiveTurnConversation: () => Boolean(session.getCurrentTurnConversation()),
    activeConversations: session.activeConversations,
  });
  const ephemeralTasks = createEphemeralTasks({
    accounts: providers.accounts,
    cachedModel,
    modelPort: (account, selection, info, forkedPrompt) => modelPort(account, selection, info, forkedPrompt),
    redactor: security.redactor,
    conversations: storage.conversations,
    assertSessionWorkspace: id => deps.assertSessionWorkspace(id, session.canonicalWorkspace),
    toolsEnabled: session.toolsEnabled,
    memoriesAutoExtract: catalogs.memoriesAutoExtract,
    memories: catalogs.memories,
    activeSessionId: () => session.getClient()?.activeSession()?.id,
    activeConversations: session.activeConversations,
    getMode: () => session.getClient()?.mode() ?? 'chat',
    getPermissionMode: () => session.getClient()?.permissionMode() ?? 'default',
    getPermissionRules: () => session.getClient()?.permissionRules(),
    currentModelRouting: catalogs.currentModelRouting,
    resolveSubagentModel,
  });

  // 3. Lắp ráp runtime (tự động hóa, tools, nối luồng hội thoại, session & lịch sử)
  const runtime = assembleWorkspaceRuntime({
    deps,
    session,
    workspaceSecurity,
    catalogs,
    diffTracker,
    projectInstructions,
    execOptions: clientOptions.exec,
  });
  toolsRef.current = runtime.rootTools.tools;

  // 4. Nối kết SDK client & đăng ký thư mục gốc MCP
  const client = new LocalCosmewClient(
    buildWorkspaceClientPorts({
      getClient: session.getClient,
      workspaceRoot: session.workspaceRoot,
      canonicalWorkspace: session.canonicalWorkspace,
      redactor: security.redactor,
      settings: storage.settings,
      appearanceStore: storage.appearanceStore,
      customThemes: storage.customThemes,
      conversations: storage.conversations,
      checkpointStore: storage.checkpointStore,
      accountVerifications: storage.accountVerifications,
      accounts: providers.accounts,
      registry: providers.registry,
      integrations: providers.integrations,
      router: providers.router,
      oauth: security.oauth,
      chatgpt: security.chatgpt,
      grants: session.grants,
      workspaceTree: session.workspaceTree,
      permissionSettings: workspaceSecurity.permissionSettings,
      syncMcpRoots: extensions.syncMcpRoots,
      launchPermissionMode: services.permissions?.mode,
      skipAdvisoryMetadataOnSend: !!clientOptions.exec,
      deferWorkspaceDiscovery: clientOptions.deferWorkspaceDiscovery,
      waitForMcp: clientOptions.waitForMcp,
      openMemoryFolder: services.openMemoryFolder,
      toolsEnabled: session.toolsEnabled,
      catalogs,
      isDiscoveryReady: session.isDiscoveryReady,
      markDiscoveryReady: session.markDiscoveryReady,
      tools: runtime.rootTools.tools,
      toolPort: runtime.rootTools.toolPort,
      wiring: runtime.wiring,
      projectInstructions,
      diffTracker,
      ephemeralTasks,
      history: runtime.history,
      sessionHelpers: runtime.sessionHelpers,
      automation: runtime.automation,
      activeGoalRuns: runtimeState.activeGoalRuns,
      activeConversations: session.activeConversations,
      getCurrentTurnConversation: session.getCurrentTurnConversation,
      historyTransitions: runtimeState.historyTransitions,
      untrackedEffect: session.untrackedEffect,
      mcpHub: extensions.mcpHub,
      mcpManager: extensions.mcpManager,
      webSearch: security.webSearch,
      webSearchPort: security.webSearchService,
      voicePort: runtime.voiceTranscription,
      pluginManager: extensions.pluginManager,
      plans: session.plans,
      sandboxConfigNow: workspaceSecurity.sandboxConfigNow,
      subagentNoticeListeners: session.subagentNoticeListeners,
      subagentEventListeners: session.subagentEventListeners,
      withSession,
      assertSessionWorkspace: id => deps.assertSessionWorkspace(id, session.canonicalWorkspace),
      assertSubagentWorkspace,
      ...pickProviderPortDeps(providers),
      imageModels: {
        status: () => runtime.imageGeneration.status(),
        select: selection => runtime.imageGeneration.select(selection),
      },
      createConversationForSelection: deps.createConversationForSelection,
    }),
  );
  session.setClient(client);
  extensions.mcpClients.add(client);
  extensions.workspaceRootEntries.add({
    workspace: canonicalWorkspace,
    stateDirectory,
    permissionSettings: workspaceSecurity.permissionSettings,
  });
  extensions.syncMcpRoots();
  return client;
}

/** Mỗi workspace có một SDK client: quản lý tools, duyệt quyền, ngữ cảnh dự án và các session cho TUI/CLI. */
export function createWorkspaceClientFactory(deps: WorkspaceClientFactoryDeps) {
  return (
    workspaceRoot = resolve('.'),
    contextOptions: ProjectContextOptions = {},
    clientOptions: CreateClientOptions = {},
  ): CosmewClient => createWorkspaceClient(deps, workspaceRoot, contextOptions, clientOptions);
}
