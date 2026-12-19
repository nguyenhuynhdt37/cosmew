import {CosmewError} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import type {ApprovalDenialReason} from '@cosmew/tools';
import {toolPermissionRequest} from '../permissions/approvals';
import {createHistoryController, type WorkspaceDiffTracker} from '../runtime/rewind-diff/main';
import {createConversationWiring, createSessionLifecycleHelpers, type WorkspaceCatalogs} from '../runtime/session/main';
import {createHooksAndAutomationRuntime} from '../runtime/subagent/main';
import type {
  CreateClientOptions,
  ProjectInstructionsRuntime,
  WorkspaceClientFactoryDeps,
  WorkspaceSecurityState,
  WorkspaceSessionState,
} from './types';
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

function buildClientAutomationCallbacks(
  getClient: () => CosmewClient | undefined,
  getFirstExecModelError: () => CosmewError | undefined,
) {
  return {
    getMode: () => getClient()?.mode() ?? 'chat',
    getPermissionMode: () => getClient()?.permissionMode() ?? 'default',
    getPermissionRules: () => getClient()?.permissionRules(),
    activeSession: () => getClient()?.activeSession() ?? null,
    currentTurnId: () => getClient()?.currentTurnId(),
    isClientSending: () => Boolean(getClient()?.isSending()),
    pendingPermissionsCount: () => getClient()?.listPendingPermissions().length ?? 0,
    pendingQuestionsCount: () => getClient()?.listPendingQuestions().length ?? 0,
    sessionCostUSD: () => getClient()?.status().usage?.costUSD ?? 0,
    statusReasoningEffort: () => getClient()?.status().reasoningEffort ?? undefined,
    executeScheduledTurn: (
      job: Parameters<CosmewClient['executeScheduledTurn']>[0],
      iteration: Parameters<CosmewClient['executeScheduledTurn']>[1],
      signal: Parameters<CosmewClient['executeScheduledTurn']>[2],
    ) => {
      const client = getClient();
      if (!client) throw new CosmewError('UNSUPPORTED');
      return client.executeScheduledTurn(job, iteration, signal);
    },
    executeGoalTurn: (
      prompt: Parameters<CosmewClient['executeGoalTurn']>[0],
      context: Parameters<CosmewClient['executeGoalTurn']>[1],
      signal: Parameters<CosmewClient['executeGoalTurn']>[2],
    ) => {
      const client = getClient();
      if (!client) throw new CosmewError('POLICY');
      return client.executeGoalTurn(prompt, context, signal);
    },
    getFirstExecModelError,
    requestClientPermission: (
      request: Parameters<typeof toolPermissionRequest>[0],
      signal: AbortSignal | undefined,
      onPromptUnavailable: (() => void) | undefined,
      attribution: Parameters<typeof toolPermissionRequest>[1],
      onDenialReason?: (reason: ApprovalDenialReason) => void,
    ) => {
      const client = getClient();
      if (client)
        return client.requestPermission(
          toolPermissionRequest(request, attribution),
          signal,
          onPromptUnavailable,
          onDenialReason,
        );
      onDenialReason?.('prompt-unavailable');
      onPromptUnavailable?.();
      return Promise.resolve('deny' as const);
    },
  };
}

export function assembleWorkspaceRuntime(params: WorkspaceAssemblyParams) {
  const {deps, session, workspaceSecurity, catalogs, diffTracker, projectInstructions} = params;
  const {storage, security, providers, extensions, runtimeState, services} = deps;
  const {cachedModel, modelPort, requireSessionSelection, resolveSubagentModel} = providers.providerRuntime;
  let firstExecModelError: CosmewError | undefined;

  const automation = createHooksAndAutomationRuntime({
    directory: deps.directory,
    workspaceRoot: session.workspaceRoot,
    canonicalWorkspace: session.canonicalWorkspace,
    stateDirectory: session.stateDirectory,
    permissionSettings: workspaceSecurity.permissionSettings,
    redactor: security.redactor,
    conversations: storage.conversations,
    goalStore: storage.goalStore,
    router: providers.router,
    outputArchive: storage.outputArchive,
    toolAudit: storage.toolAudit,
    grants: session.grants,
    sandboxProxy: workspaceSecurity.sandboxProxy,
    webSearch: security.webSearchService,
    userMcp: extensions.userMcp,
    activeHooksRef: session.activeHooksRef,
    activeConversations: session.activeConversations,
    subagentConversationIds: new Set<string>(),
    subagentNoticeListeners: session.subagentNoticeListeners,
    subagentEventListeners: session.subagentEventListeners,
    languageServerManagers: runtimeState.languageServerManagers,
    backgroundTasks: catalogs.backgroundTasks,
    activeGoalRuns: runtimeState.activeGoalRuns,
    activeGoalRunners: runtimeState.activeGoalRunners,
    runningScheduledSessions: runtimeState.runningScheduledSessions,
    subagentShutdowns: runtimeState.subagentShutdowns,
    sessionHookShutdowns: runtimeState.sessionHookShutdowns,
    workspaceTree: session.workspaceTree,
    skills: catalogs.skills,
    agentDefinitions: catalogs.agentDefinitions,
    discoveryReady: session.isDiscoveryReady,
    hasAgentCatalog: catalogs.hasAgentCatalog,
    commands: catalogs.commands,
    commandRuntimesClosed: () => runtimeState.commandRuntimes.closed,
    customCommandFactory: services.commands,
    languageServers: catalogs.languageServers,
    lspServers: () => session.hostLoadedNow.lspServers,
    currentAgentsConfig: catalogs.currentAgentsConfig,
    currentModelRouting: catalogs.currentModelRouting,
    extraHooks: () => extensions.pluginManager.activeHooks(),
    extraUntrustedHooksCount: () => extensions.pluginManager.untrustedHooksCount(),
    extraInstalledHooksByEvent: () => extensions.pluginManager.installedHooksByEvent(),
    extraHookDiagnostics: () => extensions.pluginManager.hookDiagnostics(),
    sandboxConfigNow: workspaceSecurity.sandboxConfigNow,
    formatterConfig: catalogs.formatterConfig,
    autoFormatPreference: () => storage.appearanceStore.readPreferences().autoFormat,
    untrackedEffect: session.untrackedEffect,
    toolsEnabled: session.toolsEnabled,
    ...buildClientAutomationCallbacks(session.getClient, () => firstExecModelError),
    resolveRootConversation: catalogs.resolveRootConversation,
    resolveSubagentModel,
    availableSubagentModels: catalogs.availableSubagentModels,
    requireSessionSelection,
    modelPort: (account, selection, info) => modelPort(account, selection, info),
    projectContext: projectInstructions.projectContext,
    skillPort: projectInstructions.skillPort,
    withNestedInstructions: projectInstructions.withNestedInstructions,
    createConversationForSelection: deps.createConversationForSelection,
  });

  let resolvingActiveAccount = false;
  const resolveSessionAccountId = () => {
    if (resolvingActiveAccount) return null;
    resolvingActiveAccount = true;
    try {
      const client = session.getClient();
      return client?.activeSession()?.selection.accountId ?? client?.status().activeAccount?.id ?? null;
    } finally {
      resolvingActiveAccount = false;
    }
  };
  const imageGeneration = providers.imageGeneration.forSession(resolveSessionAccountId);
  const voiceTranscription = providers.voiceTranscription.forSession(
    resolveSessionAccountId,
    () => session.canonicalWorkspace,
  );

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
    redactor: security.redactor,
    rootSubagents: automation.rootSubagents,
    activeHooks: automation.activeHooks,
    getClient: session.getClient,
    execOptions: params.execOptions,
    setFirstExecModelError: err => {
      firstExecModelError = err;
    },
    getFirstExecModelError: () => firstExecModelError,
  });

  const sessionHelpers = createSessionLifecycleHelpers({
    db: storage.db,
    canonicalWorkspace: session.canonicalWorkspace,
    conversations: storage.conversations,
    plans: session.plans,
    getClient: session.getClient,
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

  const history = createHistoryController({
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

  return {automation, rootTools, wiring, sessionHelpers, history, imageGeneration, voiceTranscription};
}

export type AssembledWorkspaceRuntime = ReturnType<typeof assembleWorkspaceRuntime>;
