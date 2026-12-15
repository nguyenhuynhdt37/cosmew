import type {
  InstalledPluginView,
  PluginCatalogItem,
  PluginImportCandidate,
  PluginImportMarketplaceCandidate,
} from '@cosmew/contracts';
import {findInstalledByCandidate, findInstalledByCatalogItem, isCatalogItemInstalled} from '../model/browse-starters';
import {pluginNeedsTrust} from '../model/detail-model';
import {OFFICIAL_CLAUDE_MARKETPLACE, type MarketplaceActionKind} from '../types';
import type {PluginsController} from './use-plugins-controller';

export type PromptTrustFn = (plugin: InstalledPluginView | undefined, mode?: 'push' | 'replace') => boolean;

export function createCatalogActions(ctrl: PluginsController, maybePromptTrust: PromptTrustFn) {
  const {translate, runner} = ctrl;

  const triggerBrowseRefresh = () => {
    const mkt = ctrl.browseMarketplace();
    if (mkt !== 'All' && ctrl.marketplaces().some(m => m.name === mkt)) {
      runner.runAction(
        {type: 'marketplace_refresh', name: mkt},
        {busyText: translate(`Refreshing ${mkt}…`, `Đang làm mới ${mkt}…`)},
      );
      return;
    }
    if (ctrl.marketplaces().length > 0) {
      runner.runAction(
        {type: 'marketplace_refresh'},
        {
          busyText: translate('Refreshing catalogs…', 'Đang làm mới danh mục plugin…'),
          after: () => ctrl.loadRecommendedCatalog(true),
        },
      );
      return;
    }
    ctrl.loadRecommendedCatalog(true);
  };

  const addOfficialMarketplace = () => {
    runner.runAction(
      {type: 'marketplace_add', source: OFFICIAL_CLAUDE_MARKETPLACE},
      {
        busyText: translate('Adding official Claude marketplace…', 'Đang thêm kho plugin chính thức của Claude…'),
        after: res => {
          if (res.ok) ctrl.loadRecommendedCatalog(true);
        },
      },
    );
  };

  const handleCatalogItemSelect = (item: PluginCatalogItem) => {
    if (runner.task.busy()) return;
    if (isCatalogItemInstalled(item, ctrl.installedIds())) {
      const installed = findInstalledByCatalogItem(item, ctrl.plugins());
      if (installed) {
        ctrl.pushModal({kind: 'plugin-actions', pluginId: installed.id});
      } else {
        runner.setNotice({
          text: translate(
            `${item.name} is installed. Switch to Installed to manage.`,
            `Đã cài ${item.name}. Chuyển sang thẻ Đã cài để quản lý.`,
          ),
          tone: 'info',
        });
      }
      return;
    }
    runner.setInstallingSpec(item.installSpec);
    runner.runAction(
      {type: 'install', sourcePath: item.installSpec},
      {
        busyText: translate(`Installing ${item.name}…`, `Đang cài ${item.name}…`),
        after: res => {
          if (!res.ok) return;
          const installed = res.plugin ?? findInstalledByCatalogItem(item, res.snapshot.plugins);
          maybePromptTrust(installed, 'push');
        },
      },
    );
  };

  const handleInstallSpecSubmit = (raw: string) => {
    const sourcePath = raw.trim();
    if (!sourcePath) {
      runner.setModalError(
        translate(
          'Enter a plugin source (owner/repo, npm:pkg, plugin@marketplace, Git URL, or path).',
          'Nhập nguồn plugin (owner/repo, npm:pkg, plugin@marketplace, URL Git hoặc đường dẫn).',
        ),
      );
      return;
    }
    runner.runAction(
      {type: 'install', sourcePath},
      {
        busyText: translate(`Installing ${sourcePath}…`, `Đang cài ${sourcePath}…`),
        routeErrorToModal: true,
        after: res => {
          if (!res.ok) return;
          const installed = res.plugin;
          if (installed && pluginNeedsTrust(installed)) {
            maybePromptTrust(installed, 'replace');
          } else {
            ctrl.popModal();
          }
        },
      },
    );
  };

  const handleGitHubSearchSubmit = (raw: string) => {
    const query = raw.trim();
    if (!query) {
      runner.setModalError(
        translate('Enter keywords to search GitHub plugins.', 'Nhập từ khóa tìm plugin trên GitHub.'),
      );
      return;
    }
    runner.runAction(
      {type: 'search', query, includeGitHub: true},
      {
        busyText: translate(`Searching GitHub for "${query}"…`, `Đang tìm “${query}” trên GitHub…`),
        routeErrorToModal: true,
        after: res => {
          if (!res.ok) return;
          const entries = res.entries ?? [];
          runner.setNotice({
            text:
              entries.length > 0
                ? translate(
                    `Found ${entries.length} GitHub ${entries.length === 1 ? 'plugin' : 'plugins'} for "${query}".`,
                    `Tìm thấy ${entries.length} plugin trên GitHub khớp với “${query}”.`,
                  )
                : translate(
                    `No GitHub plugins matched "${query}".`,
                    `Không tìm thấy plugin trên GitHub khớp với “${query}”.`,
                  ),
            tone: entries.length > 0 ? 'success' : 'warning',
          });
          ctrl.replaceModal({kind: 'github-search-results', query, entries});
        },
      },
    );
  };

  const handleImportCandidateSelect = (key: string, candidate: PluginImportCandidate) => {
    if (runner.task.busy()) return;
    if (candidate.alreadyInstalled) {
      const installed = findInstalledByCandidate(candidate, ctrl.plugins());
      if (installed) ctrl.pushModal({kind: 'plugin-actions', pluginId: installed.id});
      return;
    }
    runner.setImportingKey(key);
    runner.runAction(
      {
        type: 'import',
        sourcePath: candidate.sourcePath,
        expectedId: candidate.id,
        ...(candidate.marketplace ? {marketplace: candidate.marketplace} : {}),
      },
      {
        busyText: translate(`Importing ${candidate.name}…`, `Đang nhập ${candidate.name}…`),
        after: res => {
          if (!res.ok) return;
          const installed = res.plugin ?? findInstalledByCandidate(candidate, res.snapshot.plugins);
          maybePromptTrust(installed, 'push');
        },
      },
    );
  };

  const handleImportMarketplaceSelect = (key: string, mkt: PluginImportMarketplaceCandidate) => {
    if (runner.task.busy()) return;
    if (mkt.alreadyRegistered) {
      ctrl.setBrowseMarketplace(mkt.name);
      ctrl.setTab('Browse');
      return;
    }
    runner.setImportingKey(key);
    runner.runAction(
      {type: 'marketplace_add', source: mkt.source},
      {busyText: translate(`Registering marketplace ${mkt.name}…`, `Đang đăng ký kho plugin ${mkt.name}…`)},
    );
  };

  const handleMarketplaceAction = (mktName: string, action: MarketplaceActionKind) => {
    if (action === 'browse') {
      ctrl.setBrowseMarketplace(mktName);
      ctrl.setBrowseQuery('');
      runner.setNotice(undefined);
      ctrl.resetModals();
      ctrl.setTab('Browse');
      return;
    }
    if (action === 'refresh') {
      runner.runAction(
        {type: 'marketplace_refresh', name: mktName},
        {busyText: translate(`Refreshing ${mktName}…`, `Đang làm mới ${mktName}…`)},
      );
      return;
    }
    ctrl.pushModal({kind: 'confirm-remove-marketplace', marketplace: mktName});
  };

  const handleAddMarketplaceConfirm = (raw: string) => {
    const source = raw.trim();
    if (!source) {
      runner.setModalError(
        translate(
          'Enter a marketplace source (owner/repo, HTTPS Git URL, or local path).',
          'Nhập nguồn kho plugin (owner/repo, URL Git HTTPS hoặc đường dẫn cục bộ).',
        ),
      );
      return;
    }
    runner.runAction(
      {type: 'marketplace_add', source},
      {
        busyText: translate(`Adding marketplace ${source}…`, `Đang thêm kho plugin ${source}…`),
        routeErrorToModal: true,
        after: res => {
          if (!res.ok) return;
          ctrl.loadRecommendedCatalog(true);
          ctrl.popModal();
        },
      },
    );
  };

  const handleConfirmRemoveMarketplace = (name: string) => {
    runner.runAction(
      {type: 'marketplace_remove', name},
      {
        busyText: translate(`Removing marketplace ${name}…`, `Đang bỏ đăng ký kho plugin ${name}…`),
        routeErrorToModal: true,
        after: res => {
          if (res.ok) {
            if (ctrl.browseMarketplace() === name) ctrl.setBrowseMarketplace('All');
            ctrl.resetModals();
          }
        },
      },
    );
  };

  return {
    triggerBrowseRefresh,
    addOfficialMarketplace,
    handleCatalogItemSelect,
    handleInstallSpecSubmit,
    handleGitHubSearchSubmit,
    handleImportCandidateSelect,
    handleImportMarketplaceSelect,
    handleMarketplaceAction,
    handleAddMarketplaceConfirm,
    handleConfirmRemoveMarketplace,
  };
}
