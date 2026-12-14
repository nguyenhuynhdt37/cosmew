import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {
  FutrynError,
  GLOBAL_WORKSPACE_ID,
  type Account,
  type CredentialVault,
  type GoalView,
  type HookPort,
  type Message,
  type PlanState,
  type ProjectContextOptions,
  type Selection,
  type SubagentEvent,
  type SubagentNotice,
} from '@cosmew/contracts';
import type {LspManager} from '@cosmew/code-intel';
import {Conversation, GoalRunner, type CompactionModelTarget} from '@cosmew/core';
import {WebSearchClient, type SearchKeys} from '@cosmew/mcp';
import {
  AccountManager,
  IntegrationRegistry,
  ModelRouter,
  ProviderRegistry,
  reservedProviderIds,
  type HostProviderEntry,
} from '@cosmew/models';
import {
  CheckpointStore,
  FileCustomThemeStore,
  MigrationOutbox,
  SqliteAccountVerifications,
  SqliteConversations,
  SqliteGoalStore,
  SqliteSettings,
  SqliteToolOutputArchive,
  ToolAuditStore,
  importLegacyAppearance,
  openPrivateDatabase,
  removeRuntimeProfiles,
} from '@cosmew/persistence';
import {FutrynClient, type AccountVerificationFailure} from '@cosmew/sdk';
import {
  OpenRouterPKCE,
  Redactor,
  SecureVault,
  encryptedFileEntryOpener,
  SessionGrants,
  redactModel,
  terminalText,
} from '@cosmew/security';
import {
  SandboxProxy,
  type CheckpointRestore,
  type CommandRuntime,
  type SandboxConfig,
  type ToolDispatcher,
} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import type {ExecTimings} from '../exec-timings';
import {ChatGPTOAuth, openExternalURL, type ChatGPTOAuthOptions} from '../subscriptions/chatgpt-oauth';
import {toolPermissionRequest} from './approvals';
import type {BackgroundTasks} from './background-tasks';
import {CommandRuntimes, type LaunchPermissionFlags} from './commands';
import {
  createRootAgentStatePort,
  createRootScopedToolDispatcher,
  createRootToolPort,
  languageServerDiscoverable,
} from './dispatcher-factory';
import {committedMessages, createEphemeralTasks} from './ephemeral-tasks';
import {HostConfigStore, TokenCommandRunner} from './host-config';
import {createMcpInteractionHandlers, createTrustedMcpRootsResolver, type WorkspaceRootEntry} from './mcp-interactions';
import {McpManager} from './mcp-manager';
import {defaultStateDirectory, takeStateMigrationNotices} from './paths';
import {FilePermissionSettings, sandboxConfigFromSettings} from './permission-settings';
import {PluginManager} from './plugin-manager';
import {createProjectInstructionsRuntime, projectContextOptions} from './project-instructions';
import {createHostProviderSync, createProviderRuntime} from './provider-onboarding';
import {createHistoryController, createWorkspaceDiffTracker} from './rewind-and-diff';
import {
  buildWorkspaceClientPorts,
  canonicalWorkspacePath,
  createConversationWiring,
  createSessionLifecycleHelpers,
  createWorkspaceCatalogs,
} from './session-runtime';
import {createHooksAndAutomationRuntime, type ConversationWiring} from './subagent-runtime';
import {FileAppearanceStore} from './user-settings';

export {computeWorkspaceGitDiff, scanWorkspaceFiles} from './workspace-info';
export {
  PERMISSION_CLI_OPTIONS,
  parsePermissionFlags,
  resolvePermissionFlags,
  type LaunchPermissionFlags,
} from './commands';

/**
 * The composition root (CLAUDE.md, dependency rules): the only place that wires models, security,
 * persistence, core, tools, workspace and the SDK client together.
 */
export function startup(
  directory = defaultStateDirectory(),
  services: {
    vault?: CredentialVault;
    /** Advisory metadata is disabled offline and in tests unless explicitly injected. */
    offline?: boolean;
    modelsDevFetch?: typeof fetch;
    fetch?: typeof fetch;
    /** Test seams for the ChatGPT sign-in (issuer, browser opener, clock). */
    chatgpt?: ChatGPTOAuthOptions;
    /** Test seam for user skill discovery; production uses the OS home directory. */
    skillsHome?: string;
    /** Isolated user home for memory fixtures; production uses ~/.cosmew. */
    memoriesHome?: string;
    /** Host opener for an explicit /memory open action, never a model tool. */
    openMemoryFolder?: (path: string) => Promise<void>;
    openMcpURL?: (url: string) => Promise<void>;
    mcpInstallRunner?: import('./mcp-install').ManagedMcpInstallRunner;
    commands?: (workspaceRoot: string, stateDirectory: string) => CommandRuntime;
    /** Session-only CLI launch permission overrides (ADR 0061). */
    permissions?: LaunchPermissionFlags;
    execTimings?: ExecTimings;
  } = {},
) {
  const commandRuntimes = new CommandRuntimes();
  const runtimeWarmupAbort = new AbortController();
  const runtimeWarmups = new Set<Promise<void>>();
  const backgroundTaskRegistries = new Set<BackgroundTasks>();
  process.umask(0o077);
  const db = openPrivateDatabase(directory);
  const settings = new SqliteSettings(db);
  const accountVerifications = new SqliteAccountVerifications(db);
  if (!settings.read().chatgptHostID) {
    try {
      settings.update(state => {
        state.chatgptHostID ??= crypto.randomUUID();
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  const appearanceStore = new FileAppearanceStore({
    stateDirectory: directory,
    importLegacy: () => importLegacyAppearance(settings),
  });
  const redactor = new Redactor();
  const webKeys: SearchKeys = Object.fromEntries(
    ['EXA_API_KEY', 'TAVILY_API_KEY', 'FIRECRAWL_API_KEY', 'PARALLEL_API_KEY'].map(name => [name, process.env[name]]),
  );
  for (const value of Object.values(webKeys)) if (value) redactor.register(value);
  const webSearch = new WebSearchClient({keys: webKeys, redact: text => redactor.text(text), fetch: services.fetch});
  // macOS prompts per Keychain item, so consolidate secrets behind one master key (ADR 0198).
  // COSMEW_VAULT_BACKEND=keyring restores the legacy per-item Keychain store.
  const vault =
    services.vault ??
    new SecureVault(
      redactor,
      process.env,
      process.platform === 'darwin' && process.env.COSMEW_VAULT_BACKEND !== 'keyring'
        ? encryptedFileEntryOpener(join(directory, 'vault.v1.enc'))
        : undefined,
    );
  const mcpClients = new Set<FutrynClient>();
  const workspaceRootEntries = new Set<WorkspaceRootEntry>();

  const {trustedMcpRoots, syncMcpRoots} = createTrustedMcpRootsResolver({
    directory,
    workspaceRootEntries,
    redactor,
    notifyRootsChanged: () => mcpManager.notifyRootsChanged(),
  });

  const pluginReloadListeners = new Set<() => void>();
  const pluginConfigChangeListeners = new Set<(event: {source: 'plugin_settings'; filePath: string}) => void>();
  const pluginManager = new PluginManager({
    directory,
    fetch: services.fetch,
    mcpServers: async () => (await mcpManager.snapshot(true)).servers,
    redact: text => terminalText(redactor.text(text)),
    onChange: () => {
      for (const reload of pluginReloadListeners) reload();
    },
    onConfigChange: event => {
      for (const listener of pluginConfigChangeListeners) listener(event);
    },
  });
  const openMcpUrl = services.openMcpURL ?? ((url: string) => openExternalURL(url));
  const mcpManager = new McpManager({
    directory,
    vault,
    redact: text => redactor.text(text),
    registerSecret: secret => redactor.register(secret),
    fetch: services.fetch,
    openURL: openMcpUrl,
    installRunner: services.mcpInstallRunner,
    extraSpecs: () => pluginManager.activeMcpSpecs(),
    roots: trustedMcpRoots,
    onSampling: (req, signal) => mcpInteractions.handleMcpSampling(req, signal),
    onElicitation: (req, signal) => mcpInteractions.handleMcpElicitation(req, signal),
    onChange: () => {
      mcpInteractions.clearServerSamplingQuota();
      for (const client of mcpClients) client.invalidateMcpPermissions();
    },
    onStatusChange: () => {
      for (const client of mcpClients) client.notifyMcpStatusChanged();
    },
  });
  const mcpHub = mcpManager.hub;
  const userMcp = {
    toolsVersion: () => mcpHub.toolsVersion(),
    tools: () => mcpHub.tools(),
    call: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => mcpHub.call(name, args, signal),
    servers: () => mcpHub.servers(),
    listResources: (server: string, signal?: AbortSignal) => mcpHub.listResources(server, signal),
    listResourceTemplates: (server: string, signal?: AbortSignal) => mcpHub.listResourceTemplates(server, signal),
    readResource: (server: string, uri: string, signal?: AbortSignal) => mcpHub.readResource(server, uri, signal),
  };

  const languageServerManagers = new Set<LspManager>();
  const sandboxProxies = new Set<SandboxProxy>();
  const subagentShutdowns = new Set<() => Promise<void>>();
  const sessionHookShutdowns = new Set<() => Promise<void>>();
  const conversations = new SqliteConversations(db, value => redactor.text(value));
  const goalStore = new SqliteGoalStore(db);
  const activeGoalRuns = new Map<string, Promise<GoalView>>();
  const activeGoalRunners = new Map<string, GoalRunner>();
  const runningScheduledSessions = new Set<string>();
  const checkpointStore = new CheckpointStore(db, value => redactor.text(value));
  const historyTransitions = new Set<string>();
  const workspaceTurns = new Map<string, number>();
  const toolAudit = new ToolAuditStore(db);
  const outputArchive = new SqliteToolOutputArchive(db);
  const customThemes = new FileCustomThemeStore(directory);
  const oauth = new OpenRouterPKCE(redactor, services.fetch);
  const chatgpt = new ChatGPTOAuth(redactor, {
    fetch: services.fetch,
    hostID: `urn:uuid:${settings.read().chatgptHostID!}`,
    lockDir: join(directory, 'locks'),
    ...services.chatgpt,
  });
  const outbox = new MigrationOutbox(db);
  try {
    removeRuntimeProfiles(directory);
  } catch {
    /* retried on the next start */
  }
  const migrationCleanup = (async () => {
    for (const row of outbox.pendingCredentials()) {
      try {
        await vault.delete(row.credential);
        outbox.done(row.id);
      } catch {
        /* retried on the next start */
      }
    }
  })();

  const registry = new ProviderRegistry(settings);
  const hostConfig = new HostConfigStore(directory, reservedProviderIds);
  const hostEntries = new Map<string, HostProviderEntry>();
  const tokens = new TokenCommandRunner(
    id => hostEntries.get(id)?.tokenCommand,
    token => redactor.register(token),
  );
  const {getHostLoaded, validateHostProvider, addHostProvider, updateHostProvider, removeProvider} =
    createHostProviderSync({settings, registry, hostConfig, hostEntries, tokens, redactor});

  const integrations = new IntegrationRegistry(registry);
  const accounts = new AccountManager(settings, vault);
  const router = new ModelRouter(settings);
  const providerRuntime = createProviderRuntime({
    settings,
    registry,
    accounts,
    router,
    vault,
    redactor,
    tokens,
    chatgpt,
    accountVerifications,
    addHostProvider,
    removeProvider,
    offline: services.offline,
    modelsDevFetch: services.modelsDevFetch,
    fetch: services.fetch,
    execTimings: services.execTimings,
  });
  const {
    transport,
    catalog,
    cachedModels,
    cachedModel,
    refreshModelMetadata,
    resolveAccount,
    modelTools,
    modelPort,
    requireSessionSelection,
    resolveSubagentModel,
    discoverModels,
    validateAccount,
    quickConnectProvider,
    fetchCustomModels,
    fetchAccountLimits,
    shutdownMetadata,
  } = providerRuntime;

  const mcpInteractions = createMcpInteractionHandlers({
    mcpClients,
    router,
    redactor,
    conversations,
    resolveSubagentModel,
    requireSessionSelection,
    modelPort,
    openMcpUrl,
  });

  const currentModelRouting = () => {
    const fresh = hostConfig.load();
    return fresh.usable ? fresh.modelRouting : getHostLoaded().modelRouting;
  };

  const resolveCompactionModelFor = (baseSelection: Selection): CompactionModelTarget | undefined => {
    const routing = currentModelRouting();
    const ref = routing.compact ?? routing.smallModel;
    if (!ref) return undefined;
    const resolved = resolveSubagentModel(ref, baseSelection.accountId);
    if (!resolved) return undefined;
    if (
      resolved.selection.accountId === baseSelection.accountId &&
      resolved.selection.modelId === baseSelection.modelId
    ) {
      return undefined;
    }
    let targetAccount: Account;
    try {
      targetAccount = accounts.get(resolved.selection.accountId);
    } catch {
      return undefined;
    }
    if (targetAccount.status === 'logged-out') return undefined;
    return {
      model: redactModel(modelPort(targetAccount, resolved.selection, resolved.model), redactor),
      selection: resolved.selection,
      info: resolved.model,
      providerId: targetAccount.providerId,
    };
  };

  const createConversationForSelection = (
    selection: Selection,
    existingSession?: {id: string; messages: Message[]},
    wiring: ConversationWiring = {},
  ) => {
    const {account, info} = requireSessionSelection(selection);
    const conversationTools = modelTools(account, selection.modelId, wiring.tools);
    const hostLoaded = getHostLoaded();
    return new Conversation(
      selection,
      redactModel(
        modelPort(account, selection, info, wiring.forkedPromptPrefix?.(), wiring.observeModelStream),
        redactor,
      ),
      wiring.historyWorkspace
        ? new SqliteConversations(db, value => redactor.text(value), wiring.historyWorkspace)
        : conversations,
      existingSession,
      conversationTools,
      () => catalog(account).markToolsUnsupported(selection.modelId),
      wiring.projectContext,
      {
        cacheKey: wiring.cacheKey,
        forkedPromptPrefix: wiring.forkedPromptPrefix,
        workspaceRoot: wiring.workspaceRoot,
        skills: wiring.skills,
        memories: wiring.memories,
        lessons: wiring.lessons,
        contextNotes: wiring.contextNotes,
        additionalInstructions: wiring.modeInstructions,
        budget: wiring.budget ?? (() => undefined),
        parallelSlots: () => hostLoaded.agents.maxThreads + 1,
        analysisOnly: wiring.analysisOnly ?? (() => false),
        hooks: wiring.hooks,
        ...(wiring.sessionStartSource ? {sessionStartSource: wiring.sessionStartSource} : {}),
        ...(wiring.subagent ? {subagent: wiring.subagent} : {}),
        autoCompact: () => appearanceStore.readPreferences().autoCompact,
        providerId: account.providerId,
        resolveCompactionModel: wiring.resolveCompactionModel ?? (() => resolveCompactionModelFor(selection)),
        contextLimit: () => cachedModel(account, selection.modelId)?.contextLimit ?? null,
        outputLimit: () => cachedModel(account, selection.modelId)?.outputLimit ?? null,
        streamMaxRetries: () => registry.get(account.providerId).streamMaxRetries,
      },
    );
  };

  const assertSessionWorkspace = (id: string, workspace: string) => {
    const owner = conversations.workspace(id);
    if (owner === undefined) throw new FutrynError('NOT_FOUND');
    if (owner === workspace || owner === GLOBAL_WORKSPACE_ID) return;
    const error = new FutrynError('POLICY');
    error.message =
      owner === null
        ? 'Session workspace is unknown. Start a new session in this project; legacy history cannot be safely resumed without verified workspace provenance.'
        : `Session belongs to another workspace. Open Cosmew from its original project directory to resume: ${terminalText(redactor.text(owner)).slice(0, 2048)}`;
    throw error;
  };
  const conversation = (project?: string) => {
    const workspace = canonicalWorkspacePath('.');
    const conv = createConversationForSelection(router.resolve(project), undefined, {historyWorkspace: workspace});
    conversations.bindWorkspace(conv.id, workspace);
    return conv;
  };
  const resumeConversation = (id: string) => {
    const workspace = canonicalWorkspacePath('.');
    assertSessionWorkspace(id, workspace);
    const record = conversations.get(id);
    if (!record) throw new FutrynError('NOT_FOUND');
    return createConversationForSelection(
      record.selection,
      {id, messages: committedMessages(record)},
      {historyWorkspace: workspace},
    );
  };

  /** One SDK client per workspace: tools, approvals, project context and sessions for the TUI/CLI. */
  const createFutrynClient = (
    workspaceRoot = resolve('.'),
    contextOptions: ProjectContextOptions = {},
    clientOptions: {
      deferWorkspaceDiscovery?: boolean;
      migrateLegacyRules?: 'overlay';
      waitForMcp?: (signal?: AbortSignal) => Promise<void>;
      exec?: {onFirstModelFailure: (failure: AccountVerificationFailure) => FutrynError | undefined};
    } = {},
  ): FutrynClient => {
    const contextBudget = projectContextOptions(contextOptions);
    const stateDirectory = realpathSync.native(resolve(directory));
    let discoveryReady = !clientOptions.deferWorkspaceDiscovery;
    const canonicalWorkspace = canonicalWorkspacePath(workspaceRoot);
    const withSession = <T>(id: string, action: () => T): T => {
      assertSessionWorkspace(id, canonicalWorkspace);
      return action();
    };
    const assertSubagentWorkspace = (agentId: string) => {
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

    let client: FutrynClient | undefined;
    const activeHooksRef: {current: HookPort | undefined} = {current: undefined};
    const toolsEnabled = () => client?.toolsEnabled() === true;
    const onPluginConfigChange = (event: {source: 'plugin_settings'; filePath: string}) => {
      if (!toolsEnabled() || !activeHooksRef.current) return;
      void activeHooksRef.current
        .run({
          event: 'ConfigChange',
          sessionId: client?.activeSession()?.id,
          turnId: client?.currentTurnId(),
          configSource: event.source,
          configFilePath: event.filePath,
        })
        .catch(() => undefined);
    };
    pluginConfigChangeListeners.add(onPluginConfigChange);
    sessionHookShutdowns.add(async () => {
      pluginConfigChangeListeners.delete(onPluginConfigChange);
    });
    const permissionSettings = new FilePermissionSettings({
      workspace: canonicalWorkspace,
      stateDirectory,
      store: settings,
      migrateLegacyRules: clientOptions.migrateLegacyRules,
      launch: {allow: services.permissions?.allow, deny: services.permissions?.deny},
      onConfigChange: ({source, filePath}) => {
        syncMcpRoots();
        if (!toolsEnabled() || !activeHooksRef.current) return;
        void activeHooksRef.current
          .run({
            event: 'ConfigChange',
            sessionId: client?.activeSession()?.id,
            turnId: client?.currentTurnId(),
            configSource: source,
            configFilePath: filePath,
          })
          .catch(() => undefined);
      },
    });
    const sandboxConfigNow = (): SandboxConfig =>
      sandboxConfigFromSettings(
        permissionSettings.snapshot(),
        client?.permissionMode() ?? 'default',
        canonicalWorkspace,
        process.env.HOME ?? homedir(),
      );
    const sandboxProxy = new SandboxProxy({
      decide: (target, signal) =>
        client ? client.authorizeNetwork(target.host, target.port, signal) : Promise.resolve(false),
      onEvent: event =>
        toolAudit.append({
          at: new Date().toISOString(),
          callId: 'sandbox-proxy',
          tool: 'sandbox_network',
          target: `${event.host}:${event.port}`,
          phase: 'decided',
          decision: event.allowed ? 'allow' : 'deny',
          reason: event.reason,
        }),
    });
    sandboxProxies.add(sandboxProxy);

    const grants = new SessionGrants();
    const activeConversations = new Map<string, Conversation>();
    let currentTurnConversation: Conversation | undefined;
    let activeCheckpoint: string | undefined;
    let checkpointRestore: {id: string; request: CheckpointRestore} | undefined;
    const untrackedEffect = () => {
      if (activeCheckpoint) checkpointStore.markUntrackedEffects(activeCheckpoint);
      checkpointStore.invalidateRedo(canonicalWorkspace);
    };
    let dispatcher: ToolDispatcher | undefined;
    let workspace: WorkspaceRoot | undefined;
    const workspaceTree = () => (workspace ??= new WorkspaceRoot(workspaceRoot));
    const plans = new Map<string, PlanState | null>();
    const hostLoadedNow = getHostLoaded();
    const subagentNoticeListeners = new Set<(notice: SubagentNotice) => void>();
    const subagentEventListeners = new Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>();
    const catalogs = createWorkspaceCatalogs({
      db,
      settings,
      appearanceStore,
      hostConfig,
      hostLoadedNow,
      pluginManager,
      pluginReloadListeners,
      canonicalWorkspace,
      stateDirectory,
      workspaceTree,
      redactor,
      toolsEnabled,
      getClient: () => client,
      activeConversations,
      getCurrentTurnConversation: () => currentTurnConversation,
      conversations,
      backgroundTaskRegistries,
      commandRuntimes,
      runtimeWarmupAbort,
      runtimeWarmups,
      languageServerManagers,
      catalog,
      accounts,
      services,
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
      checkpointStore,
      redactor,
    });
    const projectInstructions = createProjectInstructionsRuntime({
      workspaceTree,
      tools: () => tools(),
      toolsEnabled,
      contextBudget,
      stateDirectory,
      conversations,
      redactor,
      skills: catalogs.skills,
      activeSessionId: () => client?.activeSession()?.id,
      permissionRules: () => client?.permissionRules(),
      additionalDirectories: () => sandboxConfigNow().additionalDirectories,
      hasActiveTurnConversation: () => Boolean(currentTurnConversation),
      activeConversations,
    });
    const ephemeralTasks = createEphemeralTasks({
      accounts,
      cachedModel,
      modelPort: (account, selection, info) => modelPort(account, selection, info),
      redactor,
      conversations,
      assertSessionWorkspace: id => assertSessionWorkspace(id, canonicalWorkspace),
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

    const subagentConversationIds = new Set<string>();
    let firstExecModelError: FutrynError | undefined;
    const automation = createHooksAndAutomationRuntime({
      directory,
      workspaceRoot,
      canonicalWorkspace,
      stateDirectory,
      permissionSettings,
      redactor,
      conversations,
      goalStore,
      router,
      outputArchive,
      toolAudit,
      grants,
      sandboxProxy,
      webSearch,
      userMcp,
      activeHooksRef,
      activeConversations,
      subagentConversationIds,
      subagentNoticeListeners,
      subagentEventListeners,
      languageServerManagers,
      backgroundTasks: catalogs.backgroundTasks,
      activeGoalRuns,
      activeGoalRunners,
      runningScheduledSessions,
      subagentShutdowns,
      sessionHookShutdowns,
      workspaceTree,
      skills: catalogs.skills,
      agentDefinitions: catalogs.agentDefinitions,
      discoveryReady: () => discoveryReady,
      hasAgentCatalog: catalogs.hasAgentCatalog,
      commands: catalogs.commands,
      commandRuntimesClosed: () => commandRuntimes.closed,
      customCommandFactory: services.commands,
      languageServers: catalogs.languageServers,
      lspServers: () => hostLoadedNow.lspServers,
      currentAgentsConfig: catalogs.currentAgentsConfig,
      currentModelRouting: catalogs.currentModelRouting,
      extraHooks: () => pluginManager.activeHooks(),
      extraUntrustedHooksCount: () => pluginManager.untrustedHooksCount(),
      extraInstalledHooksByEvent: () => pluginManager.installedHooksByEvent(),
      extraHookDiagnostics: () => pluginManager.hookDiagnostics(),
      sandboxConfigNow,
      formatterConfig: catalogs.formatterConfig,
      autoFormatPreference: () => appearanceStore.readPreferences().autoFormat,
      untrackedEffect,
      toolsEnabled,
      getMode: () => client?.mode() ?? 'chat',
      getPermissionMode: () => client?.permissionMode() ?? 'default',
      getPermissionRules: () => client?.permissionRules(),
      activeSession: () => client?.activeSession() ?? null,
      currentTurnId: () => client?.currentTurnId(),
      isClientSending: () => Boolean(client?.isSending()),
      pendingPermissionsCount: () => client?.listPendingPermissions().length ?? 0,
      pendingQuestionsCount: () => client?.listPendingQuestions().length ?? 0,
      sessionCostUSD: () => client?.status().usage?.costUSD ?? 0,
      statusReasoningEffort: () => client?.status().reasoningEffort ?? undefined,
      executeScheduledTurn: (job, iteration, signal) => {
        if (!client) throw new FutrynError('UNSUPPORTED');
        return client.executeScheduledTurn(job, iteration, signal);
      },
      executeGoalTurn: (prompt, context, signal) => {
        if (!client) throw new FutrynError('POLICY');
        return client.executeGoalTurn(prompt, context, signal);
      },
      getFirstExecModelError: () => firstExecModelError,
      requestClientPermission: (request, signal, onPromptUnavailable, attribution) => {
        if (client)
          return client.requestPermission(toolPermissionRequest(request, attribution), signal, onPromptUnavailable);
        onPromptUnavailable?.();
        return Promise.resolve('deny');
      },
      resolveRootConversation: catalogs.resolveRootConversation,
      resolveSubagentModel,
      availableSubagentModels: catalogs.availableSubagentModels,
      requireSessionSelection,
      modelPort: (account, selection, info) => modelPort(account, selection, info),
      projectContext: projectInstructions.projectContext,
      skillPort: projectInstructions.skillPort,
      withNestedInstructions: projectInstructions.withNestedInstructions,
      createConversationForSelection,
    });

    const tools = (): ToolDispatcher => {
      if (dispatcher) return dispatcher;
      const created = createRootScopedToolDispatcher({
        workspace: workspaceTree(),
        stateDirectory,
        permissionRules: () => client?.permissionRules(),
        lessonsEnabled: catalogs.lessonsEnabled,
        outputArchive,
        sessionId: () => client?.activeSession()?.id ?? catalogs.resolveRootConversation()?.id,
        turnId: () => client?.currentTurnId(),
        skills: catalogs.skills(),
        memories: catalogs.memoriesToolPort,
        checkpoints: {
          capture: changes => {
            checkpointStore.invalidateRedo(canonicalWorkspace);
            if (activeCheckpoint) checkpointStore.capture(activeCheckpoint, changes);
          },
          restore: id => {
            if (checkpointRestore?.id !== id) throw new FutrynError('POLICY');
            return checkpointRestore.request;
          },
          untrackedEffect,
        },
        grants,
        analysisOnly: () => ['plan', 'review'].includes(client?.mode() ?? 'chat'),
        mcpManager,
        getClientStatus: () => client?.status(),
        getClientAppearance: () => client?.getAppearance(),
        sandbox: sandboxConfigNow,
        commands: catalogs.commands(),
        formatter: catalogs.formatterConfig(),
        proxy: {ensure: () => sandboxProxy.start(), ensureUnix: () => sandboxProxy.startUnix()},
        codeIntel: catalogs.languageServers(),
        codeIntelDiscoverable: languageServerDiscoverable(
          catalogs.commands,
          catalogs.languageServers,
          () => commandRuntimes.closed,
        ),
        web: {
          search: (query, count, signal) => webSearch.search(query, count, signal),
          searchEndpoint: webSearch.endpoint,
        },
        mcp: userMcp,
        agentState: createRootAgentStatePort({getClient: () => client, conversations, plans}),
        subagents: automation.rootSubagents,
        hooks: automation.activeHooks,
        redactor,
        auditStore: toolAudit,
        approve: (request, signal, onPromptUnavailable) => {
          if (client) return client.requestPermission(toolPermissionRequest(request), signal, onPromptUnavailable);
          onPromptUnavailable?.();
          return Promise.resolve('deny');
        },
      });
      dispatcher = created;
      const activeId = client?.activeSession()?.id ?? catalogs.resolveRootConversation()?.id;
      const record = activeId ? conversations.get(activeId) : undefined;
      if (record) {
        const messages = committedMessages(record);
        if (messages.length) created.hydrateSessionMessages(messages);
      }
      return created;
    };

    const toolPort = createRootToolPort({
      toolsEnabled,
      tools,
      isAnalysisOnly: () => ['plan', 'review'].includes(client?.mode() ?? 'chat'),
      workspaceTree,
      activeSessionId: () => client?.activeSession()?.id,
      rememberRuleFile: projectInstructions.rememberRuleFile,
      withNestedInstructions: projectInstructions.withNestedInstructions,
    });
    const wiring = createConversationWiring({
      canonicalWorkspace,
      workspaceRoot,
      toolPort,
      skillPort: projectInstructions.skillPort,
      projectContext: projectInstructions.projectContext,
      memoriesEnabled: catalogs.memoriesEnabled,
      lessons: catalogs.lessons,
      lessonsEnabled: catalogs.lessonsEnabled,
      memories: catalogs.memories,
      toolsEnabled,
      redactor,
      rootSubagents: automation.rootSubagents,
      activeHooks: automation.activeHooks,
      getClient: () => client,
      execOptions: clientOptions.exec,
      setFirstExecModelError: err => {
        firstExecModelError = err;
      },
      getFirstExecModelError: () => firstExecModelError,
    });
    const sessionHelpers = createSessionLifecycleHelpers({
      db,
      canonicalWorkspace,
      conversations,
      checkpointStore,
      redactor,
      toolPort,
      activeConversations,
      workspaceTurns,
      historyTransitions,
      toolsEnabled,
      lessons: catalogs.lessons,
      lessonsEnabled: catalogs.lessonsEnabled,
      getDispatcher: () => dispatcher,
      getCurrentTurnConversation: () => currentTurnConversation,
      setCurrentTurnConversation: conv => {
        currentTurnConversation = conv;
      },
      setActiveCheckpoint: id => {
        activeCheckpoint = id;
      },
      markDiscoveryReady: () => {
        discoveryReady = true;
      },
      activeSessionId: () => client?.activeSession()?.id,
      assertSessionWorkspace: id => assertSessionWorkspace(id, canonicalWorkspace),
      captureSessionSnapshot: diffTracker.captureSessionSnapshot,
      ensureTurnSnapshot: diffTracker.ensureTurnSnapshot,
      persistTurnSnapshot: diffTracker.persistTurnSnapshot,
      restoreSavedSnapshot: diffTracker.restoreSavedSnapshot,
      createConversationForSelection,
      wiring,
    });
    const history = createHistoryController({
      db,
      canonicalWorkspace,
      checkpointStore,
      conversations,
      accounts,
      cachedModel,
      modelPort: (account, selection, info) => modelPort(account, selection, info),
      requireSessionSelection,
      redactor,
      tools,
      toolsEnabled,
      lessons: catalogs.lessons,
      lessonsEnabled: catalogs.lessonsEnabled,
      assertSessionWorkspace: id => assertSessionWorkspace(id, canonicalWorkspace),
      workspaceTurns,
      historyTransitions,
      hasRunningTasksOrSubagents: sessionId =>
        catalogs.backgroundTasks.list(sessionId).some(task => task.status === 'running') ||
        automation.rootSubagents.listSubagents(sessionId).some(agent => agent.status === 'running'),
      getCheckpointRestore: () => checkpointRestore,
      setCheckpointRestore: value => {
        checkpointRestore = value;
      },
    });

    client = new FutrynClient(
      buildWorkspaceClientPorts({
        getClient: () => client,
        workspaceRoot,
        canonicalWorkspace,
        redactor,
        settings,
        appearanceStore,
        customThemes,
        conversations,
        checkpointStore,
        accountVerifications,
        accounts,
        registry,
        integrations,
        router,
        oauth,
        chatgpt,
        grants,
        workspaceTree,
        permissionSettings,
        syncMcpRoots,
        launchPermissionMode: services.permissions?.mode,
        skipAdvisoryMetadataOnSend: !!clientOptions.exec,
        deferWorkspaceDiscovery: clientOptions.deferWorkspaceDiscovery,
        waitForMcp: clientOptions.waitForMcp,
        openMemoryFolder: services.openMemoryFolder,
        toolsEnabled,
        catalogs,
        isDiscoveryReady: () => discoveryReady,
        markDiscoveryReady: () => {
          discoveryReady = true;
        },
        tools,
        toolPort,
        wiring,
        projectInstructions,
        diffTracker,
        ephemeralTasks,
        history,
        sessionHelpers,
        automation,
        activeGoalRuns,
        activeConversations,
        getCurrentTurnConversation: () => currentTurnConversation,
        historyTransitions,
        untrackedEffect,
        mcpHub,
        mcpManager,
        webSearch,
        pluginManager,
        plans,
        sandboxConfigNow,
        subagentNoticeListeners,
        subagentEventListeners,
        withSession,
        assertSessionWorkspace: id => assertSessionWorkspace(id, canonicalWorkspace),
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
        createConversationForSelection,
      }),
    );
    mcpClients.add(client);
    workspaceRootEntries.add({workspace: canonicalWorkspace, stateDirectory, permissionSettings});
    syncMcpRoots();
    return client;
  };

  return {
    db,
    settings,
    conversations,
    customThemes,
    redactor,
    vault,
    registry,
    integrations,
    accounts,
    router,
    transport,
    catalog,
    resolveAccount,
    conversation,
    resumeConversation,
    createFutrynClient,
    validateAccount,
    discoverModels,
    hostConfig,
    addHostProvider,
    removeProvider,
    quickConnectProvider,
    hostConfigDiagnostics: () => getHostLoaded().diagnostics,
    /** Resolves when credentials of migrated-away accounts are deleted. */
    migrationCleanup,
    takeStartupNotices: () => {
      const notice = new FilePermissionSettings({
        workspace: resolve('.'),
        stateDirectory: directory,
        store: settings,
        migrateLegacyRules: false,
      }).defaultsNotice();
      return [...takeStateMigrationNotices(), ...outbox.takeNotices(), ...(notice ? [notice] : [])];
    },
    mcpManager,
    pluginManager,
    connectMcp: (signal?: AbortSignal) => mcpManager.connect(signal),
    shutdownCommands: async () => {
      const hookShutdowns = [...sessionHookShutdowns];
      sessionHookShutdowns.clear();
      const childShutdowns = [...subagentShutdowns];
      subagentShutdowns.clear();
      const lspManagers = [...languageServerManagers];
      languageServerManagers.clear();
      const proxies = [...sandboxProxies];
      sandboxProxies.clear();
      const registries = [...backgroundTaskRegistries];
      backgroundTaskRegistries.clear();
      const flushTasks = () => {
        for (const tasks of registries) tasks.flushUpdates();
      };
      runtimeWarmupAbort.abort();
      await Promise.allSettled([
        ...hookShutdowns.map(shutdown => shutdown()),
        ...runtimeWarmups,
        shutdownMetadata(),
        ...childShutdowns.map(shutdown => shutdown()),
        ...lspManagers.map(manager => manager.shutdown()),
        webSearch.close(),
        mcpHub.close(),
        ...proxies.map(proxy => proxy.stop()),
        Promise.resolve()
          .then(() => commandRuntimes.shutdown())
          .finally(flushTasks),
      ]);
    },
  };
}

export type Application = ReturnType<typeof startup>;
