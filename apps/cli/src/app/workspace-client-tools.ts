import type {SubagentManager} from '@cosmew/agents';
import {CosmewError, type HookPort} from '@cosmew/contracts';
import type {ApprovalDenialReason, ToolDispatcher} from '@cosmew/tools';
import {
  createRootAgentStatePort,
  createRootScopedToolDispatcher,
  createRootToolPort,
  languageServerDiscoverable,
} from '../bootstrap/dispatcher-factory';
import {toolPermissionRequest} from '../permissions/approvals';
import type {ScopedImageGenerationPort} from '../providers/image-generation';
import {committedMessages} from '../runtime/ephemeral/committed-messages';
import type {WorkspaceCatalogs} from '../runtime/session/workspace-catalogs';
import type {
  ProjectInstructionsRuntime,
  WorkspaceClientFactoryDeps,
  WorkspaceSecurityState,
  WorkspaceSessionState,
} from './types';

export interface RootToolsWiringDeps {
  deps: WorkspaceClientFactoryDeps;
  session: WorkspaceSessionState;
  workspaceSecurity: WorkspaceSecurityState;
  catalogs: WorkspaceCatalogs;
  projectInstructions: ProjectInstructionsRuntime;
  rootSubagents: SubagentManager;
  activeHooks: HookPort;
  imageGeneration: ScopedImageGenerationPort;
}

function buildRootDispatcherOptions(params: RootToolsWiringDeps) {
  const {deps, session, workspaceSecurity, catalogs} = params;
  const {storage, security, extensions, runtimeState} = deps;
  return {
    workspace: session.workspaceTree(),
    stateDirectory: session.stateDirectory,
    permissionRules: () => session.getClient()?.permissionRules(),
    lessonsEnabled: catalogs.lessonsEnabled,
    outputArchive: storage.outputArchive,
    sessionId: () => session.getClient()?.activeSession()?.id ?? catalogs.resolveRootConversation()?.id,
    turnId: () => session.getClient()?.currentTurnId(),
    skills: catalogs.skills(),
    memories: catalogs.memoriesToolPort,
    checkpoints: {
      capture: (changes: Parameters<typeof storage.checkpointStore.capture>[1]) => {
        storage.checkpointStore.invalidateRedo(session.canonicalWorkspace);
        const activeCheckpoint = session.getActiveCheckpoint();
        if (activeCheckpoint) storage.checkpointStore.capture(activeCheckpoint, changes);
      },
      restore: (id: string) => {
        const checkpointRestore = session.getCheckpointRestore();
        if (checkpointRestore?.id !== id) throw new CosmewError('POLICY');
        return checkpointRestore.request;
      },
      untrackedEffect: session.untrackedEffect,
    },
    grants: session.grants,
    analysisOnly: () => ['plan', 'review'].includes(session.getClient()?.mode() ?? 'chat'),
    mcpManager: extensions.mcpManager,
    getClientStatus: () => session.getClient()?.status(),
    getClientAppearance: () => session.getClient()?.getAppearance(),
    sandbox: workspaceSecurity.sandboxConfigNow,
    commands: catalogs.commands(),
    formatter: catalogs.formatterConfig(),
    proxy: {
      ensure: () => workspaceSecurity.sandboxProxy.start(),
      ensureUnix: () => workspaceSecurity.sandboxProxy.startUnix(),
    },
    codeIntel: catalogs.languageServers(),
    codeIntelDiscoverable: languageServerDiscoverable(
      catalogs.commands,
      catalogs.languageServers,
      () => runtimeState.commandRuntimes.closed,
    ),
    web: {
      search: (query: string, count?: number, signal?: AbortSignal) =>
        security.webSearchService.search(query, count, signal),
      searchEndpoint: () => security.webSearchService.endpoint,
      imageGeneration: params.imageGeneration,
    },
    mcp: extensions.userMcp,
    agentState: createRootAgentStatePort({
      getClient: session.getClient,
      conversations: storage.conversations,
      plans: session.plans,
    }),
    subagents: params.rootSubagents,
    hooks: params.activeHooks,
    redactor: security.redactor,
    auditStore: storage.toolAudit,
    approve: (
      request: Parameters<typeof toolPermissionRequest>[0],
      signal?: AbortSignal,
      onPromptUnavailable?: () => void,
      onDenialReason?: (reason: ApprovalDenialReason) => void,
    ) => {
      const activeClient = session.getClient();
      if (activeClient)
        return activeClient.requestPermission(
          toolPermissionRequest(request),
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

function hydrateDispatcherMessages(created: ToolDispatcher, params: RootToolsWiringDeps): void {
  const {deps, session, catalogs} = params;
  const activeId = session.getClient()?.activeSession()?.id ?? catalogs.resolveRootConversation()?.id;
  const record = activeId ? deps.storage.conversations.get(activeId) : undefined;
  if (!record) return;
  const messages = committedMessages(record);
  if (messages.length) created.hydrateSessionMessages(messages);
}

export function createRootToolsWiring(params: RootToolsWiringDeps) {
  let dispatcher: ToolDispatcher | undefined;

  const tools = (): ToolDispatcher => {
    if (dispatcher) return dispatcher;
    const created = createRootScopedToolDispatcher(buildRootDispatcherOptions(params));
    dispatcher = created;
    hydrateDispatcherMessages(created, params);
    return created;
  };

  const toolPort = createRootToolPort({
    toolsEnabled: params.session.toolsEnabled,
    tools,
    isAnalysisOnly: () => ['plan', 'review'].includes(params.session.getClient()?.mode() ?? 'chat'),
    workspaceTree: params.session.workspaceTree,
    activeSessionId: () => params.session.getClient()?.activeSession()?.id,
    rememberRuleFile: params.projectInstructions.rememberRuleFile,
    withNestedInstructions: params.projectInstructions.withNestedInstructions,
  });

  return {
    tools,
    toolPort,
    getDispatcher: () => dispatcher,
  };
}
