import {
  CosmewError,
  attributeUsage,
  type Account,
  type ForkedPromptPrefix,
  type ModelInfo,
  type ModelPort,
  type PermissionMode,
  type PermissionRuleSet,
  type Selection,
} from '@cosmew/contracts';
import type {Conversation} from '@cosmew/core';
import type {AccountManager, HostModelRoutingConfig} from '@cosmew/models';
import type {FileMemories, SqliteConversations} from '@cosmew/persistence';
import {redactModel, type Redactor} from '@cosmew/security';
import {accountModelUsage} from '../../shared/usage-model';

export interface EphemeralTasksDeps {
  accounts: AccountManager;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  modelPort: (
    account: Account,
    selection: Selection,
    info: ModelInfo,
    forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>,
  ) => ModelPort;
  redactor: Redactor;
  conversations: SqliteConversations;
  assertSessionWorkspace: (id: string) => void;
  toolsEnabled: () => boolean;
  memoriesAutoExtract: boolean;
  memories: () => FileMemories;
  activeSessionId: () => string | undefined;
  activeConversations?: ReadonlyMap<string, Conversation>;
  getMode: () => 'chat' | 'plan' | 'review';
  getPermissionMode: () => PermissionMode;
  getPermissionRules?: () => PermissionRuleSet | undefined;
  currentModelRouting?: () => Omit<HostModelRoutingConfig, 'diagnostics'>;
  resolveSubagentModel?: (
    modelRef: string,
    defaultAccountId: string,
  ) => {selection: Selection; model: ModelInfo} | undefined;
}

export interface ResolvedModelTarget {
  account: Account;
  selection: Selection;
  info: ModelInfo;
}

export function isCancellationError(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(
    signal?.aborted ||
    (error instanceof CosmewError && error.code === 'CANCELLED') ||
    (error instanceof Error && error.name === 'AbortError'),
  );
}

export function resolveDistinctRoutedTarget(
  deps: Pick<EphemeralTasksDeps, 'accounts' | 'resolveSubagentModel'>,
  routedRef: string | undefined,
  primarySelection: Selection,
): ResolvedModelTarget | undefined {
  if (!routedRef || !deps.resolveSubagentModel) return undefined;
  const resolved = deps.resolveSubagentModel(routedRef, primarySelection.accountId);
  const isDistinct =
    resolved &&
    (resolved.selection.accountId !== primarySelection.accountId ||
      resolved.selection.modelId !== primarySelection.modelId);
  if (!isDistinct) return undefined;
  try {
    const candidate = deps.accounts.get(resolved.selection.accountId);
    if (candidate.status === 'logged-out') return undefined;
    return {account: candidate, selection: resolved.selection, info: resolved.model};
  } catch {
    return undefined;
  }
}

export function createUsageTrackedModel(
  deps: Pick<EphemeralTasksDeps, 'modelPort' | 'redactor' | 'conversations'>,
  sessionId: string | undefined,
  target: ResolvedModelTarget,
  forkedPrompt?: Pick<ForkedPromptPrefix, 'cacheKey' | 'usesReasoningEffort'>,
): ModelPort {
  const baseModel = redactModel(
    deps.modelPort(target.account, target.selection, target.info, forkedPrompt),
    deps.redactor,
  );
  if (!sessionId) return baseModel;
  return accountModelUsage(baseModel, usage =>
    deps.conversations.addUsage(
      sessionId,
      attributeUsage(usage, {
        sessionId,
        accountId: target.account.id,
        providerId: target.account.providerId,
        modelId: target.info.id,
      }),
    ),
  );
}
