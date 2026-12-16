import {join, resolve} from 'node:path';
import type {CredentialVault} from '@cosmew/contracts';
import {WebSearchClient, type McpHub, type SearchKeys} from '@cosmew/mcp';
import {MigrationOutbox, removeRuntimeProfiles} from '@cosmew/persistence';
import type {FutrynClient} from '@cosmew/sdk';
import {
  OpenRouterPKCE,
  SecureVault,
  VAULT_FILE_FILENAME,
  encryptedFileEntryOpener,
  fileKeyEncryptedEntryOpener,
  terminalText,
  type Redactor,
  type VaultBackendMode,
} from '@cosmew/security';
import type {SandboxProxy, ToolDispatcherOptions} from '@cosmew/tools';
import {createMcpInteractionHandlers} from '../mcp/interactions/handlers';
import {createTrustedMcpRootsResolver, type WorkspaceRootEntry} from '../mcp/interactions/roots';
import {McpManager} from '../mcp/main';
import {FilePermissionSettings} from '../permissions/main';
import {PluginManager} from '../plugins/manager/main';
import {openExternalURL} from '../shared/open-url';
import {ChatGPTOAuth} from '../providers/chatgpt-oauth/flow';
import {takeStateMigrationNotices} from '../shared/paths';
import type {
  AppExtensionsContext,
  AppProvidersContext,
  AppRuntimeStateContext,
  AppSecurityContext,
  AppStorageContext,
  PluginConfigChangeEvent,
  StartupServices,
} from './types';

function createWebSearchClient(redactor: Redactor, fetchFn?: typeof fetch): WebSearchClient {
  const webKeys: SearchKeys = Object.fromEntries(
    ['EXA_API_KEY', 'TAVILY_API_KEY', 'FIRECRAWL_API_KEY', 'PARALLEL_API_KEY'].map(name => [name, process.env[name]]),
  );
  for (const value of Object.values(webKeys)) if (value) redactor.register(value);
  return new WebSearchClient({
    keys: webKeys,
    redact: text => redactor.text(text),
    fetch: fetchFn,
  });
}

export function resolveVaultBackendMode(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): VaultBackendMode {
  const requested = env.COSMEW_VAULT_BACKEND?.trim().toLowerCase();
  if (requested === 'file') return 'file';
  if (requested === 'keychain') return 'keychain';
  if (requested === 'keyring') return 'keyring';
  return platform === 'darwin' ? 'file' : 'keyring';
}

function createCredentialVault(directory: string, redactor: Redactor, injected?: CredentialVault): CredentialVault {
  if (injected) return injected;
  // macOS mặc định dùng master key dạng file quyền 0600 + vault AES-256-GCM (ADR 0199) để tránh hộp thoại Keychain.
  // COSMEW_VAULT_BACKEND=keychain khôi phục master key đơn Keychain theo ADR 0198; =keyring khôi phục kho cũ theo từng mục.
  const mode = resolveVaultBackendMode(process.env, process.platform);
  const opener =
    mode === 'file'
      ? fileKeyEncryptedEntryOpener(directory)
      : mode === 'keychain'
        ? encryptedFileEntryOpener(join(directory, VAULT_FILE_FILENAME))
        : undefined;
  return new SecureVault(redactor, process.env, opener);
}

function createUserMcpBridge(mcpHub: McpHub): NonNullable<ToolDispatcherOptions['mcp']> {
  return {
    toolsVersion: () => mcpHub.toolsVersion(),
    tools: () => mcpHub.tools(),
    call: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => mcpHub.call(name, args, signal),
    servers: () => mcpHub.servers(),
    listResources: (server: string, signal?: AbortSignal) => mcpHub.listResources(server, signal),
    listResourceTemplates: (server: string, signal?: AbortSignal) => mcpHub.listResourceTemplates(server, signal),
    readResource: (server: string, uri: string, signal?: AbortSignal) => mcpHub.readResource(server, uri, signal),
  };
}

export function createStartupAuthAndMigrations(deps: {
  directory: string;
  storage: AppStorageContext;
  redactor: Redactor;
  services: StartupServices;
}) {
  const {directory, storage, redactor, services} = deps;
  const webSearch = createWebSearchClient(redactor, services.fetch);
  const vault = createCredentialVault(directory, redactor, services.vault);
  const oauth = new OpenRouterPKCE(redactor, services.fetch);
  const chatgpt = new ChatGPTOAuth(redactor, {
    fetch: services.fetch,
    hostID: `urn:uuid:${storage.settings.read().chatgptHostID!}`,
    lockDir: join(directory, 'locks'),
    ...services.chatgpt,
  });
  const security: AppSecurityContext = {
    redactor,
    vault,
    webSearch,
    oauth,
    chatgpt,
    sandboxProxies: new Set<SandboxProxy>(),
  };

  const outbox = new MigrationOutbox(storage.db);
  try {
    removeRuntimeProfiles(directory);
  } catch {
    /* sẽ thử lại ở lần khởi động tiếp theo */
  }
  const migrationCleanup = (async () => {
    for (const row of outbox.pendingCredentials()) {
      try {
        await vault.delete(row.credential);
        outbox.done(row.id);
      } catch {
        /* sẽ thử lại ở lần khởi động tiếp theo */
      }
    }
  })();
  const takeStartupNotices = () => {
    const notice = new FilePermissionSettings({
      workspace: resolve('.'),
      stateDirectory: directory,
      store: storage.settings,
      migrateLegacyRules: false,
    }).defaultsNotice();
    return [...takeStateMigrationNotices(), ...outbox.takeNotices(), ...(notice ? [notice] : [])];
  };
  return {security, migrationCleanup, takeStartupNotices};
}

function createStartupMcpManager(params: {
  directory: string;
  security: AppSecurityContext;
  services: StartupServices;
  openMcpUrl: (url: string) => Promise<void>;
  pluginManager: PluginManager;
  trustedMcpRoots: ReturnType<typeof createTrustedMcpRootsResolver>['trustedMcpRoots'];
  mcpClients: Set<FutrynClient>;
  getInteractions: () => ReturnType<typeof createMcpInteractionHandlers> | undefined;
}): McpManager {
  const {security, services} = params;
  return new McpManager({
    directory: params.directory,
    vault: security.vault,
    redact: text => security.redactor.text(text),
    registerSecret: secret => security.redactor.register(secret),
    fetch: services.fetch,
    openURL: params.openMcpUrl,
    installRunner: services.mcpInstallRunner,
    extraSpecs: () => params.pluginManager.activeMcpSpecs(),
    roots: params.trustedMcpRoots,
    onSampling: (req, signal) => params.getInteractions()!.handleMcpSampling(req, signal),
    onElicitation: (req, signal) => params.getInteractions()!.handleMcpElicitation(req, signal),
    onChange: () => {
      params.getInteractions()?.clearServerSamplingQuota();
      for (const client of params.mcpClients) client.invalidateMcpPermissions();
    },
    onStatusChange: () => {
      for (const client of params.mcpClients) client.notifyMcpStatusChanged();
    },
  });
}

export function createStartupExtensions(deps: {
  directory: string;
  security: AppSecurityContext;
  services: StartupServices;
}) {
  const {directory, security, services} = deps;
  const mcpClients = new Set<FutrynClient>();
  const workspaceRootEntries = new Set<WorkspaceRootEntry>();
  const pluginReloadListeners = new Set<() => void>();
  const pluginConfigChangeListeners = new Set<(event: PluginConfigChangeEvent) => void>();
  let mcpInteractions: ReturnType<typeof createMcpInteractionHandlers> | undefined;

  const {trustedMcpRoots, syncMcpRoots} = createTrustedMcpRootsResolver({
    directory,
    workspaceRootEntries,
    redactor: security.redactor,
    notifyRootsChanged: () => mcpManager.notifyRootsChanged(),
  });

  const pluginManager = new PluginManager({
    directory,
    fetch: services.fetch,
    mcpServers: async () => (await mcpManager.snapshot(true)).servers,
    redact: text => terminalText(security.redactor.text(text)),
    onChange: () => {
      for (const reload of pluginReloadListeners) reload();
    },
    onConfigChange: event => {
      for (const listener of pluginConfigChangeListeners) listener(event);
    },
  });

  const openMcpUrl = services.openMcpURL ?? ((url: string) => openExternalURL(url));
  const mcpManager = createStartupMcpManager({
    directory,
    security,
    services,
    openMcpUrl,
    pluginManager,
    trustedMcpRoots,
    mcpClients,
    getInteractions: () => mcpInteractions,
  });

  const mcpHub = mcpManager.hub;
  const extensions: AppExtensionsContext = {
    mcpClients,
    workspaceRootEntries,
    syncMcpRoots,
    pluginReloadListeners,
    pluginConfigChangeListeners,
    pluginManager,
    mcpManager,
    mcpHub,
    userMcp: createUserMcpBridge(mcpHub),
  };

  const attachMcpInteractions = (params: {storage: AppStorageContext; providers: AppProvidersContext}) => {
    const {router, providerRuntime} = params.providers;
    mcpInteractions = createMcpInteractionHandlers({
      mcpClients,
      router,
      redactor: security.redactor,
      conversations: params.storage.conversations,
      resolveSubagentModel: providerRuntime.resolveSubagentModel,
      requireSessionSelection: providerRuntime.requireSessionSelection,
      modelPort: providerRuntime.modelPort,
      openMcpUrl,
    });
  };

  return {extensions, attachMcpInteractions};
}

export function createShutdownCommands(deps: {
  runtimeState: AppRuntimeStateContext;
  security: AppSecurityContext;
  extensions: AppExtensionsContext;
  shutdownMetadata: () => Promise<void>;
}) {
  return async () => {
    const {runtimeState, security, extensions} = deps;
    const hookShutdowns = [...runtimeState.sessionHookShutdowns];
    runtimeState.sessionHookShutdowns.clear();
    const childShutdowns = [...runtimeState.subagentShutdowns];
    runtimeState.subagentShutdowns.clear();
    const lspManagers = [...runtimeState.languageServerManagers];
    runtimeState.languageServerManagers.clear();
    const proxies = [...security.sandboxProxies];
    security.sandboxProxies.clear();
    const registries = [...runtimeState.backgroundTaskRegistries];
    runtimeState.backgroundTaskRegistries.clear();
    const flushTasks = () => {
      for (const tasks of registries) tasks.flushUpdates();
    };
    runtimeState.runtimeWarmupAbort.abort();
    await Promise.allSettled([
      ...hookShutdowns.map(shutdown => shutdown()),
      ...runtimeState.runtimeWarmups,
      deps.shutdownMetadata(),
      ...childShutdowns.map(shutdown => shutdown()),
      ...lspManagers.map(manager => manager.shutdown()),
      security.webSearch.close(),
      extensions.mcpHub.close(),
      ...proxies.map(proxy => proxy.stop()),
      Promise.resolve()
        .then(() => runtimeState.commandRuntimes.shutdown())
        .finally(flushTasks),
    ]);
  };
}
