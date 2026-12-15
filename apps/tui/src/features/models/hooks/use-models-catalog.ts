import {createMemo, type Accessor} from 'solid-js';
import type {Provider, Selection} from '@cosmew/contracts';
import type {CosmewClient, UiLanguage} from '@cosmew/sdk';
import type {StudioTabItem} from '../../../ui/layout/studio-chrome';
import {buildModelOverviewSegments, countAllModels} from '../list-model';
import {buildModelPickerItems} from '../picker-builder';
import type {EffortTarget, ModelPickerEntry, ModelsActiveTab, ModelsStudioTab, TranslateFn} from '../types';

export function useModelsCatalog(params: {
  client: CosmewClient;
  revision: Accessor<number>;
  t: TranslateFn;
  language: Accessor<UiLanguage>;
  accountIdProp: () => string | undefined;
  status: Accessor<{
    selection?: Selection | null;
    activeAccount?: {id: string} | null;
    activeModel?: {id: string} | null;
    reasoningEffort?: string | null;
  }>;
  tab: Accessor<ModelsActiveTab>;
  showAll: Accessor<boolean>;
  searchQuery: Accessor<string>;
  highlightId: Accessor<string | undefined>;
  effortTarget: Accessor<EffortTarget | null>;
}) {
  const {client, revision, t} = params;

  const accounts = createMemo(() => {
    revision();
    return client.listAccounts();
  });
  const providers = createMemo(() => {
    revision();
    return client.listProviders();
  });
  const integrations = createMemo(() => {
    revision();
    return client.listIntegrations();
  });

  const built = createMemo(() => {
    revision();
    return buildModelPickerItems({
      accounts: accounts(),
      providers: providers(),
      integrations: integrations(),
      cachedModels: id => client.cachedModels(id),
      recentModels: client.recentModels(),
      activeSelection: params.status().selection ?? null,
      activeAccountId: params.accountIdProp() ?? params.status().activeAccount?.id,
      showAll: params.showAll() || !!params.searchQuery(),
      language: params.language(),
    });
  });

  const items = createMemo(() => built().items);
  const hidden = createMemo(() => built().hiddenNonCoding);
  const recentItems = createMemo(() => items().filter(item => item.group === 'Recent'));
  const allModelCount = createMemo(() => countAllModels(items()));
  const activeTabItems = createMemo(() => (params.tab() === 'recent' ? recentItems() : items()));
  const isEmptyRecent = createMemo(() => params.tab() === 'recent' && recentItems().length === 0);
  const connectedAccountsCount = createMemo(
    () => accounts().filter(a => a.status !== 'logged-out' && a.status !== 'invalid').length,
  );
  const activeModelId = createMemo(() => params.status().activeModel?.id ?? params.status().selection?.modelId ?? '');

  const studioTabs = createMemo<readonly StudioTabItem<ModelsStudioTab>[]>(() => [
    {id: 'all', label: t('All Models', 'Tất cả mô hình'), compactLabel: t('All', 'Tất cả'), count: allModelCount()},
    {id: 'recent', label: t('Recent', 'Gần đây'), count: recentItems().length},
    {id: 'add', label: t('+ Add Model', '+ Thêm mô hình'), compactLabel: t('+ Add', '+ Thêm')},
  ]);

  const overviewSegments = createMemo(() =>
    buildModelOverviewSegments(params.status().reasoningEffort, connectedAccountsCount(), hidden()),
  );

  const highlightedEntry = createMemo<ModelPickerEntry | undefined>(() => {
    const list = activeTabItems();
    const id = params.highlightId();
    return (
      list.find(item => item.id === id) ??
      list.find(item => item.current) ??
      list.find(item => item.kind !== 'disconnected') ??
      list[0]
    );
  });

  const activeProviderFor = (providerId?: string): Provider | undefined => {
    if (!providerId) return undefined;
    return (
      providers().find(p => p.id === providerId) ?? integrations().find(i => i.provider.id === providerId)?.provider
    );
  };

  const highlightedModel = createMemo(() => highlightedEntry()?.model);
  const highlightedProvider = createMemo(() => activeProviderFor(highlightedEntry()?.providerId));
  const effortTargetProvider = createMemo(() => {
    const target = params.effortTarget();
    if (!target) return undefined;
    const acc = accounts().find(a => a.id === target.accountId);
    return activeProviderFor(acc?.providerId);
  });

  return {
    hidden,
    activeTabItems,
    isEmptyRecent,
    activeModelId,
    studioTabs,
    overviewSegments,
    highlightedEntry,
    activeProviderFor,
    highlightedModel,
    highlightedProvider,
    effortTargetProvider,
  };
}
