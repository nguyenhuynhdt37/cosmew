/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Match, Show, Switch} from 'solid-js';
import type {PluginManagementAction, PluginManagementResult, PluginMarketplaceEntryView} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {Box, Panel, createDialogStack, useDialogRows, useFilterableList} from '../../ui';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {
  AddMarketplaceView,
  buildMarketplaceInspectActions,
  buildMarketplaceManageItems,
  handleMarketplaceCatalogKey,
  handleMarketplaceManageKey,
  MarketplaceBrowserView,
  MarketplaceInspectView,
  MarketplaceManageView,
  MarketplaceRemoveConfirmView,
  OFFICIAL_CLAUDE_MARKETPLACE,
  submitMarketplaceBrowse,
} from './plugins-marketplace';
import {
  buildPluginActions,
  buildPluginRootItems,
  InstallPluginView,
  PluginActionsView,
  PluginsMainView,
  PluginUninstallConfirmView,
  type PluginFeedback,
  type PluginRootRow,
} from './plugin-detail';

type PluginDialogStep =
  | {kind: 'root'}
  | {kind: 'actions'}
  | {kind: 'confirm-uninstall'}
  | {kind: 'install'}
  | {kind: 'add-marketplace'}
  | {kind: 'browse-marketplace'; marketplace: string}
  | {kind: 'manage-marketplaces'}
  | {kind: 'inspect-marketplace'; marketplace: string}
  | {kind: 'confirm-remove-marketplace'; marketplace: string};

export function PluginsDialog(props: DialogProps & {embedded?: boolean; onSubflowChange?: (locked: boolean) => void}) {
  const client = useClient();
  const overlay = useOverlay();
  const {revision} = useDialogRefresh();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const availableRows = useDialogRows();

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

  const stack = createDialogStack<PluginDialogStep>({kind: 'root'});
  const step = stack.current;
  const [actionCursor, setActionCursor] = createSignal(0);
  const [confirmCursor, setConfirmCursor] = createSignal(0);
  const [mktCursor, setMktCursor] = createSignal(0);
  const [mktActionCursor, setMktActionCursor] = createSignal(0);
  const [mktRemoveCursor, setMktRemoveCursor] = createSignal(0);
  const [cancelling, setCancelling] = createSignal(false);
  const [feedback, setFeedback] = createSignal<PluginFeedback | null>(null);

  const totalCatalogPlugins = createMemo(() => marketplaces().reduce((sum, m) => sum + m.plugins.length, 0));

  const allRootItems = createMemo<PluginRootRow[]>(() =>
    buildPluginRootItems({
      plugins: plugins(),
      supported: snapshot().supported,
      width: size.width,
      marketplaceCount: marketplaces().length,
      totalCatalogPlugins: totalCatalogPlugins(),
    }),
  );

  const listRows = () =>
    Math.max(1, Math.min(size.visibleRows, Math.max(2, (availableRows() ?? 24) - (size.width < 64 ? 9 : 10))));

  const rootList = useFilterableList<PluginRootRow>({
    items: allRootItems,
    match: (row, q, isFiltering) =>
      row.kind === 'plugin'
        ? !q || `${row.plugin.id} ${row.plugin.name ?? ''} ${row.plugin.trustState}`.toLocaleLowerCase().includes(q)
        : !q && !isFiltering,
    pageSize: listRows,
  });

  const selected = () => {
    const row = rootList.selected();
    return row?.kind === 'plugin' ? row.plugin : undefined;
  };

  const activeMarketplace = createMemo(() => {
    const current = step();
    if (current.kind !== 'browse-marketplace') return undefined;
    return marketplaces().find(m => m.name === current.marketplace) ?? marketplaces()[0];
  });

  const catalogListRows = () =>
    Math.max(1, Math.min(size.visibleRows, Math.max(2, (availableRows() ?? 24) - (size.width < 64 ? 9 : 11))));

  const catalogList = useFilterableList<PluginMarketplaceEntryView>({
    items: () => activeMarketplace()?.plugins ?? [],
    match: (entry, q) => `${entry.name} ${entry.category ?? ''} ${entry.description}`.toLocaleLowerCase().includes(q),
    pageSize: catalogListRows,
  });

  const mktManageItems = createMemo(() => buildMarketplaceManageItems(marketplaces(), size.width));
  const clampedMktCursor = () => Math.min(mktCursor(), Math.max(0, mktManageItems().length - 1));
  const inspectedMkt = () => {
    const current = step();
    return current.kind === 'inspect-marketplace' || current.kind === 'confirm-remove-marketplace'
      ? marketplaces().find(m => m.name === current.marketplace)
      : undefined;
  };

  createEffect(() => {
    props.onSubflowChange?.(Boolean(task.busy() || stack.canPop() || rootList.filtering() || rootList.query()));
  });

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
        stack.push({kind: 'actions'});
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
    const target = name ?? marketplaces()[0]?.name;
    if (!target) {
      stack.push({kind: 'add-marketplace'});
      return;
    }
    catalogList.clearFilter();
    const nextStep: PluginDialogStep = {kind: 'browse-marketplace', marketplace: target};
    if (step().kind === 'browse-marketplace') stack.replace(nextStep);
    else stack.push(nextStep);
  };

  const addOfficialMarketplace = () => {
    runAction({type: 'marketplace_add', source: OFFICIAL_CLAUDE_MARKETPLACE}, res => {
      if (res.ok) {
        const list = res.snapshot.marketplaces ?? marketplaces();
        const next = list.find(m => m.name === 'claude-plugins-official') ?? list[0];
        if (next) {
          stack.reset({kind: 'root'});
          openMarketplaceBrowser(next.name);
        }
      }
    });
  };

  const triggerRootAction = (action: Extract<PluginRootRow, {kind: 'action'}>['action']) => {
    setFeedback(null);
    if (action === 'browse') openMarketplaceBrowser();
    else if (action === 'marketplaces') {
      setMktCursor(0);
      stack.push({kind: 'manage-marketplaces'});
    } else if (action === 'add_official') addOfficialMarketplace();
    else if (action === 'add_marketplace') stack.push({kind: 'add-marketplace'});
    else if (action === 'install') stack.push({kind: 'install'});
    else if (action === 'update_all') runAction({type: 'update'});
  };

  const pluginActions = createMemo(() => {
    const sel = selected();
    if (!sel) return [];
    return buildPluginActions(sel, {
      onCloseActions: () => {
        setFeedback(null);
        stack.pop();
      },
      onDoneAction: () => stack.pop(),
      onRunAction: runAction,
      onRequestUninstall: () => {
        setFeedback(null);
        setConfirmCursor(0);
        stack.replace({kind: 'confirm-uninstall'});
      },
    });
  });

  const mktActionsForSelected = createMemo(() => {
    const mkt = inspectedMkt();
    if (!mkt) return [];
    return buildMarketplaceInspectActions(mkt, {
      onBrowse: name => {
        setFeedback(null);
        stack.reset({kind: 'root'});
        openMarketplaceBrowser(name);
      },
      onRefresh: name =>
        runAction({type: 'marketplace_refresh', name}, res => {
          if (res.ok) stack.pop();
        }),
      onRemove: name => {
        setFeedback(null);
        setMktRemoveCursor(0);
        stack.push({kind: 'confirm-remove-marketplace', marketplace: name});
      },
      onBack: () => {
        setFeedback(null);
        stack.pop();
      },
    });
  });

  const isTextEntryStep = () => step().kind === 'install' || step().kind === 'add-marketplace';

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
        const current = step().kind;
        if (current === 'confirm-uninstall') setConfirmCursor(n => Math.max(0, n - 1));
        else if (current === 'confirm-remove-marketplace') setMktRemoveCursor(n => Math.max(0, n - 1));
        else if (current === 'actions') setActionCursor(n => Math.max(0, n - 1));
        else if (current === 'inspect-marketplace') setMktActionCursor(n => Math.max(0, n - 1));
        else if (current === 'browse-marketplace') catalogList.move(-1);
        else if (current === 'manage-marketplaces') setMktCursor(n => Math.max(0, n - 1));
        else rootList.move(-1);
      },
      next: () => {
        const current = step().kind;
        if (current === 'confirm-uninstall') setConfirmCursor(n => Math.min(1, n + 1));
        else if (current === 'confirm-remove-marketplace') setMktRemoveCursor(n => Math.min(1, n + 1));
        else if (current === 'actions') setActionCursor(n => Math.min(Math.max(0, pluginActions().length - 1), n + 1));
        else if (current === 'inspect-marketplace')
          setMktActionCursor(n => Math.min(Math.max(0, mktActionsForSelected().length - 1), n + 1));
        else if (current === 'browse-marketplace') catalogList.move(1);
        else if (current === 'manage-marketplaces')
          setMktCursor(n => Math.max(0, Math.min(Math.max(0, mktManageItems().length - 1), n + 1)));
        else rootList.move(1);
      },
      submit: () => {
        if (task.busy()) return;
        const current = step().kind;
        if (current === 'confirm-remove-marketplace') {
          const mkt = inspectedMkt();
          if (mktRemoveCursor() === 1 && mkt) {
            runAction({type: 'marketplace_remove', name: mkt.name}, res => {
              if (res.ok) {
                stack.pop();
                stack.pop();
              }
            });
            return;
          }
          setFeedback(null);
          return void stack.pop();
        }
        if (current === 'inspect-marketplace') return void mktActionsForSelected()[mktActionCursor()]?.run();
        if (current === 'browse-marketplace') {
          return submitMarketplaceBrowse({
            catalogList,
            activeMarketplace: activeMarketplace(),
            installedIds: installedIds(),
            onOpenInstalled: name => {
              setFeedback(null);
              stack.pop();
              catalogList.setQuery('');
              rootList.clearFilter();
              focusInstalledPluginAndPromptTrust(name);
            },
            onInstallEntry: sourcePath =>
              runAction({type: 'install', sourcePath}, res => {
                if (res.ok && res.plugin) {
                  stack.pop();
                  catalogList.setQuery('');
                  rootList.clearFilter();
                  focusInstalledPluginAndPromptTrust(res.plugin.id, res.snapshot.plugins);
                }
              }),
          });
        }
        if (current === 'manage-marketplaces') {
          const item = mktManageItems()[clampedMktCursor()];
          if (!item) return;
          if (item.kind === 'mkt') {
            setFeedback(null);
            setMktActionCursor(0);
            stack.push({kind: 'inspect-marketplace', marketplace: item.marketplace.name});
          } else if (item.action === 'add_official') addOfficialMarketplace();
          else if (item.action === 'add') {
            setFeedback(null);
            stack.push({kind: 'add-marketplace'});
          } else if (item.action === 'refresh_all') runAction({type: 'marketplace_refresh'});
          else if (item.action === 'back') {
            setFeedback(null);
            stack.pop();
          }
          return;
        }
        if (rootList.filtering()) return void rootList.setFiltering(false);
        if (current === 'confirm-uninstall') {
          const sel = selected();
          if (confirmCursor() === 1 && sel) {
            runAction({type: 'uninstall', id: sel.id}, res => {
              if (res.ok) stack.pop();
            });
            return;
          }
          setFeedback(null);
          return void stack.pop();
        }
        if (current === 'actions') return void pluginActions()[actionCursor()]?.run();
        const row = rootList.selected();
        if (!row) return;
        if (row.kind === 'plugin') {
          setFeedback(null);
          setActionCursor(0);
          stack.push({kind: 'actions'});
        } else triggerRootAction(row.action);
      },
      close: () => {
        if (step().kind === 'browse-marketplace' && (catalogList.filtering() || catalogList.query())) {
          return void catalogList.clearFilter();
        }
        if (stack.canPop()) {
          setFeedback(null);
          return void stack.pop();
        }
        if (rootList.filtering() || rootList.query()) return void rootList.clearFilter();
        overlay.close();
      },
    },
    {isActive: () => !task.busy() && !isTextEntryStep()},
  );

  createKeybindings(
    {},
    {
      isActive: () => !task.busy() && !isTextEntryStep(),
      onKey: (input, key) => {
        const current = step().kind;
        if (
          task.busy() ||
          !snapshot().supported ||
          current === 'actions' ||
          current === 'confirm-uninstall' ||
          current === 'inspect-marketplace' ||
          current === 'confirm-remove-marketplace' ||
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;

        if (current === 'browse-marketplace') {
          return handleMarketplaceCatalogKey({
            input,
            key,
            marketplaces: marketplaces(),
            activeMarketplace: activeMarketplace(),
            catalogList,
            onSwitchMarketplace: name => {
              setFeedback(null);
              openMarketplaceBrowser(name);
            },
            onRefreshMarketplace: name => runAction({type: 'marketplace_refresh', name}),
          });
        }
        if (key.tab) return;
        if (current === 'manage-marketplaces') {
          return handleMarketplaceManageKey({
            input,
            onAdd: () => {
              setFeedback(null);
              stack.push({kind: 'add-marketplace'});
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
          stack.push({kind: 'install'});
          setFeedback(null);
          return true;
        }
        if (lower === 'm') {
          setFeedback(null);
          if (marketplaces().length > 0) openMarketplaceBrowser();
          else {
            setMktCursor(0);
            stack.push({kind: 'manage-marketplaces'});
          }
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
        if (lower === 'u' && sel) return (runAction({type: 'update', id: sel.id}), true);
        if (lower === 'x' && sel)
          return (setFeedback(null), setConfirmCursor(0), stack.push({kind: 'confirm-uninstall'}), true);
        if (lower === 'r') return (runAction({type: 'reload'}), true);
      },
    },
  );

  const subviews = () => (
    <Switch
      fallback={
        <PluginsMainView
          embedded={props.embedded}
          width={size.width}
          availableRows={availableRows() ?? 24}
          supported={snapshot().supported}
          untrustedCount={snapshot().untrustedCount}
          pluginCount={plugins().length}
          marketplaceCount={marketplaces().length}
          feedback={feedback()}
          filtering={rootList.filtering()}
          query={rootList.query()}
          filteredCount={rootList.filtered().length}
          windowed={rootList.windowed()}
          cursor={rootList.index()}
          selected={selected()}
          busy={task.busy()}
          cancelling={cancelling()}
          onMove={delta => rootList.move(delta)}
          onCursorChange={index => rootList.setIndex(index)}
        />
      }
    >
      <Match when={step().kind === 'install'}>
        <InstallPluginView
          width={size.width}
          feedback={feedback()}
          busy={task.busy()}
          cancelling={cancelling()}
          onCancel={() => {
            setFeedback(null);
            stack.pop();
          }}
          onSubmit={path => {
            const sourcePath = path.trim();
            if (!sourcePath) {
              setFeedback({text: 'Enter a plugin source to install.', tone: 'error'});
              return;
            }
            runAction({type: 'install', sourcePath}, res => {
              if (!res.ok) return;
              stack.pop();
              if (res.plugin) {
                rootList.clearFilter();
                focusInstalledPluginAndPromptTrust(res.plugin.id, res.snapshot.plugins);
              }
            });
          }}
        />
      </Match>
      <Match when={step().kind === 'add-marketplace'}>
        <AddMarketplaceView
          width={size.width}
          feedback={feedback()}
          busy={task.busy()}
          cancelling={cancelling()}
          onCancel={() => {
            setFeedback(null);
            stack.pop();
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
                stack.reset({kind: 'root'});
                openMarketplaceBrowser(nextList[nextList.length - 1]?.name);
              } else {
                stack.pop();
              }
            });
          }}
        />
      </Match>
      <Match when={step().kind === 'browse-marketplace' && activeMarketplace() ? activeMarketplace() : undefined}>
        {mkt => (
          <MarketplaceBrowserView
            marketplace={mkt()}
            width={size.width}
            marketplaceCount={marketplaces().length}
            feedback={feedback()}
            filtering={catalogList.filtering()}
            query={catalogList.query()}
            windowed={catalogList.windowed()}
            cursor={catalogList.index()}
            selectedEntry={catalogList.selected()}
            installedIds={installedIds()}
            busy={task.busy()}
            cancelling={cancelling()}
            onCursorChange={index => catalogList.setIndex(index)}
          />
        )}
      </Match>
      <Match when={step().kind === 'confirm-remove-marketplace' && inspectedMkt() ? inspectedMkt() : undefined}>
        {mkt => (
          <MarketplaceRemoveConfirmView
            marketplace={mkt()}
            width={size.width}
            cursor={mktRemoveCursor()}
            feedback={feedback()}
            busy={task.busy()}
            cancelling={cancelling()}
            onCursorChange={setMktRemoveCursor}
          />
        )}
      </Match>
      <Match when={step().kind === 'inspect-marketplace' && inspectedMkt() ? inspectedMkt() : undefined}>
        {mkt => (
          <MarketplaceInspectView
            marketplace={mkt()}
            width={size.width}
            cursor={mktActionCursor()}
            actions={mktActionsForSelected()}
            feedback={feedback()}
            busy={task.busy()}
            cancelling={cancelling()}
            onCursorChange={setMktActionCursor}
          />
        )}
      </Match>
      <Match when={step().kind === 'manage-marketplaces'}>
        <MarketplaceManageView
          width={size.width}
          feedback={feedback()}
          cursor={clampedMktCursor()}
          items={mktManageItems()}
          busy={task.busy()}
          cancelling={cancelling()}
          onCursorChange={setMktCursor}
        />
      </Match>
      <Match when={step().kind === 'confirm-uninstall' && selected() ? selected() : undefined}>
        {sel => (
          <PluginUninstallConfirmView
            plugin={sel()}
            width={size.width}
            cursor={confirmCursor()}
            feedback={feedback()}
            busy={task.busy()}
            cancelling={cancelling()}
            onCursorChange={setConfirmCursor}
          />
        )}
      </Match>
      <Match when={step().kind === 'actions' && selected() ? selected() : undefined}>
        {sel => (
          <PluginActionsView
            plugin={sel()}
            width={size.width}
            availableRows={availableRows() ?? 24}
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

  return (
    <Show
      when={!props.embedded}
      fallback={
        <Box flexDirection="column" width="100%" minWidth={0}>
          {subviews()}
        </Box>
      }
    >
      <Panel width={size.width}>{subviews()}</Panel>
    </Show>
  );
}
