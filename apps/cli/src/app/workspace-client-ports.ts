import type {CosmewBackendPorts} from '@cosmew/sdk';
import type {createEphemeralTasks} from '../runtime/ephemeral/main';
import type {WorkspaceDiffTracker} from '../runtime/rewind-diff/main';
import {buildWorkspaceClientPorts, type WorkspaceCatalogs} from '../runtime/session/main';
import type {
  AppProvidersContext,
  CreateClientOptions,
  ProjectInstructionsRuntime,
  WorkspaceClientFactoryDeps,
  WorkspaceSecurityState,
  WorkspaceSessionState,
} from './types';
import type {AssembledWorkspaceRuntime} from './workspace-client-assembly';

type EphemeralTasks = ReturnType<typeof createEphemeralTasks>;

export interface WorkspaceClientPortsInput {
  deps: WorkspaceClientFactoryDeps;
  session: WorkspaceSessionState;
  workspaceSecurity: WorkspaceSecurityState;
  clientOptions: CreateClientOptions;
  catalogs: WorkspaceCatalogs;
  diffTracker: WorkspaceDiffTracker;
  projectInstructions: ProjectInstructionsRuntime;
  ephemeralTasks: EphemeralTasks;
  runtime: AssembledWorkspaceRuntime;
  withSession: <T>(id: string, action: () => T) => T;
  assertSubagentWorkspace: (agentId: string) => void;
}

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

export function createWorkspaceClientPorts(params: WorkspaceClientPortsInput): CosmewBackendPorts {
  const {deps, session, workspaceSecurity, clientOptions, runtime} = params;
  const {storage, security, providers, extensions, runtimeState, services} = deps;
  return buildWorkspaceClientPorts({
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
    catalogs: params.catalogs,
    isDiscoveryReady: session.isDiscoveryReady,
    markDiscoveryReady: session.markDiscoveryReady,
    tools: runtime.rootTools.tools,
    toolPort: runtime.rootTools.toolPort,
    wiring: runtime.wiring,
    projectInstructions: params.projectInstructions,
    diffTracker: params.diffTracker,
    ephemeralTasks: params.ephemeralTasks,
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
    pluginManager: extensions.pluginManager,
    plans: session.plans,
    sandboxConfigNow: workspaceSecurity.sandboxConfigNow,
    subagentNoticeListeners: session.subagentNoticeListeners,
    subagentEventListeners: session.subagentEventListeners,
    withSession: params.withSession,
    assertSessionWorkspace: id => deps.assertSessionWorkspace(id, session.canonicalWorkspace),
    assertSubagentWorkspace: params.assertSubagentWorkspace,
    ...pickProviderPortDeps(providers),
    imageModels: {
      status: () => runtime.imageGeneration.status(),
      select: selection => runtime.imageGeneration.select(selection),
    },
    createConversationForSelection: deps.createConversationForSelection,
  });
}
