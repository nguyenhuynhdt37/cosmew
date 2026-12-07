/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Match, Show, Switch} from 'solid-js';
import type {PluginManagementAction, PluginManagementResult, PluginMarketplaceEntryView} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  ClickableFooterBar,
  Panel,
  StudioTabs,
  TextLine,
  canSplitMasterDetail,
  createDialogStack,
  useDialogFullScreen,
  useDialogRows,
  useFilterableList,
  useMasterDetailFocus,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioOverviewSegment,
  type StudioTabItem,
} from '../../ui';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {
  AddMarketplaceView,
  buildMarketplaceBrowseFooterItems,
  buildMarketplaceEmptyFooterItems,
  buildMarketplaceInspectActions,
  buildMarketplaceManageFooterItems,
  buildMarketplaceManageItems,
  handleMarketplaceCatalogKey,
  handleMarketplaceManageKey,
  MarketplaceBrowserView,
  MarketplaceEmptyBrowseView,
  MarketplaceInspectView,
  MarketplaceManageView,
  MarketplaceRemoveConfirmView,
  OFFICIAL_CLAUDE_MARKETPLACE,
  submitMarketplaceBrowse,
} from './plugins-marketplace';
import {
  buildPluginActions,
  buildPluginRootItems,
  buildPluginsMainFooterItems,
  InstallPluginView,
  PluginActionsView,
  PluginsMainView,
  PluginUninstallConfirmView,
  type PluginFeedback,
  type PluginRootRow,
} from './plugin-detail';

export const PLUGIN_STUDIO_TABS = ['Installed', 'Browse', 'Install', 'Marketplaces'] as const;
export type PluginStudioTab = (typeof PLUGIN_STUDIO_TABS)[number];

export interface PluginsDialogProps extends DialogProps {
  embedded?: boolean;
  initialTab?: PluginStudioTab;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
}

type PluginDialogModal =
  | {kind: 'actions'}
  | {kind: 'confirm-uninstall'}
  | {kind: 'add-marketplace'}
  | {kind: 'inspect-marketplace'; marketplace: string}
  | {kind: 'confirm-remove-marketplace'; marketplace: string};

export function PluginsDialog(props: PluginsDialogProps) {
  const client = useClient();
  const overlay = useOverlay();
  const theme = useTheme();
  const {revision} = useDialogRefresh();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const snapshot = createMemo(() => {
    revision();
    return client.plugins();
  });
  const plugins = () => snapshot().plugins;
  const marketplaces = () => snapshot().marketplaces ?? [];
  const installedIds = createMemo(() => {
    const ids = new Set<string>();
    for (const p of plugins()) {
      ids.add(p.id);
      if (p.source?.kind === 'marketplace') {
        ids.add(`${p.source.pluginName}@${p.source.marketplace}`);
      } else if (p.name) {
        ids.add(p.name);
      }
    }
    return ids;
  });

  const [tab, setTab] = createSignal<PluginStudioTab>(props.initialTab ?? 'Installed');
  const [browseMarketplaceName, setBrowseMarketplaceName] = createSignal<string | undefined>(undefined);
  const [browseEmptyCursor, setBrowseEmptyCursor] = createSignal(0);
  const modalStack = createDialogStack<PluginDialogModal | null>(null);
  const modal = modalStack.current;
  const [actionCursor, setActionCursor] = createSignal(0);
  const [confirmCursor, setConfirmCursor] = createSignal(0);
  const [mktCursor, setMktCursor] = createSignal(0);
  const [mktActionCursor, setMktActionCursor] = createSignal(0);
  const [mktRemoveCursor, setMktRemoveCursor] = createSignal(0);
  const [cancelling, setCancelling] = createSignal(false);
  const [feedback, setFeedback] = createSignal<PluginFeedback | null>(null);

  const totalCatalogPlugins = createMemo(() => marketplaces().reduce((sum, m) => sum + m.plugins.length, 0));

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    let active = 0;
    let needsTrust = 0;
    let disabled = 0;
    let issues = 0;
    for (const plugin of plugins()) {
      if (plugin.diagnostics.length > 0) issues++;
      if (!plugin.enabled) {
        disabled++;
      } else if (plugin.trustState === 'untrusted' || plugin.trustState === 'trust-changed') {
        needsTrust++;
      } else {
        active++;
      }
    }
    const list: StudioOverviewSegment[] = [];
    if (active > 0) list.push({label: `${active} active`, tone: 'success'});
    if (needsTrust > 0) list.push({label: `${needsTrust} needs trust`, tone: 'warning'});
    if (disabled > 0) list.push({label: `${disabled} disabled`, tone: 'foregroundMuted'});
    if (issues > 0) list.push({label: `${issues} ${issues === 1 ? 'issue' : 'issues'}`, tone: 'error'});
    return list;
  });

  const tabItems = createMemo<readonly StudioTabItem<PluginStudioTab>[]>(() => [
    {
      id: 'Installed',
      label: 'Installed',
      compactLabel: 'Mine',
      count: plugins().length,
      attention: snapshot().untrustedCount > 0,
    },
    {
      id: 'Browse',
      label: 'Browse',
      count: totalCatalogPlugins() > 0 ? totalCatalogPlugins() : undefined,
    },
    {
      id: 'Install',
      label: 'Install',
    },
    {
      id: 'Marketplaces',
      label: 'Marketplaces',
      compactLabel: 'Catalogs',
      count: marketplaces().length > 0 ? marketplaces().length : undefined,
    },
  ]);

  const allRootItems = createMemo<PluginRootRow[]>(() =>
    buildPluginRootItems({
      plugins: plugins(),
      supported: snapshot().supported,
      width: size.width,
      marketplaceCount: marketplaces().length,
      totalCatalogPlugins: totalCatalogPlugins(),
    }),
  );

  const canSplitWide = () => canSplitMasterDetail(Math.max(20, size.width - 4), availableRows(), 92, 18);

  let rootListRef: ReturnType<typeof useFilterableList<PluginRootRow>> | undefined;
  const listRows = (selectedRow?: PluginRootRow) => {
    const rows = availableRows();
    const searchOverhead = rootListRef && (rootListRef.filtering() || rootListRef.query()) ? 3 : 0;
    if (fullScreen() && rows !== undefined && !props.embedded) {
      const tabHintOverhead = size.width >= 56 ? 1 : 0;
      const dividerOverhead = rows >= 18 ? 1 : 0;
      const emptyIntroOverhead = plugins().length === 0 ? 2 : 0;
      const feedbackOverhead = feedback() ? 1 : 0;
      const compactDetailReserve = canSplitWide() ? 0 : selectedRow?.kind === 'plugin' ? 4 : 1;
      const budget = Math.max(
        2,
        rows -
          (5 +
            tabHintOverhead +
            dividerOverhead +
            emptyIntroOverhead +
            feedbackOverhead +
            searchOverhead +
            compactDetailReserve),
      );
      return props.visibleRows !== undefined ? Math.max(1, Math.min(props.visibleRows, budget)) : budget;
    }
    return Math.max(
      1,
      Math.min(size.visibleRows, Math.max(2, (rows ?? 24) - (size.width < 64 ? 9 : 11) - searchOverhead)),
    );
  };

  const rootList = useFilterableList<PluginRootRow>({
    items: allRootItems,
    match: (row, q, isFiltering) =>
      row.kind === 'plugin'
        ? !q || `${row.plugin.id} ${row.plugin.name ?? ''} ${row.plugin.trustState}`.toLocaleLowerCase().includes(q)
        : !q && !isFiltering,
    pageSize: listRows,
  });
  rootListRef = rootList;

  const selected = () => {
    const row = rootList.selected();
    return row?.kind === 'plugin' ? row.plugin : undefined;
  };

  const activeMarketplace = createMemo(() => {
    const list = marketplaces();
    if (list.length === 0) return undefined;
    const preferred = browseMarketplaceName();
    return (preferred ? list.find(m => m.name === preferred) : undefined) ?? list[0];
  });

  let catalogListRef: ReturnType<typeof useFilterableList<PluginMarketplaceEntryView>> | undefined;
  const catalogListRows = () => {
    const rows = availableRows();
    const pillsOverhead = marketplaces().length >= 2 ? 1 : 0;
    const searchOverhead = catalogListRef && (catalogListRef.filtering() || catalogListRef.query()) ? 3 : 0;
    if (fullScreen() && rows !== undefined && !props.embedded) {
      const tabHintOverhead = size.width >= 56 ? 1 : 0;
      const dividerOverhead = rows >= 18 ? 1 : 0;
      const feedbackOverhead = feedback() ? 1 : 0;
      const compactDetailReserve = canSplitWide() ? 0 : 2;
      const budget = Math.max(
        2,
        rows -
          (5 +
            tabHintOverhead +
            pillsOverhead +
            dividerOverhead +
            feedbackOverhead +
            searchOverhead +
            compactDetailReserve),
      );
      return props.visibleRows !== undefined ? Math.max(1, Math.min(props.visibleRows, budget)) : budget;
    }
    return Math.max(
      1,
      Math.min(
        size.visibleRows,
        Math.max(2, (rows ?? 24) - (size.width < 64 ? 10 : 12) - pillsOverhead - searchOverhead),
      ),
    );
  };

  const catalogList = useFilterableList<PluginMarketplaceEntryView>({
    items: () => activeMarketplace()?.plugins ?? [],
    match: (entry, q) => `${entry.name} ${entry.category ?? ''} ${entry.description}`.toLocaleLowerCase().includes(q),
    pageSize: catalogListRows,
  });
  catalogListRef = catalogList;

  const mktManageItems = createMemo(() => buildMarketplaceManageItems(marketplaces(), size.width));
  const clampedMktCursor = () => Math.min(mktCursor(), Math.max(0, mktManageItems().length - 1));
  const inspectedMkt = () => {
    const current = modal();
    return current?.kind === 'inspect-marketplace' || current?.kind === 'confirm-remove-marketplace'
      ? marketplaces().find(m => m.name === current.marketplace)
      : undefined;
  };

  const focusInstalledPluginAndPromptTrust = (pluginId: string, list = plugins()) => {
    const idx = list.findIndex(
      p =>
        p.id === pluginId ||
        (p.source?.kind === 'marketplace' && `${p.source.pluginName}@${p.source.marketplace}` === pluginId) ||
        p.name === pluginId,
    );
    if (idx >= 0) {
      rootList.setIndex(idx);
      const installed = list[idx];
      if (installed && (installed.trustState === 'untrusted' || installed.trustState === 'trust-changed')) {
        setActionCursor(0);
        modalStack.push({kind: 'actions'});
      }
    }
  };

  const runAction = (action: PluginManagementAction, after?: (res: PluginManagementResult) => void) => {
    if (task.busy()) return;
    setCancelling(false);
    void task.run(async signal => {
      try {
        const res = await client.managePlugin(action, signal);
        if (signal.aborted) {
          setFeedback({text: 'Cancelled. Check plugin state before retrying.', tone: 'warning'});
          return;
        }
        setFeedback({text: res.message, tone: res.ok ? 'success' : 'error'});
        after?.(res);
      } catch (error) {
        if (signal.aborted) {
          setFeedback({text: 'Cancelled. Check plugin state before retrying.', tone: 'warning'});
          return;
        }
        setFeedback({
          text: error instanceof Error && error.message ? error.message : 'Plugin action failed.',
          tone: 'error',
        });
      } finally {
        setCancelling(false);
      }
    });
  };

  const openMarketplaceBrowser = (name?: string) => {
    const list = marketplaces();
    const target = name ?? list[0]?.name;
    catalogList.clearFilter();
    browseFocus.focusMaster();
    rootFocus.focusMaster();
    if (target) setBrowseMarketplaceName(target);
    else setBrowseEmptyCursor(0);
    setTab('Browse');
  };

  const switchTab = (next: PluginStudioTab, opts?: {keepFeedback?: boolean}) => {
    if (task.busy() || modal() !== null || !snapshot().supported) return;
    if (!opts?.keepFeedback) setFeedback(null);
    rootList.clearFilter();
    catalogList.clearFilter();
    rootFocus.focusMaster();
    browseFocus.focusMaster();
    if (next === 'Browse') {
      const currentName = browseMarketplaceName();
      const exists = currentName && marketplaces().some(m => m.name === currentName);
      if (!exists) setBrowseMarketplaceName(marketplaces()[0]?.name);
      setBrowseEmptyCursor(0);
    } else if (next === 'Marketplaces') {
      setMktCursor(0);
    }
    setTab(next);
  };

  const addOfficialMarketplace = () => {
    runAction({type: 'marketplace_add', source: OFFICIAL_CLAUDE_MARKETPLACE}, res => {
      if (res.ok) {
        const list = res.snapshot.marketplaces ?? marketplaces();
        const next = list.find(m => m.name === 'claude-plugins-official') ?? list[0];
        if (next) {
          modalStack.reset(null);
          openMarketplaceBrowser(next.name);
        }
      }
    });
  };

  const triggerRootAction = (action: Extract<PluginRootRow, {kind: 'action'}>['action']) => {
    setFeedback(null);
    if (action === 'browse') openMarketplaceBrowser();
    else if (action === 'marketplaces') switchTab('Marketplaces');
    else if (action === 'add_official') addOfficialMarketplace();
    else if (action === 'add_marketplace') modalStack.push({kind: 'add-marketplace'});
    else if (action === 'install') switchTab('Install');
    else if (action === 'update_all') runAction({type: 'update'});
  };

  const pluginActions = createMemo(() => {
    const sel = selected();
    if (!sel) return [];
    return buildPluginActions(sel, {
      onCloseActions: () => {
        setFeedback(null);
        modalStack.pop();
      },
      onDoneAction: () => {
        modalStack.pop();
      },
      onRunAction: runAction,
      onRequestUninstall: () => {
        setFeedback(null);
        setConfirmCursor(0);
        modalStack.replace({kind: 'confirm-uninstall'});
      },
    });
  });

  const mktActionsForSelected = createMemo(() => {
    const mkt = inspectedMkt();
    if (!mkt) return [];
    return buildMarketplaceInspectActions(mkt, {
      onBrowse: name => {
        setFeedback(null);
        modalStack.reset(null);
        openMarketplaceBrowser(name);
      },
      onRefresh: name =>
        runAction({type: 'marketplace_refresh', name}, res => {
          if (res.ok) modalStack.pop();
        }),
      onRemove: name => {
        setFeedback(null);
        setMktRemoveCursor(0);
        modalStack.push({kind: 'confirm-remove-marketplace', marketplace: name});
      },
      onBack: () => {
        setFeedback(null);
        modalStack.pop();
      },
    });
  });

  const rootSplit = () =>
    modal() === null &&
    tab() === 'Installed' &&
    canSplitMasterDetail(Math.max(20, size.width - 4), availableRows(), 92, 18);
  const browseSplit = () =>
    modal() === null &&
    tab() === 'Browse' &&
    Boolean(activeMarketplace()) &&
    canSplitMasterDetail(Math.max(20, size.width - 4), availableRows(), 92, 18);

  const rootInspectorActions = createMemo<InspectorActionItem[]>(() => {
    const row = rootList.selected();
    if (!row) return [];
    if (row.kind === 'plugin') {
      const sel = row.plugin;
      const list: InspectorActionItem[] = [];
      if (sel.contentHash && (sel.trustState === 'untrusted' || sel.trustState === 'trust-changed')) {
        list.push({
          id: 'trust',
          label: 'Trust plugin (SHA-256)',
          tone: 'warning',
          hint: 't',
          onTrigger: () => runAction({type: 'trust', id: sel.id, hash: sel.contentHash!}),
        });
      }
      list.push({
        id: 'toggle',
        label: sel.enabled ? 'Disable plugin' : 'Enable plugin',
        hint: 'Space',
        onTrigger: () => runAction({type: sel.enabled ? 'disable' : 'enable', id: sel.id}),
      });
      if (sel.trustState === 'trusted') {
        list.push({
          id: 'revoke',
          label: 'Revoke SHA-256 trust',
          hint: 't',
          onTrigger: () => runAction({type: 'revoke', id: sel.id}),
        });
      }
      list.push({
        id: 'update',
        label: 'Update plugin',
        hint: 'u',
        onTrigger: () => runAction({type: 'update', id: sel.id}),
      });
      list.push({
        id: 'uninstall',
        label: 'Uninstall plugin…',
        tone: 'error',
        hint: 'x',
        onTrigger: () => {
          setFeedback(null);
          setConfirmCursor(0);
          modalStack.push({kind: 'confirm-uninstall'});
        },
      });
      return list;
    }
    return [
      {
        id: row.id,
        label: row.label.replace(/…$/, ''),
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => triggerRootAction(row.action),
      },
    ];
  });

  const browseInspectorActions = createMemo<InspectorActionItem[]>(() => {
    const entry = catalogList.selected();
    const mkt = activeMarketplace();
    if (!entry || !mkt) return [];
    const qualified = `${entry.name}@${mkt.name}`;
    const isInstalled = installedIds().has(qualified) || installedIds().has(entry.name);
    if (isInstalled) {
      return [
        {
          id: 'manage',
          label: 'Open installed plugin',
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => {
            setFeedback(null);
            catalogList.clearFilter();
            rootList.clearFilter();
            setTab('Installed');
            focusInstalledPluginAndPromptTrust(installedIds().has(qualified) ? qualified : entry.name);
          },
        },
      ];
    }
    return [
      {
        id: 'install',
        label: `Install ${entry.name}`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () =>
          runAction({type: 'install', sourcePath: qualified}, res => {
            if (res.ok && res.plugin) {
              catalogList.clearFilter();
              rootList.clearFilter();
              setTab('Installed');
              focusInstalledPluginAndPromptTrust(res.plugin.id, res.snapshot.plugins);
            }
          }),
      },
    ];
  });

  const rootFocus = useMasterDetailFocus({
    enabled: rootSplit,
    actions: rootInspectorActions,
    isInputBusy: () => task.busy() || rootList.filtering(),
  });

  const browseFocus = useMasterDetailFocus({
    enabled: browseSplit,
    actions: browseInspectorActions,
    isInputBusy: () => task.busy() || catalogList.filtering(),
  });

  const detailFocusLocked = () => rootFocus.detailFocused() || browseFocus.detailFocused();

  createEffect(() => {
    props.onSubflowChange?.(
      Boolean(
        task.busy() ||
        modal() !== null ||
        tab() === 'Install' ||
        rootList.filtering() ||
        rootList.query() ||
        catalogList.filtering() ||
        catalogList.query() ||
        detailFocusLocked(),
      ),
    );
  });

  const isTextEntryStep = () =>
    modal()?.kind === 'add-marketplace' || (modal() === null && snapshot().supported && tab() === 'Install');

  const canSwitchTabsByKey = () =>
    !props.embedded &&
    snapshot().supported &&
    !task.busy() &&
    modal() === null &&
    !rootList.filtering() &&
    !rootList.query() &&
    !catalogList.filtering() &&
    !catalogList.query() &&
    !detailFocusLocked();

  const cycleStudioTab = (delta: 1 | -1) => {
    const currentTab = tab();
    if (currentTab === 'Browse' && marketplaces().length > 1) {
      const list = marketplaces();
      const idx = list.findIndex(m => m.name === activeMarketplace()?.name);
      const nextMktIdx = idx + delta;
      if (idx >= 0 && nextMktIdx >= 0 && nextMktIdx < list.length) {
        setFeedback(null);
        openMarketplaceBrowser(list[nextMktIdx]!.name);
        return;
      }
    }
    const tabIdx = PLUGIN_STUDIO_TABS.indexOf(currentTab);
    const nextTab = PLUGIN_STUDIO_TABS[(tabIdx + delta + PLUGIN_STUDIO_TABS.length) % PLUGIN_STUDIO_TABS.length]!;
    if (nextTab === 'Browse' && delta === -1 && marketplaces().length > 1) {
      switchTab('Browse');
      setBrowseMarketplaceName(marketplaces()[marketplaces().length - 1]?.name);
      return;
    }
    switchTab(nextTab);
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          cycleStudioTab(1);
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          cycleStudioTab(-1);
        },
      },
    },
    {isActive: canSwitchTabsByKey},
  );

  useKeymap(
    {
      close: () => {
        setCancelling(true);
        task.cancel();
      },
    },
    {isActive: task.busy},
  );

  useKeymap(
    {
      previous: () => {
        const currentModal = modal()?.kind;
        if (currentModal === 'confirm-uninstall') {
          setConfirmCursor(n => Math.max(0, n - 1));
          return;
        }
        if (currentModal === 'confirm-remove-marketplace') {
          setMktRemoveCursor(n => Math.max(0, n - 1));
          return;
        }
        if (currentModal === 'actions') {
          setActionCursor(n => Math.max(0, n - 1));
          return;
        }
        if (currentModal === 'inspect-marketplace') {
          setMktActionCursor(n => Math.max(0, n - 1));
          return;
        }
        if (tab() === 'Browse') {
          if (activeMarketplace()) catalogList.move(-1);
          else setBrowseEmptyCursor(n => Math.max(0, n - 1));
        } else if (tab() === 'Marketplaces') {
          setMktCursor(n => Math.max(0, n - 1));
        } else {
          rootList.move(-1);
        }
      },
      next: () => {
        const currentModal = modal()?.kind;
        if (currentModal === 'confirm-uninstall') {
          setConfirmCursor(n => Math.min(1, n + 1));
          return;
        }
        if (currentModal === 'confirm-remove-marketplace') {
          setMktRemoveCursor(n => Math.min(1, n + 1));
          return;
        }
        if (currentModal === 'actions') {
          setActionCursor(n => Math.min(Math.max(0, pluginActions().length - 1), n + 1));
          return;
        }
        if (currentModal === 'inspect-marketplace') {
          setMktActionCursor(n => Math.min(Math.max(0, mktActionsForSelected().length - 1), n + 1));
          return;
        }
        if (tab() === 'Browse') {
          if (activeMarketplace()) catalogList.move(1);
          else setBrowseEmptyCursor(n => Math.min(1, n + 1));
        } else if (tab() === 'Marketplaces') {
          setMktCursor(n => Math.max(0, Math.min(Math.max(0, mktManageItems().length - 1), n + 1)));
        } else {
          rootList.move(1);
        }
      },
      submit: () => {
        if (task.busy()) return;
        const currentModal = modal()?.kind;
        if (currentModal === 'confirm-remove-marketplace') {
          const mkt = inspectedMkt();
          if (mktRemoveCursor() === 1 && mkt) {
            runAction({type: 'marketplace_remove', name: mkt.name}, res => {
              if (res.ok) modalStack.reset(null);
            });
            return;
          }
          setFeedback(null);
          modalStack.pop();
          return;
        }
        if (currentModal === 'inspect-marketplace') {
          mktActionsForSelected()[mktActionCursor()]?.run();
          return;
        }
        if (currentModal === 'confirm-uninstall') {
          const sel = selected();
          if (confirmCursor() === 1 && sel) {
            runAction({type: 'uninstall', id: sel.id}, res => {
              if (res.ok) modalStack.pop();
            });
            return;
          }
          setFeedback(null);
          modalStack.pop();
          return;
        }
        if (currentModal === 'actions') {
          pluginActions()[actionCursor()]?.run();
          return;
        }
        if (tab() === 'Browse') {
          if (!activeMarketplace()) {
            setFeedback(null);
            if (browseEmptyCursor() === 0) addOfficialMarketplace();
            else modalStack.push({kind: 'add-marketplace'});
            return;
          }
          submitMarketplaceBrowse({
            catalogList,
            activeMarketplace: activeMarketplace(),
            installedIds: installedIds(),
            onOpenInstalled: name => {
              setFeedback(null);
              catalogList.clearFilter();
              rootList.clearFilter();
              setTab('Installed');
              focusInstalledPluginAndPromptTrust(name);
            },
            onInstallEntry: sourcePath =>
              runAction({type: 'install', sourcePath}, res => {
                if (res.ok && res.plugin) {
                  catalogList.clearFilter();
                  rootList.clearFilter();
                  setTab('Installed');
                  focusInstalledPluginAndPromptTrust(res.plugin.id, res.snapshot.plugins);
                }
              }),
          });
          return;
        }
        if (tab() === 'Marketplaces') {
          const item = mktManageItems()[clampedMktCursor()];
          if (!item) return;
          if (item.kind === 'mkt') {
            setFeedback(null);
            setMktActionCursor(0);
            modalStack.push({kind: 'inspect-marketplace', marketplace: item.marketplace.name});
          } else if (item.action === 'add_official') addOfficialMarketplace();
          else if (item.action === 'add') {
            setFeedback(null);
            modalStack.push({kind: 'add-marketplace'});
          } else if (item.action === 'refresh_all') runAction({type: 'marketplace_refresh'});
          else if (item.action === 'back') switchTab('Installed');
          return;
        }
        if (rootList.filtering()) {
          rootList.setFiltering(false);
          return;
        }
        const row = rootList.selected();
        if (!row) return;
        if (row.kind === 'plugin') {
          setFeedback(null);
          setActionCursor(0);
          modalStack.push({kind: 'actions'});
        } else {
          triggerRootAction(row.action);
        }
      },
      close: () => {
        if (modal() !== null) {
          setFeedback(null);
          modalStack.pop();
          return;
        }
        if (tab() === 'Browse' && (catalogList.filtering() || catalogList.query())) {
          catalogList.clearFilter();
          return;
        }
        if (tab() === 'Installed' && (rootList.filtering() || rootList.query())) {
          rootList.clearFilter();
          return;
        }
        if (tab() !== 'Installed') {
          switchTab('Installed');
          return;
        }
        closeDialog();
      },
    },
    {isActive: () => !task.busy() && !isTextEntryStep() && !detailFocusLocked()},
  );

  createKeybindings(
    {},
    {
      isActive: () => !task.busy() && !isTextEntryStep() && !detailFocusLocked(),
      onKey: (input, key) => {
        const currentModal = modal();
        if (
          task.busy() ||
          !snapshot().supported ||
          currentModal !== null ||
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;

        if (!rootList.filtering() && !rootList.query() && !catalogList.filtering() && !catalogList.query()) {
          if (input === '1') {
            switchTab('Installed');
            return true;
          }
          if (input === '2') {
            switchTab('Browse');
            return true;
          }
          if (input === '3') {
            switchTab('Install');
            return true;
          }
          if (input === '4') {
            switchTab('Marketplaces');
            return true;
          }
        }

        if (tab() === 'Browse') {
          if (!activeMarketplace()) return;
          return handleMarketplaceCatalogKey({
            input,
            key,
            marketplaces: marketplaces(),
            activeMarketplace: activeMarketplace(),
            catalogList,
            allowTabSwitch: false,
            onSwitchMarketplace: name => {
              setFeedback(null);
              openMarketplaceBrowser(name);
            },
            onRefreshMarketplace: name => runAction({type: 'marketplace_refresh', name}),
          });
        }
        if (tab() === 'Marketplaces') {
          return handleMarketplaceManageKey({
            input,
            onAdd: () => {
              setFeedback(null);
              modalStack.push({kind: 'add-marketplace'});
            },
            onRefreshAll: () => runAction({type: 'marketplace_refresh'}),
          });
        }
        if (rootList.filtering()) return rootList.handleFilterKey(input, key);
        const lower = input.toLowerCase();
        const sel = selected();
        if (input === '/' && plugins().length > 0) {
          rootList.setFiltering(true);
          rootList.setIndex(0);
          return true;
        }
        if (lower === 'i') {
          switchTab('Install');
          return true;
        }
        if (lower === 'm') {
          setFeedback(null);
          if (marketplaces().length > 0) openMarketplaceBrowser();
          else switchTab('Marketplaces');
          return true;
        }
        if ((lower === 'e' || input === ' ') && sel) {
          runAction({type: sel.enabled ? 'disable' : 'enable', id: sel.id});
          return true;
        }
        if (lower === 't' && sel) {
          if (sel.trustState === 'trusted') runAction({type: 'revoke', id: sel.id});
          else if (sel.contentHash && (sel.trustState === 'untrusted' || sel.trustState === 'trust-changed'))
            runAction({type: 'trust', id: sel.id, hash: sel.contentHash});
          return true;
        }
        if (lower === 'u' && sel) {
          runAction({type: 'update', id: sel.id});
          return true;
        }
        if (lower === 'x' && sel) {
          setFeedback(null);
          setConfirmCursor(0);
          modalStack.push({kind: 'confirm-uninstall'});
          return true;
        }
        if (lower === 'r') {
          runAction({type: 'reload'});
          return true;
        }
      },
    },
  );

  const cycleNextMarketplace = () => {
    const list = marketplaces();
    if (list.length < 2) return;
    const idx = list.findIndex(m => m.name === activeMarketplace()?.name);
    const next = list[(idx + 1) % list.length];
    if (next) {
      setFeedback(null);
      openMarketplaceBrowser(next.name);
    }
  };

  const showInlineFooter = () => Boolean(props.embedded);

  const footerState = createMemo<
    {kind: 'bar'; items: readonly FooterActionItem[]} | {kind: 'text'; text: string; tone?: 'info' | 'foregroundMuted'}
  >(() => {
    const busy = task.busy();
    const isCancelling = cancelling();
    const currentModal = modal()?.kind;
    if (currentModal === 'add-marketplace') {
      if (busy) {
        return {kind: 'text', text: isCancelling ? 'Cancelling…' : 'Adding marketplace… · Esc cancel', tone: 'info'};
      }
      return {
        kind: 'bar',
        items: [
          {id: 'add', keys: 'Enter', label: 'add'},
          {
            id: 'back',
            keys: 'Esc',
            label: 'back',
            onTrigger: () => {
              setFeedback(null);
              modalStack.pop();
            },
          },
        ],
      };
    }
    if (currentModal === 'confirm-remove-marketplace') {
      if (busy) {
        return {
          kind: 'text',
          text: isCancelling ? 'Cancelling…' : 'Removing marketplace… · Esc cancel',
          tone: 'info',
        };
      }
      return {
        kind: 'bar',
        items: [
          {id: 'confirm', keys: 'Enter', label: 'confirm'},
          {
            id: 'back',
            keys: 'Esc',
            label: 'back',
            onTrigger: () => {
              setFeedback(null);
              modalStack.pop();
            },
          },
        ],
      };
    }
    if (currentModal === 'inspect-marketplace') {
      if (busy) {
        return {
          kind: 'text',
          text: isCancelling ? 'Cancelling…' : 'Updating marketplace… · Esc cancel',
          tone: 'info',
        };
      }
      return {
        kind: 'bar',
        items: [
          {id: 'select', keys: 'Enter', label: 'select'},
          {
            id: 'back',
            keys: 'Esc',
            label: 'back',
            onTrigger: () => {
              setFeedback(null);
              modalStack.pop();
            },
          },
        ],
      };
    }
    if (currentModal === 'confirm-uninstall') {
      if (busy) {
        return {kind: 'text', text: isCancelling ? 'Cancelling…' : 'Uninstalling plugin… · Esc cancel', tone: 'info'};
      }
      return {
        kind: 'bar',
        items: [
          {id: 'confirm', keys: 'Enter', label: 'confirm'},
          {
            id: 'back',
            keys: 'Esc',
            label: 'back',
            onTrigger: () => {
              setFeedback(null);
              modalStack.pop();
            },
          },
        ],
      };
    }
    if (currentModal === 'actions') {
      if (busy) {
        return {
          kind: 'text',
          text: isCancelling ? 'Cancelling…' : 'Applying plugin action… · Esc cancel',
          tone: 'info',
        };
      }
      return {
        kind: 'bar',
        items: [
          {id: 'select', keys: 'Enter', label: 'select'},
          {
            id: 'back',
            keys: 'Esc',
            label: 'back',
            onTrigger: () => {
              setFeedback(null);
              modalStack.pop();
            },
          },
        ],
      };
    }
    if (!snapshot().supported) {
      return {kind: 'text', text: size.width < 64 ? 'Esc close' : '↑/↓ navigate · Esc close'};
    }
    if (tab() === 'Browse') {
      const mkt = activeMarketplace();
      if (!mkt) {
        if (busy) {
          return {kind: 'text', text: isCancelling ? 'Cancelling…' : 'Adding marketplace… · Esc cancel'};
        }
        return {
          kind: 'bar',
          items: buildMarketplaceEmptyFooterItems({
            width: size.width,
            onAddOfficial: addOfficialMarketplace,
            onAddCustom: () => {
              setFeedback(null);
              modalStack.push({kind: 'add-marketplace'});
            },
            onBack: () => switchTab('Installed'),
          }),
        };
      }
      if (busy) {
        return {kind: 'text', text: isCancelling ? 'Cancelling…' : 'Installing from marketplace… · Esc cancel'};
      }
      if (catalogList.filtering()) {
        return {kind: 'text', text: 'Type to filter · Enter finish · Esc clear'};
      }
      return {
        kind: 'bar',
        items: buildMarketplaceBrowseFooterItems({
          width: size.width,
          detailFocused: browseFocus.detailFocused(),
          marketplaceCount: marketplaces().length,
          embedded: props.embedded,
          onFocusMaster: () => browseFocus.focusMaster(),
          onStartSearch: () => {
            catalogList.setFiltering(true);
            catalogList.setIndex(0);
          },
          onRefresh: () => runAction({type: 'marketplace_refresh', name: mkt.name}),
          onSwitchNextMarketplace: cycleNextMarketplace,
          onBack: () => switchTab('Installed'),
        }),
      };
    }
    if (tab() === 'Install') {
      if (busy) {
        return {kind: 'text', text: isCancelling ? 'Cancelling…' : 'Installing plugin… · Esc cancel', tone: 'info'};
      }
      return {
        kind: 'bar',
        items: [
          {id: 'install', keys: 'Enter', label: 'install'},
          {id: 'back', keys: 'Esc', label: 'back', onTrigger: () => switchTab('Installed')},
        ],
      };
    }
    if (tab() === 'Marketplaces') {
      if (busy) {
        return {kind: 'text', text: isCancelling ? 'Cancelling…' : 'Updating marketplaces… · Esc cancel'};
      }
      return {
        kind: 'bar',
        items: buildMarketplaceManageFooterItems({
          width: size.width,
          onAdd: () => {
            setFeedback(null);
            modalStack.push({kind: 'add-marketplace'});
          },
          onRefreshAll: () => runAction({type: 'marketplace_refresh'}),
          onBack: () => switchTab('Installed'),
        }),
      };
    }
    if (busy) {
      return {kind: 'text', text: isCancelling ? 'Cancelling…' : 'Working on plugins… · Esc cancel'};
    }
    if (rootList.filtering()) {
      return {kind: 'text', text: 'Type to filter · Enter finish · Esc clear'};
    }
    return {
      kind: 'bar',
      items: buildPluginsMainFooterItems({
        width: size.width,
        detailFocused: rootFocus.detailFocused(),
        onFocusMaster: () => rootFocus.focusMaster(),
        onOpenCatalog: () => switchTab('Browse'),
        onOpenInstall: () => switchTab('Install'),
        onReload: () => runAction({type: 'reload'}),
        onClose: closeDialog,
      }),
    };
  });

  const footerBarItems = () => {
    const state = footerState();
    return state.kind === 'bar' ? state.items : undefined;
  };
  const footerTextState = () => {
    const state = footerState();
    return state.kind === 'text' ? state : undefined;
  };

  const renderModal = () => (
    <Switch>
      <Match when={modal()?.kind === 'add-marketplace'}>
        <AddMarketplaceView
          width={size.width}
          availableRows={availableRows() ?? 24}
          showFooter={showInlineFooter()}
          feedback={feedback()}
          busy={task.busy()}
          cancelling={cancelling()}
          onCancel={() => {
            setFeedback(null);
            modalStack.pop();
          }}
          onSubmit={source => {
            const target = source.trim();
            if (!target) {
              setFeedback({text: 'Enter a marketplace source to add.', tone: 'error'});
              return;
            }
            runAction({type: 'marketplace_add', source: target}, res => {
              if (!res.ok) return;
              const nextList = res.snapshot.marketplaces ?? marketplaces();
              if (nextList.length > 0) {
                modalStack.reset(null);
                openMarketplaceBrowser(nextList[nextList.length - 1]?.name);
              } else {
                modalStack.pop();
              }
            });
          }}
        />
      </Match>
      <Match when={modal()?.kind === 'confirm-remove-marketplace' && inspectedMkt() ? inspectedMkt() : undefined}>
        {mkt => (
          <MarketplaceRemoveConfirmView
            marketplace={mkt()}
            width={size.width}
            availableRows={availableRows() ?? 24}
            showFooter={showInlineFooter()}
            installedIds={installedIds()}
            cursor={mktRemoveCursor()}
            feedback={feedback()}
            busy={task.busy()}
            cancelling={cancelling()}
            onBack={() => {
              setFeedback(null);
              modalStack.pop();
            }}
            onCursorChange={setMktRemoveCursor}
          />
        )}
      </Match>
      <Match when={modal()?.kind === 'inspect-marketplace' && inspectedMkt() ? inspectedMkt() : undefined}>
        {mkt => (
          <MarketplaceInspectView
            marketplace={mkt()}
            width={size.width}
            availableRows={availableRows() ?? 24}
            showFooter={showInlineFooter()}
            installedIds={installedIds()}
            cursor={mktActionCursor()}
            actions={mktActionsForSelected()}
            feedback={feedback()}
            busy={task.busy()}
            cancelling={cancelling()}
            onCursorChange={setMktActionCursor}
          />
        )}
      </Match>
      <Match when={modal()?.kind === 'confirm-uninstall' && selected() ? selected() : undefined}>
        {sel => (
          <PluginUninstallConfirmView
            plugin={sel()}
            width={size.width}
            availableRows={availableRows() ?? 24}
            showFooter={showInlineFooter()}
            cursor={confirmCursor()}
            feedback={feedback()}
            busy={task.busy()}
            cancelling={cancelling()}
            onBack={() => {
              setFeedback(null);
              modalStack.pop();
            }}
            onCursorChange={setConfirmCursor}
          />
        )}
      </Match>
      <Match when={modal()?.kind === 'actions' && selected() ? selected() : undefined}>
        {sel => (
          <PluginActionsView
            plugin={sel()}
            width={size.width}
            availableRows={availableRows() ?? 24}
            showFooter={showInlineFooter()}
            cursor={actionCursor()}
            actions={pluginActions()}
            feedback={feedback()}
            busy={task.busy()}
            cancelling={cancelling()}
            onCursorChange={setActionCursor}
          />
        )}
      </Match>
    </Switch>
  );

  const renderContent = () => (
    <Show when={modal() === null} fallback={renderModal()}>
      <>
        <Show when={snapshot().supported}>
          <Box flexDirection="column" flexShrink={0} minWidth={0}>
            <StudioTabs
              tabs={tabItems()}
              selected={tab()}
              onSelect={next => switchTab(next)}
              width={size.width}
              embedded={props.embedded}
              isActive={!task.busy() && !rootList.filtering() && !catalogList.filtering() && !detailFocusLocked()}
            />
          </Box>
        </Show>
        <Switch>
          <Match when={tab() === 'Installed' || !snapshot().supported}>
            <PluginsMainView
              embedded={props.embedded}
              showFooter={showInlineFooter()}
              width={size.width}
              availableRows={availableRows() ?? 24}
              supported={snapshot().supported}
              untrustedCount={snapshot().untrustedCount}
              pluginCount={plugins().length}
              marketplaceCount={marketplaces().length}
              overviewSegments={overviewSegments()}
              feedback={feedback()}
              filtering={rootList.filtering()}
              query={rootList.query()}
              filteredCount={rootList.filtered().length}
              windowed={rootList.windowed()}
              cursor={rootList.index()}
              selected={selected()}
              highlightedRow={rootList.selected()}
              focus={rootFocus}
              inspectorActions={rootInspectorActions()}
              busy={task.busy()}
              cancelling={cancelling()}
              onMove={delta => rootList.move(delta)}
              onCursorChange={index => rootList.setIndex(index)}
              onQuickTrust={plugin => {
                if (
                  plugin.contentHash &&
                  (plugin.trustState === 'untrusted' || plugin.trustState === 'trust-changed')
                ) {
                  runAction({type: 'trust', id: plugin.id, hash: plugin.contentHash});
                }
              }}
              onOpenCatalog={() => switchTab('Browse')}
              onOpenInstall={() => switchTab('Install')}
              onReload={() => runAction({type: 'reload'})}
              onClose={closeDialog}
            />
          </Match>
          <Match when={tab() === 'Browse'}>
            <Show
              when={activeMarketplace()}
              fallback={
                <MarketplaceEmptyBrowseView
                  width={size.width}
                  availableRows={availableRows() ?? 24}
                  showFooter={showInlineFooter()}
                  cursor={browseEmptyCursor()}
                  feedback={feedback()}
                  busy={task.busy()}
                  cancelling={cancelling()}
                  onCursorChange={setBrowseEmptyCursor}
                  onAddOfficial={addOfficialMarketplace}
                  onAddCustom={() => {
                    setFeedback(null);
                    modalStack.push({kind: 'add-marketplace'});
                  }}
                  onBack={() => switchTab('Installed')}
                />
              }
            >
              {mkt => (
                <MarketplaceBrowserView
                  marketplace={mkt()}
                  marketplaces={marketplaces()}
                  width={size.width}
                  availableRows={availableRows() ?? 24}
                  showFooter={showInlineFooter()}
                  marketplaceCount={marketplaces().length}
                  embedded={props.embedded}
                  feedback={feedback()}
                  filtering={catalogList.filtering()}
                  query={catalogList.query()}
                  windowed={catalogList.windowed()}
                  cursor={catalogList.index()}
                  selectedEntry={catalogList.selected()}
                  installedIds={installedIds()}
                  focus={browseFocus}
                  inspectorActions={browseInspectorActions()}
                  busy={task.busy()}
                  cancelling={cancelling()}
                  onFooterBack={() => switchTab('Installed')}
                  onSelectMarketplace={name => {
                    setFeedback(null);
                    openMarketplaceBrowser(name);
                  }}
                  onStartSearch={() => {
                    catalogList.setFiltering(true);
                    catalogList.setIndex(0);
                  }}
                  onRefresh={() => runAction({type: 'marketplace_refresh', name: mkt().name})}
                  onSwitchNextMarketplace={cycleNextMarketplace}
                  onCursorChange={index => catalogList.setIndex(index)}
                />
              )}
            </Show>
          </Match>
          <Match when={tab() === 'Install'}>
            <InstallPluginView
              width={size.width}
              availableRows={availableRows() ?? 24}
              showFooter={showInlineFooter()}
              feedback={feedback()}
              busy={task.busy()}
              cancelling={cancelling()}
              onCancel={() => switchTab('Installed')}
              onSubmit={path => {
                const sourcePath = path.trim();
                if (!sourcePath) {
                  setFeedback({text: 'Enter a plugin source to install.', tone: 'error'});
                  return;
                }
                runAction({type: 'install', sourcePath}, res => {
                  if (!res.ok) return;
                  rootList.clearFilter();
                  setTab('Installed');
                  if (res.plugin) {
                    focusInstalledPluginAndPromptTrust(res.plugin.id, res.snapshot.plugins);
                  }
                });
              }}
            />
          </Match>
          <Match when={tab() === 'Marketplaces'}>
            <MarketplaceManageView
              width={size.width}
              availableRows={availableRows() ?? 24}
              showFooter={showInlineFooter()}
              installedIds={installedIds()}
              feedback={feedback()}
              cursor={clampedMktCursor()}
              items={mktManageItems()}
              busy={task.busy()}
              cancelling={cancelling()}
              onAdd={() => {
                setFeedback(null);
                modalStack.push({kind: 'add-marketplace'});
              }}
              onRefreshAll={() => runAction({type: 'marketplace_refresh'})}
              onFooterBack={() => switchTab('Installed')}
              onCursorChange={setMktCursor}
            />
          </Match>
        </Switch>
      </>
    </Show>
  );

  return (
    <Show
      when={!props.embedded}
      fallback={
        <Box flexDirection="column" width="100%" minWidth={0}>
          {renderContent()}
        </Box>
      }
    >
      <Panel
        title={snapshot().supported ? 'Plugins Studio' : 'Plugins'}
        width={size.width}
        onClose={closeDialog}
        footer={
          <Show
            when={footerBarItems()}
            fallback={
              <Show when={footerTextState()}>
                {status => <TextLine color={theme.color(status().tone ?? 'foregroundMuted')}>{status().text}</TextLine>}
              </Show>
            }
          >
            {items => <ClickableFooterBar isActive={!task.busy()} items={items()} />}
          </Show>
        }
      >
        {renderContent()}
      </Panel>
    </Show>
  );
}
