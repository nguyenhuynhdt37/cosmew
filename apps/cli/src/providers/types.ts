import type {Account, CredentialVault, Provider} from '@cosmew/contracts';
import type {AccountManager, HostProviderEntry, ModelRouter, ProviderRegistry, ProviderTransport} from '@cosmew/models';
import type {SqliteAccountVerifications, SqliteSettings} from '@cosmew/persistence';
import type {Redactor} from '@cosmew/security';
import type {TokenCommandRunner} from '../config/host-config-store';
import type {ExecTimings} from '../shared/exec-timings';
import type {ChatGPTOAuth} from './chatgpt-oauth/flow';

export interface ProviderAuthSuccessEvent {
  accountId: string;
  authGeneration: number;
  providerId: string;
  providerName: string;
  alias: string;
  validation: string;
}

export interface ProviderRuntimeDeps {
  settings: SqliteSettings;
  registry: ProviderRegistry;
  accounts: AccountManager;
  router: ModelRouter;
  vault: CredentialVault;
  redactor: Redactor;
  tokens: TokenCommandRunner;
  chatgpt: ChatGPTOAuth;
  accountVerifications: SqliteAccountVerifications;
  addHostProvider: (entry: HostProviderEntry) => Provider;
  removeProvider: (id: string) => void;
  offline?: boolean;
  modelsDevFetch?: typeof fetch;
  fetch?: typeof fetch;
  execTimings?: ExecTimings;
  onAuthSuccess?: (event: ProviderAuthSuccessEvent) => void;
}

export type ProviderTransportFactory = (
  account: Account,
  observeRequest?: () => () => void,
  acceptProbeStream?: () => void,
) => ProviderTransport;
