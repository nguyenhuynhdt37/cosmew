import {createMemo} from 'solid-js';
import type {PluginTranslate} from './presentation';
import type {OpenDialogSelectKeybind} from '../../ui/dialog/open-dialog-select/types';
import type {PluginsController} from './hooks/use-plugins-controller';

export function buildInstalledKeybinds(opts: {
  translate: PluginTranslate;
  isBusy: () => boolean;
  hasPlugins: () => boolean;
  onInstallSpec: () => void;
  onUpdateAll: () => void;
  onReload: () => void;
}): readonly OpenDialogSelectKeybind<string>[] {
  return [
    {
      id: 'install-spec',
      chord: 'ctrl+a',
      title: opts.translate('install', 'cài'),
      disabled: opts.isBusy,
      onTrigger: opts.onInstallSpec,
    },
    {
      id: 'update-all',
      chord: 'ctrl+u',
      title: opts.translate('update all', 'cập nhật tất cả'),
      hidden: () => !opts.hasPlugins(),
      disabled: opts.isBusy,
      onTrigger: opts.onUpdateAll,
    },
    {
      id: 'reload',
      chord: 'ctrl+r',
      title: opts.translate('reload', 'tải lại'),
      disabled: opts.isBusy,
      onTrigger: opts.onReload,
    },
  ];
}

export function buildBrowseKeybinds(opts: {
  translate: PluginTranslate;
  isBusy: () => boolean;
  isFilteredMarketplace: () => boolean;
  onInstallSpec: () => void;
  onGitHubSearch: () => void;
  onRefresh: () => void;
  onShowAllCatalogs: () => void;
}): readonly OpenDialogSelectKeybind<string>[] {
  return [
    {
      id: 'install-spec',
      chord: 'ctrl+a',
      title: opts.translate('install', 'cài'),
      disabled: opts.isBusy,
      onTrigger: opts.onInstallSpec,
    },
    {
      id: 'github-search',
      chord: 'ctrl+g',
      title: opts.translate('github', 'GitHub'),
      disabled: opts.isBusy,
      onTrigger: opts.onGitHubSearch,
    },
    {
      id: 'browse-refresh',
      chord: 'ctrl+r',
      title: opts.translate('refresh', 'làm mới'),
      disabled: opts.isBusy,
      onTrigger: opts.onRefresh,
    },
    {
      id: 'browse-all-catalogs',
      chord: 'ctrl+l',
      title: opts.translate('all catalogs', 'tất cả kho'),
      hidden: () => !opts.isFilteredMarketplace(),
      disabled: opts.isBusy,
      onTrigger: opts.onShowAllCatalogs,
    },
  ];
}

export function buildImportKeybinds(opts: {
  translate: PluginTranslate;
  isBusyOrScanning: () => boolean;
  onRescan: () => void;
}): readonly OpenDialogSelectKeybind<string>[] {
  return [
    {
      id: 'import-rescan',
      chord: 'ctrl+r',
      title: opts.translate('rescan', 'quét lại'),
      disabled: opts.isBusyOrScanning,
      onTrigger: opts.onRescan,
    },
  ];
}

export function buildMarketplacesKeybinds(opts: {
  translate: PluginTranslate;
  isBusy: () => boolean;
  hasMarketplaces: () => boolean;
  onAddMarketplace: () => void;
  onRefreshAll: () => void;
}): readonly OpenDialogSelectKeybind<string>[] {
  return [
    {
      id: 'add-marketplace',
      chord: 'ctrl+a',
      title: opts.translate('add', 'thêm'),
      disabled: opts.isBusy,
      onTrigger: opts.onAddMarketplace,
    },
    {
      id: 'refresh-marketplaces',
      chord: 'ctrl+r',
      title: opts.translate('refresh all', 'làm mới tất cả'),
      hidden: () => !opts.hasMarketplaces(),
      disabled: opts.isBusy,
      onTrigger: opts.onRefreshAll,
    },
  ];
}

export function usePluginTabKeybinds(ctrl: PluginsController, onBrowseRefresh: () => void) {
  const {translate, runner} = ctrl;

  const installedKeybinds = createMemo(() =>
    buildInstalledKeybinds({
      translate,
      isBusy: () => runner.task.busy(),
      hasPlugins: () => ctrl.plugins().length > 0,
      onInstallSpec: () => ctrl.pushModal({kind: 'install-spec'}),
      onUpdateAll: () =>
        runner.runAction(
          {type: 'update'},
          {busyText: translate('Updating all plugins…', 'Đang cập nhật tất cả plugin…')},
        ),
      onReload: () =>
        runner.runAction({type: 'reload'}, {busyText: translate('Reloading plugins…', 'Đang tải lại plugin…')}),
    }),
  );

  const browseKeybinds = createMemo(() =>
    buildBrowseKeybinds({
      translate,
      isBusy: () => runner.task.busy(),
      isFilteredMarketplace: () => ctrl.browseMarketplace() !== 'All',
      onInstallSpec: () => ctrl.pushModal({kind: 'install-spec'}),
      onGitHubSearch: () =>
        ctrl.pushModal({kind: 'github-search-prompt', initialQuery: ctrl.browseQuery().trim() || undefined}),
      onRefresh: onBrowseRefresh,
      onShowAllCatalogs: () => {
        ctrl.setBrowseMarketplace('All');
        runner.setNotice({text: translate('Showing all catalogs.', 'Đang hiển thị tất cả kho plugin.'), tone: 'info'});
      },
    }),
  );

  const importKeybinds = createMemo(() =>
    buildImportKeybinds({
      translate,
      isBusyOrScanning: () => runner.task.busy() || ctrl.importScan.scanning(),
      onRescan: () => {
        runner.setNotice({
          text: translate(
            'Rescanning Claude Code, Codex, Cursor & Gemini CLI…',
            'Đang quét lại Claude Code, Codex, Cursor và Gemini CLI…',
          ),
          tone: 'info',
        });
        ctrl.importScan.rescan();
      },
    }),
  );

  const marketplacesKeybinds = createMemo(() =>
    buildMarketplacesKeybinds({
      translate,
      isBusy: () => runner.task.busy(),
      hasMarketplaces: () => ctrl.marketplaces().length > 0,
      onAddMarketplace: () => ctrl.pushModal({kind: 'add-marketplace'}),
      onRefreshAll: () =>
        runner.runAction(
          {type: 'marketplace_refresh'},
          {busyText: translate('Refreshing all marketplaces…', 'Đang làm mới tất cả kho plugin…')},
        ),
    }),
  );

  return {installedKeybinds, browseKeybinds, importKeybinds, marketplacesKeybinds};
}
