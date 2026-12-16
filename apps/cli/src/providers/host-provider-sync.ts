import {CosmewError, type Provider} from '@cosmew/contracts';
import {
  ProviderRegistry,
  loadHostConfig,
  renderProviderToml,
  reservedProviderIds,
  type HostProviderEntry,
} from '@cosmew/models';
import type {SqliteSettings} from '@cosmew/persistence';
import {validateEndpoint, type Redactor} from '@cosmew/security';
import type {HostConfigStore, TokenCommandRunner} from '../config/host-config-store';

interface HostProviderSyncDeps {
  settings: SqliteSettings;
  registry: ProviderRegistry;
  hostConfig: HostConfigStore;
  hostEntries: Map<string, HostProviderEntry>;
  tokens: TokenCommandRunner;
  redactor: Redactor;
}

function registerHostSecrets(provider: Provider, redactor: Redactor): void {
  for (const variable of Object.values(provider.envHttpHeaders ?? {})) {
    if (process.env[variable]) redactor.register(process.env[variable]!);
  }
}

/** Đồng bộ settings khớp tệp cấu hình: provider trong tệp thay thế mục trùng id; mục bị xóa sẽ gỡ trừ khi tài khoản đang dùng. */
function syncHostProvidersSnapshot(deps: HostProviderSyncDeps) {
  const loaded = deps.hostConfig.load();
  if (!loaded.usable) return loaded;
  for (const id of deps.hostEntries.keys()) deps.tokens.invalidate(id);
  deps.hostEntries.clear();
  for (const entry of loaded.providers) {
    deps.hostEntries.set(entry.provider.id, entry);
    registerHostSecrets(entry.provider, deps.redactor);
  }
  const state = deps.settings.read();
  const wanted = new Set(loaded.providers.map(entry => entry.provider.id));
  const next = state.providers.filter(
    provider =>
      !(
        provider.source === 'config' &&
        !wanted.has(provider.id) &&
        !state.accounts.some(account => account.providerId === provider.id)
      ),
  );
  for (const {provider} of loaded.providers) {
    const index = next.findIndex(item => item.id === provider.id);
    if (index >= 0) next[index] = provider;
    else next.push(provider);
  }
  if (JSON.stringify(next) !== JSON.stringify(state.providers)) {
    deps.settings.update(fresh => {
      fresh.providers = next;
    });
  }
  return loaded;
}

/** Áp quy tắc cấu hình host lên provider tạo từ nơi khác: kết xuất, phân tích ngược và báo lý do nếu không đạt. */
function validateHostProvider(provider: Provider): string | null {
  try {
    const loaded = loadHostConfig(Bun.TOML.parse(renderProviderToml({provider})), reservedProviderIds);
    return loaded.providers.length ? null : (loaded.diagnostics[0]?.message ?? 'invalid provider');
  } catch {
    return 'invalid provider';
  }
}

function assertProviderUpdateAllowed(deps: HostProviderSyncDeps, previousId: string, entry: HostProviderEntry) {
  const existing = deps.registry.get(previousId);
  if (existing.source !== 'config') throw new CosmewError('POLICY');
  const tokenCommand = deps.hostEntries.get(previousId)?.tokenCommand;
  const endpointChanged = validateEndpoint(existing.baseURL) !== entry.provider.baseURL;
  const hasBoundSecrets =
    Boolean(tokenCommand) ||
    Object.keys(existing.envHttpHeaders ?? {}).length > 0 ||
    deps.settings
      .read()
      .accounts.some(
        account =>
          account.providerId === previousId && account.status !== 'logged-out' && account.credential.kind !== 'none',
      );
  if (endpointChanged && hasBoundSecrets) throw new CosmewError('POLICY');
  if (
    entry.provider.id !== previousId &&
    (reservedProviderIds.has(entry.provider.id) || deps.registry.list().some(item => item.id === entry.provider.id))
  ) {
    throw new CosmewError('INVALID_INPUT');
  }
  if (validateHostProvider(entry.provider)) throw new CosmewError('INVALID_INPUT');
  return tokenCommand;
}

export function createHostProviderSync(deps: HostProviderSyncDeps) {
  let hostLoaded = syncHostProvidersSnapshot(deps);

  const addHostProvider = (entry: HostProviderEntry): Provider => {
    if (deps.registry.list().some(item => item.id === entry.provider.id)) throw new CosmewError('INVALID_INPUT');
    if (validateHostProvider(entry.provider)) throw new CosmewError('INVALID_INPUT');
    deps.hostConfig.add(entry);
    hostLoaded = syncHostProvidersSnapshot(deps);
    if (!deps.registry.list().some(item => item.id === entry.provider.id)) throw new CosmewError('INVALID_INPUT');
    return deps.registry.get(entry.provider.id);
  };

  const updateHostProvider = (previousId: string, entry: HostProviderEntry): Provider => {
    const tokenCommand = assertProviderUpdateAllowed(deps, previousId, entry);
    deps.hostConfig.update(previousId, {...entry, tokenCommand});
    deps.registry.update(previousId, entry.provider);
    hostLoaded = syncHostProvidersSnapshot(deps);
    deps.tokens.invalidate(previousId);
    deps.tokens.invalidate(entry.provider.id);
    return deps.registry.get(entry.provider.id);
  };

  const removeProvider = (id: string) => {
    const provider = deps.registry.get(id);
    if (provider.source === 'config') {
      if (deps.settings.read().accounts.some(account => account.providerId === id)) throw new CosmewError('POLICY');
      deps.hostConfig.remove(id);
    }
    deps.registry.remove(id);
    deps.hostEntries.delete(id);
    deps.tokens.invalidate(id);
  };

  return {
    getHostLoaded: () => hostLoaded,
    validateHostProvider,
    addHostProvider,
    updateHostProvider,
    removeProvider,
  };
}
