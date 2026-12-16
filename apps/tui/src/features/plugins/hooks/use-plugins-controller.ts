import {createEffect, createMemo, createSignal, onCleanup, untrack} from 'solid-js';
import type {PluginCatalogItem, PluginSnapshot} from '@cosmew/contracts';
import {useClient} from '../../../contexts/client';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {createDialogStack} from '../../../ui/dialog/dialog-stack';
import {useDialogFullScreen, useDialogRows} from '../../../ui/dialog/dialog-layout';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {useDialogRefresh, useDialogSize} from '../../../ui/dialog/picker-dialog';
import {buildBrowseSelectOptions} from '../model/browse-catalog';
import {
  buildBrowseStarterOptions,
  buildCatalogItemsFromMarketplaces,
  buildVisiblePluginTabs,
  collectInstalledIds,
  mergePluginCatalogItems,
  resolveInitialPluginTab,
} from '../model/browse-starters';
import {buildInstalledPluginOptions} from '../model/detail-model';
import {buildMarketplaceSelectOptions} from '../model/marketplace-model';
import {usePluginActionRunner} from '../model/plugin-action-runner';
import type {PluginDialogModal, PluginsDialogProps, VisiblePluginTab} from '../types';
import {buildPluginImportOptions} from '../model/import-model';
import {usePluginImportSources} from './use-plugin-import-sources';

export function usePluginsController(props: PluginsDialogProps) {
  const client = useClient();
  const translate = useTranslateText();
  const {language} = useUiLanguage();
  const overlay = useOverlay();
  const {revision, refresh} = useDialogRefresh();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  let mounted = true;
  let recommendedController: AbortController | undefined;
  onCleanup(() => {
    mounted = false;
    recommendedController?.abort();
    props.onFullscreenChange?.(false);
    props.onSubflowChange?.(false);
  });

  const [latestSnapshot, setLatestSnapshot] = createSignal<PluginSnapshot | null>(null);
  let lastRevision = untrack(revision);

  const snapshot = createMemo<PluginSnapshot>(() => {
    const rev = revision();
    const live = client.plugins();
    if (rev !== lastRevision) {
      lastRevision = rev;
      return live;
    }
    return latestSnapshot() ?? live;
  });

  const plugins = () => snapshot().plugins;
  const marketplaces = () => snapshot().marketplaces ?? [];
  const registeredMarketplaceNames = createMemo(() => new Set(marketplaces().map(m => m.name)));
  const installedIds = createMemo(() => collectInstalledIds(plugins()));

  const initialQuery = props.initialBrowseQuery?.trim() ?? '';
  const initialSnapshot = client.plugins();
  const [tab, setTab] = createSignal<VisiblePluginTab>(
    resolveInitialPluginTab(props.initialTab, initialQuery, initialSnapshot),
  );
  const modalStack = createDialogStack<PluginDialogModal | null>(null);
  if (props.initialTab === 'Install' && initialSnapshot.supported) {
    modalStack.push({kind: 'install-spec'});
  }
  const modal = modalStack.current;

  const runner = usePluginActionRunner({
    getModalStack: modalStack.stack,
    setLatestSnapshot,
    refresh,
  });

  // Truy vấn tìm kiếm riêng theo từng tab để chuyển tab hoặc quay lại vẫn giữ nguyên ngữ cảnh.
  const [installedQuery, setInstalledQuery] = createSignal('');
  const [browseQuery, setBrowseQuery] = createSignal(initialQuery);
  const [importQuery, setImportQuery] = createSignal('');
  const [marketplacesQuery, setMarketplacesQuery] = createSignal('');

  // Trạng thái duyệt catalog (274+ plugin gợi ý + các marketplace đã đăng ký).
  const [browseMarketplace, setBrowseMarketplace] = createSignal<string>('All');
  const [recommendedEntries, setRecommendedEntries] = createSignal<PluginCatalogItem[]>([]);
  const [recommendedLoaded, setRecommendedLoaded] = createSignal(false);
  const [browseLoading, setBrowseLoading] = createSignal(false);

  // Khám phá nguồn nhập chạy nền (chạy một lần khi được hỗ trợ, không bao giờ chặn UI).
  const importScan = usePluginImportSources({
    supported: () => snapshot().supported,
    installedIds,
    registeredMarketplaces: registeredMarketplaceNames,
  });

  let recommendedInFlight = false;
  let lastRecommendedAttemptTab: VisiblePluginTab | undefined;
  const loadRecommendedCatalog = (force = false) => {
    if (!snapshot().supported) return;
    if (!force && (recommendedLoaded() || recommendedInFlight)) return;
    recommendedController?.abort();
    const controller = new AbortController();
    recommendedController = controller;
    recommendedInFlight = true;
    setBrowseLoading(true);
    void client
      .managePlugin({type: 'recommended'}, controller.signal)
      .then(res => {
        if (!mounted || controller.signal.aborted) return;
        if (res.ok && Array.isArray(res.entries)) {
          setRecommendedEntries(res.entries);
          setRecommendedLoaded(true);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (recommendedController === controller) {
          recommendedInFlight = false;
          if (mounted && !controller.signal.aborted) setBrowseLoading(false);
        }
      });
  };

  const isSupported = createMemo(() => snapshot().supported);
  createEffect(() => {
    const supported = isSupported();
    const currentTab = tab();
    if (!supported) {
      lastRecommendedAttemptTab = undefined;
      return;
    }
    if (recommendedLoaded()) return;
    if (
      lastRecommendedAttemptTab === undefined ||
      (currentTab === 'Browse' && lastRecommendedAttemptTab !== 'Browse')
    ) {
      lastRecommendedAttemptTab = currentTab;
      loadRecommendedCatalog(false);
    } else if (currentTab !== 'Browse') {
      lastRecommendedAttemptTab = currentTab;
    }
  });

  const pushModal = (next: PluginDialogModal) => {
    runner.setModalError(undefined);
    modalStack.push(next);
  };
  const replaceModal = (next: PluginDialogModal) => {
    runner.setModalError(undefined);
    modalStack.replace(next);
  };
  const popModal = () => {
    runner.setModalError(undefined);
    modalStack.pop();
  };
  const resetModals = () => {
    runner.setModalError(undefined);
    modalStack.reset(null);
  };

  const activeTabQuery = () => {
    const current = tab();
    if (current === 'Installed') return installedQuery();
    if (current === 'Browse') return browseQuery();
    if (current === 'Import') return importQuery();
    return marketplacesQuery();
  };

  createEffect(() => {
    props.onFullscreenChange?.(modal() !== null);
  });
  createEffect(() => {
    props.onSubflowChange?.(Boolean(runner.task.busy() || modal() !== null || activeTabQuery().length > 0));
  });

  const switchTab = (next: VisiblePluginTab) => {
    if (runner.task.busy() || modal() !== null || !snapshot().supported) return;
    runner.setNotice(undefined);
    if (next === 'Browse') {
      const mkt = browseMarketplace();
      if (mkt !== 'All' && !marketplaces().some(m => m.name === mkt)) setBrowseMarketplace('All');
    } else if (next === 'Import') {
      importScan.rescan();
    }
    setTab(next);
  };

  const allCatalogItems = createMemo<PluginCatalogItem[]>(() =>
    mergePluginCatalogItems(buildCatalogItemsFromMarketplaces(marketplaces(), 'All'), recommendedEntries(), 'All'),
  );

  const activeBrowseItems = createMemo<PluginCatalogItem[]>(() => {
    const mktFilter = browseMarketplace();
    const validFilter = mktFilter === 'All' || marketplaces().some(m => m.name === mktFilter) ? mktFilter : 'All';
    return mergePluginCatalogItems(
      buildCatalogItemsFromMarketplaces(marketplaces(), validFilter),
      recommendedEntries(),
      validFilter,
    );
  });

  const browseTabCount = createMemo(() => {
    const merged = allCatalogItems().length;
    return merged > 0 ? merged : marketplaces().reduce((sum, m) => sum + m.plugins.length, 0);
  });

  const visibleTabs = createMemo(() =>
    buildVisiblePluginTabs({
      installedCount: plugins().length,
      browseTabCount: browseTabCount(),
      recommendedLoaded: recommendedLoaded(),
      importScannedOnce: importScan.scannedOnce(),
      newPluginCount: importScan.newPluginCount(),
      marketplacesCount: marketplaces().length,
      translate,
    }),
  );

  const installedBuilt = createMemo(() => buildInstalledPluginOptions(plugins(), translate));

  const browseBuilt = createMemo(() =>
    buildBrowseSelectOptions({
      items: activeBrowseItems(),
      installedIds: installedIds(),
      installingSpec: runner.installingSpec(),
      groupByCategory: true,
      translate,
    }),
  );

  const browseOptions = createMemo<OpenDialogSelectOption<string>[]>(() =>
    activeBrowseItems().length > 0
      ? browseBuilt().options
      : browseLoading()
        ? []
        : buildBrowseStarterOptions(translate),
  );

  const importBuilt = createMemo(() =>
    buildPluginImportOptions({
      sources: importScan.sources(),
      importingKey: runner.importingKey(),
      translate,
    }),
  );

  const marketplacesBuilt = createMemo(() => buildMarketplaceSelectOptions(marketplaces(), installedIds(), translate));

  const effectiveWidth = () => (props.embedded && modal() === null ? Math.max(20, size.width - 4) : size.width);
  const findPluginById = (id: string) => plugins().find(p => p.id === id);
  const findMarketplaceByName = (name: string) => marketplaces().find(m => m.name === name);
  const mainActive = () => modal() === null && !runner.task.busy();
  const fillViewport = () => Boolean(fullScreen() && availableRows());
  const embeddedMainRows = () =>
    props.embedded && availableRows() !== undefined ? Math.max(8, availableRows()! - 3) : undefined;

  return {
    translate,
    language,
    size,
    availableRows,
    fullScreen,
    closeDialog,
    snapshot,
    plugins,
    marketplaces,
    installedIds,
    tab,
    setTab,
    modal,
    pushModal,
    replaceModal,
    popModal,
    resetModals,
    runner,
    installedQuery,
    setInstalledQuery,
    browseQuery,
    setBrowseQuery,
    importQuery,
    setImportQuery,
    marketplacesQuery,
    setMarketplacesQuery,
    browseMarketplace,
    setBrowseMarketplace,
    browseLoading,
    loadRecommendedCatalog,
    importScan,
    switchTab,
    activeBrowseItems,
    visibleTabs,
    installedBuilt,
    browseBuilt,
    browseOptions,
    importBuilt,
    marketplacesBuilt,
    effectiveWidth,
    findPluginById,
    findMarketplaceByName,
    mainActive,
    fillViewport,
    embeddedMainRows,
  };
}

export type PluginsController = ReturnType<typeof usePluginsController>;
