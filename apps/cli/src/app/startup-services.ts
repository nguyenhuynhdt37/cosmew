import {join, resolve} from 'node:path';
import type {CredentialVault} from '@cosmew/contracts';
import type {LspManager} from '@cosmew/code-intel';
import {WebSearchClient, type McpHub, type SearchKeys} from '@cosmew/mcp';
import type {ModelRouter} from '@cosmew/models';
import {
  MigrationOutbox,
  removeRuntimeProfiles,
  type SqliteConversations,
  type SqliteSettings,
  type openPrivateDatabase,
} from '@cosmew/persistence';
import type {FutrynClient} from '@cosmew/sdk';
import {OpenRouterPKCE, SecureVault, encryptedFileEntryOpener, terminalText, type Redactor} from '@cosmew/security';
import type {SandboxProxy} from '@cosmew/tools';
import type {ManagedMcpInstallRunner} from '../mcp/install';
import {createMcpInteractionHandlers} from '../mcp/interactions-handlers';
import {createTrustedMcpRootsResolver, type WorkspaceRootEntry} from '../mcp/interactions-roots';
import {McpManager} from '../mcp/main';
import type {CommandRuntimes} from '../permissions/commands';
import {FilePermissionSettings} from '../permissions/main';
import {PluginManager} from '../plugins/manager/main';
import {openExternalURL, type ChatGPTOAuthOptions} from '../providers/chatgpt-oauth-client';
import {ChatGPTOAuth} from '../providers/chatgpt-oauth-flow';
import type {createProviderRuntime} from '../providers/main';
import type {BackgroundTasks} from '../runtime/background-tasks';
import {takeStateMigrationNotices} from '../shared/paths';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
type ProviderRuntime = ReturnType<typeof createProviderRuntime>;

export function createStartupAuthAndMigrations(deps: {
  directory: string;
  db: PersistenceDb;
  settings: SqliteSettings;
  redactor: Redactor;
  vault?: CredentialVault;
  fetch?: typeof fetch;
  chatgpt?: ChatGPTOAuthOptions;
}) {
  const webKeys: SearchKeys = Object.fromEntries(
    ['EXA_API_KEY', 'TAVILY_API_KEY', 'FIRECRAWL_API_KEY', 'PARALLEL_API_KEY'].map(name => [name, process.env[name]]),
  );
  for (const value of Object.values(webKeys)) if (value) deps.redactor.register(value);
  const webSearch = new WebSearchClient({
    keys: webKeys,
    redact: text => deps.redactor.text(text),
    fetch: deps.fetch,
  });
  // macOS prompts per Keychain item, so consolidate secrets behind one master key (ADR 0198).
  // COSMEW_VAULT_BACKEND=keyring restores the legacy per-item Keychain store.
  const vault =
    deps.vault ??
    new SecureVault(
      deps.redactor,
      process.env,
      process.platform === 'darwin' && process.env.COSMEW_VAULT_BACKEND !== 'keyring'
        ? encryptedFileEntryOpener(join(deps.directory, 'vault.v1.enc'))
        : undefined,
    );
  const oauth = new OpenRouterPKCE(deps.redactor, deps.fetch);
  const chatgpt = new ChatGPTOAuth(deps.redactor, {
    fetch: deps.fetch,
    hostID: `urn:uuid:${deps.settings.read().chatgptHostID!}`,
    lockDir: join(deps.directory, 'locks'),
    ...deps.chatgpt,
  });
  const outbox = new MigrationOutbox(deps.db);
  try {
    removeRuntimeProfiles(deps.directory);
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
  const takeStartupNotices = () => {
    const notice = new FilePermissionSettings({
      workspace: resolve('.'),
      stateDirectory: deps.directory,
      store: deps.settings,
      migrateLegacyRules: false,
    }).defaultsNotice();
    return [...takeStateMigrationNotices(), ...outbox.takeNotices(), ...(notice ? [notice] : [])];
  };
  return {webSearch, vault, oauth, chatgpt, migrationCleanup, takeStartupNotices};
}

export function createStartupExtensions(deps: {
  directory: string;
  vault: CredentialVault;
  redactor: Redactor;
  fetch?: typeof fetch;
  openMcpURL?: (url: string) => Promise<void>;
  mcpInstallRunner?: ManagedMcpInstallRunner;
  mcpClients: Set<FutrynClient>;
  workspaceRootEntries: Set<WorkspaceRootEntry>;
  pluginReloadListeners: Set<() => void>;
  pluginConfigChangeListeners: Set<(event: {source: 'plugin_settings'; filePath: string}) => void>;
}) {
  let mcpInteractions: ReturnType<typeof createMcpInteractionHandlers> | undefined;

  const {trustedMcpRoots, syncMcpRoots} = createTrustedMcpRootsResolver({
    directory: deps.directory,
    workspaceRootEntries: deps.workspaceRootEntries,
    redactor: deps.redactor,
    notifyRootsChanged: () => mcpManager.notifyRootsChanged(),
  });

  const pluginManager = new PluginManager({
    directory: deps.directory,
    fetch: deps.fetch,
    mcpServers: async () => (await mcpManager.snapshot(true)).servers,
    redact: text => terminalText(deps.redactor.text(text)),
    onChange: () => {
      for (const reload of deps.pluginReloadListeners) reload();
    },
    onConfigChange: event => {
      for (const listener of deps.pluginConfigChangeListeners) listener(event);
    },
  });

  const openMcpUrl = deps.openMcpURL ?? ((url: string) => openExternalURL(url));
  const mcpManager = new McpManager({
    directory: deps.directory,
    vault: deps.vault,
    redact: text => deps.redactor.text(text),
    registerSecret: secret => deps.redactor.register(secret),
    fetch: deps.fetch,
    openURL: openMcpUrl,
    installRunner: deps.mcpInstallRunner,
    extraSpecs: () => pluginManager.activeMcpSpecs(),
    roots: trustedMcpRoots,
    onSampling: (req, signal) => mcpInteractions!.handleMcpSampling(req, signal),
    onElicitation: (req, signal) => mcpInteractions!.handleMcpElicitation(req, signal),
    onChange: () => {
      mcpInteractions?.clearServerSamplingQuota();
      for (const client of deps.mcpClients) client.invalidateMcpPermissions();
    },
    onStatusChange: () => {
      for (const client of deps.mcpClients) client.notifyMcpStatusChanged();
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

  const attachMcpInteractions = (params: {
    router: ModelRouter;
    conversations: SqliteConversations;
    resolveSubagentModel: ProviderRuntime['resolveSubagentModel'];
    requireSessionSelection: ProviderRuntime['requireSessionSelection'];
    modelPort: ProviderRuntime['modelPort'];
  }) => {
    mcpInteractions = createMcpInteractionHandlers({
      mcpClients: deps.mcpClients,
      router: params.router,
      redactor: deps.redactor,
      conversations: params.conversations,
      resolveSubagentModel: params.resolveSubagentModel,
      requireSessionSelection: params.requireSessionSelection,
      modelPort: params.modelPort,
      openMcpUrl,
    });
  };

  return {
    syncMcpRoots,
    pluginManager,
    mcpManager,
    mcpHub,
    userMcp,
    attachMcpInteractions,
  };
}

export function createShutdownCommands(deps: {
  sessionHookShutdowns: Set<() => Promise<void>>;
  subagentShutdowns: Set<() => Promise<void>>;
  languageServerManagers: Set<LspManager>;
  sandboxProxies: Set<SandboxProxy>;
  backgroundTaskRegistries: Set<BackgroundTasks>;
  runtimeWarmupAbort: AbortController;
  runtimeWarmups: Set<Promise<void>>;
  shutdownMetadata: () => Promise<void>;
  webSearch: WebSearchClient;
  mcpHub: McpHub;
  commandRuntimes: CommandRuntimes;
}) {
  return async () => {
    const hookShutdowns = [...deps.sessionHookShutdowns];
    deps.sessionHookShutdowns.clear();
    const childShutdowns = [...deps.subagentShutdowns];
    deps.subagentShutdowns.clear();
    const lspManagers = [...deps.languageServerManagers];
    deps.languageServerManagers.clear();
    const proxies = [...deps.sandboxProxies];
    deps.sandboxProxies.clear();
    const registries = [...deps.backgroundTaskRegistries];
    deps.backgroundTaskRegistries.clear();
    const flushTasks = () => {
      for (const tasks of registries) tasks.flushUpdates();
    };
    deps.runtimeWarmupAbort.abort();
    await Promise.allSettled([
      ...hookShutdowns.map(shutdown => shutdown()),
      ...deps.runtimeWarmups,
      deps.shutdownMetadata(),
      ...childShutdowns.map(shutdown => shutdown()),
      ...lspManagers.map(manager => manager.shutdown()),
      deps.webSearch.close(),
      deps.mcpHub.close(),
      ...proxies.map(proxy => proxy.stop()),
      Promise.resolve()
        .then(() => deps.commandRuntimes.shutdown())
        .finally(flushTasks),
    ]);
  };
}
