import type {Account, ModelInfo, Selection} from '@cosmew/contracts';
import {AccountManager, ModelCatalog, ProviderRegistry} from '@cosmew/models';
import type {SqliteSettings} from '@cosmew/persistence';

export const OPENROUTER_API = 'https://openrouter.ai/api/v1';

/** Giao thức truyền tương thích không định danh được model nguồn. Các alias chưa rõ vẫn giữ apply_patch. */
export function offersApplyPatch(modelId: string): boolean {
  const name = modelId
    .slice(modelId.lastIndexOf('/') + 1)
    .replace(/^(?:(?:us|eu|apac|global)\.)?(?:anthropic|amazon|meta|mistral|deepseek|cohere)\./i, '');
  return !/^(?:claude|gemini|gemma\d*|deepseek|qwen\d*|qwq|llama\d*|grok|mistral|mixtral|ministral|codestral|devstral|glm|kimi|moonshot|abab|minimax|nova|command-[ra]|nemotron|phi\d*)(?:[-.:]|$)/i.test(
    name,
  );
}

export function resolveSubagentModelSelection(
  deps: {
    settings: SqliteSettings;
    registry: ProviderRegistry;
    accounts: AccountManager;
    catalog: (account: Account) => ModelCatalog;
  },
  modelRef: string,
  defaultAccountId: string,
): {selection: Selection; model: ModelInfo} | undefined {
  const ref = modelRef.trim();
  if (!ref) return undefined;
  const signedInAccounts = deps.settings.read().accounts.filter(account => account.status !== 'logged-out');
  const cachedForAccount = (account: Account): ModelInfo[] => {
    try {
      const includeConfigured = deps.registry.get(account.providerId)?.source === 'config';
      return deps.catalog(account).cached(includeConfigured);
    } catch {
      return [];
    }
  };
  const colonIdx = ref.indexOf(':');
  if (colonIdx > 0) {
    const prefix = ref.slice(0, colonIdx).trim();
    const targetModelId = ref.slice(colonIdx + 1).trim();
    if (prefix && targetModelId) {
      const matchedAccounts = signedInAccounts.filter(
        account => account.id === prefix || account.alias === prefix || account.providerId === prefix,
      );
      for (const matchedAccount of matchedAccounts) {
        const model = cachedForAccount(matchedAccount).find(item => item.id === targetModelId);
        if (model) return {selection: {accountId: matchedAccount.id, modelId: model.id}, model};
      }
    }
  }
  try {
    const defaultAccount = deps.accounts.get(defaultAccountId);
    if (defaultAccount.status !== 'logged-out') {
      const onDefault = cachedForAccount(defaultAccount).find(item => item.id === ref);
      if (onDefault) return {selection: {accountId: defaultAccount.id, modelId: onDefault.id}, model: onDefault};
    }
  } catch {
    /* fallback sang các tài khoản đã đăng nhập khác */
  }
  for (const account of signedInAccounts) {
    if (account.id === defaultAccountId) continue;
    const found = cachedForAccount(account).find(item => item.id === ref);
    if (found) return {selection: {accountId: account.id, modelId: found.id}, model: found};
  }
  return undefined;
}
