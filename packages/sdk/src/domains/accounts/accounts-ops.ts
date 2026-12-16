import {CosmewError, isCodingModel, supportsFastMode, type Account} from '@cosmew/contracts';
import type {AccountVerification, ConnectAccountInput, VerifyAccountOptions} from '../types/client-types';
import {accountVerificationFailure} from '../types/helpers';
import {recordRecentModel} from './models-ops';
import type {AccountsAndModelsHost, AccountsModelState} from './types';

export function listAccounts(host: AccountsAndModelsHost): Account[] {
  return host.ports.listAccounts();
}

export async function connectAccount(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  input: ConnectAccountInput,
  signal?: AbortSignal,
): Promise<Account> {
  if (host.isSending()) throw new CosmewError('POLICY');
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  const existingProvider = host.ports.listProviders().find(p => p.id === input.providerId);
  if (!existingProvider) {
    const integrations = host.ports.listIntegrations?.() ?? [];
    const provider =
      host.ports.listProviderPresets().find(p => p.id === input.providerId) ??
      integrations.find(i => i.modelsDev && i.provider.id === input.providerId)?.provider;
    if (!provider) throw new CosmewError('NOT_FOUND');
    host.ports.addProvider(provider);
  }
  let account: Account | undefined;
  try {
    let credential = input.credential;
    let secret = input.secret;
    if (input.authChallengeId && host.ports.listProviders().find(p => p.id === input.providerId)?.auth === 'oauth') {
      if (!host.ports.completeOAuthSignIn || input.credential.kind !== 'keyring') throw new CosmewError('UNSUPPORTED');
      secret = await host.ports.completeOAuthSignIn(input.providerId, input.authChallengeId, signal);
    } else if (input.authChallengeId) {
      if (!host.ports.completeProviderAuth || !input.authorizationCode || input.credential.kind !== 'keyring')
        throw new CosmewError('UNSUPPORTED');
      secret = await host.ports.completeProviderAuth(
        input.providerId,
        input.authChallengeId,
        input.authorizationCode,
        signal,
      );
    }
    if (
      input.reauthenticateAccountId &&
      host.ports.getAccount(input.reauthenticateAccountId).providerId !== input.providerId
    )
      throw new CosmewError('POLICY');
    account = input.reauthenticateAccountId
      ? await host.ports.reauthenticateAccount(input.reauthenticateAccountId, credential, secret)
      : await host.ports.addAccount(input.providerId, input.alias, credential, secret);
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    if (input.manualModelId) host.ports.addManualModel(account, input.manualModelId);
    if (input.validate !== false) {
      await host.ports.validateAccount(
        host.ports.getAccount(account.id),
        signal,
        false,
        input.validate === 'non-billable',
      );
    }
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const refreshed = host.ports.getAccount(account.id);
    const currentSession = host.currentSession();
    // Kết nối lại mục tiêu chuyển đổi phải giữ nguyên hội thoại nguồn cho tới khi xác nhận tiếp tục.
    if (
      input.activate === false ||
      (input.reauthenticateAccountId && currentSession && currentSession.selection.accountId !== refreshed.id)
    ) {
      host.notifyAuthSuccess?.({
        id: `auth:${refreshed.id}:${refreshed.authGeneration ?? 1}`,
        sessionId: currentSession?.id,
        body: `Authenticated ${refreshed.alias} (${refreshed.providerId})`,
      });
      host.notifyStateChange();
      return refreshed;
    }
    host.ports.useAccount(refreshed.id);
    const models = host.ports.cachedModels(refreshed);
    const chosen =
      models.find(m => m.id === (input.manualModelId ?? refreshed.defaultModel)) ?? models.find(m => isCodingModel(m));
    if (chosen) {
      const selected = host.ports.selectModel(refreshed, chosen);
      recordRecentModel(host, selected);
    }
    host.pauseActiveGoal('Account changed.');
    host.clearSessionAuthorization();
    state.sessionFastMode.clear();
    host.setCurrentSession(null);
    host.setSessionSelection(null);
    host.clearLastUsage();
    host.notifyAuthSuccess?.({
      id: `auth:${refreshed.id}:${refreshed.authGeneration ?? 1}`,
      sessionId: currentSession?.id,
      body: `Authenticated ${refreshed.alias} (${refreshed.providerId})`,
    });
    host.notifyStateChange();
    return host.ports.getAccount(refreshed.id);
  } catch (error) {
    // Đăng nhập thất bại hoặc bị huỷ không được để lại thông tin xác thực còn dùng được.
    if (account) await host.ports.logoutAccount(account.id, !input.reauthenticateAccountId);
    if (account && host.sessionSelection()?.accountId === account.id) host.setSessionSelection(null);
    const currentSession = host.currentSession();
    if (account && currentSession?.selection.accountId === account.id) {
      host.pauseActiveGoal('Account logged out.');
      host.clearSessionAuthorization();
      state.sessionFastMode.delete(currentSession.id);
      host.setCurrentSession(null);
      host.clearLastUsage();
    }
    host.notifyStateChange();
    throw error;
  }
}

/** Dùng chung kết quả xác minh cho lựa chọn đang ghim và thử lại lỗi phục hồi được ở lần kiểm tra sau. */
export async function verifyAccount(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  signal?: AbortSignal,
  options?: VerifyAccountOptions,
): Promise<AccountVerification> {
  const {activeAccount: account, activeModel, selection} = host.status();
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
  if (options?.reuseRecent && activeModel && host.ports.hasRecentAccountVerification?.(identity))
    return {ok: true, cached: true};
  const key = JSON.stringify(identity);
  let pending = state.accountVerifications.get(key);
  if (!pending) {
    const deadline = AbortSignal.timeout(20_000);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    pending = Promise.resolve().then(async (): Promise<AccountVerification> => {
      try {
        if (requestSignal.aborted) return interrupted;
        await host.ports.validateAccount({...account, defaultModel: selection.modelId}, requestSignal, true);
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
        host.notifyStateChange();
      }
    });
    state.accountVerifications.set(key, pending);
  }

  const result = await pending;
  // Mô hình hoặc kết nối có thể tự phục hồi mà không cần đổi tài khoản hay lựa chọn.
  if (
    !result.ok &&
    (result.reason === 'model' || result.reason === 'network') &&
    state.accountVerifications.get(key) === pending
  )
    state.accountVerifications.delete(key);
  if (signal?.aborted) return interrupted;
  const current = host.status();
  if (!current.activeAccount || current.activeAccount.status === 'logged-out') return {ok: false, reason: 'no-account'};
  if (
    current.activeAccount.id !== account.id ||
    (current.activeAccount.authGeneration ?? 1) !== (account.authGeneration ?? 1) ||
    current.activeAccount.providerId !== account.providerId ||
    current.selection?.modelId !== selection.modelId
  )
    return {ok: false, reason: 'model'};
  return result;
}

export function useAccount(host: AccountsAndModelsHost, state: AccountsModelState, idOrAlias: string): Account {
  const target = host.ports.getAccount(idOrAlias);
  if (target.status === 'logged-out') throw new CosmewError('AUTH');
  if (host.status().activeAccount?.id === target.id) return target;
  if (host.isSending()) throw new CosmewError('POLICY');
  const account = host.ports.useAccount(idOrAlias);
  host.pauseActiveGoal('Account switched.');
  host.clearSessionAuthorization();
  state.sessionFastMode.clear();
  host.setCurrentSession(null);
  host.setSessionSelection(null);
  host.clearLastUsage();
  host.notifyStateChange();
  return account;
}

export function renameAccount(host: AccountsAndModelsHost, idOrAlias: string, newAlias: string): Account {
  const renamed = host.ports.renameAccount(idOrAlias, newAlias);
  host.notifyStateChange();
  return renamed;
}

export async function logoutAccount(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  idOrAlias: string,
  remove = true,
): Promise<void> {
  const target = host.ports.getAccount(idOrAlias);
  if (host.status().activeAccount?.id === target.id) state.sessionFastMode.clear();
  if (host.sessionSelection()?.accountId === target.id) host.setSessionSelection(null);
  if (host.currentSession()?.selection.accountId === target.id) {
    host.pauseActiveGoal('Account logged out.');
    host.clearSessionAuthorization();
    host.setCurrentSession(null);
    host.clearLastUsage();
  }
  try {
    await host.ports.logoutAccount(target.id, remove);
  } finally {
    host.notifyStateChange();
  }
}

export async function switchAccount(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  reference: string,
  continueHistory = false,
  modelId?: string,
  signal?: AbortSignal,
): Promise<Account> {
  if (host.isSending()) throw new CosmewError('POLICY');
  const accounts = listAccounts(host);
  const target = /^\d+$/.test(reference)
    ? accounts[Number(reference) - 1]
    : accounts.find(a => a.id === reference || a.alias === reference);
  if (!target) throw new CosmewError('NOT_FOUND');
  if (target.status === 'logged-out') throw new CosmewError('AUTH');
  const source = host.currentSession();
  const current = source?.selection ?? host.status().selection;
  if (
    (current?.accountId ?? host.status().activeAccount?.id) === target.id &&
    (!modelId || current?.modelId === modelId)
  )
    return target;
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  const initialActiveId = host.status().activeAccount?.id;
  const initialSelection = JSON.stringify(host.status().selection);
  const catalog = await host.ports.discoverModels(target, signal);
  if (
    host.isSending() ||
    host.currentSession() !== source ||
    host.status().activeAccount?.id !== initialActiveId ||
    JSON.stringify(host.status().selection) !== initialSelection
  )
    throw new CosmewError('POLICY');
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  if (catalog.stale) throw new CosmewError('TRANSPORT');
  const previousId = source?.selection.modelId ?? host.status().selection?.modelId;
  const model = modelId
    ? catalog.models.find(m => m.id === modelId)
    : (catalog.models.find(m => m.id === previousId) ??
      catalog.models.find(m => m.id === target.defaultModel) ??
      (!source ? catalog.models.find(m => isCodingModel(m)) : undefined));
  if (!model) throw new CosmewError('NOT_FOUND');
  const provider = host.ports.settings.read().providers.find(p => p.id === target.providerId);
  const selection = {accountId: target.id, modelId: model.id};
  if (continueHistory && source && host.ports.setSessionSelection) {
    const updated = host.ports.setSessionSelection(source.id, selection);
    try {
      host.ports.selectModel(target, model);
    } catch (error) {
      try {
        host.ports.setSessionSelection(source.id, source.selection);
      } catch {
        /* giữ nguyên lỗi chính */
      }
      throw error;
    }
    host.setSessionSelection(null);
    host.clearSessionAuthorization();
    if (initialActiveId !== target.id) state.sessionFastMode.clear();
    else if (!supportsFastMode(provider, model.id)) state.sessionFastMode.delete(source.id);
    host.setCurrentSession({...updated, title: source.title});
    host.clearLastUsage();
    recordRecentModel(host, selection);
    host.emitReactiveEvent('idle', 'Account switched');
    host.notifyStateChange();
    return target;
  }
  if (continueHistory && source?.messages.length && !host.ports.forkSession) throw new CosmewError('UNSUPPORTED');
  const fork = continueHistory && source?.messages.length ? host.ports.forkSession!(source.id, selection) : null;
  try {
    if (fork) host.rememberSessionMode(fork.id, host.currentMode());
    host.ports.selectModel(target, model);
  } catch (error) {
    if (fork) {
      host.ports.deleteSession(fork.id);
      host.ports.settings.update(settings => {
        delete settings.sessionModes?.[fork.id];
      });
    }
    throw error;
  }
  host.pauseActiveGoal('Account switched.');
  host.setSessionSelection(null);
  host.clearSessionAuthorization();
  if (initialActiveId !== target.id) state.sessionFastMode.clear();
  else state.sessionFastMode.delete('pending');
  host.setCurrentSession(fork);
  host.clearLastUsage();
  recordRecentModel(host, selection);
  host.emitReactiveEvent('idle', 'Account switched');
  host.notifyStateChange();
  return target;
}
