import type {ProjectContextOptions} from '@cosmew/contracts';
import type {ToolDispatcher} from '@cosmew/tools';
import {createProjectInstructionsRuntime, projectContextOptions} from '../runtime/instructions/main';
import {createEphemeralTasks} from '../runtime/ephemeral/main';
import {createWorkspaceDiffTracker} from '../runtime/rewind-diff/main';
import {createWorkspaceCatalogs} from '../runtime/session/main';
import type {WorkspaceClientFactoryDeps, WorkspaceSecurityState, WorkspaceSessionState} from './types';

function createCatalogsAndDiff(deps: WorkspaceClientFactoryDeps, session: WorkspaceSessionState) {
  const {storage, security, providers, extensions, runtimeState, services} = deps;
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

  return {catalogs, diffTracker};
}

export function createWorkspaceSubsystems(params: {
  deps: WorkspaceClientFactoryDeps;
  session: WorkspaceSessionState;
  workspaceSecurity: WorkspaceSecurityState;
  contextOptions: ProjectContextOptions;
  toolsRef: {current: (() => ToolDispatcher) | undefined};
}) {
  const {deps, session, workspaceSecurity} = params;
  const {storage, security, providers} = deps;
  const {cachedModel, modelPort, resolveSubagentModel} = providers.providerRuntime;
  const {catalogs, diffTracker} = createCatalogsAndDiff(deps, session);

  const projectInstructions = createProjectInstructionsRuntime({
    workspaceTree: session.workspaceTree,
    tools: () => params.toolsRef.current!(),
    toolsEnabled: session.toolsEnabled,
    contextBudget: projectContextOptions(params.contextOptions),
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
    modelPort: (account, selection, info) => modelPort(account, selection, info),
    redactor: security.redactor,
    conversations: storage.conversations,
    assertSessionWorkspace: id => deps.assertSessionWorkspace(id, session.canonicalWorkspace),
    toolsEnabled: session.toolsEnabled,
    memoriesAutoExtract: catalogs.memoriesAutoExtract,
    memories: catalogs.memories,
    activeSessionId: () => session.getClient()?.activeSession()?.id,
    getMode: () => session.getClient()?.mode() ?? 'chat',
    getPermissionMode: () => session.getClient()?.permissionMode() ?? 'default',
    getPermissionRules: () => session.getClient()?.permissionRules(),
    currentModelRouting: catalogs.currentModelRouting,
    resolveSubagentModel,
  });

  return {catalogs, diffTracker, projectInstructions, ephemeralTasks};
}
