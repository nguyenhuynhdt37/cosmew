import {CosmewError} from '@cosmew/contracts';
import {providerPresets} from '@cosmew/models';
import type {CosmewBackendPorts, FetchCustomModelsInput} from '@cosmew/sdk';
import {validateEndpoint} from '@cosmew/security';
import {buildRuntimeDiagnostics} from './diagnostics';
import type {ProviderPortsDeps} from './types';

export type {ProviderPortsDeps};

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
  | 'imageModels'
  | 'appearanceStore'
  | 'userPreferencesStore'
  | 'loadCustomThemes'
  | 'saveCustomTheme'
  | 'removeCustomTheme'
>;

function buildAuthAndProviderPorts(deps: ProviderPortsDeps) {
  return {
    listIntegrations: () => deps.integrations.list(),
    beginProviderAuth: async (providerId: string, _methodId?: string, signal?: AbortSignal) => {
      const integration = deps.integrations.get(providerId);
      if (integration?.provider.auth === 'oauth') return deps.chatgpt.begin(signal);
      if (!integration?.methods.some(m => m.id === 'openrouter-oauth')) throw new CosmewError('UNSUPPORTED');
      return deps.oauth.begin();
    },
    completeProviderAuth: async (providerId: string, challengeId: string, code: string, signal?: AbortSignal) => {
      const integration = deps.integrations.get(providerId);
      if (!integration?.methods.some(m => m.id === 'openrouter-oauth')) throw new CosmewError('UNSUPPORTED');
      return deps.oauth.complete(challengeId, code, signal);
    },
    providerAuthProgress: (id: string) => {
      if (!deps.chatgpt.has(id)) throw new CosmewError('NOT_FOUND');
      return deps.chatgpt.progress(id);
    },
    completeOAuthSignIn: (_providerId: string, id: string, signal?: AbortSignal) => deps.chatgpt.complete(id, signal),
    cancelProviderAuth: async (id: string) => {
      deps.oauth.cancel(id);
      deps.chatgpt.cancel(id);
    },
    listProviders: () => deps.registry.list(),
    listProviderPresets: () => [...providerPresets],
    addProvider: (p: Parameters<CosmewBackendPorts['addProvider']>[0]) => {
      const provider = {...p, baseURL: validateEndpoint(p.baseURL)};
      return provider.source !== 'config' ? deps.registry.add(provider) : deps.addHostProvider({provider});
    },
    updateProvider: (previousId: string, p: Parameters<NonNullable<CosmewBackendPorts['updateProvider']>>[1]) =>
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
  };
}

function buildAccountAndModelPorts(deps: ProviderPortsDeps) {
  return {
    listAccounts: () => deps.settings.read().accounts,
    getAccount: (idOrAlias: string) => deps.accounts.get(idOrAlias),
    addAccount: (
      providerId: string,
      alias: string,
      credential: Parameters<CosmewBackendPorts['addAccount']>[2],
      secret?: string,
    ) => {
      if (secret?.trim()) deps.redactor.register(secret.trim());
      return deps.accounts.add(providerId, alias, credential, secret);
    },
    reauthenticateAccount: (
      id: string,
      credential: Parameters<CosmewBackendPorts['reauthenticateAccount']>[1],
      secret?: string,
    ) => {
      if (secret?.trim()) deps.redactor.register(secret.trim());
      return deps.accounts.reauthenticate(id, credential, secret);
    },
    useAccount: (idOrAlias: string) => deps.accounts.use(idOrAlias),
    renameAccount: (idOrAlias: string, newAlias: string) => {
      const target = deps.accounts.get(idOrAlias);
      deps.accounts.rename(target.id, newAlias);
      return deps.accounts.get(target.id);
    },
    logoutAccount: async (idOrAlias: string, remove?: boolean) => {
      await deps.accounts.logout(deps.accounts.get(idOrAlias).id, remove);
    },
    validateAccount: deps.validateAccount,
    hasRecentAccountVerification: (
      key: Parameters<NonNullable<CosmewBackendPorts['hasRecentAccountVerification']>>[0],
    ) => {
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
    addManualModel: (account: Parameters<CosmewBackendPorts['addManualModel']>[0], modelId: string) =>
      deps.catalog(account).manual(modelId),
    selectModel: (
      account: Parameters<CosmewBackendPorts['selectModel']>[0],
      model: Parameters<CosmewBackendPorts['selectModel']>[1],
      project?: string,
    ) => {
      if (deps.registry.get(account.providerId).models?.includes(model.id)) {
        deps.catalog(account).cacheConfiguredModels();
      }
      return deps.router.select(account, model, project);
    },
    resolveSelection: (project: string) => {
      try {
        return deps.router.resolve(project);
      } catch {
        return null;
      }
    },
    ...(deps.imageModels ? {imageModels: deps.imageModels} : {}),
  };
}

export function buildProviderPorts(deps: ProviderPortsDeps): ProviderPorts {
  return {
    ...buildAuthAndProviderPorts(deps),
    ...buildAccountAndModelPorts(deps),
    appearanceStore: deps.appearanceStore,
    userPreferencesStore: deps.appearanceStore,
    loadCustomThemes: () => deps.customThemes.loadAll(),
    saveCustomTheme: manifest => deps.customThemes.save(manifest),
    removeCustomTheme: id => deps.customThemes.remove(id),
  };
}
