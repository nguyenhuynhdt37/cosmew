import {FutrynError} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
import {toolPermissionRequest} from '../permissions/approvals';
import type {WorkspaceCatalogs} from '../runtime/session/workspace-catalogs';
import {createHooksAndAutomationRuntime} from '../runtime/subagent/main';
import type {
  ProjectInstructionsRuntime,
  WorkspaceClientFactoryDeps,
  WorkspaceSecurityState,
  WorkspaceSessionState,
} from './types';

export interface WorkspaceAutomationDeps {
  deps: WorkspaceClientFactoryDeps;
  session: WorkspaceSessionState;
  workspaceSecurity: WorkspaceSecurityState;
  catalogs: WorkspaceCatalogs;
  projectInstructions: ProjectInstructionsRuntime;
  getFirstExecModelError: () => FutrynError | undefined;
}

function buildClientAutomationCallbacks(
  getClient: () => FutrynClient | undefined,
  getFirstExecModelError: () => FutrynError | undefined,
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
      job: Parameters<FutrynClient['executeScheduledTurn']>[0],
      iteration: Parameters<FutrynClient['executeScheduledTurn']>[1],
      signal: Parameters<FutrynClient['executeScheduledTurn']>[2],
    ) => {
      const client = getClient();
      if (!client) throw new FutrynError('UNSUPPORTED');
      return client.executeScheduledTurn(job, iteration, signal);
    },
    executeGoalTurn: (
      prompt: Parameters<FutrynClient['executeGoalTurn']>[0],
      context: Parameters<FutrynClient['executeGoalTurn']>[1],
      signal: Parameters<FutrynClient['executeGoalTurn']>[2],
    ) => {
      const client = getClient();
      if (!client) throw new FutrynError('POLICY');
      return client.executeGoalTurn(prompt, context, signal);
    },
    getFirstExecModelError,
    requestClientPermission: (
      request: Parameters<typeof toolPermissionRequest>[0],
      signal: AbortSignal | undefined,
      onPromptUnavailable: (() => void) | undefined,
      attribution: Parameters<typeof toolPermissionRequest>[1],
    ) => {
      const client = getClient();
      if (client)
        return client.requestPermission(toolPermissionRequest(request, attribution), signal, onPromptUnavailable);
      onPromptUnavailable?.();
      return Promise.resolve('deny' as const);
    },
  };
}

export function assembleWorkspaceAutomation(params: WorkspaceAutomationDeps) {
  const {deps, session, workspaceSecurity, catalogs, projectInstructions} = params;
  const {storage, security, providers, extensions, runtimeState, services} = deps;
  const {modelPort, requireSessionSelection, resolveSubagentModel} = providers.providerRuntime;

  return createHooksAndAutomationRuntime({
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
    webSearch: security.webSearch,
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
    ...buildClientAutomationCallbacks(session.getClient, params.getFirstExecModelError),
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
}
