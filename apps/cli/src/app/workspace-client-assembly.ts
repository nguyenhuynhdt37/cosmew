import type {FutrynError} from '@cosmew/contracts';
import {createHistoryController, type WorkspaceDiffTracker} from '../runtime/rewind-diff/main';
import {createConversationWiring, createSessionLifecycleHelpers, type WorkspaceCatalogs} from '../runtime/session/main';
import type {
  CreateClientOptions,
  ProjectInstructionsRuntime,
  WorkspaceClientFactoryDeps,
  WorkspaceSecurityState,
  WorkspaceSessionState,
} from './types';
import {assembleWorkspaceAutomation} from './workspace-client-automation';
import {createRootToolsWiring} from './workspace-client-tools';

export type {WorkspaceClientFactoryDeps};

export interface WorkspaceAssemblyParams {
  deps: WorkspaceClientFactoryDeps;
  session: WorkspaceSessionState;
  workspaceSecurity: WorkspaceSecurityState;
  catalogs: WorkspaceCatalogs;
  diffTracker: WorkspaceDiffTracker;
  projectInstructions: ProjectInstructionsRuntime;
  execOptions?: CreateClientOptions['exec'];
}

function assembleSessionHelpers(
  params: WorkspaceAssemblyParams,
  rootTools: ReturnType<typeof createRootToolsWiring>,
  wiring: ReturnType<typeof createConversationWiring>,
) {
  const {deps, session, catalogs, diffTracker} = params;
  const {storage, security, runtimeState} = deps;
  return createSessionLifecycleHelpers({
    db: storage.db,
    canonicalWorkspace: session.canonicalWorkspace,
    conversations: storage.conversations,
    checkpointStore: storage.checkpointStore,
    redactor: security.redactor,
    toolPort: rootTools.toolPort,
    activeConversations: session.activeConversations,
    workspaceTurns: runtimeState.workspaceTurns,
    historyTransitions: runtimeState.historyTransitions,
    toolsEnabled: session.toolsEnabled,
    lessons: catalogs.lessons,
    lessonsEnabled: catalogs.lessonsEnabled,
    getDispatcher: rootTools.getDispatcher,
    getCurrentTurnConversation: session.getCurrentTurnConversation,
    setCurrentTurnConversation: session.setCurrentTurnConversation,
    setActiveCheckpoint: session.setActiveCheckpoint,
    markDiscoveryReady: session.markDiscoveryReady,
    activeSessionId: () => session.getClient()?.activeSession()?.id,
    assertSessionWorkspace: id => deps.assertSessionWorkspace(id, session.canonicalWorkspace),
    captureSessionSnapshot: diffTracker.captureSessionSnapshot,
    ensureTurnSnapshot: diffTracker.ensureTurnSnapshot,
    persistTurnSnapshot: diffTracker.persistTurnSnapshot,
    restoreSavedSnapshot: diffTracker.restoreSavedSnapshot,
    createConversationForSelection: deps.createConversationForSelection,
    wiring,
  });
}

function assembleHistoryController(
  params: WorkspaceAssemblyParams,
  rootTools: ReturnType<typeof createRootToolsWiring>,
  automation: ReturnType<typeof assembleWorkspaceAutomation>,
) {
  const {deps, session, catalogs} = params;
  const {storage, security, providers, runtimeState} = deps;
  const {cachedModel, modelPort, requireSessionSelection} = providers.providerRuntime;
  return createHistoryController({
    db: storage.db,
    canonicalWorkspace: session.canonicalWorkspace,
    checkpointStore: storage.checkpointStore,
    conversations: storage.conversations,
    accounts: providers.accounts,
    cachedModel,
    modelPort: (account, selection, info) => modelPort(account, selection, info),
    requireSessionSelection,
    redactor: security.redactor,
    tools: rootTools.tools,
    toolsEnabled: session.toolsEnabled,
    lessons: catalogs.lessons,
    lessonsEnabled: catalogs.lessonsEnabled,
    assertSessionWorkspace: id => deps.assertSessionWorkspace(id, session.canonicalWorkspace),
    workspaceTurns: runtimeState.workspaceTurns,
    historyTransitions: runtimeState.historyTransitions,
    hasRunningTasksOrSubagents: sessionId =>
      catalogs.backgroundTasks.list(sessionId).some(task => task.status === 'running') ||
      automation.rootSubagents.listSubagents(sessionId).some(agent => agent.status === 'running'),
    getCheckpointRestore: session.getCheckpointRestore,
    setCheckpointRestore: session.setCheckpointRestore,
  });
}

export function assembleWorkspaceRuntime(params: WorkspaceAssemblyParams) {
  const {deps, session, workspaceSecurity, catalogs, projectInstructions} = params;
  let firstExecModelError: FutrynError | undefined;

  const automation = assembleWorkspaceAutomation({
    deps,
    session,
    workspaceSecurity,
    catalogs,
    projectInstructions,
    getFirstExecModelError: () => firstExecModelError,
  });

  let resolvingActiveAccount = false;
  const imageGeneration = deps.providers.imageGeneration.forSession(() => {
    if (resolvingActiveAccount) return null;
    resolvingActiveAccount = true;
    try {
      const client = session.getClient();
      return client?.activeSession()?.selection.accountId ?? client?.status().activeAccount?.id ?? null;
    } finally {
      resolvingActiveAccount = false;
    }
  });

  const rootTools = createRootToolsWiring({
    deps,
    session,
    workspaceSecurity,
    catalogs,
    projectInstructions,
    rootSubagents: automation.rootSubagents,
    activeHooks: automation.activeHooks,
    imageGeneration,
  });

  const wiring = createConversationWiring({
    canonicalWorkspace: session.canonicalWorkspace,
    workspaceRoot: session.workspaceRoot,
    toolPort: rootTools.toolPort,
    skillPort: projectInstructions.skillPort,
    projectContext: projectInstructions.projectContext,
    memoriesEnabled: catalogs.memoriesEnabled,
    lessons: catalogs.lessons,
    lessonsEnabled: catalogs.lessonsEnabled,
    memories: catalogs.memories,
    toolsEnabled: session.toolsEnabled,
    redactor: deps.security.redactor,
    rootSubagents: automation.rootSubagents,
    activeHooks: automation.activeHooks,
    getClient: session.getClient,
    execOptions: params.execOptions,
    setFirstExecModelError: err => {
      firstExecModelError = err;
    },
    getFirstExecModelError: () => firstExecModelError,
  });

  const sessionHelpers = assembleSessionHelpers(params, rootTools, wiring);
  const history = assembleHistoryController(params, rootTools, automation);

  return {automation, rootTools, wiring, sessionHelpers, history, imageGeneration};
}

export type AssembledWorkspaceRuntime = ReturnType<typeof assembleWorkspaceRuntime>;
