import {FutrynError} from '@cosmew/contracts';
import {waitForHeadlessMetadata} from '../../shared/headless';
import type {ExecClient, ExecOptions} from './types';

/** Pin --account / --model to this exec client/session only so concurrent runs never mutate global defaults. */
export function applyExecSelection(client: ExecClient, options: Pick<ExecOptions, 'account' | 'model'>): void {
  if (!options.account && !options.model) return;
  const status = client.status();
  let targetAccountId: string | undefined;
  let defaultModelForAccount: string | undefined;
  if (options.account) {
    const account = status.accounts.find(a => a.id === options.account || a.alias === options.account);
    if (!account) throw new FutrynError('NOT_FOUND');
    if (account.status === 'logged-out') throw new FutrynError('AUTH');
    targetAccountId = account.id;
    defaultModelForAccount =
      status.selection?.accountId === account.id ? status.selection.modelId : account.defaultModel;
  }
  const targetModel = options.model ?? defaultModelForAccount;
  if (!targetModel) throw new FutrynError('NOT_FOUND');
  client.selectModel(targetModel, {
    ...(targetAccountId ? {accountId: targetAccountId} : {}),
    scope: 'session',
  });
}

/** Resolve preferences through the selected model's SDK capabilities, with no persisted preference writes. */
export async function applyExecModelPreferences(
  client: Pick<ExecClient, 'refreshModelMetadata' | 'setReasoningEffort' | 'setFastMode'>,
  options: Pick<ExecOptions, 'effort' | 'fast'>,
  signal?: AbortSignal,
): Promise<void> {
  // Explicit levels need the model's supported effort list. The SDK refreshes only when
  // that list could be missing from the local catalog.
  if (signal?.aborted) throw new FutrynError('CANCELLED');
  if (options.effort !== undefined && options.effort !== 'default')
    await waitForHeadlessMetadata(client.refreshModelMetadata(), signal);
  if (signal?.aborted) throw new FutrynError('CANCELLED');
  if (options.effort !== undefined) client.setReasoningEffort(options.effort, {scope: 'session'});
  if (options.fast) client.setFastMode(true);
}

/** Switch the active exec session once to the configured fallback model (optional `<account|provider>:<model>` prefix). */
export function switchToFallbackModel(
  client: ExecClient,
  fallbackModel: string | undefined,
  errorCode: string,
  redact: (text: string) => string,
): boolean {
  const raw = fallbackModel?.trim();
  if (!raw) return false;
  const status = client.status();
  const currentSelection = status.selection;
  const activeAccounts = status.accounts.filter(a => a.status !== 'logged-out');
  const trySelect = (modelId: string, accountId: string | undefined): boolean => {
    const effectiveAccountId = accountId ?? status.activeAccount?.id;
    if (
      currentSelection &&
      currentSelection.modelId === modelId &&
      (!effectiveAccountId || currentSelection.accountId === effectiveAccountId)
    ) {
      return false;
    }
    try {
      client.selectModel(modelId, {
        ...(effectiveAccountId ? {accountId: effectiveAccountId} : {}),
        scope: 'session',
      });
      return true;
    } catch {
      return false;
    }
  };

  const colonIndex = raw.indexOf(':');
  let switched = false;
  if (colonIndex > 0 && colonIndex < raw.length - 1) {
    const prefix = raw.slice(0, colonIndex).trim();
    const candidateModel = raw.slice(colonIndex + 1).trim();
    if (prefix && candidateModel) {
      const byAliasOrId = activeAccounts.filter(a => a.alias === prefix || a.id === prefix);
      const byProvider = activeAccounts
        .filter(a => a.providerId === prefix && !byAliasOrId.includes(a))
        .sort((a, b) => Number(b.id === status.activeAccount?.id) - Number(a.id === status.activeAccount?.id));
      for (const candidate of [...byAliasOrId, ...byProvider]) {
        if (trySelect(candidateModel, candidate.id)) {
          switched = true;
          break;
        }
      }
    }
  }
  if (!switched) {
    switched = trySelect(raw, status.activeAccount?.id);
  }
  if (switched) {
    process.stderr.write(
      `Notice: primary model failed (${errorCode}); retrying once with fallback model ${redact(raw)}.\n`,
    );
  }
  return switched;
}
