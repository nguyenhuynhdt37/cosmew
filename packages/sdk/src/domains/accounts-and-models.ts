import {
  CosmewError,
  isCodingModel,
  supportsFastMode,
  type Account,
  type Integration,
  type ModelInfo,
  type Provider,
  type ProviderAuthChallenge,
  type ProviderAuthProgress,
  type Selection,
  type TokenOptimizationAudit,
} from '@cosmew/contracts';
import type {summarizeUsage} from '../telemetry';
import {
  accountVerificationFailure,
  type AccountVerification,
  type AgentMode,
  type ClientSessionState,
  type ConnectAccountInput,
  type CosmewBackendPorts,
  type FetchCustomModelsInput,
  type QuickConnectProviderInput,
  type QuickConnectProviderResult,
  type ReactiveAgentEventKind,
  type VerifyAccountOptions,
} from './types';

export interface AccountsStatusSnapshot {
  activeAccount: Account | null;
  activeProvider: Provider | null;
  activeModel: ModelInfo | null;
  selection: Selection | null;
  fastModeSupported: boolean;
}

export interface AccountsAndModelsHost {
  readonly ports: CosmewBackendPorts;
  isSending(): boolean;
  currentSession(): ClientSessionState | null;
  setCurrentSession(session: ClientSessionState | null): void;
  sessionSelection(): Selection | null;
  setSessionSelection(selection: Selection | null): void;
  clearLastUsage(): void;
  currentMode(): AgentMode;
  rememberSessionMode(sessionId: string, mode: AgentMode): void;
  setTransientSessionMode(sessionId: string, mode: AgentMode): void;
  clearSessionView(): void;
  clearSessionAuthorization(): void;
  pauseActiveGoal(reason: string): void;
  status(projectScoped?: boolean): AccountsStatusSnapshot;
  usage(): ReturnType<typeof summarizeUsage>;
  contextTokenOptimization(): TokenOptimizationAudit | undefined;
  notifyAuthSuccess?(input: {id: string; sessionId?: string; body: string}): void;
  notifyStateChange(): void;
  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): void;
}

/**
 * Owns provider CRUD, OAuth/onboarding flows, quick-connect, account lifecycle,
 * model catalog discovery/metadata refresh, model selection, reasoning effort,
 * fast mode, and account switching.
 */
export class AccountsAndModelsController {
  private readonly accountVerifications = new Map<string, Promise<AccountVerification>>();
  private readonly metadataRefreshes = new Map<string, Promise<void> | null>();
  private readonly sessionEfforts = new Map<string, string>();
  private readonly sessionFastMode = new Map<string, boolean>();

  constructor(private readonly host: AccountsAndModelsHost) {}

  async beginProviderAuth(providerId: string, methodId?: string, signal?: AbortSignal): Promise<ProviderAuthChallenge> {
    if (!this.host.ports.beginProviderAuth) throw new CosmewError('UNSUPPORTED');
    return this.host.ports.beginProviderAuth(providerId, methodId, signal);
  }

  async cancelProviderAuth(challengeId: string): Promise<void> {
    await this.host.ports.cancelProviderAuth?.(challengeId);
  }

  providerAuthProgress(challengeId: string): ProviderAuthProgress {
    if (!this.host.ports.providerAuthProgress) throw new CosmewError('UNSUPPORTED');
    return this.host.ports.providerAuthProgress(challengeId);
  }

  listIntegrations(): Integration[] {
    return this.host.ports.listIntegrations?.() ?? [];
  }

  listProviders(): Provider[] {
    return this.host.ports.listProviders();
  }

  listProviderPresets(): Provider[] {
    return this.host.ports.listProviderPresets();
  }

  addProvider(provider: Provider): Provider {
    const added = this.host.ports.addProvider(provider);
    this.host.notifyStateChange();
    return added;
  }

  updateProvider(previousId: string, provider: Provider): Provider {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    if (!this.host.ports.updateProvider) throw new CosmewError('UNSUPPORTED');
    const updated = this.host.ports.updateProvider(previousId, provider);
    this.host.notifyStateChange();
    return updated;
  }

  /** Null when the host config would accept this custom provider; otherwise the reason (ADR 0046). */
  validateCustomProvider(provider: Provider): string | null {
    return this.host.ports.validateHostProvider?.(provider) ?? null;
  }

  removeProvider(id: string): void {
    this.host.ports.removeProvider(id);
    this.host.notifyStateChange();
  }

  /** Remove a custom provider along with any connected accounts and OS keyring credentials (ADR 0135). */
  async removeCustomProvider(id: string): Promise<void> {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    const provider = this.host.ports.listProviders().find(p => p.id === id);
    if (!provider || provider.source !== 'config') throw new CosmewError('NOT_FOUND');
    const owned = this.host.ports.listAccounts().filter(a => a.providerId === id);
    for (const account of owned) {
      await this.logoutAccount(account.id, true);
    }
    this.host.ports.removeProvider(id);
    this.host.notifyStateChange();
  }

  /** Non-billable `GET {base}/models` lookup for a custom provider endpoint (ADR 0135). */
  async fetchCustomModels(input: FetchCustomModelsInput, signal?: AbortSignal): Promise<ModelInfo[]> {
    if (!this.host.ports.fetchCustomModels) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    return this.host.ports.fetchCustomModels(input, signal);
  }

  recentModels(): Selection[] {
    const state = this.host.ports.settings.read();
    const activeAccounts = new Set(state.accounts.filter(a => a.status !== 'logged-out').map(a => a.id));
    return (state.recentModels ?? []).filter(item => activeAccounts.has(item.accountId)).map(item => ({...item}));
  }

  private recordRecentModel(selection: Selection): void {
    try {
      this.host.ports.settings.update(settings => {
        const next = [
          {accountId: selection.accountId, modelId: selection.modelId},
          ...(settings.recentModels ?? []).filter(
            item => !(item.accountId === selection.accountId && item.modelId === selection.modelId),
          ),
        ].slice(0, 10);
        settings.recentModels = next;
      });
    } catch {
      /* Recent list is advisory; never fail model selection if persistence declines it. */
    }
  }

  async quickConnectProvider(
    input: QuickConnectProviderInput,
    signal?: AbortSignal,
  ): Promise<QuickConnectProviderResult> {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    if (!this.host.ports.quickConnectProvider) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const result = await this.host.ports.quickConnectProvider(input, signal);
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    this.host.pauseActiveGoal('Account changed.');
    this.host.clearSessionAuthorization();
    this.sessionFastMode.clear();
    this.host.setCurrentSession(null);
    this.host.setSessionSelection(null);
    this.host.clearLastUsage();
    this.host.notifyAuthSuccess?.({
      id: `auth:${result.account.id}:${result.account.authGeneration ?? 1}`,
      sessionId: this.host.currentSession()?.id,
      body: `Authenticated ${result.account.alias} (${result.account.providerId})`,
    });
    this.host.notifyStateChange();
    return {
      ...result,
      summary: this.host.ports.sanitizeText(result.summary),
    };
  }

  listAccounts(): Account[] {
    return this.host.ports.listAccounts();
  }

  async connectAccount(input: ConnectAccountInput, signal?: AbortSignal): Promise<Account> {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const existingProvider = this.host.ports.listProviders().find(p => p.id === input.providerId);
    if (!existingProvider) {
      const provider =
        this.host.ports.listProviderPresets().find(p => p.id === input.providerId) ??
        this.listIntegrations().find(i => i.modelsDev && i.provider.id === input.providerId)?.provider;
      if (!provider) throw new CosmewError('NOT_FOUND');
      this.host.ports.addProvider(provider);
    }
    let account: Account | undefined;
    try {
      let credential = input.credential;
      let secret = input.secret;
      if (
        input.authChallengeId &&
        this.host.ports.listProviders().find(p => p.id === input.providerId)?.auth === 'oauth'
      ) {
        if (!this.host.ports.completeOAuthSignIn || input.credential.kind !== 'keyring')
          throw new CosmewError('UNSUPPORTED');
        secret = await this.host.ports.completeOAuthSignIn(input.providerId, input.authChallengeId, signal);
      } else if (input.authChallengeId) {
        if (!this.host.ports.completeProviderAuth || !input.authorizationCode || input.credential.kind !== 'keyring')
          throw new CosmewError('UNSUPPORTED');
        secret = await this.host.ports.completeProviderAuth(
          input.providerId,
          input.authChallengeId,
          input.authorizationCode,
          signal,
        );
      }
      if (
        input.reauthenticateAccountId &&
        this.host.ports.getAccount(input.reauthenticateAccountId).providerId !== input.providerId
      )
        throw new CosmewError('POLICY');
      account = input.reauthenticateAccountId
        ? await this.host.ports.reauthenticateAccount(input.reauthenticateAccountId, credential, secret)
        : await this.host.ports.addAccount(input.providerId, input.alias, credential, secret);
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      if (input.manualModelId) this.host.ports.addManualModel(account, input.manualModelId);
      if (input.validate !== false) {
        await this.host.ports.validateAccount(
          this.host.ports.getAccount(account.id),
          signal,
          false,
          input.validate === 'non-billable',
        );
      }
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      const refreshed = this.host.ports.getAccount(account.id);
      const currentSession = this.host.currentSession();
      // Reconnecting a switch target must retain the source chat until explicit continuation.
      if (
        input.activate === false ||
        (input.reauthenticateAccountId && currentSession && currentSession.selection.accountId !== refreshed.id)
      ) {
        this.host.notifyAuthSuccess?.({
          id: `auth:${refreshed.id}:${refreshed.authGeneration ?? 1}`,
          sessionId: currentSession?.id,
          body: `Authenticated ${refreshed.alias} (${refreshed.providerId})`,
        });
        this.host.notifyStateChange();
        return refreshed;
      }
      this.host.ports.useAccount(refreshed.id);
      const models = this.host.ports.cachedModels(refreshed);
      const chosen =
        models.find(m => m.id === (input.manualModelId ?? refreshed.defaultModel)) ??
        models.find(m => isCodingModel(m));
      if (chosen) {
        const selected = this.host.ports.selectModel(refreshed, chosen);
        this.recordRecentModel(selected);
      }
      this.host.pauseActiveGoal('Account changed.');
      this.host.clearSessionAuthorization();
      this.sessionFastMode.clear();
      this.host.setCurrentSession(null);
      this.host.setSessionSelection(null);
      this.host.clearLastUsage();
      this.host.notifyAuthSuccess?.({
        id: `auth:${refreshed.id}:${refreshed.authGeneration ?? 1}`,
        sessionId: currentSession?.id,
        body: `Authenticated ${refreshed.alias} (${refreshed.providerId})`,
      });
      this.host.notifyStateChange();
      return this.host.ports.getAccount(refreshed.id);
    } catch (error) {
      // A failed or cancelled login cannot leave a usable credential behind.
      if (account) await this.host.ports.logoutAccount(account.id, !input.reauthenticateAccountId);
      if (account && this.host.sessionSelection()?.accountId === account.id) this.host.setSessionSelection(null);
      const currentSession = this.host.currentSession();
      if (account && currentSession?.selection.accountId === account.id) {
        this.host.pauseActiveGoal('Account logged out.');
        this.host.clearSessionAuthorization();
        this.sessionFastMode.delete(currentSession.id);
        this.host.setCurrentSession(null);
        this.host.clearLastUsage();
      }
      this.host.notifyStateChange();
      throw error;
    }
  }

  /** Share verification for the pinned selection and retry recoverable failures on the next check. */
  async verifyAccount(signal?: AbortSignal, options?: VerifyAccountOptions): Promise<AccountVerification> {
    const {activeAccount: account, activeModel, selection} = this.host.status();
    if (!account || account.status === 'logged-out') return {ok: false, reason: 'no-account'};
    if (!selection) return {ok: false, reason: 'model'};
    const interrupted = {ok: false, reason: 'network'} as const;
    if (signal?.aborted) return interrupted;

    const identity = {
      accountId: account.id,
      authGeneration: account.authGeneration ?? 1,
      providerId: account.providerId,
      modelId: selection.modelId,
    };
    if (options?.reuseRecent && activeModel && this.host.ports.hasRecentAccountVerification?.(identity))
      return {ok: true, cached: true};
    const key = JSON.stringify(identity);
    let pending = this.accountVerifications.get(key);
    if (!pending) {
      const deadline = AbortSignal.timeout(20_000);
      const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      pending = Promise.resolve().then(async (): Promise<AccountVerification> => {
        try {
          if (requestSignal.aborted) return interrupted;
          await this.host.ports.validateAccount({...account, defaultModel: selection.modelId}, requestSignal, true);
          if (requestSignal.aborted) return interrupted;
          return {ok: true};
        } catch (error) {
          if (requestSignal.aborted) return interrupted;
          const failure = accountVerificationFailure(error);
          if (failure) return failure;
          if (error instanceof CosmewError && (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED'))
            return {ok: false, reason: 'model'};
          return interrupted;
        } finally {
          this.host.notifyStateChange();
        }
      });
      this.accountVerifications.set(key, pending);
    }

    const result = await pending;
    // A model or connection can recover without an account or selection change.
    if (
      !result.ok &&
      (result.reason === 'model' || result.reason === 'network') &&
      this.accountVerifications.get(key) === pending
    )
      this.accountVerifications.delete(key);
    if (signal?.aborted) return interrupted;
    const current = this.host.status();
    if (!current.activeAccount || current.activeAccount.status === 'logged-out')
      return {ok: false, reason: 'no-account'};
    if (
      current.activeAccount.id !== account.id ||
      (current.activeAccount.authGeneration ?? 1) !== (account.authGeneration ?? 1) ||
      current.activeAccount.providerId !== account.providerId ||
      current.selection?.modelId !== selection.modelId
    )
      return {ok: false, reason: 'model'};
    return result;
  }

  async diagnose(signal?: AbortSignal, generate = false): Promise<string> {
    const status = this.host.status();
    const account = status.activeAccount;
    let configProblems = '';
    try {
      const problems = this.host.ports.hostConfigDiagnostics?.() ?? [];
      if (problems.length) configProblems = `\nHost config problems (~/.cosmew/config.toml): ${problems.join('; ')}`;
    } catch {
      /* diagnostics must never break /doctor */
    }
    const appendDiagnostics = (base: string): string => {
      const lines: string[] = [];
      try {
        for (const line of this.host.ports.runtimeDiagnostics?.() ?? []) {
          const sanitized = this.host.ports.sanitizeText(line).trim();
          if (sanitized) lines.push(sanitized);
        }
      } catch {
        /* runtime diagnostics must never break /doctor */
      }
      try {
        const usage = this.host.usage();
        const cacheRead = usage.cacheReadTokens ?? usage.last?.usage?.cacheReadTokens ?? null;
        const cacheWrite = usage.cacheWriteTokens ?? usage.last?.usage?.cacheWriteTokens ?? null;
        if (usage.inputTokens != null || cacheRead != null) {
          const hit =
            usage.inputTokens != null && usage.inputTokens > 0 && cacheRead != null
              ? ` (hit ${Math.round((cacheRead / usage.inputTokens) * 100)}%)`
              : '';
          lines.push(
            this.host.ports.sanitizeText(
              `Cache telemetry: input=${usage.inputTokens ?? 'n/a'}, cacheRead=${cacheRead ?? 'n/a'}, cacheWrite=${cacheWrite ?? 'n/a'}${hit}`,
            ),
          );
        }
      } catch {
        /* telemetry must never break /doctor */
      }
      try {
        const opt = this.host.contextTokenOptimization();
        if (opt?.verdict && opt.verdict !== 'idle') {
          const net = opt.netSavedTokens >= 0 ? `+${opt.netSavedTokens}` : String(opt.netSavedTokens);
          const suffix = opt.reasons.length && opt.verdict !== 'healthy' ? ` — ${opt.reasons.join('; ')}` : '';
          lines.push(
            this.host.ports.sanitizeText(
              `Token optimization: ${opt.verdict} (saved=~${opt.grossSavedTokens}, refetch=~${opt.refetchTokens}, net=${net}, archiveRetrievals=${opt.archiveRetrievals}, rereads=${opt.rereadsAfterCompaction})${suffix}`,
            ),
          );
        }
      } catch {
        /* token optimization diagnostics must never break /doctor */
      }
      return lines.length ? `${base}\n${lines.join('\n')}` : base;
    };
    if (!account) {
      return appendDiagnostics(`No active account. Use /login. Runtime and private settings loaded.${configProblems}`);
    }
    const target =
      generate && status.selection?.accountId === account.id
        ? {...account, defaultModel: status.selection.modelId}
        : account;
    const result = await this.host.ports.validateAccount(target, signal, generate);
    this.host.notifyStateChange();
    return appendDiagnostics(
      `Connected: ${account.alias}; ${result.models} models; validated via ${result.validation}. Runtime and private settings loaded.${configProblems}`,
    );
  }

  useAccount(idOrAlias: string): Account {
    const target = this.host.ports.getAccount(idOrAlias);
    if (target.status === 'logged-out') throw new CosmewError('AUTH');
    if (this.host.status().activeAccount?.id === target.id) return target;
    if (this.host.isSending()) throw new CosmewError('POLICY');
    const account = this.host.ports.useAccount(idOrAlias);
    this.host.pauseActiveGoal('Account switched.');
    this.host.clearSessionAuthorization();
    this.sessionFastMode.clear();
    this.host.setCurrentSession(null);
    this.host.setSessionSelection(null);
    this.host.clearLastUsage();
    this.host.notifyStateChange();
    return account;
  }

  renameAccount(idOrAlias: string, newAlias: string): Account {
    const renamed = this.host.ports.renameAccount(idOrAlias, newAlias);
    this.host.notifyStateChange();
    return renamed;
  }

  async logoutAccount(idOrAlias: string, remove = true): Promise<void> {
    const target = this.host.ports.getAccount(idOrAlias);
    if (this.host.status().activeAccount?.id === target.id) this.sessionFastMode.clear();
    if (this.host.sessionSelection()?.accountId === target.id) this.host.setSessionSelection(null);
    if (this.host.currentSession()?.selection.accountId === target.id) {
      this.host.pauseActiveGoal('Account logged out.');
      this.host.clearSessionAuthorization();
      this.host.setCurrentSession(null);
      this.host.clearLastUsage();
    }
    try {
      await this.host.ports.logoutAccount(target.id, remove);
    } finally {
      this.host.notifyStateChange();
    }
  }

  async discoverModels(options?: {
    accountId?: string;
    offline?: boolean;
    all?: boolean;
    query?: string;
    capability?: keyof ModelInfo['capabilities'];
    signal?: AbortSignal;
  }) {
    const state = this.host.ports.settings.read();
    const accountId = options?.accountId ?? state.activeAccountId;
    if (!accountId) throw new CosmewError('AUTH');
    const account = this.host.ports.getAccount(accountId);
    const base = options?.offline
      ? {models: this.host.ports.cachedModels(account), stale: true, warning: 'Offline cache; availability unverified.'}
      : await this.host.ports.discoverModels(account, options?.signal);
    const selected = this.host.status().selection;
    let models = options?.all
      ? base.models
      : base.models.filter(m => isCodingModel(m, selected?.accountId === accountId ? selected.modelId : undefined));
    if (options?.query?.trim()) {
      const q = options.query.trim().toLowerCase();
      models = models.filter(m => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
    }
    if (options?.capability) {
      const cap = options.capability;
      models = models.filter(m => m.capabilities[cap] === 'supported');
    }
    this.host.notifyStateChange();
    return {...base, models, account};
  }

  /** Starts advisory work without blocking input/turns; consumers share its completion. */
  refreshModelMetadata(
    options: {accountId?: string; modelId?: string; effortOnly?: boolean; offline?: boolean} = {},
  ): Promise<void> | undefined {
    if (options.offline || !this.host.ports.refreshModelMetadata) return;
    try {
      const status = this.host.status();
      const accountId = options.accountId ?? status.activeAccount?.id;
      const modelId = options.modelId ?? status.selection?.modelId;
      if (!accountId || !modelId) return;
      const account = this.host.ports.getAccount(accountId);
      const model = this.host.ports.cachedModels(account).find(model => model.id === modelId);
      if (!model || model.reasoningEfforts?.length || model.capabilities.reasoning === 'unsupported') return;
      if (
        options.effortOnly &&
        !this.effort(accountId, model) &&
        !this.host.ports.settings.read().reasoningPreferences?.[accountId + ':' + modelId]
      )
        return;
      const key = accountId + ':' + modelId;
      if (this.metadataRefreshes.has(key)) return this.metadataRefreshes.get(key) ?? undefined;
      const refresh = this.host.ports.refreshModelMetadata(account, modelId);
      if (!refresh) return;
      const pending = refresh
        .catch(() => {})
        .finally(() => {
          this.metadataRefreshes.set(key, null);
          this.host.notifyStateChange();
        });
      this.metadataRefreshes.set(key, pending);
      return pending;
    } catch {
      // Advisory lookup must never prevent selecting or using an account.
      return;
    }
  }

  cachedModels(accountId?: string): ModelInfo[] {
    const state = this.host.ports.settings.read();
    const targetId = accountId ?? this.host.status().activeAccount?.id ?? state.activeAccountId;
    if (!targetId) return [];
    try {
      const account = this.host.ports.getAccount(targetId);
      return this.host.ports.cachedModels(account);
    } catch {
      return [];
    }
  }

  addManualModel(modelId: string, accountId?: string): ModelInfo {
    const state = this.host.ports.settings.read();
    const targetId = accountId ?? this.host.status().activeAccount?.id ?? state.activeAccountId;
    if (!targetId) throw new CosmewError('AUTH');
    const account = this.host.ports.getAccount(targetId);
    const model = this.host.ports.addManualModel(account, modelId);
    this.host.notifyStateChange();
    return model;
  }

  selectModel(
    modelId: string,
    options?: {accountId?: string; projectScoped?: boolean; scope?: 'session'; freshContext?: boolean},
  ): Selection {
    if (options?.scope !== undefined && options.scope !== 'session') throw new CosmewError('INVALID_INPUT');
    const state = this.host.ports.settings.read();
    const targetId = options?.accountId ?? this.host.status().activeAccount?.id ?? state.activeAccountId;
    if (!targetId) throw new CosmewError('AUTH');
    const account = this.host.ports.getAccount(targetId);
    if (account.status === 'logged-out') throw new CosmewError('AUTH');
    const models = this.host.ports.cachedModels(account);
    const model = models.find(m => m.id === modelId);
    if (!model) throw new CosmewError('NOT_FOUND');
    const currentSession = this.host.currentSession();
    const previousSelection = currentSession?.selection;
    if (this.host.isSending()) throw new CosmewError('POLICY');
    const changed = Boolean(
      currentSession && (previousSelection?.accountId !== account.id || previousSelection?.modelId !== model.id),
    );
    if (options?.freshContext) {
      const selection = this.host.ports.selectModel(
        account,
        model,
        options.projectScoped ? this.host.ports.workspace : undefined,
      );
      this.recordRecentModel(selection);
      this.host.clearSessionView();
      return selection;
    }
    const previousAccountId =
      previousSelection?.accountId ??
      this.host.sessionSelection()?.accountId ??
      this.host.status(options?.projectScoped).activeAccount?.id;
    const provider = state.providers.find(p => p.id === account.providerId);
    const resetFastMode = previousAccountId !== account.id || !supportsFastMode(provider, model.id);
    const fastModeKey = currentSession?.id ?? 'pending';
    if (options?.scope === 'session') {
      const selection = {accountId: account.id, modelId: model.id};
      if (currentSession && changed) {
        if (this.host.ports.setSessionSelection) {
          const updated = this.host.ports.setSessionSelection(currentSession.id, selection);
          this.host.setTransientSessionMode(updated.id, this.host.currentMode());
          this.host.clearSessionAuthorization();
          this.host.setCurrentSession({...updated, title: currentSession.title});
          this.host.clearLastUsage();
        } else if (this.host.ports.forkSession) {
          const fork = this.host.ports.forkSession(currentSession.id, selection);
          this.host.pauseActiveGoal('Session changed.');
          this.host.setTransientSessionMode(fork.id, this.host.currentMode());
          this.host.clearSessionAuthorization();
          this.host.setCurrentSession(fork);
          this.host.clearLastUsage();
        } else {
          throw new CosmewError('UNSUPPORTED');
        }
      }
      if (resetFastMode) this.sessionFastMode.delete(fastModeKey);
      this.host.setSessionSelection(this.host.currentSession() ? null : selection);
      this.host.notifyStateChange();
      return {...selection};
    }
    if (currentSession && changed && this.host.ports.setSessionSelection) {
      const targetSelection = {accountId: account.id, modelId: model.id};
      const sessionId = currentSession.id;
      const title = currentSession.title;
      const updated = this.host.ports.setSessionSelection(sessionId, targetSelection);
      let selection: Selection;
      try {
        selection = this.host.ports.selectModel(
          account,
          model,
          options?.projectScoped ? this.host.ports.workspace : undefined,
        );
      } catch (error) {
        try {
          this.host.ports.setSessionSelection(sessionId, previousSelection!);
        } catch {
          /* preserve primary error */
        }
        throw error;
      }
      if (resetFastMode) this.sessionFastMode.delete(fastModeKey);
      this.host.setSessionSelection(null);
      this.host.clearSessionAuthorization();
      this.host.setCurrentSession({...updated, title});
      this.host.clearLastUsage();
      this.recordRecentModel(selection);
      this.host.notifyStateChange();
      return selection;
    }
    this.host.setSessionSelection(null);
    const selection = this.host.ports.selectModel(
      account,
      model,
      options?.projectScoped ? this.host.ports.workspace : undefined,
    );
    if (resetFastMode) this.sessionFastMode.delete(fastModeKey);
    // Fallback for minimal embeddings without in-place session selection updates.
    if (
      previousSelection &&
      (previousSelection.accountId !== selection.accountId || previousSelection.modelId !== selection.modelId)
    ) {
      this.host.pauseActiveGoal('Model selection changed.');
      this.host.clearSessionAuthorization();
      this.host.setCurrentSession(null);
      this.host.clearLastUsage();
    }
    this.recordRecentModel(selection);
    this.host.notifyStateChange();
    return selection;
  }

  effort(accountId: string, model: ModelInfo): string | null {
    const key = `${this.host.currentSession()?.id ?? 'pending'}:${accountId}:${model.id}`;
    const override = this.sessionEfforts.get(key);
    if (override !== undefined) return override === 'default' ? (model.defaultReasoningEffort ?? null) : override;
    const stored = this.host.ports.settings.read().reasoningPreferences?.[accountId + ':' + model.id];
    return stored && model.reasoningEfforts?.includes(stored) ? stored : (model.defaultReasoningEffort ?? null);
  }

  fastModeFor(sessionId: string | undefined, provider: Provider | null, modelId: string | null): boolean {
    return supportsFastMode(provider, modelId) && (this.sessionFastMode.get(sessionId ?? 'pending') ?? false);
  }

  adoptPendingEffort(session: {id: string; selection: Selection}): void {
    const pendingKey = `pending:${session.selection.accountId}:${session.selection.modelId}`;
    const pendingEffort = this.sessionEfforts.get(pendingKey);
    if (pendingEffort !== undefined) {
      this.sessionEfforts.set(
        `${session.id}:${session.selection.accountId}:${session.selection.modelId}`,
        pendingEffort,
      );
      this.sessionEfforts.delete(pendingKey);
    }
  }

  adoptPendingFastMode(session: {id: string; selection: Selection}): void {
    const enabled = this.sessionFastMode.get('pending');
    if (enabled === undefined) return;
    const {activeAccount, activeProvider} = this.host.status();
    if (
      activeAccount?.id === session.selection.accountId &&
      supportsFastMode(activeProvider, session.selection.modelId)
    )
      this.sessionFastMode.set(session.id, enabled);
    this.sessionFastMode.delete('pending');
  }

  clearPendingFastMode(): void {
    this.sessionFastMode.delete('pending');
  }

  deleteSessionFastMode(sessionId: string): void {
    this.sessionFastMode.delete(sessionId);
  }

  clearAllSessionModelState(): void {
    this.sessionEfforts.clear();
    this.sessionFastMode.clear();
  }

  setFastMode(enabled: boolean): void {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    if (typeof enabled !== 'boolean') throw new CosmewError('INVALID_INPUT');
    if (enabled && !this.host.status().fastModeSupported) throw new CosmewError('UNSUPPORTED');
    this.sessionFastMode.set(this.host.currentSession()?.id ?? 'pending', enabled);
    this.host.notifyStateChange();
  }

  setReasoningEffort(value: string, options?: {scope: 'session'}): void {
    if (options?.scope !== undefined && options.scope !== 'session') throw new CosmewError('INVALID_INPUT');
    if (this.host.isSending()) throw new CosmewError('POLICY');
    const status = this.host.status();
    const model = status.activeModel;
    const account = status.activeAccount;
    if (!model || !account) throw new CosmewError('UNSUPPORTED');
    if (value !== 'default') {
      if (!model.reasoningEfforts?.length || model.capabilities.reasoning === 'unsupported') {
        const protocol = status.activeProvider?.protocol;
        if (
          protocol === 'anthropic' ||
          protocol === 'gemini' ||
          protocol === 'vertex' ||
          protocol === 'vertex-anthropic'
        )
          throw new CosmewError(
            'UNSUPPORTED',
            false,
            null,
            protocol === 'vertex-anthropic' ? 'anthropic' : protocol === 'vertex' ? 'gemini' : protocol,
            model.capabilities.reasoning === 'supported' ? 'mapping' : model.capabilities.reasoning,
          );
        throw new CosmewError('UNSUPPORTED', false, null, 'levels');
      }
      if (!model.reasoningEfforts.includes(value)) throw new CosmewError('INVALID_INPUT');
    }
    const sessionKey = `${this.host.currentSession()?.id ?? 'pending'}:${account.id}:${model.id}`;
    if (options?.scope === 'session') {
      this.sessionEfforts.set(sessionKey, value);
      this.host.notifyStateChange();
      return;
    }
    this.sessionEfforts.delete(sessionKey);
    this.host.ports.settings.update(settings => {
      settings.reasoningPreferences ??= {};
      const key = account.id + ':' + model.id;
      if (value === 'default') delete settings.reasoningPreferences[key];
      else settings.reasoningPreferences[key] = value;
    });
    this.host.notifyStateChange();
  }

  async switchAccount(
    reference: string,
    continueHistory = false,
    modelId?: string,
    signal?: AbortSignal,
  ): Promise<Account> {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    const accounts = this.listAccounts();
    const target = /^\d+$/.test(reference)
      ? accounts[Number(reference) - 1]
      : accounts.find(a => a.id === reference || a.alias === reference);
    if (!target) throw new CosmewError('NOT_FOUND');
    if (target.status === 'logged-out') throw new CosmewError('AUTH');
    const source = this.host.currentSession();
    const current = source?.selection ?? this.host.status().selection;
    if (
      (current?.accountId ?? this.host.status().activeAccount?.id) === target.id &&
      (!modelId || current?.modelId === modelId)
    )
      return target;
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const initialActiveId = this.host.status().activeAccount?.id;
    const initialSelection = JSON.stringify(this.host.status().selection);
    const catalog = await this.host.ports.discoverModels(target, signal);
    if (
      this.host.isSending() ||
      this.host.currentSession() !== source ||
      this.host.status().activeAccount?.id !== initialActiveId ||
      JSON.stringify(this.host.status().selection) !== initialSelection
    )
      throw new CosmewError('POLICY');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    if (catalog.stale) throw new CosmewError('TRANSPORT');
    const previousId = source?.selection.modelId ?? this.host.status().selection?.modelId;
    const model = modelId
      ? catalog.models.find(m => m.id === modelId)
      : (catalog.models.find(m => m.id === previousId) ??
        catalog.models.find(m => m.id === target.defaultModel) ??
        (!source ? catalog.models.find(m => isCodingModel(m)) : undefined));
    if (!model) throw new CosmewError('NOT_FOUND');
    const provider = this.host.ports.settings.read().providers.find(p => p.id === target.providerId);
    const selection = {accountId: target.id, modelId: model.id};
    if (continueHistory && source && this.host.ports.setSessionSelection) {
      const updated = this.host.ports.setSessionSelection(source.id, selection);
      try {
        this.host.ports.selectModel(target, model);
      } catch (error) {
        try {
          this.host.ports.setSessionSelection(source.id, source.selection);
        } catch {
          /* preserve primary error */
        }
        throw error;
      }
      this.host.setSessionSelection(null);
      this.host.clearSessionAuthorization();
      if (initialActiveId !== target.id) this.sessionFastMode.clear();
      else if (!supportsFastMode(provider, model.id)) this.sessionFastMode.delete(source.id);
      this.host.setCurrentSession({...updated, title: source.title});
      this.host.clearLastUsage();
      this.recordRecentModel(selection);
      this.host.emitReactiveEvent('idle', 'Account switched');
      this.host.notifyStateChange();
      return target;
    }
    if (continueHistory && source?.messages.length && !this.host.ports.forkSession)
      throw new CosmewError('UNSUPPORTED');
    const fork = continueHistory && source?.messages.length ? this.host.ports.forkSession!(source.id, selection) : null;
    try {
      if (fork) this.host.rememberSessionMode(fork.id, this.host.currentMode());
      this.host.ports.selectModel(target, model);
    } catch (error) {
      if (fork) {
        this.host.ports.deleteSession(fork.id);
        this.host.ports.settings.update(settings => {
          delete settings.sessionModes?.[fork.id];
        });
      }
      throw error;
    }
    this.host.pauseActiveGoal('Account switched.');
    this.host.setSessionSelection(null);
    this.host.clearSessionAuthorization();
    if (initialActiveId !== target.id) this.sessionFastMode.clear();
    else this.sessionFastMode.delete('pending');
    this.host.setCurrentSession(fork);
    this.host.clearLastUsage();
    this.recordRecentModel(selection);
    this.host.emitReactiveEvent('idle', 'Account switched');
    this.host.notifyStateChange();
    return target;
  }
}
