import {
  isCodingModel,
  type Account,
  type Integration,
  type ModelInfo,
  type Provider,
  type Selection,
} from '@cosmew/contracts';
import type {PickerItem} from '../../ui/list-picker-types';
import {POPULAR_PROVIDER_PRIORITY} from '../connect/logic';

export const levelsFor = (model?: ModelInfo | null) => model?.reasoningEfforts ?? [];

/** Cycle reasoning effort cleanly across ['default', ...levels] in either direction. */
export function stepEffort(levels: readonly string[], current: string | null | undefined, step: 1 | -1): string {
  const cycle = ['default', ...levels.filter(level => level !== 'default')];
  if (cycle.length <= 1) return 'default';
  const at = current ? cycle.indexOf(current) : 0;
  const index = at < 0 ? 0 : at;
  return cycle[(index + step + cycle.length) % cycle.length]!;
}

function formatModelLimit(tokens: number): string {
  if (tokens >= 1_000_000) {
    if (tokens === 1_048_576 || tokens === 1_000_000) return '1M';
    if (tokens === 2_097_152 || tokens === 2_000_000) return '2M';
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? String(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    if (tokens >= 4096 && tokens % 1024 === 0 && tokens % 1000 !== 0) return `${tokens / 1024}k`;
    if (tokens % 1000 === 0) return `${tokens / 1000}k`;
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}

export function modelLimitsLabel(model: ModelInfo, showUnknown = false): string {
  const parts: string[] = [];
  if (model.contextLimit) parts.push(`${formatModelLimit(model.contextLimit)} ctx`);
  else if (showUnknown) parts.push('context unknown');
  if (model.outputLimit) parts.push(`${formatModelLimit(model.outputLimit)} out`);
  const caps = (['tools', 'vision', 'reasoning'] as const).filter(cap => model.capabilities[cap] === 'supported');
  if (caps.length) parts.push(caps.join('/'));
  return parts.join(' · ');
}

export const effortNotice = (model?: ModelInfo | null, provider?: Provider | null): string => {
  return model?.reasoningEfforts?.length
    ? ''
    : `No effort levels known for ${model?.id ?? 'this model'}. Using the provider default. Declare them in ~/.cosmew/config.toml ([model_providers.${provider?.id ?? '<id>'}.reasoning...]).`;
};

export const hasBudgetHint = (model?: ModelInfo | null, provider?: Provider | null) =>
  (provider?.protocol === 'anthropic' ||
    provider?.protocol === 'gemini' ||
    provider?.protocol === 'vertex' ||
    provider?.protocol === 'vertex-anthropic') &&
  levelsFor(model).some(level => level !== 'none') &&
  model?.reasoningOptions?.budgetMin !== undefined &&
  !model.reasoningOptions.efforts;

/**
 * Advisory catalog preview for built-in providers that are not yet connected (ADR 0135).
 * Used only to display selectable provider+model entries in `/model` before sign-in; never claims
 * model capabilities or limits (preserving ADR 0078).
 */
export const SUGGESTED_PROVIDER_MODELS: Readonly<Record<string, readonly {id: string; name: string}[]>> = {
  openai: [
    {id: 'gpt-5.4', name: 'GPT-5.4'},
    {id: 'gpt-5.4-mini', name: 'GPT-5.4 mini'},
    {id: 'o3', name: 'o3'},
  ],
  anthropic: [
    {id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5'},
    {id: 'claude-opus-4-5', name: 'Claude Opus 4.5'},
    {id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5'},
  ],
  gemini: [
    {id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro'},
    {id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash'},
  ],
  openrouter: [
    {id: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5 (OpenRouter)'},
    {id: 'openai/gpt-5.4', name: 'GPT-5.4 (OpenRouter)'},
    {id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro (OpenRouter)'},
  ],
  deepseek: [
    {id: 'deepseek-chat', name: 'DeepSeek Chat'},
    {id: 'deepseek-reasoner', name: 'DeepSeek Reasoner'},
  ],
  xai: [
    {id: 'grok-4', name: 'Grok 4'},
    {id: 'grok-code-fast-1', name: 'Grok Code Fast 1'},
  ],
  ollama: [
    {id: 'qwen2.5-coder', name: 'Qwen 2.5 Coder'},
    {id: 'llama3.3', name: 'Llama 3.3'},
  ],
  'chatgpt-api': [
    {id: 'gpt-5.4', name: 'GPT-5.4'},
    {id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex'},
  ],
};

export interface ModelPickerEntry extends PickerItem {
  kind: 'recent' | 'connected' | 'disconnected' | 'connect';
  providerId: string;
  providerName: string;
  accountId?: string;
  accountAlias?: string;
  modelId?: string;
  model?: ModelInfo;
}

export interface BuildModelPickerOptions {
  accounts: readonly Account[];
  providers: readonly Provider[];
  integrations: readonly Integration[];
  cachedModels: (accountId: string) => readonly ModelInfo[];
  recentModels: readonly Selection[];
  activeSelection: Selection | null;
  activeAccountId?: string | null;
  showAll: boolean;
}

export interface BuiltModelPickerList {
  items: ModelPickerEntry[];
  hiddenNonCoding: number;
}

function syntheticModel(id: string): ModelInfo {
  return {
    id,
    name: id,
    capabilities: {text: 'unknown', tools: 'unknown', streaming: 'unknown', vision: 'unknown', reasoning: 'unknown'},
    contextLimit: null,
    outputLimit: null,
    pricing: null,
    source: 'manual',
    manualOrigin: 'provider-config',
    fetchedAt: new Date(0).toISOString(),
    metadataSource: null,
    metadataFetchedAt: null,
  };
}

function modelPriceLabel(pricing: ModelInfo['pricing']): string | undefined {
  if (!pricing) return undefined;
  const {inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion} = pricing;
  if ([inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion].every(rate => !rate))
    return 'Free';
  const dollars = (rate: number) => (rate > 0 && rate < 0.01 ? String(rate) : String(Number(rate.toFixed(2))));
  return `$${dollars(inputPerMillion)}/$${dollars(outputPerMillion)} per 1M`;
}

function modelDescription(model: ModelInfo, prefix?: string): string {
  const limits = modelLimitsLabel(model);
  const efforts = levelsFor(model).join(' · ');
  return (
    [prefix, modelPriceLabel(model.pricing), limits, efforts || undefined].filter(Boolean).join(' · ') ||
    'provider default'
  );
}

/**
 * Build the unified `/model` list grouped like OpenCode:
 * 1. Recent (most recently used connected account+model pairs)
 * 2. Connected providers / accounts (active account first)
 * 3. Not-connected providers (dimmed, selecting opens `/login` for that provider)
 */
export function buildModelPickerItems(options: BuildModelPickerOptions): BuiltModelPickerList {
  const {accounts, providers, integrations, cachedModels, recentModels, activeSelection, activeAccountId, showAll} =
    options;

  const providerById = new Map<string, Provider>();
  for (const integration of integrations) providerById.set(integration.provider.id, integration.provider);
  for (const provider of providers) providerById.set(provider.id, provider);

  const connectedAccounts = accounts
    .filter(a => a.status !== 'logged-out' && a.status !== 'invalid')
    .sort((a, b) => {
      if (a.id === activeAccountId && b.id !== activeAccountId) return -1;
      if (b.id === activeAccountId && a.id !== activeAccountId) return 1;
      const pA = providerById.get(a.providerId)?.name ?? a.providerId;
      const pB = providerById.get(b.providerId)?.name ?? b.providerId;
      return pA.localeCompare(pB) || a.alias.localeCompare(b.alias);
    });

  const accountsPerProvider = new Map<string, number>();
  for (const account of connectedAccounts) {
    accountsPerProvider.set(account.providerId, (accountsPerProvider.get(account.providerId) ?? 0) + 1);
  }

  const modelsByAccount = new Map<string, ModelInfo[]>();
  let hiddenNonCoding = 0;

  for (const account of connectedAccounts) {
    const provider = providerById.get(account.providerId);
    const raw = [...cachedModels(account.id)];
    const seenIds = new Set(raw.map(m => m.id));
    for (const declared of provider?.models ?? []) {
      if (!seenIds.has(declared)) {
        seenIds.add(declared);
        raw.push(syntheticModel(declared));
      }
    }
    const selectedForAccount = activeSelection?.accountId === account.id ? activeSelection.modelId : undefined;
    const coding = raw.filter(m => isCodingModel(m, selectedForAccount));
    hiddenNonCoding += raw.length - coding.length;
    modelsByAccount.set(account.id, showAll ? raw : coding);
  }

  const items: ModelPickerEntry[] = [];
  const recentKeys = new Set<string>();

  // 1. Recent models (top group, up to 5)
  for (const recent of recentModels) {
    if (recentKeys.size >= 5) break;
    const account = connectedAccounts.find(a => a.id === recent.accountId);
    if (!account) continue;
    const list = modelsByAccount.get(account.id) ?? [];
    const model = list.find(m => m.id === recent.modelId);
    if (!model) continue;
    const key = `${account.id}:${model.id}`;
    if (recentKeys.has(key)) continue;
    recentKeys.add(key);
    const provider = providerById.get(account.providerId);
    const providerName = provider?.name ?? account.providerId;
    const ownerLabel =
      (accountsPerProvider.get(account.providerId) ?? 0) > 1 ? `${providerName} · ${account.alias}` : providerName;
    items.push({
      id: `recent:${account.id}:${model.id}`,
      kind: 'recent',
      providerId: account.providerId,
      providerName,
      accountId: account.id,
      accountAlias: account.alias,
      modelId: model.id,
      model,
      label: model.id,
      group: 'Recent',
      current: activeSelection?.accountId === account.id && activeSelection?.modelId === model.id,
      description: modelDescription(model, ownerLabel),
      keywords: `recent ${model.id} ${model.name} ${providerName} ${account.alias} ${account.providerId}`,
    });
  }

  // 2. Connected providers / accounts
  for (const account of connectedAccounts) {
    const provider = providerById.get(account.providerId);
    const providerName = provider?.name ?? account.providerId;
    const groupLabel =
      (accountsPerProvider.get(account.providerId) ?? 0) > 1 ? `${providerName} · ${account.alias}` : providerName;
    const list = modelsByAccount.get(account.id) ?? [];
    if (!list.length) {
      items.push({
        id: `discover:${account.id}`,
        kind: 'connected',
        providerId: account.providerId,
        providerName,
        accountId: account.id,
        accountAlias: account.alias,
        label: 'Load models',
        group: groupLabel,
        description: 'Enter to refresh · Ctrl+A for a manual model ID',
        keywords: `${providerName} ${account.alias} ${account.providerId}`,
      });
    }
    for (const model of list) {
      items.push({
        id: `connected:${account.id}:${model.id}`,
        kind: 'connected',
        providerId: account.providerId,
        providerName,
        accountId: account.id,
        accountAlias: account.alias,
        modelId: model.id,
        model,
        label: model.id,
        group: groupLabel,
        current: activeSelection?.accountId === account.id && activeSelection?.modelId === model.id,
        description: modelDescription(model),
        keywords: `${model.id} ${model.name} ${providerName} ${account.alias} ${account.providerId}`,
      });
    }
  }

  // 3. Not-connected providers (dimmed)
  const connectedProviderIds = new Set(connectedAccounts.map(a => a.providerId));
  const disconnectedIntegrations = [...integrations]
    .filter(integration => {
      const ids = integration.providerIds ?? [integration.provider.id];
      return !ids.some(id => connectedProviderIds.has(id));
    })
    .sort((a, b) => {
      const aPop = POPULAR_PROVIDER_PRIORITY[a.provider.id];
      const bPop = POPULAR_PROVIDER_PRIORITY[b.provider.id];
      if (aPop !== undefined && bPop !== undefined) return aPop - bPop;
      if (aPop !== undefined) return -1;
      if (bPop !== undefined) return 1;
      return a.provider.name.localeCompare(b.provider.name);
    });

  for (const integration of disconnectedIntegrations) {
    const provider = integration.provider;
    const groupLabel = `${provider.name} (not connected)`;
    const declaredModels = provider.models?.length
      ? provider.models.map(id => ({id, name: id}))
      : (SUGGESTED_PROVIDER_MODELS[provider.id] ?? []);

    if (declaredModels.length > 0) {
      for (const candidate of declaredModels) {
        items.push({
          id: `disconnected:${provider.id}:${candidate.id}`,
          kind: 'disconnected',
          providerId: provider.id,
          providerName: provider.name,
          modelId: candidate.id,
          label: candidate.id,
          labelTone: 'dim',
          dim: true,
          group: groupLabel,
          description: 'Sign in to connect',
          descriptionTone: 'dim',
          keywords: `${candidate.id} ${candidate.name} ${provider.name} ${provider.id} connect login`,
        });
      }
    } else {
      items.push({
        id: `disconnected:${provider.id}:__connect`,
        kind: 'disconnected',
        providerId: provider.id,
        providerName: provider.name,
        label: `Connect ${provider.name}`,
        labelTone: 'dim',
        dim: true,
        group: groupLabel,
        description: 'Sign in to list models',
        descriptionTone: 'dim',
        keywords: `${provider.name} ${provider.id} connect login`,
      });
    }
  }

  items.push({
    id: 'connect:other',
    kind: 'connect',
    providerId: '',
    providerName: 'Other',
    label: '+ Connect custom or other provider…',
    group: 'Other',
    description: 'Open provider setup and custom endpoints',
    keywords: 'connect custom provider other endpoint login add',
  });

  return {items, hiddenNonCoding};
}
