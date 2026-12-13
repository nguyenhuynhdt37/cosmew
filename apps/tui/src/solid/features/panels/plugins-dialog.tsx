/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch, untrack} from 'solid-js';
import type {
  InstalledPluginView,
  PluginCatalogItem,
  PluginDoctorCheck,
  PluginDoctorReport,
  PluginImportCandidate,
  PluginImportMarketplaceCandidate,
  PluginManagementAction,
  PluginManagementResult,
  PluginSnapshot,
} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {formatPluginResult} from '../../../core/features/plugins/presentation';
import {useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {
  Box,
  LiveDialog,
  OpenDialogPrompt,
  OpenDialogSelect,
  createDialogStack,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from '../../ui';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {
  buildBrowseSelectOptions,
  buildCatalogItemsFromMarketplaces,
  isCatalogItemInstalled,
  mergePluginCatalogItems,
  PluginGitHubSearchView,
} from './plugin-browse';
import {
  buildInstalledPluginOptions,
  PluginActionsDialog,
  PluginDoctorDialog,
  PluginInstallPromptDialog,
  pluginNeedsTrust,
  PluginRollbackDialog,
  PluginTrustConfirmDialog,
  PluginUninstallConfirmDialog,
  type PluginActionKind,
} from './plugin-detail';
import {buildPluginImportOptions, usePluginImportSources} from './plugin-import';
import {
  AddMarketplacePromptDialog,
  buildMarketplaceSelectOptions,
  MarketplaceActionsDialog,
  MarketplaceRemoveConfirmDialog,
  OFFICIAL_CLAUDE_MARKETPLACE,
  type MarketplaceActionKind,
} from './plugins-marketplace';

export const PLUGIN_STUDIO_TABS = ['Installed', 'Browse', 'Install', 'Import', 'Marketplaces'] as const;
export type PluginStudioTab = (typeof PLUGIN_STUDIO_TABS)[number];

type VisiblePluginTab = 'Installed' | 'Browse' | 'Import' | 'Marketplaces';

export interface PluginsDialogProps extends DialogProps {
  embedded?: boolean;
  initialTab?: PluginStudioTab;
  initialBrowseQuery?: string;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenMcp?: (serverName?: string) => void;
}

type PluginDialogModal =
  | {kind: 'plugin-actions'; pluginId: string}
  | {kind: 'confirm-trust'; pluginId: string}
  | {kind: 'confirm-uninstall'; pluginId: string}
  | {kind: 'doctor'; pluginId: string}
  | {kind: 'rollback'; pluginId: string}
  | {kind: 'install-spec'; initialValue?: string}
  | {kind: 'github-search-prompt'; initialQuery?: string}
  | {kind: 'github-search-results'; query: string; entries: PluginCatalogItem[]}
  | {kind: 'add-marketplace'}
  | {kind: 'marketplace-actions'; marketplace: string}
  | {kind: 'confirm-remove-marketplace'; marketplace: string};

function collectInstalledIds(list: readonly InstalledPluginView[]): Set<string> {
  const ids = new Set<string>();
  for (const p of list) {
    ids.add(p.id);
    if (p.source?.kind === 'marketplace') {
      ids.add(`${p.source.pluginName}@${p.source.marketplace}`);
    } else if (p.name && !p.id.includes('@')) {
      ids.add(p.name);
    }
  }
  return ids;
}

function findInstalledByCatalogItem(
  item: PluginCatalogItem,
  list: readonly InstalledPluginView[],
): InstalledPluginView | undefined {
  const qualified = item.marketplace ? `${item.name}@${item.marketplace}` : '';
  return list.find(p => {
    if (p.id === item.id || p.id === item.installSpec || (qualified && p.id === qualified)) return true;
    if (p.source?.kind === 'marketplace') {
      if (item.marketplace) {
        return p.source.pluginName === item.name && p.source.marketplace === item.marketplace;
      }
      return p.source.pluginName === item.name;
    }
    if (item.marketplace && p.id.includes('@')) return false;
    return p.name === item.name;
  });
}

function findInstalledByCandidate(
  candidate: PluginImportCandidate,
  list: readonly InstalledPluginView[],
): InstalledPluginView | undefined {
  const qualified = candidate.marketplace ? `${candidate.name}@${candidate.marketplace}` : '';
  return list.find(
    p =>
      p.id === candidate.id ||
      (candidate.installSpec ? p.id === candidate.installSpec : false) ||
      (qualified ? p.id === qualified : false) ||
      p.name === candidate.name,
  );
}

export function PluginsDialog(props: PluginsDialogProps) {
  const client = useClient();
  const translate = useTranslateText();
  const {language} = useUiLanguage();
  const overlay = useOverlay();
  const {revision, refresh} = useDialogRefresh();
  const size = useDialogSize(props);
  const task = useDialogTask();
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

  // Smart Default View:
  // - Explicit `initialTab === 'Install'` opens Install Prompt directly over a sensible base tab.
  // - Explicit `initialTab` is respected verbatim.
  // - When `initialTab` is omitted and 0 plugins are installed (or `initialBrowseQuery` is set), open `Browse` directly.
  const initialQuery = props.initialBrowseQuery?.trim() ?? '';
  const initialSnapshot = client.plugins();
  const initialTabResolved: VisiblePluginTab =
    props.initialTab === 'Install'
      ? initialSnapshot.plugins.length > 0
        ? 'Installed'
        : 'Browse'
      : props.initialTab
        ? props.initialTab
        : initialQuery || initialSnapshot.plugins.length === 0
          ? 'Browse'
          : 'Installed';

  const [tab, setTab] = createSignal<VisiblePluginTab>(initialTabResolved);
  const modalStack = createDialogStack<PluginDialogModal | null>(null);
  if (props.initialTab === 'Install' && initialSnapshot.supported) {
    modalStack.push({kind: 'install-spec'});
  }
  const modal = modalStack.current;

  // Per-tab search queries so switching tabs or stepping back preserves context cleanly.
  const [installedQuery, setInstalledQuery] = createSignal('');
  const [browseQuery, setBrowseQuery] = createSignal(initialQuery);
  const [importQuery, setImportQuery] = createSignal('');
  const [marketplacesQuery, setMarketplacesQuery] = createSignal('');

  // Browse catalog state (274+ recommended plugins + registered marketplaces).
  const [browseMarketplace, setBrowseMarketplace] = createSignal<string>('All');
  const [recommendedEntries, setRecommendedEntries] = createSignal<PluginCatalogItem[]>([]);
  const [recommendedLoaded, setRecommendedLoaded] = createSignal(false);
  const [browseLoading, setBrowseLoading] = createSignal(false);

  // Action progress & feedback state (always rendered inside fixed detail strip or modal inline error).
  const [installingSpec, setInstallingSpec] = createSignal<string | null>(null);
  const [importingKey, setImportingKey] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<OpenDialogStatusNotice | undefined>(undefined);
  const [modalError, setModalError] = createSignal<string | undefined>(undefined);
  const [cancelling, setCancelling] = createSignal(false);
  const [doctorReports, setDoctorReports] = createSignal<Record<string, PluginDoctorReport>>({});

  // Background import discovery (runs once when supported, never blocks UI).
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
    setModalError(undefined);
    modalStack.push(next);
  };

  const replaceModal = (next: PluginDialogModal) => {
    setModalError(undefined);
    modalStack.replace(next);
  };

  const popModal = () => {
    setModalError(undefined);
    modalStack.pop();
  };

  const resetModals = () => {
    setModalError(undefined);
    modalStack.reset(null);
  };

  const clearDoctorReportFor = (pluginId: string) => {
    setDoctorReports(prev => {
      if (!(pluginId in prev)) return prev;
      const next = {...prev};
      delete next[pluginId];
      return next;
    });
  };

  const runAction = (
    action: PluginManagementAction,
    opts?: {
      busyText?: string;
      routeErrorToModal?: boolean;
      after?: (res: PluginManagementResult) => void;
    },
  ) => {
    if (task.busy()) return;
    setCancelling(false);
    setModalError(undefined);
    if (opts?.busyText) {
      setNotice({text: opts.busyText, tone: 'info', busy: true});
    }
    let completedResult: PluginManagementResult | undefined;
    void task
      .run(async signal => {
        try {
          const res = await client.managePlugin(action, signal);
          if (!mounted) return;
          if (signal.aborted) {
            const msg = translate(
              'Cancelled. Check plugin state before retrying.',
              'Đã hủy. Kiểm tra trạng thái plugin trước khi thử lại.',
            );
            setNotice({text: msg, tone: 'warning'});
            if (opts?.routeErrorToModal) setModalError(msg);
            return;
          }
          if (res.snapshot) {
            setLatestSnapshot(res.snapshot);
          }
          refresh();
          if (
            action.type === 'trust' ||
            action.type === 'revoke' ||
            action.type === 'enable' ||
            action.type === 'disable' ||
            action.type === 'update' ||
            action.type === 'rollback' ||
            action.type === 'uninstall'
          ) {
            const keepActiveDoctor = modalStack
              .stack()
              .some(step => step?.kind === 'doctor' && step.pluginId === action.id);
            if (action.id && !keepActiveDoctor) clearDoctorReportFor(action.id);
            else if (!action.id) setDoctorReports({});
          } else if (action.type === 'reload') {
            setDoctorReports({});
          }
          const message = formatPluginResult(action, res, language());
          if (!res.ok) {
            setNotice({text: message, tone: 'error'});
            if (opts?.routeErrorToModal) setModalError(message);
          } else {
            setNotice({text: message, tone: 'success'});
            setModalError(undefined);
          }
          completedResult = res;
        } catch (error) {
          if (!mounted) return;
          if (signal.aborted) {
            const msg = translate(
              'Cancelled. Check plugin state before retrying.',
              'Đã hủy. Kiểm tra trạng thái plugin trước khi thử lại.',
            );
            setNotice({text: msg, tone: 'warning'});
            if (opts?.routeErrorToModal) setModalError(msg);
            return;
          }
          const fallback = translate('Plugin action failed.', 'Thao tác với plugin thất bại.');
          const detail = error instanceof Error ? error.message : '';
          const msg = !detail ? fallback : language() === 'vi' ? `${fallback} ${detail}` : detail;
          setNotice({text: msg, tone: 'error'});
          if (opts?.routeErrorToModal) setModalError(msg);
        } finally {
          if (mounted) {
            setCancelling(false);
            setInstallingSpec(null);
            setImportingKey(null);
          }
        }
      })
      .then(() => {
        if (mounted && completedResult) {
          opts?.after?.(completedResult);
        }
      });
  };

  // Allow Esc to cancel any long-running async plugin action (install/search/update/doctor).
  useKeymap(
    {
      close: () => {
        setCancelling(true);
        setNotice({text: translate('Cancelling…', 'Đang hủy…'), tone: 'warning', busy: true});
        task.cancel();
      },
    },
    {isActive: task.busy},
  );

  // Inform embedded host (ExtensionsDialog) about fullscreen modals and active subflows.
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
    props.onSubflowChange?.(Boolean(task.busy() || modal() !== null || activeTabQuery().length > 0));
  });

  const switchTab = (next: VisiblePluginTab) => {
    if (task.busy() || modal() !== null || !snapshot().supported) return;
    setNotice(undefined);
    if (next === 'Browse') {
      const mkt = browseMarketplace();
      if (mkt !== 'All' && !marketplaces().some(m => m.name === mkt)) {
        setBrowseMarketplace('All');
      }
    } else if (next === 'Import') {
      importScan.rescan();
    }
    setTab(next);
  };

  // ── Catalog & Tabs derived data ──────────────────────────────────────────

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
    if (merged > 0) return merged;
    return marketplaces().reduce((sum, m) => sum + m.plugins.length, 0);
  });

  const visibleTabs = createMemo<readonly OpenDialogTabItem<VisiblePluginTab>[]>(() => [
    {
      id: 'Installed',
      label: translate('Installed', 'Đã cài'),
      compactLabel: translate('Mine', 'Đã cài'),
      count: plugins().length,
    },
    {
      id: 'Browse',
      label: translate('Browse', 'Khám phá'),
      count: browseTabCount() > 0 || recommendedLoaded() ? browseTabCount() : undefined,
    },
    {
      id: 'Import',
      label: translate('Import', 'Nhập'),
      compactLabel: translate('Imp', 'Nhập'),
      count: importScan.scannedOnce() || importScan.newPluginCount() > 0 ? importScan.newPluginCount() : undefined,
    },
    {
      id: 'Marketplaces',
      label: translate('Marketplaces', 'Kho plugin'),
      compactLabel: translate('Mkts', 'Kho'),
      count: marketplaces().length,
    },
  ]);

  // ── Installed Tab Options ────────────────────────────────────────────────

  const installedBuilt = createMemo(() => buildInstalledPluginOptions(plugins(), translate));

  const installedKeybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'install-spec',
      chord: 'ctrl+a',
      title: translate('install', 'cài'),
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'install-spec'}),
    },
    {
      id: 'update-all',
      chord: 'ctrl+u',
      title: translate('update all', 'cập nhật tất cả'),
      hidden: () => plugins().length === 0,
      disabled: () => task.busy(),
      onTrigger: () =>
        runAction({type: 'update'}, {busyText: translate('Updating all plugins…', 'Đang cập nhật tất cả plugin…')}),
    },
    {
      id: 'reload',
      chord: 'ctrl+r',
      title: translate('reload', 'tải lại'),
      disabled: () => task.busy(),
      onTrigger: () => runAction({type: 'reload'}, {busyText: translate('Reloading plugins…', 'Đang tải lại plugin…')}),
    },
  ]);

  // ── Browse Tab Options ───────────────────────────────────────────────────

  const browseBuilt = createMemo(() =>
    buildBrowseSelectOptions({
      items: activeBrowseItems(),
      installedIds: installedIds(),
      installingSpec: installingSpec(),
      groupByCategory: true,
      translate,
    }),
  );

  const browseStarterOptions = createMemo<OpenDialogSelectOption<string>[]>(() => {
    if (browseLoading() || activeBrowseItems().length > 0) return [];
    return [
      {
        id: 'starter:official',
        value: '__starter:official',
        title: translate('Add official Claude marketplace', 'Thêm kho plugin chính thức của Claude'),
        description: OFFICIAL_CLAUDE_MARKETPLACE,
        footer: translate('Recommended', 'Đề xuất'),
        footerTone: 'accent',
        detail: [
          translate(
            'Registers anthropics/claude-plugins-official so you can browse and install verified plugins with one click.',
            'Đăng ký anthropics/claude-plugins-official để bạn duyệt và cài plugin đã xác minh.',
          ),
          translate(
            'Executable hooks and MCP servers remain paused until you approve their SHA-256 hash.',
            'Hook có thể thực thi và máy chủ MCP vẫn tạm dừng cho đến khi bạn phê duyệt mã SHA-256.',
          ),
        ],
      },
      {
        id: 'starter:install',
        value: '__starter:install',
        title: translate('Install plugin from spec…', 'Cài plugin từ nguồn…'),
        description: translate(
          'owner/repo, npm:<pkg>, Git URL, or local directory',
          'owner/repo, npm:<pkg>, URL Git hoặc thư mục cục bộ',
        ),
        footer: 'ctrl+a',
        detail: [
          translate(
            'Install any Cosmew, Claude, Codex, or Cursor plugin directly by spec or path.',
            'Cài trực tiếp plugin của Cosmew, Claude, Codex hoặc Cursor từ định danh nguồn hay đường dẫn.',
          ),
        ],
      },
      {
        id: 'starter:github',
        value: '__starter:github',
        title: translate('Search GitHub plugins…', 'Tìm plugin trên GitHub…'),
        description: translate(
          'Search live GitHub repositories for installable plugins',
          'Tìm kho mã GitHub có plugin cài được',
        ),
        footer: 'ctrl+g',
        detail: [
          translate(
            'Runs live GitHub search and lets you install any matching repository with one click.',
            'Tìm trực tiếp trên GitHub rồi chọn một kho mã phù hợp để cài.',
          ),
        ],
      },
    ];
  });

  const browseOptions = createMemo<OpenDialogSelectOption<string>[]>(() =>
    activeBrowseItems().length > 0 ? browseBuilt().options : browseStarterOptions(),
  );

  const browseKeybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'install-spec',
      chord: 'ctrl+a',
      title: translate('install', 'cài'),
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'install-spec'}),
    },
    {
      id: 'github-search',
      chord: 'ctrl+g',
      title: translate('github', 'GitHub'),
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'github-search-prompt', initialQuery: browseQuery().trim() || undefined}),
    },
    {
      id: 'browse-refresh',
      chord: 'ctrl+r',
      title: translate('refresh', 'làm mới'),
      disabled: () => task.busy(),
      onTrigger: () => triggerBrowseRefresh(),
    },
    {
      id: 'browse-all-catalogs',
      chord: 'ctrl+l',
      title: translate('all catalogs', 'tất cả kho'),
      hidden: () => browseMarketplace() === 'All',
      disabled: () => task.busy(),
      onTrigger: () => {
        setBrowseMarketplace('All');
        setNotice({text: translate('Showing all catalogs.', 'Đang hiển thị tất cả kho plugin.'), tone: 'info'});
      },
    },
  ]);

  // ── Import Tab Options ───────────────────────────────────────────────────

  const importBuilt = createMemo(() =>
    buildPluginImportOptions({
      sources: importScan.sources(),
      importingKey: importingKey(),
      translate,
    }),
  );

  const importKeybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'import-rescan',
      chord: 'ctrl+r',
      title: translate('rescan', 'quét lại'),
      disabled: () => task.busy() || importScan.scanning(),
      onTrigger: () => {
        setNotice({
          text: translate(
            'Rescanning Claude Code, Codex, Cursor & Gemini CLI…',
            'Đang quét lại Claude Code, Codex, Cursor và Gemini CLI…',
          ),
          tone: 'info',
        });
        importScan.rescan();
      },
    },
  ]);

  // ── Marketplaces Tab Options ─────────────────────────────────────────────

  const marketplacesBuilt = createMemo(() => buildMarketplaceSelectOptions(marketplaces(), installedIds(), translate));

  const marketplacesKeybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'add-marketplace',
      chord: 'ctrl+a',
      title: translate('add', 'thêm'),
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'add-marketplace'}),
    },
    {
      id: 'refresh-marketplaces',
      chord: 'ctrl+r',
      title: translate('refresh all', 'làm mới tất cả'),
      hidden: () => marketplaces().length === 0,
      disabled: () => task.busy(),
      onTrigger: () =>
        runAction(
          {type: 'marketplace_refresh'},
          {busyText: translate('Refreshing all marketplaces…', 'Đang làm mới tất cả kho plugin…')},
        ),
    },
  ]);

  // ── Domain Actions & Security Gate (SHA-256 Trust Invariant) ─────────────

  const maybePromptTrust = (plugin: InstalledPluginView | undefined, mode: 'push' | 'replace' = 'push') => {
    if (!plugin || !pluginNeedsTrust(plugin)) return false;
    setNotice({
      text: translate(
        `${plugin.id} is paused — review grants & approve SHA-256 trust.`,
        `${plugin.id} đang tạm dừng. Hãy xem quyền và phê duyệt mã SHA-256.`,
      ),
      tone: 'warning',
    });
    if (mode === 'replace') replaceModal({kind: 'confirm-trust', pluginId: plugin.id});
    else pushModal({kind: 'confirm-trust', pluginId: plugin.id});
    return true;
  };

  const handleTrustApproved = (plugin: InstalledPluginView, res: PluginManagementResult) => {
    const updated = res.snapshot.plugins.find(p => p.id === plugin.id) ?? plugin;
    if (updated.mcpServerNames && updated.mcpServerNames.length > 0) {
      const serverName = updated.mcpServerNames[0]!;
      const hint = props.onOpenMcp
        ? translate(
            `Open Plugin Actions → Configure Plugin MCP (${serverName}) if it needs API keys or OAuth.`,
            `Mở Thao tác plugin → Cấu hình MCP cho plugin (${serverName}) nếu cần khóa API hoặc OAuth.`,
          )
        : translate(
            `Open /mcp to configure ${serverName} API keys or OAuth.`,
            `Mở /mcp để cấu hình khóa API hoặc OAuth cho ${serverName}.`,
          );
      setNotice({
        text: `${formatPluginResult({type: 'trust', id: plugin.id, hash: plugin.contentHash}, res, language())} ${hint}`,
        tone: 'success',
      });
    }
  };

  const triggerBrowseRefresh = () => {
    const mkt = browseMarketplace();
    if (mkt !== 'All' && marketplaces().some(m => m.name === mkt)) {
      runAction(
        {type: 'marketplace_refresh', name: mkt},
        {busyText: translate(`Refreshing ${mkt}…`, `Đang làm mới ${mkt}…`)},
      );
      return;
    }
    if (marketplaces().length > 0) {
      runAction(
        {type: 'marketplace_refresh'},
        {
          busyText: translate('Refreshing catalogs…', 'Đang làm mới danh mục plugin…'),
          after: () => loadRecommendedCatalog(true),
        },
      );
      return;
    }
    loadRecommendedCatalog(true);
  };

  const addOfficialMarketplace = () => {
    runAction(
      {type: 'marketplace_add', source: OFFICIAL_CLAUDE_MARKETPLACE},
      {
        busyText: translate('Adding official Claude marketplace…', 'Đang thêm kho plugin chính thức của Claude…'),
        after: res => {
          if (res.ok) loadRecommendedCatalog(true);
        },
      },
    );
  };

  const handleCatalogItemSelect = (item: PluginCatalogItem) => {
    if (task.busy()) return;
    if (isCatalogItemInstalled(item, installedIds())) {
      const installed = findInstalledByCatalogItem(item, plugins());
      if (installed) {
        pushModal({kind: 'plugin-actions', pluginId: installed.id});
      } else {
        setNotice({
          text: translate(
            `${item.name} is installed. Switch to Installed to manage.`,
            `Đã cài ${item.name}. Chuyển sang thẻ Đã cài để quản lý.`,
          ),
          tone: 'info',
        });
      }
      return;
    }
    setInstallingSpec(item.installSpec);
    runAction(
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
      setModalError(
        translate(
          'Enter a plugin source (owner/repo, npm:pkg, plugin@marketplace, Git URL, or path).',
          'Nhập nguồn plugin (owner/repo, npm:pkg, plugin@marketplace, URL Git hoặc đường dẫn).',
        ),
      );
      return;
    }
    runAction(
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
            popModal();
          }
        },
      },
    );
  };

  const handleGitHubSearchSubmit = (raw: string) => {
    const query = raw.trim();
    if (!query) {
      setModalError(translate('Enter keywords to search GitHub plugins.', 'Nhập từ khóa tìm plugin trên GitHub.'));
      return;
    }
    runAction(
      {type: 'search', query, includeGitHub: true},
      {
        busyText: translate(`Searching GitHub for "${query}"…`, `Đang tìm “${query}” trên GitHub…`),
        routeErrorToModal: true,
        after: res => {
          if (!res.ok) return;
          const entries = res.entries ?? [];
          setNotice({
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
          replaceModal({kind: 'github-search-results', query, entries});
        },
      },
    );
  };

  const handleImportCandidateSelect = (key: string, candidate: PluginImportCandidate) => {
    if (task.busy()) return;
    if (candidate.alreadyInstalled) {
      const installed = findInstalledByCandidate(candidate, plugins());
      if (installed) {
        pushModal({kind: 'plugin-actions', pluginId: installed.id});
      }
      return;
    }
    setImportingKey(key);
    runAction(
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
    if (task.busy()) return;
    if (mkt.alreadyRegistered) {
      setBrowseMarketplace(mkt.name);
      setTab('Browse');
      return;
    }
    setImportingKey(key);
    runAction(
      {type: 'marketplace_add', source: mkt.source},
      {
        busyText: translate(`Registering marketplace ${mkt.name}…`, `Đang đăng ký kho plugin ${mkt.name}…`),
      },
    );
  };

  const runPluginDoctor = (plugin: InstalledPluginView, opts?: {pushIfClosed?: boolean}) => {
    runAction(
      {type: 'doctor', id: plugin.id},
      {
        busyText: translate(`Running doctor on ${plugin.id}…`, `Đang chẩn đoán ${plugin.id}…`),
        after: res => {
          if (!res.ok) return;
          const report = res.doctor?.find(r => r.pluginId === plugin.id) ?? res.doctor?.[0];
          if (!report) return;
          setDoctorReports(prev => ({...prev, [plugin.id]: report}));
          const issues = report.checks.filter(c => c.status !== 'ok').length;
          setNotice({
            text:
              issues === 0
                ? translate(
                    `Doctor: ${plugin.id} is healthy (${report.checks.length} checks passed).`,
                    `Chẩn đoán: ${plugin.id} hoạt động tốt (${report.checks.length} mục đạt).`,
                  )
                : translate(
                    `Doctor: ${plugin.id} has ${issues} ${issues === 1 ? 'issue' : 'issues'} (${report.status}).`,
                    `Chẩn đoán: ${plugin.id} có ${issues} vấn đề.`,
                  ),
            tone: report.status === 'healthy' ? 'success' : report.status === 'warning' ? 'warning' : 'error',
          });
          if (opts?.pushIfClosed && modal()?.kind !== 'doctor') {
            pushModal({kind: 'doctor', pluginId: plugin.id});
          }
        },
      },
    );
  };

  const handleDoctorQuickFix = (plugin: InstalledPluginView, check: PluginDoctorCheck) => {
    switch (check.quickFix) {
      case 'trust':
        // Security invariant: always route trust approval through explicit SHA-256 + grants confirmation.
        if (plugin.contentHash) {
          pushModal({kind: 'confirm-trust', pluginId: plugin.id});
        }
        return;
      case 'mcp-env':
      case 'mcp-auth': {
        const server = check.targetServer ?? plugin.mcpServerNames?.[0];
        if (props.onOpenMcp) {
          props.onOpenMcp(server);
        } else {
          setNotice({
            text: server
              ? translate(
                  `Open /mcp and select "${server}" to configure credentials or OAuth.`,
                  `Mở /mcp rồi chọn “${server}” để cấu hình thông tin xác thực hoặc OAuth.`,
                )
              : translate(
                  'Open /mcp to configure MCP environment variables or authentication.',
                  'Mở /mcp để cấu hình biến môi trường hoặc xác thực MCP.',
                ),
            tone: 'info',
          });
        }
        return;
      }
      case 'enable':
        runAction(
          {type: 'enable', id: plugin.id},
          {
            busyText: translate(`Enabling ${plugin.id}…`, `Đang bật ${plugin.id}…`),
            after: res => {
              if (res.ok) runPluginDoctor(res.plugin ?? plugin);
            },
          },
        );
        return;
      case 'reinstall':
        runAction(
          {type: 'update', id: plugin.id},
          {
            busyText: translate(`Updating ${plugin.id}…`, `Đang cập nhật ${plugin.id}…`),
            after: res => {
              if (!res.ok) return;
              const updated = res.plugin ?? res.snapshot.plugins.find(p => p.id === plugin.id);
              if (updated && pluginNeedsTrust(updated)) {
                maybePromptTrust(updated, 'push');
              } else if (updated) {
                runPluginDoctor(updated);
              }
            },
          },
        );
        return;
    }
  };

  const handlePluginAction = (plugin: InstalledPluginView, action: PluginActionKind) => {
    switch (action) {
      case 'approve-trust':
        pushModal({kind: 'confirm-trust', pluginId: plugin.id});
        return;
      case 'configure-mcp':
        if (props.onOpenMcp && plugin.mcpServerNames?.length) {
          props.onOpenMcp(plugin.mcpServerNames[0]);
        }
        return;
      case 'doctor':
        runPluginDoctor(plugin, {pushIfClosed: true});
        return;
      case 'update':
        runAction(
          {type: 'update', id: plugin.id},
          {
            busyText: translate(`Updating ${plugin.id}…`, `Đang cập nhật ${plugin.id}…`),
            after: res => {
              if (!res.ok) return;
              const updated = res.plugin ?? res.snapshot.plugins.find(p => p.id === plugin.id);
              maybePromptTrust(updated, 'push');
            },
          },
        );
        return;
      case 'rollback':
        pushModal({kind: 'rollback', pluginId: plugin.id});
        return;
      case 'toggle-enable':
        runAction(
          {type: plugin.enabled ? 'disable' : 'enable', id: plugin.id},
          {
            busyText: plugin.enabled
              ? translate(`Disabling ${plugin.id}…`, `Đang tắt ${plugin.id}…`)
              : translate(`Enabling ${plugin.id}…`, `Đang bật ${plugin.id}…`),
          },
        );
        return;
      case 'revoke-trust':
        runAction(
          {type: 'revoke', id: plugin.id},
          {
            busyText: translate(
              `Revoking SHA-256 trust for ${plugin.id}…`,
              `Đang thu hồi phê duyệt mã SHA-256 của ${plugin.id}…`,
            ),
          },
        );
        return;
      case 'uninstall':
        pushModal({kind: 'confirm-uninstall', pluginId: plugin.id});
        return;
    }
  };

  const handleMarketplaceAction = (mktName: string, action: MarketplaceActionKind) => {
    if (action === 'browse') {
      setBrowseMarketplace(mktName);
      setBrowseQuery('');
      setNotice(undefined);
      resetModals();
      setTab('Browse');
      return;
    }
    if (action === 'refresh') {
      runAction(
        {type: 'marketplace_refresh', name: mktName},
        {busyText: translate(`Refreshing ${mktName}…`, `Đang làm mới ${mktName}…`)},
      );
      return;
    }
    pushModal({kind: 'confirm-remove-marketplace', marketplace: mktName});
  };

  // ── Effective Dimensions (safe in embedded & full-viewport hosts) ────────

  const effectiveWidth = () => (props.embedded && modal() === null ? Math.max(20, size.width - 4) : size.width);

  const findPluginById = (id: string) => plugins().find(p => p.id === id);
  const findMarketplaceByName = (name: string) => marketplaces().find(m => m.name === name);

  // ── Modal Stack Renderer ─────────────────────────────────────────────────

  const renderModal = () => {
    const current = modal();
    if (!current) return null;

    return (
      <Switch>
        <Match when={current.kind === 'install-spec' ? current : undefined}>
          {m => (
            <PluginInstallPromptDialog
              initialValue={m().initialValue}
              error={modalError()}
              busy={task.busy()}
              busyText={
                cancelling()
                  ? translate('Cancelling…', 'Đang hủy…')
                  : translate('Installing plugin…', 'Đang cài plugin…')
              }
              width={effectiveWidth()}
              embedded={props.embedded}
              onChange={() => {
                if (modalError()) setModalError(undefined);
              }}
              onConfirm={handleInstallSpecSubmit}
              onCancel={popModal}
            />
          )}
        </Match>

        <Match when={current.kind === 'github-search-prompt' ? current : undefined}>
          {m => (
            <OpenDialogPrompt
              title={translate('Search GitHub Plugins', 'Tìm plugin trên GitHub')}
              subtitle={translate('Live GitHub discovery', 'Tìm trực tiếp trên GitHub')}
              description={[
                translate(
                  'Search public GitHub repositories for installable Cosmew & Claude plugins.',
                  'Tìm plugin cài được cho Cosmew và Claude trong các kho mã công khai trên GitHub.',
                ),
                translate(
                  'Matching results can be installed with 1 click; executable plugins pause until SHA-256 approval.',
                  'Chọn kết quả để cài. Plugin có thể thực thi vẫn tạm dừng cho đến khi bạn phê duyệt mã SHA-256.',
                ),
              ]}
              placeholder={translate(
                'e.g. chrome devtools, postgres, security hooks…',
                'Ví dụ: chrome devtools, postgres, security hooks…',
              )}
              initialValue={m().initialQuery}
              submitLabel={translate('Search', 'Tìm')}
              error={modalError()}
              busy={task.busy()}
              busyText={
                cancelling()
                  ? translate('Cancelling…', 'Đang hủy…')
                  : translate('Searching GitHub…', 'Đang tìm trên GitHub…')
              }
              width={effectiveWidth()}
              embedded={props.embedded}
              onChange={() => {
                if (modalError()) setModalError(undefined);
              }}
              onConfirm={handleGitHubSearchSubmit}
              onCancel={popModal}
            />
          )}
        </Match>

        <Match when={current.kind === 'github-search-results' ? current : undefined}>
          {m => (
            <PluginGitHubSearchView
              query={m().query}
              entries={m().entries}
              installedIds={installedIds()}
              installingSpec={installingSpec()}
              notice={notice()}
              busy={task.busy()}
              width={effectiveWidth()}
              embedded={props.embedded}
              onSelectItem={handleCatalogItemSelect}
              onSearchAgain={() => replaceModal({kind: 'github-search-prompt', initialQuery: m().query})}
              onClose={popModal}
            />
          )}
        </Match>

        <Match when={current.kind === 'confirm-trust' ? findPluginById(current.pluginId) : undefined}>
          {plugin => (
            <PluginTrustConfirmDialog
              plugin={plugin()}
              error={modalError()}
              busy={task.busy()}
              busyText={
                cancelling()
                  ? translate('Cancelling…', 'Đang hủy…')
                  : translate('Approving SHA-256 trust…', 'Đang phê duyệt mã SHA-256…')
              }
              width={effectiveWidth()}
              embedded={props.embedded}
              onConfirm={() => {
                const p = plugin();
                if (!p.contentHash) {
                  setModalError(
                    translate(
                      'Plugin is missing a valid SHA-256 content hash.',
                      'Plugin thiếu mã SHA-256 hợp lệ cho nội dung.',
                    ),
                  );
                  return;
                }
                runAction(
                  {type: 'trust', id: p.id, hash: p.contentHash},
                  {
                    busyText: translate(
                      `Approving SHA-256 trust for ${p.id}…`,
                      `Đang phê duyệt mã SHA-256 của ${p.id}…`,
                    ),
                    routeErrorToModal: true,
                    after: res => {
                      if (!res.ok) return;
                      handleTrustApproved(p, res);
                      popModal();
                      if (modal()?.kind === 'doctor') {
                        const refreshed = res.snapshot.plugins.find(item => item.id === p.id) ?? p;
                        runPluginDoctor(refreshed);
                      }
                    },
                  },
                );
              }}
              onCancel={() => {
                setNotice({
                  text: translate(
                    `${plugin().id} kept paused (untrusted). Review SHA-256 trust anytime in Installed.`,
                    `${plugin().id} vẫn tạm dừng vì chưa được tin cậy. Bạn có thể xem lại mã SHA-256 trong thẻ Đã cài.`,
                  ),
                  tone: 'warning',
                });
                popModal();
              }}
            />
          )}
        </Match>

        <Match when={current.kind === 'plugin-actions' ? findPluginById(current.pluginId) : undefined}>
          {plugin => (
            <PluginActionsDialog
              plugin={plugin()}
              canOpenMcp={Boolean(props.onOpenMcp)}
              notice={notice()}
              busy={task.busy()}
              width={effectiveWidth()}
              embedded={props.embedded}
              onAction={action => handlePluginAction(plugin(), action)}
              onClose={popModal}
            />
          )}
        </Match>

        <Match
          when={
            current.kind === 'doctor' && findPluginById(current.pluginId) && doctorReports()[current.pluginId]
              ? {plugin: findPluginById(current.pluginId)!, report: doctorReports()[current.pluginId]!}
              : undefined
          }
        >
          {state => (
            <PluginDoctorDialog
              plugin={state().plugin}
              report={state().report}
              notice={notice()}
              busy={task.busy()}
              width={effectiveWidth()}
              embedded={props.embedded}
              onQuickFix={check => handleDoctorQuickFix(state().plugin, check)}
              onRerun={() => runPluginDoctor(state().plugin)}
              onClose={popModal}
            />
          )}
        </Match>

        <Match when={current.kind === 'rollback' ? findPluginById(current.pluginId) : undefined}>
          {plugin => (
            <PluginRollbackDialog
              plugin={plugin()}
              notice={notice()}
              busy={task.busy()}
              width={effectiveWidth()}
              embedded={props.embedded}
              onRollback={() => {
                const p = plugin();
                runAction(
                  {type: 'rollback', id: p.id},
                  {
                    busyText: translate(`Rolling back ${p.id}…`, `Đang khôi phục ${p.id}…`),
                    after: res => {
                      if (!res.ok) return;
                      const updated = res.plugin ?? res.snapshot.plugins.find(item => item.id === p.id);
                      if (updated && pluginNeedsTrust(updated)) {
                        maybePromptTrust(updated, 'replace');
                      } else {
                        popModal();
                      }
                    },
                  },
                );
              }}
              onClose={popModal}
            />
          )}
        </Match>

        <Match when={current.kind === 'confirm-uninstall' ? findPluginById(current.pluginId) : undefined}>
          {plugin => (
            <PluginUninstallConfirmDialog
              plugin={plugin()}
              error={modalError()}
              busy={task.busy()}
              busyText={
                cancelling()
                  ? translate('Cancelling…', 'Đang hủy…')
                  : translate('Uninstalling plugin…', 'Đang gỡ plugin…')
              }
              width={effectiveWidth()}
              embedded={props.embedded}
              onConfirm={() => {
                const p = plugin();
                runAction(
                  {type: 'uninstall', id: p.id},
                  {
                    busyText: translate(`Uninstalling ${p.id}…`, `Đang gỡ ${p.id}…`),
                    routeErrorToModal: true,
                    after: res => {
                      if (res.ok) resetModals();
                    },
                  },
                );
              }}
              onCancel={popModal}
            />
          )}
        </Match>

        <Match when={current.kind === 'add-marketplace'}>
          <AddMarketplacePromptDialog
            error={modalError()}
            busy={task.busy()}
            busyText={
              cancelling()
                ? translate('Cancelling…', 'Đang hủy…')
                : translate('Adding marketplace…', 'Đang thêm kho plugin…')
            }
            width={effectiveWidth()}
            embedded={props.embedded}
            onChange={() => {
              if (modalError()) setModalError(undefined);
            }}
            onConfirm={raw => {
              const source = raw.trim();
              if (!source) {
                setModalError(
                  translate(
                    'Enter a marketplace source (owner/repo, HTTPS Git URL, or local path).',
                    'Nhập nguồn kho plugin (owner/repo, URL Git HTTPS hoặc đường dẫn cục bộ).',
                  ),
                );
                return;
              }
              runAction(
                {type: 'marketplace_add', source},
                {
                  busyText: translate(`Adding marketplace ${source}…`, `Đang thêm kho plugin ${source}…`),
                  routeErrorToModal: true,
                  after: res => {
                    if (!res.ok) return;
                    loadRecommendedCatalog(true);
                    popModal();
                  },
                },
              );
            }}
            onCancel={popModal}
          />
        </Match>

        <Match when={current.kind === 'marketplace-actions' ? findMarketplaceByName(current.marketplace) : undefined}>
          {mkt => (
            <MarketplaceActionsDialog
              marketplace={mkt()}
              installedIds={installedIds()}
              notice={notice()}
              busy={task.busy()}
              width={effectiveWidth()}
              embedded={props.embedded}
              onAction={action => handleMarketplaceAction(mkt().name, action)}
              onClose={popModal}
            />
          )}
        </Match>

        <Match
          when={current.kind === 'confirm-remove-marketplace' ? findMarketplaceByName(current.marketplace) : undefined}
        >
          {mkt => (
            <MarketplaceRemoveConfirmDialog
              marketplace={mkt()}
              installedIds={installedIds()}
              error={modalError()}
              busy={task.busy()}
              busyText={
                cancelling()
                  ? translate('Cancelling…', 'Đang hủy…')
                  : translate('Removing marketplace…', 'Đang bỏ đăng ký kho plugin…')
              }
              width={effectiveWidth()}
              embedded={props.embedded}
              onConfirm={() => {
                const name = mkt().name;
                runAction(
                  {type: 'marketplace_remove', name},
                  {
                    busyText: translate(`Removing marketplace ${name}…`, `Đang bỏ đăng ký kho plugin ${name}…`),
                    routeErrorToModal: true,
                    after: res => {
                      if (res.ok) {
                        if (browseMarketplace() === name) setBrowseMarketplace('All');
                        resetModals();
                      }
                    },
                  },
                );
              }}
              onCancel={popModal}
            />
          )}
        </Match>
      </Switch>
    );
  };

  // ── Primary Full-Viewport 1-Column Views (kept mounted when modal opens so position & query never reset) ──

  const mainActive = () => modal() === null && !task.busy();

  const renderMainTabs = () => (
    <Show
      when={snapshot().supported}
      fallback={
        <OpenDialogSelect
          title={translate('Plugins', 'Plugin')}
          filterable={false}
          options={[]}
          emptyText={translate('Not implemented', 'Chưa hỗ trợ')}
          width={effectiveWidth()}
          embedded={props.embedded}
          isActive={mainActive()}
          onClose={closeDialog}
        />
      }
    >
      <Switch>
        <Match when={tab() === 'Installed'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate('Plugins', 'Plugin')}
            placeholder={
              plugins().length > 0
                ? translate(
                    `Search ${plugins().length} installed ${plugins().length === 1 ? 'plugin' : 'plugins'}…`,
                    `Tìm trong ${plugins().length} plugin đã cài…`,
                  )
                : translate('Search installed plugins…', 'Tìm plugin đã cài…')
            }
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={installedBuilt().options}
            query={installedQuery()}
            onQueryChange={setInstalledQuery}
            emptyText={translate(
              'No plugins installed yet. Press Tab to browse catalog or Ctrl+A to install from spec.',
              'Chưa có plugin nào. Nhấn Tab để duyệt danh mục hoặc Ctrl+A để cài từ nguồn.',
            )}
            noMatchText={translate(
              `No installed plugins match "${safeText(installedQuery().trim())}". Press Esc to clear.`,
              `Không có plugin đã cài nào khớp với “${safeText(installedQuery().trim())}”. Nhấn Esc để xóa bộ lọc.`,
            )}
            notice={notice()}
            spaceMode="whenEmpty"
            spaceLabel={active => {
              if (!active) return undefined;
              const p = installedBuilt().byId.get(active.value);
              if (!p) return undefined;
              if (pluginNeedsTrust(p)) return translate('approve trust', 'phê duyệt tin cậy');
              return p.enabled ? translate('disable', 'tắt') : translate('enable', 'bật');
            }}
            onSpace={opt => {
              const p = installedBuilt().byId.get(opt.value);
              if (!p || task.busy()) return;
              if (pluginNeedsTrust(p)) {
                pushModal({kind: 'confirm-trust', pluginId: p.id});
                return;
              }
              runAction(
                {type: p.enabled ? 'disable' : 'enable', id: p.id},
                {
                  busyText: p.enabled
                    ? translate(`Disabling ${p.id}…`, `Đang tắt ${p.id}…`)
                    : translate(`Enabling ${p.id}…`, `Đang bật ${p.id}…`),
                },
              );
            }}
            selectLabel={translate('actions', 'thao tác')}
            keybinds={installedKeybinds()}
            width={effectiveWidth()}
            embedded={props.embedded}
            isActive={mainActive()}
            onSelect={opt => {
              const p = installedBuilt().byId.get(opt.value);
              if (p) pushModal({kind: 'plugin-actions', pluginId: p.id});
            }}
            onClose={closeDialog}
          />
        </Match>

        <Match when={tab() === 'Browse'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate('Plugins', 'Plugin')}
            placeholder={
              browseMarketplace() !== 'All'
                ? translate(
                    `Search ${safeText(browseMarketplace())} (${activeBrowseItems().length} plugins)…`,
                    `Tìm trong ${safeText(browseMarketplace())} (${activeBrowseItems().length} plugin)…`,
                  )
                : activeBrowseItems().length > 0
                  ? translate(
                      `Search ${activeBrowseItems().length} plugins & apps…`,
                      `Tìm trong ${activeBrowseItems().length} plugin và ứng dụng…`,
                    )
                  : translate('Search plugins & apps…', 'Tìm plugin và ứng dụng…')
            }
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={browseOptions()}
            query={browseQuery()}
            onQueryChange={setBrowseQuery}
            loading={browseLoading() && activeBrowseItems().length === 0}
            loadingText={translate(
              'Loading curated & marketplace plugins…',
              'Đang tải plugin đề xuất và plugin từ các kho…',
            )}
            emptyText={translate(
              'No plugins found. Press Ctrl+G to search GitHub or Ctrl+A to install from spec.',
              'Không tìm thấy plugin. Nhấn Ctrl+G để tìm trên GitHub hoặc Ctrl+A để cài từ nguồn.',
            )}
            noMatchText={translate(
              `No matches for "${safeText(browseQuery().trim())}". Press Ctrl+G to search GitHub or Esc to clear.`,
              `Không có kết quả cho “${safeText(browseQuery().trim())}”. Nhấn Ctrl+G để tìm GitHub hoặc Esc để xóa bộ lọc.`,
            )}
            notice={notice()}
            selectLabel={active => {
              if (!active) return translate('install', 'cài');
              if (active.value.startsWith('__starter:')) return translate('select', 'chọn');
              const item = browseBuilt().byValue.get(active.value);
              if (!item) return translate('select', 'chọn');
              return isCatalogItemInstalled(item, installedIds())
                ? translate('actions', 'thao tác')
                : translate('install', 'cài');
            }}
            closeLabel={
              browseQuery().length > 0
                ? translate('esc clear', 'esc xóa bộ lọc')
                : browseMarketplace() !== 'All'
                  ? translate('esc all', 'esc bỏ lọc kho')
                  : 'esc'
            }
            keybinds={browseKeybinds()}
            width={effectiveWidth()}
            embedded={props.embedded}
            isActive={mainActive()}
            onSelect={opt => {
              if (opt.value === '__starter:official') {
                addOfficialMarketplace();
                return;
              }
              if (opt.value === '__starter:install') {
                pushModal({kind: 'install-spec'});
                return;
              }
              if (opt.value === '__starter:github') {
                pushModal({kind: 'github-search-prompt', initialQuery: browseQuery().trim() || undefined});
                return;
              }
              const item = browseBuilt().byValue.get(opt.value);
              if (item) handleCatalogItemSelect(item);
            }}
            onClose={() => {
              if (browseMarketplace() !== 'All') {
                setBrowseMarketplace('All');
                return;
              }
              closeDialog();
            }}
          />
        </Match>

        <Match when={tab() === 'Import'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate('Plugins', 'Plugin')}
            placeholder={translate(
              'Search plugins from Claude Code, Codex, Cursor…',
              'Tìm plugin từ Claude Code, Codex, Cursor…',
            )}
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={importBuilt().options}
            query={importQuery()}
            onQueryChange={setImportQuery}
            loading={importScan.scanning() && importBuilt().options.length === 0}
            loadingText={translate(
              'Scanning Claude Code, Codex, Cursor & Gemini CLI…',
              'Đang quét Claude Code, Codex, Cursor và Gemini CLI…',
            )}
            emptyText={translate(
              'No plugins or marketplaces found in Claude Code, Codex, Cursor, or Gemini CLI. Press Ctrl+R to rescan.',
              'Không tìm thấy plugin hay kho plugin từ Claude Code, Codex, Cursor hoặc Gemini CLI. Nhấn Ctrl+R để quét lại.',
            )}
            noMatchText={translate(
              `No import candidates match "${safeText(importQuery().trim())}". Press Esc to clear.`,
              `Không có mục có thể nhập nào khớp với “${safeText(importQuery().trim())}”. Nhấn Esc để xóa bộ lọc.`,
            )}
            notice={notice()}
            selectLabel={active => {
              if (!active) return translate('import', 'nhập');
              const entry = importBuilt().byKey.get(active.value);
              if (!entry) return translate('select', 'chọn');
              if (entry.kind === 'candidate')
                return entry.candidate.alreadyInstalled
                  ? translate('actions', 'thao tác')
                  : translate('import', 'nhập');
              return entry.marketplace.alreadyRegistered
                ? translate('browse', 'duyệt')
                : translate('register', 'đăng ký');
            }}
            keybinds={importKeybinds()}
            width={effectiveWidth()}
            embedded={props.embedded}
            isActive={mainActive()}
            onSelect={opt => {
              const entry = importBuilt().byKey.get(opt.value);
              if (!entry) return;
              if (entry.kind === 'candidate') {
                handleImportCandidateSelect(entry.key, entry.candidate);
              } else {
                handleImportMarketplaceSelect(entry.key, entry.marketplace);
              }
            }}
            onClose={closeDialog}
          />
        </Match>

        <Match when={tab() === 'Marketplaces'}>
          <OpenDialogSelect<string, VisiblePluginTab>
            title={translate('Plugins', 'Plugin')}
            placeholder={
              marketplaces().length > 0
                ? translate(
                    `Search ${marketplaces().length} registered ${marketplaces().length === 1 ? 'marketplace' : 'marketplaces'}…`,
                    `Tìm trong ${marketplaces().length} kho plugin đã đăng ký…`,
                  )
                : translate('Search marketplaces…', 'Tìm kho plugin…')
            }
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={marketplacesBuilt().options}
            query={marketplacesQuery()}
            onQueryChange={setMarketplacesQuery}
            emptyText={translate(
              'No marketplaces configured. Press Ctrl+A to add one.',
              'Chưa có kho plugin nào. Nhấn Ctrl+A để thêm một kho.',
            )}
            noMatchText={translate(
              `No marketplaces match "${safeText(marketplacesQuery().trim())}". Press Esc to clear.`,
              `Không có kho plugin nào khớp với “${safeText(marketplacesQuery().trim())}”. Nhấn Esc để xóa bộ lọc.`,
            )}
            notice={notice()}
            selectLabel={active => {
              if (!active) return translate('actions', 'thao tác');
              const entry = marketplacesBuilt().byValue.get(active.value);
              if (!entry || entry.kind === 'marketplace') return translate('actions', 'thao tác');
              return 'add';
            }}
            keybinds={marketplacesKeybinds()}
            width={effectiveWidth()}
            embedded={props.embedded}
            isActive={mainActive()}
            onSelect={opt => {
              const entry = marketplacesBuilt().byValue.get(opt.value);
              if (!entry) return;
              if (entry.kind === 'marketplace') {
                pushModal({kind: 'marketplace-actions', marketplace: entry.marketplace.name});
              } else if (entry.kind === 'add-official') {
                addOfficialMarketplace();
              } else {
                pushModal({kind: 'add-marketplace'});
              }
            }}
            onClose={closeDialog}
          />
        </Match>
      </Switch>
    </Show>
  );

  const fillViewport = () => Boolean(fullScreen() && availableRows());
  const embeddedMainRows = () =>
    props.embedded && availableRows() !== undefined ? Math.max(8, availableRows()! - 3) : undefined;

  return (
    <Box
      flexDirection="column"
      width={effectiveWidth()}
      height={fillViewport() && !(props.embedded && modal() === null) ? availableRows() : undefined}
      maxHeight={props.embedded && modal() === null ? embeddedMainRows() : availableRows()}
      flexGrow={props.embedded && modal() === null && fillViewport() ? 1 : 0}
      minWidth={0}
      minHeight={0}
      overflow="hidden"
    >
      <Box
        flexDirection="column"
        width="100%"
        flexGrow={fillViewport() ? 1 : 0}
        minWidth={0}
        minHeight={0}
        visible={modal() === null}
      >
        <Show when={props.embedded && embeddedMainRows() !== undefined} fallback={renderMainTabs()}>
          <LiveDialog rows={embeddedMainRows()} fullScreen={fullScreen()}>
            {renderMainTabs()}
          </LiveDialog>
        </Show>
      </Box>
      <Show when={modal() !== null}>{renderModal()}</Show>
    </Box>
  );
}
