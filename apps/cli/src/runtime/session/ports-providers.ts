import {CosmewError, type Account, type ModelInfo, type Provider} from '@cosmew/contracts';
import type {McpHub} from '@cosmew/mcp';
import {
  AccountManager,
  IntegrationRegistry,
  ModelCatalog,
  ModelRouter,
  ProviderRegistry,
  providerPresets,
  type HostProviderEntry,
} from '@cosmew/models';
import type {
  FileCustomThemeStore,
  SqliteAccountVerifications,
  SqliteConversations,
  SqliteSettings,
} from '@cosmew/persistence';
import type {CosmewBackendPorts, CosmewClient, FetchCustomModelsInput} from '@cosmew/sdk';
import {OpenRouterPKCE, validateEndpoint, type Redactor} from '@cosmew/security';
import type {HookExecutor} from '@cosmew/tools';
import type {HostConfigStore} from '../../config/host-config-store';
import type {FileAppearanceStore} from '../../config/user-settings';
import type {FilePermissionSettings} from '../../permissions/main';
import type {PluginManager} from '../../plugins/manager/main';
import type {ChatGPTOAuth} from '../../providers/chatgpt-oauth-flow';
import {buildRuntimeDiagnostics} from './diagnostics';

export interface ProviderPortsDeps {
  getClient: () => CosmewClient | undefined;
  canonicalWorkspace: string;
  redactor: Redactor;
  settings: SqliteSettings;
  appearanceStore: FileAppearanceStore;
  customThemes: FileCustomThemeStore;
  conversations: SqliteConversations;
  accountVerifications: SqliteAccountVerifications;
  accounts: AccountManager;
  registry: ProviderRegistry;
  integrations: IntegrationRegistry;
  router: ModelRouter;
  oauth: OpenRouterPKCE;
  chatgpt: ChatGPTOAuth;
  permissionSettings: FilePermissionSettings;
  skipAdvisoryMetadataOnSend: boolean;
  automation: {
    hookExecutor: HookExecutor;
  };
  mcpHub: McpHub;
  pluginManager: PluginManager;
  catalog: (account: Account) => ModelCatalog;
  cachedModels: (account: Account) => ModelInfo[];
  validateAccount: CosmewBackendPorts['validateAccount'];
  discoverModels: CosmewBackendPorts['discoverModels'];
  refreshModelMetadata: CosmewBackendPorts['refreshModelMetadata'];
  fetchAccountLimits: CosmewBackendPorts['fetchAccountLimits'];
  fetchCustomModels: (input: FetchCustomModelsInput, signal?: AbortSignal) => Promise<ModelInfo[]>;
  quickConnectProvider: CosmewBackendPorts['quickConnectProvider'];
  validateHostProvider: CosmewBackendPorts['validateHostProvider'];
  addHostProvider: (entry: HostProviderEntry) => Provider;
  updateHostProvider: (previousId: string, entry: HostProviderEntry) => Provider;
  removeProvider: (id: string) => void;
  getHostLoaded: () => ReturnType<HostConfigStore['load']>;
}

type ProviderPorts = Pick<
  CosmewBackendPorts,
  | 'listIntegrations'
  | 'beginProviderAuth'
  | 'completeProviderAuth'
  | 'providerAuthProgress'
  | 'completeOAuthSignIn'
  | 'cancelProviderAuth'
  | 'listProviders'
  | 'listProviderPresets'
  | 'addProvider'
  | 'updateProvider'
  | 'removeProvider'
  | 'fetchCustomModels'
  | 'quickConnectProvider'
  | 'validateHostProvider'
  | 'hostConfigDiagnostics'
  | 'runtimeDiagnostics'
  | 'listAccounts'
  | 'getAccount'
  | 'addAccount'
  | 'reauthenticateAccount'
  | 'useAccount'
  | 'renameAccount'
  | 'logoutAccount'
  | 'validateAccount'
  | 'hasRecentAccountVerification'
  | 'listQuotaSources'
  | 'fetchAccountLimits'
  | 'discoverModels'
  | 'refreshModelMetadata'
  | 'skipAdvisoryMetadataOnSend'
  | 'cachedModels'
  | 'addManualModel'
  | 'selectModel'
  | 'resolveSelection'
  | 'appearanceStore'
  | 'userPreferencesStore'
  | 'loadCustomThemes'
  | 'saveCustomTheme'
  | 'removeCustomTheme'
>;

export function buildProviderPorts(deps: ProviderPortsDeps): ProviderPorts {
  return {
    listIntegrations: () => deps.integrations.list(),
    beginProviderAuth: async (providerId, _methodId, signal) => {
      const integration = deps.integrations.get(providerId);
      if (integration?.provider.auth === 'oauth') return deps.chatgpt.begin(signal);
      if (!integration?.methods.some(m => m.id === 'openrouter-oauth')) throw new CosmewError('UNSUPPORTED');
      return deps.oauth.begin();
    },
    completeProviderAuth: async (providerId, challengeId, code, signal) => {
      const integration = deps.integrations.get(providerId);
      if (!integration?.methods.some(m => m.id === 'openrouter-oauth')) throw new CosmewError('UNSUPPORTED');
      return deps.oauth.complete(challengeId, code, signal);
    },
    providerAuthProgress: id => {
      if (!deps.chatgpt.has(id)) throw new CosmewError('NOT_FOUND');
      return deps.chatgpt.progress(id);
    },
    completeOAuthSignIn: (_providerId, id, signal) => deps.chatgpt.complete(id, signal),
    cancelProviderAuth: async id => {
      deps.oauth.cancel(id);
      deps.chatgpt.cancel(id);
    },
    listProviders: () => deps.registry.list(),
    listProviderPresets: () => [...providerPresets],
    addProvider: p => {
      const provider = {...p, baseURL: validateEndpoint(p.baseURL)};
      return provider.source !== 'config' ? deps.registry.add(provider) : deps.addHostProvider({provider});
    },
    updateProvider: (previousId, p) =>
      deps.updateHostProvider(previousId, {
        provider: {...p, source: 'config' as const, baseURL: validateEndpoint(p.baseURL)},
      }),
    removeProvider: deps.removeProvider,
    fetchCustomModels: (input: FetchCustomModelsInput, signal?: AbortSignal) => deps.fetchCustomModels(input, signal),
    quickConnectProvider: deps.quickConnectProvider,
    validateHostProvider: deps.validateHostProvider,
    hostConfigDiagnostics: () =>
      deps.getHostLoaded().diagnostics.map(d => (d.providerId ? `${d.providerId}: ` : '') + d.message),
    runtimeDiagnostics: () =>
      buildRuntimeDiagnostics({
        permissionSettings: deps.permissionSettings,
        permissionMode: deps.getClient()?.permissionMode() ?? 'default',
        hookExecutor: deps.automation.hookExecutor,
        pluginManager: deps.pluginManager,
        lspServers: deps.getHostLoaded().lspServers,
        mcpHub: deps.mcpHub,
      }),
    listAccounts: () => deps.settings.read().accounts,
    getAccount: idOrAlias => deps.accounts.get(idOrAlias),
    addAccount: (providerId, alias, credential, secret) => {
      if (secret?.trim()) deps.redactor.register(secret.trim());
      return deps.accounts.add(providerId, alias, credential, secret);
    },
    reauthenticateAccount: (id, credential, secret) => {
      if (secret?.trim()) deps.redactor.register(secret.trim());
      return deps.accounts.reauthenticate(id, credential, secret);
    },
    useAccount: idOrAlias => deps.accounts.use(idOrAlias),
    renameAccount: (idOrAlias, newAlias) => {
      const target = deps.accounts.get(idOrAlias);
      deps.accounts.rename(target.id, newAlias);
      return deps.accounts.get(target.id);
    },
    logoutAccount: async (idOrAlias, remove) => {
      await deps.accounts.logout(deps.accounts.get(idOrAlias).id, remove);
    },
    validateAccount: deps.validateAccount,
    hasRecentAccountVerification: key => {
      try {
        return deps.accountVerifications.isFresh(key);
      } catch {
        return false;
      }
    },
    listQuotaSources: () => deps.conversations.listQuotaSources(deps.canonicalWorkspace),
    fetchAccountLimits: deps.fetchAccountLimits,
    discoverModels: deps.discoverModels,
    refreshModelMetadata: deps.refreshModelMetadata,
    skipAdvisoryMetadataOnSend: deps.skipAdvisoryMetadataOnSend,
    cachedModels: deps.cachedModels,
    addManualModel: (account, modelId) => deps.catalog(account).manual(modelId),
    selectModel: (account, model, project) => {
      if (deps.registry.get(account.providerId).models?.includes(model.id))
        deps.catalog(account).cacheConfiguredModels();
      return deps.router.select(account, model, project);
    },
    resolveSelection: project => {
      try {
        return deps.router.resolve(project);
      } catch {
        return null;
      }
    },
    appearanceStore: deps.appearanceStore,
    userPreferencesStore: deps.appearanceStore,
    loadCustomThemes: () => deps.customThemes.loadAll(),
    saveCustomTheme: manifest => deps.customThemes.save(manifest),
    removeCustomTheme: id => deps.customThemes.remove(id),
  };
}
