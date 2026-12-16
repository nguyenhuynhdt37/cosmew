import {
  AccountManager,
  IntegrationRegistry,
  ModelRouter,
  ProviderRegistry,
  reservedProviderIds,
  type HostProviderEntry,
} from '@cosmew/models';
import {HostConfigStore, TokenCommandRunner} from '../config/host-config-store';
import {createHostProviderSync} from '../providers/host-provider-sync';
import {createImageGenerationService} from '../providers/image-generation';
import {createProviderRuntime} from '../providers/main';
import type {AppProvidersContext, AppSecurityContext, AppStorageContext, StartupServices} from './types';

export function createStartupProviders(deps: {
  directory: string;
  storage: AppStorageContext;
  security: AppSecurityContext;
  services: StartupServices;
}): AppProvidersContext {
  const {storage, security, services} = deps;
  const registry = new ProviderRegistry(storage.settings);
  const hostConfig = new HostConfigStore(deps.directory, reservedProviderIds);
  const hostEntries = new Map<string, HostProviderEntry>();
  const tokens = new TokenCommandRunner(
    id => hostEntries.get(id)?.tokenCommand,
    token => security.redactor.register(token),
  );
  const hostSync = createHostProviderSync({
    settings: storage.settings,
    registry,
    hostConfig,
    hostEntries,
    tokens,
    redactor: security.redactor,
  });

  const integrations = new IntegrationRegistry(registry);
  const accounts = new AccountManager(storage.settings, security.vault);
  const router = new ModelRouter(storage.settings);
  const providerRuntime = createProviderRuntime({
    settings: storage.settings,
    registry,
    accounts,
    router,
    vault: security.vault,
    redactor: security.redactor,
    tokens,
    chatgpt: security.chatgpt,
    accountVerifications: storage.accountVerifications,
    addHostProvider: hostSync.addHostProvider,
    removeProvider: hostSync.removeProvider,
    offline: services.offline,
    modelsDevFetch: services.modelsDevFetch,
    fetch: services.fetch,
    execTimings: services.execTimings,
  });
  const imageGeneration = createImageGenerationService({
    settings: storage.settings,
    hostConfig,
    getFallbackRouting: () => hostSync.getHostLoaded().modelRouting,
    transport: providerRuntime.transport,
  });

  return {
    registry,
    integrations,
    accounts,
    router,
    hostConfig,
    hostSync,
    providerRuntime,
    imageGeneration,
  };
}
