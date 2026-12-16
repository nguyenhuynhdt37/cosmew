import {
  CosmewError,
  emptyImageModelStatus,
  isCodingModel,
  supportsFastMode,
  type ImageModelStatus,
  type ModelInfo,
  type Provider,
  type Selection,
} from '@cosmew/contracts';
import type {AccountsAndModelsHost, AccountsModelState} from './types';

export function recentModels(host: AccountsAndModelsHost): Selection[] {
  const state = host.ports.settings.read();
  const activeAccounts = new Set(state.accounts.filter(a => a.status !== 'logged-out').map(a => a.id));
  return (state.recentModels ?? []).filter(item => activeAccounts.has(item.accountId)).map(item => ({...item}));
}

export function recordRecentModel(host: AccountsAndModelsHost, selection: Selection): void {
  try {
    host.ports.settings.update(settings => {
      const next = [
        {accountId: selection.accountId, modelId: selection.modelId},
        ...(settings.recentModels ?? []).filter(
          item => !(item.accountId === selection.accountId && item.modelId === selection.modelId),
        ),
      ].slice(0, 10);
      settings.recentModels = next;
    });
  } catch {
    /* Danh sách gần đây chỉ mang tính tham khảo; không làm lỗi bước chọn mô hình nếu lưu thất bại. */
  }
}

export async function discoverModels(
  host: AccountsAndModelsHost,
  options?: {
    accountId?: string;
    offline?: boolean;
    all?: boolean;
    query?: string;
    capability?: keyof ModelInfo['capabilities'];
    signal?: AbortSignal;
  },
) {
  const state = host.ports.settings.read();
  const accountId = options?.accountId ?? state.activeAccountId;
  if (!accountId) throw new CosmewError('AUTH');
  const account = host.ports.getAccount(accountId);
  const base = options?.offline
    ? {models: host.ports.cachedModels(account), stale: true, warning: 'Offline cache; availability unverified.'}
    : await host.ports.discoverModels(account, options?.signal);
  const selected = host.status().selection;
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
  host.notifyStateChange();
  return {...base, models, account};
}

/** Khởi chạy tác vụ tham khảo không chặn đầu vào/turn; các bên tiêu thụ dùng chung kết quả. */
export function refreshModelMetadata(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  options: {accountId?: string; modelId?: string; effortOnly?: boolean; offline?: boolean} = {},
): Promise<void> | undefined {
  if (options.offline || !host.ports.refreshModelMetadata) return;
  try {
    const status = host.status();
    const accountId = options.accountId ?? status.activeAccount?.id;
    const modelId = options.modelId ?? status.selection?.modelId;
    if (!accountId || !modelId) return;
    const account = host.ports.getAccount(accountId);
    const model = host.ports.cachedModels(account).find(model => model.id === modelId);
    if (!model || model.reasoningEfforts?.length || model.capabilities.reasoning === 'unsupported') return;
    if (
      options.effortOnly &&
      !effort(host, state, accountId, model) &&
      !host.ports.settings.read().reasoningPreferences?.[accountId + ':' + modelId]
    )
      return;
    const key = accountId + ':' + modelId;
    if (state.metadataRefreshes.has(key)) return state.metadataRefreshes.get(key) ?? undefined;
    const refresh = host.ports.refreshModelMetadata(account, modelId);
    if (!refresh) return;
    const pending = refresh
      .catch(() => {})
      .finally(() => {
        state.metadataRefreshes.set(key, null);
        host.notifyStateChange();
      });
    state.metadataRefreshes.set(key, pending);
    return pending;
  } catch {
    // Tra cứu tham khảo không bao giờ được cản trở việc chọn hay sử dụng tài khoản.
    return;
  }
}

export function cachedModels(host: AccountsAndModelsHost, accountId?: string): ModelInfo[] {
  const settings = host.ports.settings.read();
  const targetId = accountId ?? host.status().activeAccount?.id ?? settings.activeAccountId;
  if (!targetId) return [];
  try {
    const account = host.ports.getAccount(targetId);
    return host.ports.cachedModels(account);
  } catch {
    return [];
  }
}

export function addManualModel(host: AccountsAndModelsHost, modelId: string, accountId?: string): ModelInfo {
  const settings = host.ports.settings.read();
  const targetId = accountId ?? host.status().activeAccount?.id ?? settings.activeAccountId;
  if (!targetId) throw new CosmewError('AUTH');
  const account = host.ports.getAccount(targetId);
  const model = host.ports.addManualModel(account, modelId);
  host.notifyStateChange();
  return model;
}

export function selectModel(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  modelId: string,
  options?: {accountId?: string; projectScoped?: boolean; scope?: 'session'; freshContext?: boolean},
): Selection {
  if (options?.scope !== undefined && options.scope !== 'session') throw new CosmewError('INVALID_INPUT');
  const settings = host.ports.settings.read();
  const targetId = options?.accountId ?? host.status().activeAccount?.id ?? settings.activeAccountId;
  if (!targetId) throw new CosmewError('AUTH');
  const account = host.ports.getAccount(targetId);
  if (account.status === 'logged-out') throw new CosmewError('AUTH');
  const models = host.ports.cachedModels(account);
  const model = models.find(m => m.id === modelId);
  if (!model) throw new CosmewError('NOT_FOUND');
  const currentSession = host.currentSession();
  const previousSelection = currentSession?.selection;
  if (host.isSending()) throw new CosmewError('POLICY');
  const changed = Boolean(
    currentSession && (previousSelection?.accountId !== account.id || previousSelection?.modelId !== model.id),
  );
  if (options?.freshContext) {
    const selection = host.ports.selectModel(account, model, options.projectScoped ? host.ports.workspace : undefined);
    recordRecentModel(host, selection);
    host.clearSessionView();
    return selection;
  }
  const previousAccountId =
    previousSelection?.accountId ??
    host.sessionSelection()?.accountId ??
    host.status(options?.projectScoped).activeAccount?.id;
  const provider = settings.providers.find(p => p.id === account.providerId);
  const resetFastMode = previousAccountId !== account.id || !supportsFastMode(provider, model.id);
  const fastModeKey = currentSession?.id ?? 'pending';
  if (options?.scope === 'session') {
    const selection = {accountId: account.id, modelId: model.id};
    if (currentSession && changed) {
      if (host.ports.setSessionSelection) {
        const updated = host.ports.setSessionSelection(currentSession.id, selection);
        host.setTransientSessionMode(updated.id, host.currentMode());
        host.clearSessionAuthorization();
        host.setCurrentSession({...updated, title: currentSession.title});
        host.clearLastUsage();
      } else if (host.ports.forkSession) {
        const fork = host.ports.forkSession(currentSession.id, selection);
        host.pauseActiveGoal('Session changed.');
        host.setTransientSessionMode(fork.id, host.currentMode());
        host.clearSessionAuthorization();
        host.setCurrentSession(fork);
        host.clearLastUsage();
      } else {
        throw new CosmewError('UNSUPPORTED');
      }
    }
    if (resetFastMode) state.sessionFastMode.delete(fastModeKey);
    host.setSessionSelection(host.currentSession() ? null : selection);
    host.notifyStateChange();
    return {...selection};
  }
  if (currentSession && changed && host.ports.setSessionSelection) {
    const targetSelection = {accountId: account.id, modelId: model.id};
    const sessionId = currentSession.id;
    const title = currentSession.title;
    const updated = host.ports.setSessionSelection(sessionId, targetSelection);
    let selection: Selection;
    try {
      selection = host.ports.selectModel(account, model, options?.projectScoped ? host.ports.workspace : undefined);
    } catch (error) {
      try {
        host.ports.setSessionSelection(sessionId, previousSelection!);
      } catch {
        /* giữ nguyên lỗi chính */
      }
      throw error;
    }
    if (resetFastMode) state.sessionFastMode.delete(fastModeKey);
    host.setSessionSelection(null);
    host.clearSessionAuthorization();
    host.setCurrentSession({...updated, title});
    host.clearLastUsage();
    recordRecentModel(host, selection);
    host.notifyStateChange();
    return selection;
  }
  host.setSessionSelection(null);
  const selection = host.ports.selectModel(account, model, options?.projectScoped ? host.ports.workspace : undefined);
  if (resetFastMode) state.sessionFastMode.delete(fastModeKey);
  // Fallback cho bản nhúng tối giản không có cơ chế cập nhật lựa chọn session tại chỗ.
  if (
    previousSelection &&
    (previousSelection.accountId !== selection.accountId || previousSelection.modelId !== selection.modelId)
  ) {
    host.pauseActiveGoal('Model selection changed.');
    host.clearSessionAuthorization();
    host.setCurrentSession(null);
    host.clearLastUsage();
  }
  recordRecentModel(host, selection);
  host.notifyStateChange();
  return selection;
}

export function imageModelStatus(host: AccountsAndModelsHost): ImageModelStatus {
  return host.ports.imageModels?.status() ?? emptyImageModelStatus();
}

export function selectImageModel(host: AccountsAndModelsHost, selection: Selection | null): ImageModelStatus {
  if (!host.ports.imageModels) return emptyImageModelStatus();
  const next = host.ports.imageModels.select(selection);
  host.notifyStateChange();
  return next;
}

export function effort(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  accountId: string,
  model: ModelInfo,
): string | null {
  const key = `${host.currentSession()?.id ?? 'pending'}:${accountId}:${model.id}`;
  const override = state.sessionEfforts.get(key);
  if (override !== undefined) return override === 'default' ? (model.defaultReasoningEffort ?? null) : override;
  const stored = host.ports.settings.read().reasoningPreferences?.[accountId + ':' + model.id];
  return stored && model.reasoningEfforts?.includes(stored) ? stored : (model.defaultReasoningEffort ?? null);
}

export function fastModeFor(
  state: AccountsModelState,
  sessionId: string | undefined,
  provider: Provider | null,
  modelId: string | null,
): boolean {
  return supportsFastMode(provider, modelId) && (state.sessionFastMode.get(sessionId ?? 'pending') ?? false);
}

export function adoptPendingEffort(state: AccountsModelState, session: {id: string; selection: Selection}): void {
  const pendingKey = `pending:${session.selection.accountId}:${session.selection.modelId}`;
  const pendingEffort = state.sessionEfforts.get(pendingKey);
  if (pendingEffort !== undefined) {
    state.sessionEfforts.set(
      `${session.id}:${session.selection.accountId}:${session.selection.modelId}`,
      pendingEffort,
    );
    state.sessionEfforts.delete(pendingKey);
  }
}

export function adoptPendingFastMode(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  session: {id: string; selection: Selection},
): void {
  const enabled = state.sessionFastMode.get('pending');
  if (enabled === undefined) return;
  const {activeAccount, activeProvider} = host.status();
  if (activeAccount?.id === session.selection.accountId && supportsFastMode(activeProvider, session.selection.modelId))
    state.sessionFastMode.set(session.id, enabled);
  state.sessionFastMode.delete('pending');
}

export function setFastMode(host: AccountsAndModelsHost, state: AccountsModelState, enabled: boolean): void {
  if (host.isSending()) throw new CosmewError('POLICY');
  if (typeof enabled !== 'boolean') throw new CosmewError('INVALID_INPUT');
  if (enabled && !host.status().fastModeSupported) throw new CosmewError('UNSUPPORTED');
  state.sessionFastMode.set(host.currentSession()?.id ?? 'pending', enabled);
  host.notifyStateChange();
}

export function setReasoningEffort(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  value: string,
  options?: {scope: 'session'},
): void {
  if (options?.scope !== undefined && options.scope !== 'session') throw new CosmewError('INVALID_INPUT');
  if (host.isSending()) throw new CosmewError('POLICY');
  const status = host.status();
  const model = status.activeModel;
  const account = status.activeAccount;
  if (!model || !account) throw new CosmewError('UNSUPPORTED');
  if (value !== 'default') {
    if (!model.reasoningEfforts?.length || model.capabilities.reasoning === 'unsupported') {
      const protocol = status.activeProvider?.protocol;
      if (protocol === 'anthropic' || protocol === 'gemini' || protocol === 'vertex' || protocol === 'vertex-anthropic')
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
  const sessionKey = `${host.currentSession()?.id ?? 'pending'}:${account.id}:${model.id}`;
  if (options?.scope === 'session') {
    state.sessionEfforts.set(sessionKey, value);
    host.notifyStateChange();
    return;
  }
  state.sessionEfforts.delete(sessionKey);
  host.ports.settings.update(settings => {
    settings.reasoningPreferences ??= {};
    const key = account.id + ':' + model.id;
    if (value === 'default') delete settings.reasoningPreferences[key];
    else settings.reasoningPreferences[key] = value;
  });
  host.notifyStateChange();
}
