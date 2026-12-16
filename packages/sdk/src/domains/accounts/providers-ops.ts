import {
  CosmewError,
  type Integration,
  type ModelInfo,
  type Provider,
  type ProviderAuthChallenge,
  type ProviderAuthProgress,
} from '@cosmew/contracts';
import type {
  FetchCustomModelsInput,
  QuickConnectProviderInput,
  QuickConnectProviderResult,
} from '../types/client-types';
import {logoutAccount} from './accounts-ops';
import type {AccountsAndModelsHost, AccountsModelState} from './types';

export async function beginProviderAuth(
  host: AccountsAndModelsHost,
  providerId: string,
  methodId?: string,
  signal?: AbortSignal,
): Promise<ProviderAuthChallenge> {
  if (!host.ports.beginProviderAuth) throw new CosmewError('UNSUPPORTED');
  return host.ports.beginProviderAuth(providerId, methodId, signal);
}

export async function cancelProviderAuth(host: AccountsAndModelsHost, challengeId: string): Promise<void> {
  await host.ports.cancelProviderAuth?.(challengeId);
}

export function providerAuthProgress(host: AccountsAndModelsHost, challengeId: string): ProviderAuthProgress {
  if (!host.ports.providerAuthProgress) throw new CosmewError('UNSUPPORTED');
  return host.ports.providerAuthProgress(challengeId);
}

export function listIntegrations(host: AccountsAndModelsHost): Integration[] {
  return host.ports.listIntegrations?.() ?? [];
}

export function listProviders(host: AccountsAndModelsHost): Provider[] {
  return host.ports.listProviders();
}

export function listProviderPresets(host: AccountsAndModelsHost): Provider[] {
  return host.ports.listProviderPresets();
}

export function addProvider(host: AccountsAndModelsHost, provider: Provider): Provider {
  const added = host.ports.addProvider(provider);
  host.notifyStateChange();
  return added;
}

export function updateProvider(host: AccountsAndModelsHost, previousId: string, provider: Provider): Provider {
  if (host.isSending()) throw new CosmewError('POLICY');
  if (!host.ports.updateProvider) throw new CosmewError('UNSUPPORTED');
  const updated = host.ports.updateProvider(previousId, provider);
  host.notifyStateChange();
  return updated;
}

/** Trả về null khi cấu hình host chấp nhận provider tuỳ chỉnh này; ngược lại trả về lý do (ADR 0046). */
export function validateCustomProvider(host: AccountsAndModelsHost, provider: Provider): string | null {
  return host.ports.validateHostProvider?.(provider) ?? null;
}

export function removeProvider(host: AccountsAndModelsHost, id: string): void {
  host.ports.removeProvider(id);
  host.notifyStateChange();
}

/** Gỡ provider tuỳ chỉnh cùng mọi tài khoản đã nối và thông tin xác thực trong keyring hệ điều hành (ADR 0135). */
export async function removeCustomProvider(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  id: string,
): Promise<void> {
  if (host.isSending()) throw new CosmewError('POLICY');
  const provider = host.ports.listProviders().find(p => p.id === id);
  if (!provider || provider.source !== 'config') throw new CosmewError('NOT_FOUND');
  const owned = host.ports.listAccounts().filter(a => a.providerId === id);
  for (const account of owned) {
    await logoutAccount(host, state, account.id, true);
  }
  host.ports.removeProvider(id);
  host.notifyStateChange();
}

/** Tra cứu không tính phí `GET {base}/models` cho endpoint của provider tuỳ chỉnh (ADR 0135). */
export async function fetchCustomModels(
  host: AccountsAndModelsHost,
  input: FetchCustomModelsInput,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  if (!host.ports.fetchCustomModels) throw new CosmewError('UNSUPPORTED');
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  return host.ports.fetchCustomModels(input, signal);
}

export async function quickConnectProvider(
  host: AccountsAndModelsHost,
  state: AccountsModelState,
  input: QuickConnectProviderInput,
  signal?: AbortSignal,
): Promise<QuickConnectProviderResult> {
  if (host.isSending()) throw new CosmewError('POLICY');
  if (!host.ports.quickConnectProvider) throw new CosmewError('UNSUPPORTED');
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  const result = await host.ports.quickConnectProvider(input, signal);
  if (signal?.aborted) throw new CosmewError('CANCELLED');
  host.pauseActiveGoal('Account changed.');
  host.clearSessionAuthorization();
  state.sessionFastMode.clear();
  host.setCurrentSession(null);
  host.setSessionSelection(null);
  host.clearLastUsage();
  host.notifyAuthSuccess?.({
    id: `auth:${result.account.id}:${result.account.authGeneration ?? 1}`,
    sessionId: host.currentSession()?.id,
    body: `Authenticated ${result.account.alias} (${result.account.providerId})`,
  });
  host.notifyStateChange();
  return {
    ...result,
    summary: host.ports.sanitizeText(result.summary),
  };
}

export async function diagnoseConnection(
  host: AccountsAndModelsHost,
  signal?: AbortSignal,
  generate = false,
): Promise<string> {
  const status = host.status();
  const account = status.activeAccount;
  let configProblems = '';
  try {
    const problems = host.ports.hostConfigDiagnostics?.() ?? [];
    if (problems.length) configProblems = `\nHost config problems (~/.cosmew/config.toml): ${problems.join('; ')}`;
  } catch {
    /* chẩn đoán không được làm hỏng /doctor */
  }
  const appendDiagnostics = (base: string): string => {
    const lines: string[] = [];
    try {
      for (const line of host.ports.runtimeDiagnostics?.() ?? []) {
        const sanitized = host.ports.sanitizeText(line).trim();
        if (sanitized) lines.push(sanitized);
      }
    } catch {
      /* chẩn đoán runtime không được làm hỏng /doctor */
    }
    try {
      const usage = host.usage();
      const cacheRead = usage.cacheReadTokens ?? usage.last?.usage?.cacheReadTokens ?? null;
      const cacheWrite = usage.cacheWriteTokens ?? usage.last?.usage?.cacheWriteTokens ?? null;
      if (usage.inputTokens != null || cacheRead != null) {
        const hit =
          usage.inputTokens != null && usage.inputTokens > 0 && cacheRead != null
            ? ` (hit ${Math.round((cacheRead / usage.inputTokens) * 100)}%)`
            : '';
        lines.push(
          host.ports.sanitizeText(
            `Cache telemetry: input=${usage.inputTokens ?? 'n/a'}, cacheRead=${cacheRead ?? 'n/a'}, cacheWrite=${cacheWrite ?? 'n/a'}${hit}`,
          ),
        );
      }
    } catch {
      /* đo lường không được làm hỏng /doctor */
    }
    try {
      const opt = host.contextTokenOptimization();
      if (opt?.verdict && opt.verdict !== 'idle') {
        const net = opt.netSavedTokens >= 0 ? `+${opt.netSavedTokens}` : String(opt.netSavedTokens);
        const suffix = opt.reasons.length && opt.verdict !== 'healthy' ? ` — ${opt.reasons.join('; ')}` : '';
        lines.push(
          host.ports.sanitizeText(
            `Token optimization: ${opt.verdict} (saved=~${opt.grossSavedTokens}, refetch=~${opt.refetchTokens}, net=${net}, archiveRetrievals=${opt.archiveRetrievals}, rereads=${opt.rereadsAfterCompaction})${suffix}`,
          ),
        );
      }
    } catch {
      /* chẩn đoán tối ưu token không được làm hỏng /doctor */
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
  const result = await host.ports.validateAccount(target, signal, generate);
  host.notifyStateChange();
  return appendDiagnostics(
    `Connected: ${account.alias}; ${result.models} models; validated via ${result.validation}. Runtime and private settings loaded.${configProblems}`,
  );
}
