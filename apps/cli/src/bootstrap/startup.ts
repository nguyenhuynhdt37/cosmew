import type {CredentialVault, GoalView} from '@cosmew/contracts';
import type {LspManager} from '@cosmew/code-intel';
import type {GoalRunner} from '@cosmew/core';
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
  SqliteAccountVerifications,
  SqliteConversations,
  SqliteGoalStore,
  SqliteSettings,
  SqliteToolOutputArchive,
  ToolAuditStore,
  importLegacyAppearance,
  openPrivateDatabase,
} from '@cosmew/persistence';
import type {FutrynClient} from '@cosmew/sdk';
import {Redactor} from '@cosmew/security';
import type {CommandRuntime, SandboxProxy} from '@cosmew/tools';
import {createConversationFactory} from '../app/conversation-factory';
import {createShutdownCommands, createStartupAuthAndMigrations, createStartupExtensions} from '../app/startup-services';
import {createWorkspaceClientFactory} from '../app/workspace-client-factory';
import {HostConfigStore, TokenCommandRunner} from '../config/host-config-store';
import {FileAppearanceStore} from '../config/user-settings';
import type {ManagedMcpInstallRunner} from '../mcp/install';
import type {WorkspaceRootEntry} from '../mcp/interactions-roots';
import {CommandRuntimes, type LaunchPermissionFlags} from '../permissions/commands';
import type {ChatGPTOAuthOptions} from '../providers/chatgpt-oauth-client';
import {createHostProviderSync} from '../providers/host-provider-sync';
import {createProviderRuntime} from '../providers/main';
import type {BackgroundTasks} from '../runtime/background-tasks';
import type {ExecTimings} from '../shared/exec-timings';
import {defaultStateDirectory} from '../shared/paths';

export {computeWorkspaceGitDiff, scanWorkspaceFiles} from '../shared/workspace-info';
export {
  PERMISSION_CLI_OPTIONS,
  parsePermissionFlags,
  resolvePermissionFlags,
  type LaunchPermissionFlags,
} from '../permissions/commands';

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
    mcpInstallRunner?: ManagedMcpInstallRunner;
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
  const {webSearch, vault, oauth, chatgpt, migrationCleanup, takeStartupNotices} = createStartupAuthAndMigrations({
    directory,
    db,
    settings,
    redactor,
    vault: services.vault,
    fetch: services.fetch,
    chatgpt: services.chatgpt,
  });

  const mcpClients = new Set<FutrynClient>();
  const workspaceRootEntries = new Set<WorkspaceRootEntry>();
  const pluginReloadListeners = new Set<() => void>();
  const pluginConfigChangeListeners = new Set<(event: {source: 'plugin_settings'; filePath: string}) => void>();

  const {syncMcpRoots, pluginManager, mcpManager, mcpHub, userMcp, attachMcpInteractions} = createStartupExtensions({
    directory,
    vault,
    redactor,
    fetch: services.fetch,
    openMcpURL: services.openMcpURL,
    mcpInstallRunner: services.mcpInstallRunner,
    mcpClients,
    workspaceRootEntries,
    pluginReloadListeners,
    pluginConfigChangeListeners,
  });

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

  const registry = new ProviderRegistry(settings);
  const hostConfig = new HostConfigStore(directory, reservedProviderIds);
  const hostEntries = new Map<string, HostProviderEntry>();
  const tokens = new TokenCommandRunner(
    id => hostEntries.get(id)?.tokenCommand,
    token => redactor.register(token),
  );
  const hostSync = createHostProviderSync({settings, registry, hostConfig, hostEntries, tokens, redactor});
  const {getHostLoaded, addHostProvider, removeProvider} = hostSync;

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
    cachedModel,
    resolveAccount,
    modelTools,
    modelPort,
    requireSessionSelection,
    resolveSubagentModel,
    discoverModels,
    validateAccount,
    quickConnectProvider,
    shutdownMetadata,
  } = providerRuntime;

  attachMcpInteractions({router, conversations, resolveSubagentModel, requireSessionSelection, modelPort});

  const {createConversationForSelection, assertSessionWorkspace, conversation, resumeConversation} =
    createConversationFactory({
      db,
      conversations,
      appearanceStore,
      redactor,
      registry,
      hostConfig,
      accounts,
      router,
      getHostLoaded,
      catalog,
      cachedModel,
      modelTools,
      modelPort,
      requireSessionSelection,
      resolveSubagentModel,
    });

  const createFutrynClient = createWorkspaceClientFactory({
    directory,
    db,
    settings,
    accountVerifications,
    appearanceStore,
    customThemes,
    redactor,
    webSearch,
    mcpClients,
    workspaceRootEntries,
    syncMcpRoots,
    pluginReloadListeners,
    pluginConfigChangeListeners,
    pluginManager,
    mcpManager,
    mcpHub,
    userMcp,
    commandRuntimes,
    runtimeWarmupAbort,
    runtimeWarmups,
    backgroundTaskRegistries,
    languageServerManagers,
    sandboxProxies,
    subagentShutdowns,
    sessionHookShutdowns,
    conversations,
    goalStore,
    activeGoalRuns,
    activeGoalRunners,
    runningScheduledSessions,
    checkpointStore,
    historyTransitions,
    workspaceTurns,
    toolAudit,
    outputArchive,
    oauth,
    chatgpt,
    registry,
    hostConfig,
    integrations,
    accounts,
    router,
    hostSync,
    providerRuntime,
    assertSessionWorkspace,
    createConversationForSelection,
    services,
  });

  const shutdownCommands = createShutdownCommands({
    sessionHookShutdowns,
    subagentShutdowns,
    languageServerManagers,
    sandboxProxies,
    backgroundTaskRegistries,
    runtimeWarmupAbort,
    runtimeWarmups,
    shutdownMetadata,
    webSearch,
    mcpHub,
    commandRuntimes,
  });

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
    takeStartupNotices,
    mcpManager,
    pluginManager,
    connectMcp: (signal?: AbortSignal) => mcpManager.connect(signal),
    shutdownCommands,
  };
}

export type Application = ReturnType<typeof startup>;
