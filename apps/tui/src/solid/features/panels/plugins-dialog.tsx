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
import {useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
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
            const msg = 'Cancelled. Check plugin state before retrying.';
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
          if (!res.ok) {
            setNotice({text: res.message, tone: 'error'});
            if (opts?.routeErrorToModal) setModalError(res.message);
          } else {
            setNotice({text: res.message, tone: 'success'});
            setModalError(undefined);
          }
          completedResult = res;
        } catch (error) {
          if (!mounted) return;
          if (signal.aborted) {
            const msg = 'Cancelled. Check plugin state before retrying.';
            setNotice({text: msg, tone: 'warning'});
            if (opts?.routeErrorToModal) setModalError(msg);
            return;
          }
          const msg = error instanceof Error && error.message ? error.message : 'Plugin action failed.';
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
        setNotice({text: 'Cancelling…', tone: 'warning', busy: true});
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
      label: 'Installed',
      compactLabel: 'Mine',
      count: plugins().length,
    },
    {
      id: 'Browse',
      label: 'Browse',
      count: browseTabCount() > 0 || recommendedLoaded() ? browseTabCount() : undefined,
    },
    {
      id: 'Import',
      label: 'Import',
      compactLabel: 'Imp',
      count: importScan.scannedOnce() || importScan.newPluginCount() > 0 ? importScan.newPluginCount() : undefined,
    },
    {
      id: 'Marketplaces',
      label: 'Marketplaces',
      compactLabel: 'Mkts',
      count: marketplaces().length,
    },
  ]);

  // ── Installed Tab Options ────────────────────────────────────────────────

  const installedBuilt = createMemo(() => buildInstalledPluginOptions(plugins()));

  const installedKeybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'install-spec',
      chord: 'ctrl+a',
      title: 'install',
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'install-spec'}),
    },
    {
      id: 'update-all',
      chord: 'ctrl+u',
      title: 'update all',
      hidden: () => plugins().length === 0,
      disabled: () => task.busy(),
      onTrigger: () => runAction({type: 'update'}, {busyText: 'Updating all plugins…'}),
    },
    {
      id: 'reload',
      chord: 'ctrl+r',
      title: 'reload',
      disabled: () => task.busy(),
      onTrigger: () => runAction({type: 'reload'}, {busyText: 'Reloading plugins…'}),
    },
  ]);

  // ── Browse Tab Options ───────────────────────────────────────────────────

  const browseBuilt = createMemo(() =>
    buildBrowseSelectOptions({
      items: activeBrowseItems(),
      installedIds: installedIds(),
      installingSpec: installingSpec(),
      groupByCategory: true,
    }),
  );

  const browseStarterOptions = createMemo<OpenDialogSelectOption<string>[]>(() => {
    if (browseLoading() || activeBrowseItems().length > 0) return [];
    return [
      {
        id: 'starter:official',
        value: '__starter:official',
        title: 'Add official Claude marketplace',
        description: OFFICIAL_CLAUDE_MARKETPLACE,
        footer: 'Recommended',
        footerTone: 'accent',
        detail: [
          'Registers anthropics/claude-plugins-official so you can browse and install verified plugins with one click.',
          'Executable hooks and MCP servers remain paused until you approve their SHA-256 hash.',
        ],
      },
      {
        id: 'starter:install',
        value: '__starter:install',
        title: 'Install plugin from spec…',
        description: 'owner/repo, npm:<pkg>, Git URL, or local directory',
        footer: 'ctrl+a',
        detail: ['Install any Cosmew, Claude, Codex, or Cursor plugin directly by spec or path.'],
      },
      {
        id: 'starter:github',
        value: '__starter:github',
        title: 'Search GitHub plugins…',
        description: 'Search live GitHub repositories for installable plugins',
        footer: 'ctrl+g',
        detail: ['Runs live GitHub search and lets you install any matching repository with one click.'],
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
      title: 'install',
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'install-spec'}),
    },
    {
      id: 'github-search',
      chord: 'ctrl+g',
      title: 'github',
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'github-search-prompt', initialQuery: browseQuery().trim() || undefined}),
    },
    {
      id: 'browse-refresh',
      chord: 'ctrl+r',
      title: 'refresh',
      disabled: () => task.busy(),
      onTrigger: () => triggerBrowseRefresh(),
    },
    {
      id: 'browse-all-catalogs',
      chord: 'ctrl+l',
      title: 'all catalogs',
      hidden: () => browseMarketplace() === 'All',
      disabled: () => task.busy(),
      onTrigger: () => {
        setBrowseMarketplace('All');
        setNotice({text: 'Showing all catalogs.', tone: 'info'});
      },
    },
  ]);

  // ── Import Tab Options ───────────────────────────────────────────────────

  const importBuilt = createMemo(() =>
    buildPluginImportOptions({
      sources: importScan.sources(),
      importingKey: importingKey(),
    }),
  );

  const importKeybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'import-rescan',
      chord: 'ctrl+r',
      title: 'rescan',
      disabled: () => task.busy() || importScan.scanning(),
      onTrigger: () => {
        setNotice({text: 'Rescanning Claude Code, Codex, Cursor & Gemini CLI…', tone: 'info'});
        importScan.rescan();
      },
    },
  ]);

  // ── Marketplaces Tab Options ─────────────────────────────────────────────

  const marketplacesBuilt = createMemo(() => buildMarketplaceSelectOptions(marketplaces(), installedIds()));

  const marketplacesKeybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'add-marketplace',
      chord: 'ctrl+a',
      title: 'add',
      disabled: () => task.busy(),
      onTrigger: () => pushModal({kind: 'add-marketplace'}),
    },
    {
      id: 'refresh-marketplaces',
      chord: 'ctrl+r',
      title: 'refresh all',
      hidden: () => marketplaces().length === 0,
      disabled: () => task.busy(),
      onTrigger: () => runAction({type: 'marketplace_refresh'}, {busyText: 'Refreshing all marketplaces…'}),
    },
  ]);

  // ── Domain Actions & Security Gate (SHA-256 Trust Invariant) ─────────────

  const maybePromptTrust = (plugin: InstalledPluginView | undefined, mode: 'push' | 'replace' = 'push') => {
    if (!plugin || !pluginNeedsTrust(plugin)) return false;
    setNotice({
      text: `${plugin.id} is paused — review grants & approve SHA-256 trust.`,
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
        ? `Open Plugin Actions → Configure Plugin MCP (${serverName}) if it needs API keys or OAuth.`
        : `Open /mcp to configure ${serverName} API keys or OAuth.`;
      setNotice({text: `${res.message} ${hint}`, tone: 'success'});
    }
  };

  const triggerBrowseRefresh = () => {
    const mkt = browseMarketplace();
    if (mkt !== 'All' && marketplaces().some(m => m.name === mkt)) {
      runAction({type: 'marketplace_refresh', name: mkt}, {busyText: `Refreshing ${mkt}…`});
      return;
    }
    if (marketplaces().length > 0) {
      runAction(
        {type: 'marketplace_refresh'},
        {
          busyText: 'Refreshing catalogs…',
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
        busyText: 'Adding official Claude marketplace…',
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
        setNotice({text: `${item.name} is installed. Switch to Installed to manage.`, tone: 'info'});
      }
      return;
    }
    setInstallingSpec(item.installSpec);
    runAction(
      {type: 'install', sourcePath: item.installSpec},
      {
        busyText: `Installing ${item.name}…`,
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
      setModalError('Enter a plugin source (owner/repo, npm:pkg, plugin@marketplace, Git URL, or path).');
      return;
    }
    runAction(
      {type: 'install', sourcePath},
      {
        busyText: `Installing ${sourcePath}…`,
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
      setModalError('Enter keywords to search GitHub plugins.');
      return;
    }
    runAction(
      {type: 'search', query, includeGitHub: true},
      {
        busyText: `Searching GitHub for "${query}"…`,
        routeErrorToModal: true,
        after: res => {
          if (!res.ok) return;
          const entries = res.entries ?? [];
          setNotice({
            text:
              entries.length > 0
                ? `Found ${entries.length} GitHub ${entries.length === 1 ? 'plugin' : 'plugins'} for "${query}".`
                : `No GitHub plugins matched "${query}".`,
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
        busyText: `Importing ${candidate.name}…`,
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
        busyText: `Registering marketplace ${mkt.name}…`,
      },
    );
  };

  const runPluginDoctor = (plugin: InstalledPluginView, opts?: {pushIfClosed?: boolean}) => {
    runAction(
      {type: 'doctor', id: plugin.id},
      {
        busyText: `Running doctor on ${plugin.id}…`,
        after: res => {
          if (!res.ok) return;
          const report = res.doctor?.find(r => r.pluginId === plugin.id) ?? res.doctor?.[0];
          if (!report) return;
          setDoctorReports(prev => ({...prev, [plugin.id]: report}));
          const issues = report.checks.filter(c => c.status !== 'ok').length;
          setNotice({
            text:
              issues === 0
                ? `Doctor: ${plugin.id} is healthy (${report.checks.length} checks passed).`
                : `Doctor: ${plugin.id} has ${issues} ${issues === 1 ? 'issue' : 'issues'} (${report.status}).`,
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
              ? `Open /mcp and select "${server}" to configure credentials or OAuth.`
              : 'Open /mcp to configure MCP environment variables or authentication.',
            tone: 'info',
          });
        }
        return;
      }
      case 'enable':
        runAction(
          {type: 'enable', id: plugin.id},
          {
            busyText: `Enabling ${plugin.id}…`,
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
            busyText: `Updating ${plugin.id}…`,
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
            busyText: `Updating ${plugin.id}…`,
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
          {busyText: plugin.enabled ? `Disabling ${plugin.id}…` : `Enabling ${plugin.id}…`},
        );
        return;
      case 'revoke-trust':
        runAction({type: 'revoke', id: plugin.id}, {busyText: `Revoking SHA-256 trust for ${plugin.id}…`});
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
      runAction({type: 'marketplace_refresh', name: mktName}, {busyText: `Refreshing ${mktName}…`});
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
              busyText={cancelling() ? 'Cancelling…' : 'Installing plugin…'}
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
              title="Search GitHub Plugins"
              subtitle="Live GitHub discovery"
              description={[
                'Search public GitHub repositories for installable Cosmew & Claude plugins.',
                'Matching results can be installed with 1 click; executable plugins pause until SHA-256 approval.',
              ]}
              placeholder="e.g. chrome devtools, postgres, security hooks…"
              initialValue={m().initialQuery}
              submitLabel="Search"
              error={modalError()}
              busy={task.busy()}
              busyText={cancelling() ? 'Cancelling…' : 'Searching GitHub…'}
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
              busyText={cancelling() ? 'Cancelling…' : 'Approving SHA-256 trust…'}
              width={effectiveWidth()}
              embedded={props.embedded}
              onConfirm={() => {
                const p = plugin();
                if (!p.contentHash) {
                  setModalError('Plugin is missing a valid SHA-256 content hash.');
                  return;
                }
                runAction(
                  {type: 'trust', id: p.id, hash: p.contentHash},
                  {
                    busyText: `Approving SHA-256 trust for ${p.id}…`,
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
                  text: `${plugin().id} kept paused (untrusted). Review SHA-256 trust anytime in Installed.`,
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
                    busyText: `Rolling back ${p.id}…`,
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
              busyText={cancelling() ? 'Cancelling…' : 'Uninstalling plugin…'}
              width={effectiveWidth()}
              embedded={props.embedded}
              onConfirm={() => {
                const p = plugin();
                runAction(
                  {type: 'uninstall', id: p.id},
                  {
                    busyText: `Uninstalling ${p.id}…`,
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
            busyText={cancelling() ? 'Cancelling…' : 'Adding marketplace…'}
            width={effectiveWidth()}
            embedded={props.embedded}
            onChange={() => {
              if (modalError()) setModalError(undefined);
            }}
            onConfirm={raw => {
              const source = raw.trim();
              if (!source) {
                setModalError('Enter a marketplace source (owner/repo, HTTPS Git URL, or local path).');
                return;
              }
              runAction(
                {type: 'marketplace_add', source},
                {
                  busyText: `Adding marketplace ${source}…`,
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
              busyText={cancelling() ? 'Cancelling…' : 'Removing marketplace…'}
              width={effectiveWidth()}
              embedded={props.embedded}
              onConfirm={() => {
                const name = mkt().name;
                runAction(
                  {type: 'marketplace_remove', name},
                  {
                    busyText: `Removing marketplace ${name}…`,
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
          title="Plugins"
          filterable={false}
          options={[]}
          emptyText="Not implemented"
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
            title="Plugins"
            placeholder={
              plugins().length > 0
                ? `Search ${plugins().length} installed ${plugins().length === 1 ? 'plugin' : 'plugins'}…`
                : 'Search installed plugins…'
            }
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={installedBuilt().options}
            query={installedQuery()}
            onQueryChange={setInstalledQuery}
            emptyText="No plugins installed yet. Press Tab to browse catalog or Ctrl+A to install from spec."
            noMatchText={`No installed plugins match "${safeText(installedQuery().trim())}". Press Esc to clear.`}
            notice={notice()}
            spaceMode="whenEmpty"
            spaceLabel={active => {
              if (!active) return undefined;
              const p = installedBuilt().byId.get(active.value);
              if (!p) return undefined;
              if (pluginNeedsTrust(p)) return 'approve trust';
              return p.enabled ? 'disable' : 'enable';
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
                {busyText: p.enabled ? `Disabling ${p.id}…` : `Enabling ${p.id}…`},
              );
            }}
            selectLabel="actions"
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
            title="Plugins"
            placeholder={
              browseMarketplace() !== 'All'
                ? `Search ${safeText(browseMarketplace())} (${activeBrowseItems().length} plugins)…`
                : activeBrowseItems().length > 0
                  ? `Search ${activeBrowseItems().length} plugins & apps…`
                  : 'Search plugins & apps…'
            }
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={browseOptions()}
            query={browseQuery()}
            onQueryChange={setBrowseQuery}
            loading={browseLoading() && activeBrowseItems().length === 0}
            loadingText="Loading curated & marketplace plugins…"
            emptyText="No plugins found. Press Ctrl+G to search GitHub or Ctrl+A to install from spec."
            noMatchText={`No matches for "${safeText(browseQuery().trim())}". Press Ctrl+G to search GitHub or Esc to clear.`}
            notice={notice()}
            selectLabel={active => {
              if (!active) return 'install';
              if (active.value.startsWith('__starter:')) return 'select';
              const item = browseBuilt().byValue.get(active.value);
              if (!item) return 'select';
              return isCatalogItemInstalled(item, installedIds()) ? 'actions' : 'install';
            }}
            closeLabel={browseQuery().length > 0 ? 'esc clear' : browseMarketplace() !== 'All' ? 'esc all' : 'esc'}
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
            title="Plugins"
            placeholder="Search plugins from Claude Code, Codex, Cursor…"
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={importBuilt().options}
            query={importQuery()}
            onQueryChange={setImportQuery}
            loading={importScan.scanning() && importBuilt().options.length === 0}
            loadingText="Scanning Claude Code, Codex, Cursor & Gemini CLI…"
            emptyText="No plugins or marketplaces found in Claude Code, Codex, Cursor, or Gemini CLI. Press Ctrl+R to rescan."
            noMatchText={`No import candidates match "${safeText(importQuery().trim())}". Press Esc to clear.`}
            notice={notice()}
            selectLabel={active => {
              if (!active) return 'import';
              const entry = importBuilt().byKey.get(active.value);
              if (!entry) return 'select';
              if (entry.kind === 'candidate') return entry.candidate.alreadyInstalled ? 'actions' : 'import';
              return entry.marketplace.alreadyRegistered ? 'browse' : 'register';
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
            title="Plugins"
            placeholder={
              marketplaces().length > 0
                ? `Search ${marketplaces().length} registered ${marketplaces().length === 1 ? 'marketplace' : 'marketplaces'}…`
                : 'Search marketplaces…'
            }
            tabs={visibleTabs()}
            selectedTab={tab()}
            onSelectTab={switchTab}
            options={marketplacesBuilt().options}
            query={marketplacesQuery()}
            onQueryChange={setMarketplacesQuery}
            emptyText="No marketplaces configured. Press Ctrl+A to add one."
            noMatchText={`No marketplaces match "${safeText(marketplacesQuery().trim())}". Press Esc to clear.`}
            notice={notice()}
            selectLabel={active => {
              if (!active) return 'actions';
              const entry = marketplacesBuilt().byValue.get(active.value);
              if (!entry || entry.kind === 'marketplace') return 'actions';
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
