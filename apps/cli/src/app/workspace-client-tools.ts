import {homedir} from 'node:os';
import {FutrynError, type HookPort, type PlanState} from '@cosmew/contracts';
import type {SubagentManager} from '@cosmew/agents';
import type {WebSearchClient} from '@cosmew/mcp';
import type {
  CheckpointStore,
  SqliteConversations,
  SqliteSettings,
  SqliteToolOutputArchive,
  ToolAuditStore,
} from '@cosmew/persistence';
import type {FutrynClient} from '@cosmew/sdk';
import type {Redactor, SessionGrants} from '@cosmew/security';
import {
  SandboxProxy,
  type CheckpointRestore,
  type SandboxConfig,
  type ToolDispatcher,
  type ToolDispatcherOptions,
} from '@cosmew/tools';
import type {WorkspaceRoot} from '@cosmew/workspace';
import {
  createRootAgentStatePort,
  createRootScopedToolDispatcher,
  createRootToolPort,
  languageServerDiscoverable,
} from '../bootstrap/dispatcher-factory';
import type {createProjectInstructionsRuntime} from '../config/project-instructions';
import type {McpManager} from '../mcp/main';
import {toolPermissionRequest} from '../permissions/approvals';
import type {CommandRuntimes, LaunchPermissionFlags} from '../permissions/commands';
import {FilePermissionSettings} from '../permissions/main';
import {sandboxConfigFromSettings} from '../permissions/sandbox-config';
import {committedMessages} from '../runtime/ephemeral-tasks';
import type {WorkspaceCatalogs} from '../runtime/session/workspace-catalogs';

type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;

export function createSubagentWorkspaceGuard(
  conversations: SqliteConversations,
  assertSessionWorkspace: (id: string, workspace: string) => void,
  canonicalWorkspace: string,
) {
  return (agentId: string) => {
    let record = conversations.getSubagentSession(agentId);
    if (!record) return;
    const seen = new Set<string>();
    while (record) {
      if (seen.has(record.id) || seen.size >= 64) throw new FutrynError('POLICY');
      seen.add(record.id);
      const parent = conversations.getSubagentSession(record.parentConversationId);
      if (!parent) {
        assertSessionWorkspace(record.parentConversationId, canonicalWorkspace);
        return;
      }
      record = parent;
    }
  };
}

export function createWorkspaceSecurityState(deps: {
  canonicalWorkspace: string;
  stateDirectory: string;
  settings: SqliteSettings;
  migrateLegacyRules?: 'overlay';
  permissions?: LaunchPermissionFlags;
  syncMcpRoots: () => void;
  toolsEnabled: () => boolean;
  activeHooksRef: {current: HookPort | undefined};
  getClient: () => FutrynClient | undefined;
  pluginConfigChangeListeners: Set<(event: {source: 'plugin_settings'; filePath: string}) => void>;
  sessionHookShutdowns: Set<() => Promise<void>>;
  sandboxProxies: Set<SandboxProxy>;
  toolAudit: ToolAuditStore;
}) {
  const onPluginConfigChange = (event: {source: 'plugin_settings'; filePath: string}) => {
    if (!deps.toolsEnabled() || !deps.activeHooksRef.current) return;
    void deps.activeHooksRef.current
      .run({
        event: 'ConfigChange',
        sessionId: deps.getClient()?.activeSession()?.id,
        turnId: deps.getClient()?.currentTurnId(),
        configSource: event.source,
        configFilePath: event.filePath,
      })
      .catch(() => undefined);
  };
  deps.pluginConfigChangeListeners.add(onPluginConfigChange);
  deps.sessionHookShutdowns.add(async () => {
    deps.pluginConfigChangeListeners.delete(onPluginConfigChange);
  });

  const permissionSettings = new FilePermissionSettings({
    workspace: deps.canonicalWorkspace,
    stateDirectory: deps.stateDirectory,
    store: deps.settings,
    migrateLegacyRules: deps.migrateLegacyRules,
    launch: {allow: deps.permissions?.allow, deny: deps.permissions?.deny},
    onConfigChange: ({source, filePath}) => {
      deps.syncMcpRoots();
      if (!deps.toolsEnabled() || !deps.activeHooksRef.current) return;
      void deps.activeHooksRef.current
        .run({
          event: 'ConfigChange',
          sessionId: deps.getClient()?.activeSession()?.id,
          turnId: deps.getClient()?.currentTurnId(),
          configSource: source,
          configFilePath: filePath,
        })
        .catch(() => undefined);
    },
  });

  const sandboxConfigNow = (): SandboxConfig =>
    sandboxConfigFromSettings(
      permissionSettings.snapshot(),
      deps.getClient()?.permissionMode() ?? 'default',
      deps.canonicalWorkspace,
      process.env.HOME ?? homedir(),
    );

  const sandboxProxy = new SandboxProxy({
    decide: (target, signal) => {
      const client = deps.getClient();
      return client ? client.authorizeNetwork(target.host, target.port, signal) : Promise.resolve(false);
    },
    onEvent: event =>
      deps.toolAudit.append({
        at: new Date().toISOString(),
        callId: 'sandbox-proxy',
        tool: 'sandbox_network',
        target: `${event.host}:${event.port}`,
        phase: 'decided',
        decision: event.allowed ? 'allow' : 'deny',
        reason: event.reason,
      }),
  });
  deps.sandboxProxies.add(sandboxProxy);

  return {permissionSettings, sandboxConfigNow, sandboxProxy};
}

export function createRootToolsWiring(deps: {
  workspaceTree: () => WorkspaceRoot;
  stateDirectory: string;
  canonicalWorkspace: string;
  getClient: () => FutrynClient | undefined;
  toolsEnabled: () => boolean;
  catalogs: WorkspaceCatalogs;
  outputArchive: SqliteToolOutputArchive;
  checkpointStore: CheckpointStore;
  getActiveCheckpoint: () => string | undefined;
  getCheckpointRestore: () => {id: string; request: CheckpointRestore} | undefined;
  untrackedEffect: () => void;
  grants: SessionGrants;
  mcpManager: McpManager;
  sandboxConfigNow: () => SandboxConfig;
  sandboxProxy: SandboxProxy;
  commandRuntimes: CommandRuntimes;
  webSearch: WebSearchClient;
  userMcp: NonNullable<ToolDispatcherOptions['mcp']>;
  conversations: SqliteConversations;
  plans: Map<string, PlanState | null>;
  rootSubagents: SubagentManager;
  activeHooks: HookPort;
  redactor: Redactor;
  toolAudit: ToolAuditStore;
  projectInstructions: ProjectInstructionsRuntime;
}) {
  let dispatcher: ToolDispatcher | undefined;

  const tools = (): ToolDispatcher => {
    if (dispatcher) return dispatcher;
    const client = deps.getClient();
    const created = createRootScopedToolDispatcher({
      workspace: deps.workspaceTree(),
      stateDirectory: deps.stateDirectory,
      permissionRules: () => deps.getClient()?.permissionRules(),
      lessonsEnabled: deps.catalogs.lessonsEnabled,
      outputArchive: deps.outputArchive,
      sessionId: () => deps.getClient()?.activeSession()?.id ?? deps.catalogs.resolveRootConversation()?.id,
      turnId: () => deps.getClient()?.currentTurnId(),
      skills: deps.catalogs.skills(),
      memories: deps.catalogs.memoriesToolPort,
      checkpoints: {
        capture: changes => {
          deps.checkpointStore.invalidateRedo(deps.canonicalWorkspace);
          const activeCheckpoint = deps.getActiveCheckpoint();
          if (activeCheckpoint) deps.checkpointStore.capture(activeCheckpoint, changes);
        },
        restore: id => {
          const checkpointRestore = deps.getCheckpointRestore();
          if (checkpointRestore?.id !== id) throw new FutrynError('POLICY');
          return checkpointRestore.request;
        },
        untrackedEffect: deps.untrackedEffect,
      },
      grants: deps.grants,
      analysisOnly: () => ['plan', 'review'].includes(deps.getClient()?.mode() ?? 'chat'),
      mcpManager: deps.mcpManager,
      getClientStatus: () => deps.getClient()?.status(),
      getClientAppearance: () => deps.getClient()?.getAppearance(),
      sandbox: deps.sandboxConfigNow,
      commands: deps.catalogs.commands(),
      formatter: deps.catalogs.formatterConfig(),
      proxy: {ensure: () => deps.sandboxProxy.start(), ensureUnix: () => deps.sandboxProxy.startUnix()},
      codeIntel: deps.catalogs.languageServers(),
      codeIntelDiscoverable: languageServerDiscoverable(
        deps.catalogs.commands,
        deps.catalogs.languageServers,
        () => deps.commandRuntimes.closed,
      ),
      web: {
        search: (query, count, signal) => deps.webSearch.search(query, count, signal),
        searchEndpoint: deps.webSearch.endpoint,
      },
      mcp: deps.userMcp,
      agentState: createRootAgentStatePort({
        getClient: deps.getClient,
        conversations: deps.conversations,
        plans: deps.plans,
      }),
      subagents: deps.rootSubagents,
      hooks: deps.activeHooks,
      redactor: deps.redactor,
      auditStore: deps.toolAudit,
      approve: (request, signal, onPromptUnavailable) => {
        const activeClient = deps.getClient();
        if (activeClient)
          return activeClient.requestPermission(toolPermissionRequest(request), signal, onPromptUnavailable);
        onPromptUnavailable?.();
        return Promise.resolve('deny');
      },
    });
    dispatcher = created;
    const activeId = client?.activeSession()?.id ?? deps.catalogs.resolveRootConversation()?.id;
    const record = activeId ? deps.conversations.get(activeId) : undefined;
    if (record) {
      const messages = committedMessages(record);
      if (messages.length) created.hydrateSessionMessages(messages);
    }
    return created;
  };

  const toolPort = createRootToolPort({
    toolsEnabled: deps.toolsEnabled,
    tools,
    isAnalysisOnly: () => ['plan', 'review'].includes(deps.getClient()?.mode() ?? 'chat'),
    workspaceTree: deps.workspaceTree,
    activeSessionId: () => deps.getClient()?.activeSession()?.id,
    rememberRuleFile: deps.projectInstructions.rememberRuleFile,
    withNestedInstructions: deps.projectInstructions.withNestedInstructions,
  });

  return {
    tools,
    toolPort,
    getDispatcher: () => dispatcher,
  };
}
