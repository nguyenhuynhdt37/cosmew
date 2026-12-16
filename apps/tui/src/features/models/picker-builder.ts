import {isCodingModel, type ModelInfo, type Provider} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {POPULAR_PROVIDER_PRIORITY} from '../connect/providers';
import {levelsFor, modelLimitsLabel, modelPriceLabel} from './logic';
import {SUGGESTED_PROVIDER_MODELS} from './suggested-models';
import type {BuildModelPickerOptions, BuiltModelPickerList, ModelPickerEntry} from './types';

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

function modelDescription(model: ModelInfo, language: UiLanguage, prefix?: string): string {
  const limits = modelLimitsLabel(model, false, language);
  const efforts = levelsFor(model).join(' · ');
  return (
    [prefix, modelPriceLabel(model.pricing, language), limits, efforts || undefined].filter(Boolean).join(' · ') ||
    (language === 'vi' ? 'mặc định của nhà cung cấp' : 'provider default')
  );
}

/**
 * Xây dựng danh sách `/model` thống nhất được gom nhóm theo kiểu OpenCode:
 * 1. Gần đây (các cặp tài khoản+model đã kết nối dùng gần nhất)
 * 2. Provider / tài khoản đã kết nối (tài khoản đang hoạt động đứng trước)
 * 3. Provider chưa kết nối (làm mờ, chọn sẽ mở `/login` cho provider đó)
 */
export function buildModelPickerItems(options: BuildModelPickerOptions): BuiltModelPickerList {
  const {
    accounts,
    providers,
    integrations,
    cachedModels,
    recentModels,
    activeSelection,
    activeAccountId,
    showAll,
    language = 'en',
  } = options;
  const t = (en: string, vi: string) => (language === 'vi' ? vi : en);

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

  // 1. Các model dùng gần đây (nhóm đầu, tối đa 5)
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
      group: t('Recent', 'Gần đây'),
      current: activeSelection?.accountId === account.id && activeSelection?.modelId === model.id,
      description: modelDescription(model, language, ownerLabel),
      keywords: `recent ${model.id} ${model.name} ${providerName} ${account.alias} ${account.providerId}`,
    });
  }

  // 2. Provider / tài khoản đã kết nối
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
        label: t('Load models', 'Tải danh sách mô hình'),
        group: groupLabel,
        description: t('Enter to refresh · Ctrl+A for a manual model ID', 'Enter tải lại · Ctrl+A nhập mã mô hình'),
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
        description: modelDescription(model, language),
        keywords: `${model.id} ${model.name} ${providerName} ${account.alias} ${account.providerId}`,
      });
    }
  }

  // 3. Provider chưa kết nối (làm mờ)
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
    const groupLabel = `${provider.name} (${t('not connected', 'chưa kết nối')})`;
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
          description: t('Sign in to connect', 'Đăng nhập để kết nối'),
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
        label: t(`Connect ${provider.name}`, `Kết nối ${provider.name}`),
        labelTone: 'dim',
        dim: true,
        group: groupLabel,
        description: t('Sign in to list models', 'Đăng nhập để xem danh sách mô hình'),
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
    label: t('+ Connect custom or other provider…', '+ Kết nối nhà cung cấp khác…'),
    group: t('Other', 'Khác'),
    description: t('Open provider setup and custom endpoints', 'Thiết lập nhà cung cấp hoặc điểm cuối API tùy chỉnh'),
    keywords: 'connect custom provider other endpoint login add',
  });

  return {items, hiddenNonCoding};
}
