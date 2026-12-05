/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, Match, Show, Switch} from 'solid-js';
import type {
  InstalledPluginView,
  PluginManagementAction,
  PluginManagementResult,
  PluginMarketplaceEntryView,
  PluginMarketplaceView,
} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {Box, Panel, SearchBox, Text, TextLine, safeText, useDialogRows, useUiTheme} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {
  PickerDialog,
  TextEntry,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';

const OFFICIAL_CLAUDE_MARKETPLACE = 'anthropics/claude-plugins-official';

type PluginRootRow =
  | {kind: 'plugin'; plugin: InstalledPluginView}
  | {
      kind: 'action';
      id: string;
      label: string;
      action: 'browse' | 'marketplaces' | 'add_official' | 'add_marketplace' | 'install' | 'update_all';
    };

type MarketplaceManageRow =
  | {kind: 'mkt'; marketplace: PluginMarketplaceView}
  | {kind: 'action'; id: string; label: string; action: 'add_official' | 'add' | 'refresh_all' | 'back'};

export function PluginsDialog(props: DialogProps & {embedded?: boolean; onSubflowChange?: (locked: boolean) => void}) {
  const client = useClient();
  const overlay = useOverlay();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const availableRows = useDialogRows();

  const snapshot = createMemo(() => {
    revision();
    return client.plugins();
  });
  const plugins = () => snapshot().plugins;
  const marketplaces = () => snapshot().marketplaces ?? [];
  const installedIds = createMemo(() => new Set(plugins().map(p => p.id)));
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const ok = () => theme.color('success');

  const [cursor, setCursor] = createSignal(0);
  const [query, setQuery] = createSignal('');
  const [filtering, setFiltering] = createSignal(false);
  const [actionsOpen, setActionsOpen] = createSignal(false);
  const [actionCursor, setActionCursor] = createSignal(0);
  const [confirmUninstall, setConfirmUninstall] = createSignal(false);
  const [confirmCursor, setConfirmCursor] = createSignal(0);
  const [installing, setInstalling] = createSignal(false);
  const [addingMarketplace, setAddingMarketplace] = createSignal(false);
  const [browsingMarketplace, setBrowsingMarketplace] = createSignal<string | null>(null);
  const [catalogCursor, setCatalogCursor] = createSignal(0);
  const [catalogQuery, setCatalogQuery] = createSignal('');
  const [catalogFiltering, setCatalogFiltering] = createSignal(false);
  const [managingMarketplaces, setManagingMarketplaces] = createSignal(false);
  const [mktCursor, setMktCursor] = createSignal(0);
  const [selectedMktName, setSelectedMktName] = createSignal<string | null>(null);
  const [mktActionCursor, setMktActionCursor] = createSignal(0);
  const [feedback, setFeedback] = createSignal<string | null>(null);

  const filteredPlugins = createMemo(() => {
    const q = query().trim().toLocaleLowerCase();
    if (!q) return plugins();
    return plugins().filter(p => `${p.id} ${p.name ?? ''} ${p.trustState}`.toLocaleLowerCase().includes(q));
  });

  const totalCatalogPlugins = createMemo(() => marketplaces().reduce((sum, m) => sum + m.plugins.length, 0));

  const rootItems = createMemo<PluginRootRow[]>(() => {
    const rows: PluginRootRow[] = filteredPlugins().map(plugin => ({kind: 'plugin', plugin}));
    if (query() || filtering() || !snapshot().supported) return rows;
    const compact = size.width < 52;
    const mkts = marketplaces();
    if (mkts.length > 0) {
      rows.push({
        kind: 'action',
        id: 'action:browse',
        label: compact
          ? `Browse catalogs (${totalCatalogPlugins()})…`
          : `Browse marketplaces (${totalCatalogPlugins()} plugins)…`,
        action: 'browse',
      });
      rows.push({
        kind: 'action',
        id: 'action:marketplaces',
        label: compact ? `Marketplaces (${mkts.length})…` : `Manage marketplaces (${mkts.length})…`,
        action: 'marketplaces',
      });
    } else {
      rows.push({
        kind: 'action',
        id: 'action:add_official',
        label: compact ? 'Add Claude marketplace…' : 'Add official Claude marketplace…',
        action: 'add_official',
      });
      rows.push({
        kind: 'action',
        id: 'action:add_marketplace',
        label: compact ? 'Add marketplace…' : 'Add marketplace (GitHub or path)…',
        action: 'add_marketplace',
      });
    }
    rows.push({
      kind: 'action',
      id: 'action:install',
      label: compact ? 'Install plugin…' : 'Install plugin (GitHub, URL, or path)…',
      action: 'install',
    });
    if (plugins().length > 0) {
      rows.push({
        kind: 'action',
        id: 'action:update_all',
        label: 'Update all plugins',
        action: 'update_all',
      });
    }
    return rows;
  });

  const clampedCursor = () => Math.min(cursor(), Math.max(0, rootItems().length - 1));
  const selectedRow = () => rootItems()[clampedCursor()];
  const selected = () => {
    const row = selectedRow();
    return row?.kind === 'plugin' ? row.plugin : undefined;
  };

  const activeMarketplace = createMemo(() => {
    const target = browsingMarketplace();
    if (!target) return undefined;
    return marketplaces().find(m => m.name === target) ?? marketplaces()[0];
  });

  const filteredCatalogEntries = createMemo<PluginMarketplaceEntryView[]>(() => {
    const mkt = activeMarketplace();
    if (!mkt) return [];
    const q = catalogQuery().trim().toLocaleLowerCase();
    if (!q) return mkt.plugins;
    return mkt.plugins.filter(entry =>
      `${entry.name} ${entry.category ?? ''} ${entry.description}`.toLocaleLowerCase().includes(q),
    );
  });

  const clampedCatalogCursor = () => Math.min(catalogCursor(), Math.max(0, filteredCatalogEntries().length - 1));
  const selectedCatalogEntry = () => filteredCatalogEntries()[clampedCatalogCursor()];

  const mktManageItems = createMemo<MarketplaceManageRow[]>(() => {
    const items: MarketplaceManageRow[] = marketplaces().map(marketplace => ({kind: 'mkt', marketplace}));
    const hasOfficial = marketplaces().some(m => m.name === 'claude-plugins-official');
    if (!hasOfficial) {
      items.push({
        kind: 'action',
        id: 'mkt:add_official',
        label: size.width < 52 ? 'Add Claude marketplace…' : 'Add official Claude marketplace…',
        action: 'add_official',
      });
    }
    items.push({
      kind: 'action',
      id: 'mkt:add',
      label: size.width < 52 ? 'Add marketplace…' : 'Add marketplace (GitHub or path)…',
      action: 'add',
    });
    if (marketplaces().length > 0) {
      items.push({kind: 'action', id: 'mkt:refresh_all', label: 'Refresh all marketplaces', action: 'refresh_all'});
    }
    items.push({kind: 'action', id: 'mkt:back', label: 'Back to plugins', action: 'back'});
    return items;
  });

  const clampedMktCursor = () => Math.min(mktCursor(), Math.max(0, mktManageItems().length - 1));
  const inspectedMkt = () => marketplaces().find(m => m.name === selectedMktName());

  const listRows = () =>
    Math.max(1, Math.min(size.visibleRows, Math.max(2, (availableRows() ?? 24) - (size.width < 64 ? 9 : 10))));
  const first = () => Math.max(0, clampedCursor() - listRows() + 1);
  const visible = createMemo(() => rootItems().slice(first(), first() + listRows()));

  const catalogListRows = () =>
    Math.max(1, Math.min(size.visibleRows, Math.max(2, (availableRows() ?? 24) - (size.width < 64 ? 9 : 11))));
  const catalogFirst = () => Math.max(0, clampedCatalogCursor() - catalogListRows() + 1);
  const visibleCatalog = createMemo(() =>
    filteredCatalogEntries().slice(catalogFirst(), catalogFirst() + catalogListRows()),
  );

  createEffect(() => {
    props.onSubflowChange?.(
      Boolean(
        actionsOpen() ||
        confirmUninstall() ||
        installing() ||
        addingMarketplace() ||
        browsingMarketplace() ||
        managingMarketplaces() ||
        selectedMktName() ||
        filtering() ||
        query(),
      ),
    );
  });

  const focusInstalledPluginAndPromptTrust = (pluginId: string, list = plugins()) => {
    const idx = list.findIndex(p => p.id === pluginId);
    if (idx >= 0) {
      setCursor(idx);
      const installed = list[idx];
      if (installed && (installed.trustState === 'untrusted' || installed.trustState === 'trust-changed')) {
        setActionCursor(0);
        setActionsOpen(true);
      }
    }
  };

  const runAction = (action: PluginManagementAction, after?: (res: PluginManagementResult) => void) => {
    void task.run(async signal => {
      try {
        const res = await client.managePlugin(action, signal);
        setFeedback(res.message);
        after?.(res);
      } catch (error) {
        const msg = error instanceof Error && error.message ? error.message : 'Plugin action failed.';
        setFeedback(msg);
      }
    });
  };

  const openMarketplaceBrowser = (name?: string) => {
    const target = name ?? marketplaces()[0]?.name;
    if (!target) {
      setAddingMarketplace(true);
      return;
    }
    setCatalogQuery('');
    setCatalogFiltering(false);
    setCatalogCursor(0);
    setBrowsingMarketplace(target);
  };

  const addOfficialMarketplace = () => {
    runAction({type: 'marketplace_add', source: OFFICIAL_CLAUDE_MARKETPLACE}, res => {
      if (res.ok) {
        const list = res.snapshot.marketplaces ?? marketplaces();
        const next = list.find(m => m.name === 'claude-plugins-official') ?? list[0];
        if (next) {
          setManagingMarketplaces(false);
          setSelectedMktName(null);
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
      setManagingMarketplaces(true);
    } else if (action === 'add_official') addOfficialMarketplace();
    else if (action === 'add_marketplace') setAddingMarketplace(true);
    else if (action === 'install') setInstalling(true);
    else if (action === 'update_all') runAction({type: 'update'});
  };

  const pluginActions = createMemo(() => {
    const sel = selected();
    if (!sel) return [];
    const items: {id: string; label: string; run: () => void}[] = [];
    if (sel.contentHash && (sel.trustState === 'untrusted' || sel.trustState === 'trust-changed')) {
      items.push({
        id: 'trust',
        label: 'Trust plugin (SHA-256)',
        run: () => {
          setActionsOpen(false);
          runAction({type: 'trust', id: sel.id, hash: sel.contentHash!});
        },
      });
    }
    items.push({
      id: 'toggle',
      label: sel.enabled ? 'Disable plugin' : 'Enable plugin',
      run: () => {
        setActionsOpen(false);
        runAction({type: sel.enabled ? 'disable' : 'enable', id: sel.id});
      },
    });
    if (sel.trustState === 'trusted') {
      items.push({
        id: 'revoke',
        label: 'Revoke SHA-256 trust',
        run: () => {
          setActionsOpen(false);
          runAction({type: 'revoke', id: sel.id});
        },
      });
    }
    items.push({
      id: 'update',
      label: 'Update plugin',
      run: () => {
        setActionsOpen(false);
        runAction({type: 'update', id: sel.id});
      },
    });
    items.push({
      id: 'uninstall',
      label: 'Uninstall plugin…',
      run: () => {
        setActionsOpen(false);
        setConfirmUninstall(true);
        setConfirmCursor(0);
      },
    });
    items.push({
      id: 'back',
      label: 'Back to plugins',
      run: () => setActionsOpen(false),
    });
    return items;
  });

  const mktActionsForSelected = createMemo(() => {
    const mkt = inspectedMkt();
    if (!mkt) return [];
    return [
      {
        id: 'browse',
        label: `Browse plugins (${mkt.plugins.length})`,
        run: () => {
          const name = mkt.name;
          setSelectedMktName(null);
          setManagingMarketplaces(false);
          openMarketplaceBrowser(name);
        },
      },
      {
        id: 'refresh',
        label: 'Refresh marketplace',
        run: () => {
          const name = mkt.name;
          setSelectedMktName(null);
          runAction({type: 'marketplace_refresh', name});
        },
      },
      {
        id: 'remove',
        label: 'Remove marketplace',
        run: () => {
          const name = mkt.name;
          setSelectedMktName(null);
          runAction({type: 'marketplace_remove', name});
        },
      },
      {
        id: 'back',
        label: 'Back to marketplaces',
        run: () => setSelectedMktName(null),
      },
    ];
  });

  useKeymap(
    {
      previous: () => {
        if (confirmUninstall()) setConfirmCursor(n => Math.max(0, n - 1));
        else if (actionsOpen()) setActionCursor(n => Math.max(0, n - 1));
        else if (selectedMktName()) setMktActionCursor(n => Math.max(0, n - 1));
        else if (browsingMarketplace()) setCatalogCursor(n => Math.max(0, n - 1));
        else if (managingMarketplaces()) setMktCursor(n => Math.max(0, n - 1));
        else setCursor(n => Math.max(0, n - 1));
      },
      next: () => {
        if (confirmUninstall()) setConfirmCursor(n => Math.min(1, n + 1));
        else if (actionsOpen()) setActionCursor(n => Math.min(Math.max(0, pluginActions().length - 1), n + 1));
        else if (selectedMktName())
          setMktActionCursor(n => Math.min(Math.max(0, mktActionsForSelected().length - 1), n + 1));
        else if (browsingMarketplace())
          setCatalogCursor(n => Math.max(0, Math.min(Math.max(0, filteredCatalogEntries().length - 1), n + 1)));
        else if (managingMarketplaces())
          setMktCursor(n => Math.max(0, Math.min(Math.max(0, mktManageItems().length - 1), n + 1)));
        else setCursor(n => Math.max(0, Math.min(Math.max(0, rootItems().length - 1), n + 1)));
      },
      submit: () => {
        if (task.busy()) return;
        if (selectedMktName()) {
          mktActionsForSelected()[mktActionCursor()]?.run();
          return;
        }
        if (browsingMarketplace()) {
          if (catalogFiltering()) {
            setCatalogFiltering(false);
            return;
          }
          const entry = selectedCatalogEntry();
          const mkt = activeMarketplace();
          if (!entry || !mkt) return;
          if (installedIds().has(entry.name)) {
            setBrowsingMarketplace(null);
            setCatalogQuery('');
            setQuery('');
            setFiltering(false);
            focusInstalledPluginAndPromptTrust(entry.name);
            return;
          }
          runAction({type: 'install', sourcePath: `${entry.name}@${mkt.name}`}, res => {
            if (res.ok && res.plugin) {
              setBrowsingMarketplace(null);
              setCatalogQuery('');
              setQuery('');
              setFiltering(false);
              focusInstalledPluginAndPromptTrust(res.plugin.id, res.snapshot.plugins);
            }
          });
          return;
        }
        if (managingMarketplaces()) {
          const item = mktManageItems()[clampedMktCursor()];
          if (!item) return;
          if (item.kind === 'mkt') {
            setMktActionCursor(0);
            setSelectedMktName(item.marketplace.name);
          } else if (item.action === 'add_official') addOfficialMarketplace();
          else if (item.action === 'add') setAddingMarketplace(true);
          else if (item.action === 'refresh_all') runAction({type: 'marketplace_refresh'});
          else if (item.action === 'back') setManagingMarketplaces(false);
          return;
        }
        if (filtering()) {
          setFiltering(false);
          return;
        }
        if (confirmUninstall()) {
          const sel = selected();
          if (confirmCursor() === 1 && sel) runAction({type: 'uninstall', id: sel.id});
          setConfirmUninstall(false);
          return;
        }
        if (actionsOpen()) {
          pluginActions()[actionCursor()]?.run();
          return;
        }
        const row = selectedRow();
        if (!row) return;
        if (row.kind === 'plugin') {
          setActionCursor(0);
          setActionsOpen(true);
        } else {
          triggerRootAction(row.action);
        }
      },
      close: () => {
        if (selectedMktName()) {
          setSelectedMktName(null);
          return;
        }
        if (browsingMarketplace()) {
          if (catalogFiltering() || catalogQuery()) {
            setCatalogFiltering(false);
            setCatalogQuery('');
            setCatalogCursor(0);
            return;
          }
          setBrowsingMarketplace(null);
          return;
        }
        if (managingMarketplaces()) {
          setManagingMarketplaces(false);
          return;
        }
        if (confirmUninstall()) {
          setConfirmUninstall(false);
          return;
        }
        if (actionsOpen()) {
          setActionsOpen(false);
          return;
        }
        if (filtering() || query()) {
          setFiltering(false);
          setQuery('');
          setCursor(0);
          return;
        }
        overlay.close();
      },
    },
    {isActive: () => !installing() && !addingMarketplace()},
  );

  createKeybindings(
    {},
    {
      isActive: () => !installing() && !addingMarketplace(),
      onKey: (input, key) => {
        if (
          task.busy() ||
          !snapshot().supported ||
          actionsOpen() ||
          confirmUninstall() ||
          selectedMktName() ||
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

        if (browsingMarketplace()) {
          if (key.tab) {
            const list = marketplaces();
            if (list.length > 1) {
              const idx = list.findIndex(m => m.name === activeMarketplace()?.name);
              const next = list[(idx + 1) % list.length];
              if (next) openMarketplaceBrowser(next.name);
            }
            return true;
          }
          if (catalogFiltering()) {
            if (key.backspace || key.delete) {
              setCatalogQuery(value => Array.from(value).slice(0, -1).join(''));
              setCatalogCursor(0);
              return true;
            }
            if (input) {
              setCatalogQuery(value => (value + safeText(input).replace(/\n/g, '')).slice(0, 256));
              setCatalogCursor(0);
              return true;
            }
            return;
          }
          if (input === '/') {
            setCatalogFiltering(true);
            setCatalogCursor(0);
            return true;
          }
          if (input.toLowerCase() === 'r' && activeMarketplace()) {
            runAction({type: 'marketplace_refresh', name: activeMarketplace()!.name});
            return true;
          }
          return;
        }

        if (key.tab) return;

        if (managingMarketplaces()) {
          if (input.toLowerCase() === 'a') {
            setAddingMarketplace(true);
            return true;
          }
          if (input.toLowerCase() === 'r') {
            runAction({type: 'marketplace_refresh'});
            return true;
          }
          return;
        }

        if (filtering()) {
          if (key.backspace || key.delete) {
            setQuery(value => Array.from(value).slice(0, -1).join(''));
            setCursor(0);
            return true;
          }
          if (input) {
            setQuery(value => (value + safeText(input).replace(/\n/g, '')).slice(0, 256));
            setCursor(0);
            return true;
          }
          return;
        }
        const lower = input.toLowerCase();
        const sel = selected();
        if (input === '/' && plugins().length > 0) {
          setFiltering(true);
          setCursor(0);
          return true;
        }
        if (lower === 'i') {
          setInstalling(true);
          setFeedback(null);
          return true;
        }
        if (lower === 'm') {
          setFeedback(null);
          if (marketplaces().length > 0) openMarketplaceBrowser();
          else {
            setMktCursor(0);
            setManagingMarketplaces(true);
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
        if (lower === 'u' && sel) {
          runAction({type: 'update', id: sel.id});
          return true;
        }
        if (lower === 'x' && sel) {
          setConfirmUninstall(true);
          setConfirmCursor(0);
          return true;
        }
        if (lower === 'r') {
          runAction({type: 'reload'});
          return true;
        }
      },
    },
  );

  const mainBody = () => (
    <>
      <Show when={!props.embedded}>
        <Text bold color={ui.color('rule')}>
          Plugins
        </Text>
      </Show>
      <TextLine>
        {snapshot().supported
          ? `${plugins().length} installed${snapshot().untrustedCount ? ` · ${snapshot().untrustedCount} awaiting SHA-256 trust` : ''}${marketplaces().length ? ` · ${marketplaces().length} marketplace${marketplaces().length === 1 ? '' : 's'}` : ''}`
          : 'Not implemented'}
      </TextLine>
      <Show when={feedback()}>{fb => <TextLine color={ok()}>{safeText(fb())}</TextLine>}</Show>
      <Show when={snapshot().supported && plugins().length === 0}>
        <TextLine color={muted()}>
          {size.width < 52
            ? 'No plugins installed. Select an action:'
            : marketplaces().length > 0
              ? 'No plugins installed. Select Browse marketplaces or press m/i to install.'
              : 'No plugins installed. Add anthropics/claude-plugins-official or press i to install.'}
        </TextLine>
      </Show>
      <Show when={filtering() || query()}>
        <SearchBox value={query()} placeholder="Filter plugins…" width={size.width - 4} focused={filtering()} />
      </Show>
      <Show when={query() && filteredPlugins().length === 0}>
        <TextLine color={warn()}>No matching plugins. Press Esc to clear filter.</TextLine>
      </Show>
      <Show when={visible().length > 0}>
        <Box
          flexDirection="column"
          onMouseScroll={event => {
            if (rootItems().length > 0 && event.scroll) {
              const delta = event.scroll.direction === 'up' ? -1 : 1;
              setCursor(n => Math.max(0, Math.min(Math.max(0, rootItems().length - 1), n + delta)));
            }
          }}
        >
          <OptionList
            width={size.width - 4}
            cursor={clampedCursor() - first()}
            onCursorChange={index => setCursor(first() + index)}
            items={visible().map(row => {
              if (row.kind === 'action') {
                return {id: row.id, label: row.label, numbered: false};
              }
              const plugin = row.plugin;
              const glyph = !plugin.enabled
                ? '◯'
                : plugin.trustState === 'trusted' || plugin.trustState === 'no-exec'
                  ? '●'
                  : '⚠';
              const stateText =
                plugin.trustState === 'trust-changed'
                  ? 'Trust changed'
                  : plugin.trustState === 'untrusted'
                    ? 'Needs trust'
                    : plugin.enabled
                      ? 'Enabled'
                      : 'Disabled';
              const counts = [
                plugin.counts.skills ? `${plugin.counts.skills} skills` : '',
                plugin.counts.commands ? `${plugin.counts.commands} cmds` : '',
                plugin.counts.agents ? `${plugin.counts.agents} agents` : '',
                plugin.counts.hooks ? `${plugin.counts.hooks} hooks` : '',
                plugin.counts.mcpServers ? `${plugin.counts.mcpServers} mcp` : '',
              ]
                .filter(Boolean)
                .join(', ');
              const label = `${glyph} ${plugin.id} v${plugin.version} · ${stateText}${counts ? ` (${counts})` : ''}`;
              return {id: plugin.id, label: safeText(label), numbered: false};
            })}
          />
        </Box>
      </Show>
      <Show when={selected()}>
        {sel => {
          const srcLabel = () => {
            const src = sel().source;
            return src?.kind === 'marketplace'
              ? ` · @${safeText(src.marketplace)}`
              : src?.kind === 'git'
                ? ' · git'
                : '';
          };
          return (
            <TextLine color={muted()}>
              {`SHA-256: ${sel().contentHash ? sel().contentHash.slice(0, 12) : 'invalid'}${sel().format ? ` · ${sel().format}` : ''}${srcLabel()}${sel().grants.length ? ` · ${sel().grants.length} grant(s)` : ''}`}
            </TextLine>
          );
        }}
      </Show>
      <Show
        when={(availableRows() ?? 24) >= 18 && selected() && selected()!.grants.length > 0 ? selected() : undefined}
      >
        {sel => (
          <Box flexDirection="column">
            <TextLine color={sel().trustState === 'trusted' ? muted() : warn()}>
              {sel().trustState === 'trusted'
                ? 'Approved execution grants:'
                : 'Pending execution grants (press t to trust):'}
            </TextLine>
            <For each={sel().grants.slice(0, 3)}>
              {grant => <TextLine color={muted()}>{`  [${grant.kind}] ${safeText(grant.summary)}`}</TextLine>}
            </For>
          </Box>
        )}
      </Show>
      <Show when={selected()?.diagnostics.length ? selected()!.diagnostics[0] : undefined}>
        {diag => <TextLine color={warn()}>{safeText(diag())}</TextLine>}
      </Show>
      <TextLine color={muted()}>
        {task.busy()
          ? 'Working on plugins…'
          : filtering()
            ? 'Type to filter · Enter finish · Esc clear'
            : !snapshot().supported
              ? size.width < 64
                ? 'Esc close'
                : '↑/↓ navigate · Esc close'
              : size.width < 64
                ? 'Enter select · m catalog · i install · Esc close'
                : '↑/↓ move · Enter select · Space toggle · t trust · m catalog · i install · Esc close'}
      </TextLine>
    </>
  );

  const subviews = () => (
    <Switch fallback={mainBody()}>
      <Match when={installing()}>
        <PickerDialog
          title="Install plugin"
          width={size.width}
          visibleRows={1}
          filterable={false}
          items={[]}
          onSelect={() => {}}
          onCancel={() => setInstalling(false)}
          hint={false}
        >
          <TextEntry
            multiline
            label="Plugin source (owner/repo, name@marketplace, URL, or path)"
            examples="Examples: security-guidance@claude-plugins-official, obra/superpowers, ~/my-pack"
            onCancel={() => setInstalling(false)}
            onSubmit={path => {
              const sourcePath = path.trim();
              setInstalling(false);
              if (sourcePath) {
                runAction({type: 'install', sourcePath}, res => {
                  if (res.ok && res.plugin) {
                    setQuery('');
                    setFiltering(false);
                    focusInstalledPluginAndPromptTrust(res.plugin.id, res.snapshot.plugins);
                  }
                });
              }
            }}
          />
        </PickerDialog>
      </Match>
      <Match when={addingMarketplace()}>
        <PickerDialog
          title="Add plugin marketplace"
          width={size.width}
          visibleRows={1}
          filterable={false}
          items={[]}
          onSelect={() => {}}
          onCancel={() => setAddingMarketplace(false)}
          hint={false}
        >
          <TextEntry
            multiline
            label="Marketplace source (owner/repo, HTTPS Git URL, or local directory)"
            examples="Examples: anthropics/claude-plugins-official, ~/my-marketplace"
            onCancel={() => setAddingMarketplace(false)}
            onSubmit={source => {
              const target = source.trim();
              setAddingMarketplace(false);
              if (target) {
                runAction({type: 'marketplace_add', source: target}, res => {
                  const nextList = res.snapshot.marketplaces ?? marketplaces();
                  if (res.ok && nextList.length > 0) {
                    setManagingMarketplaces(false);
                    openMarketplaceBrowser(nextList[nextList.length - 1]?.name);
                  }
                });
              }
            }}
          />
        </PickerDialog>
      </Match>
      <Match when={browsingMarketplace() && activeMarketplace() ? activeMarketplace() : undefined}>
        {mkt => (
          <Box flexDirection="column" width="100%" minWidth={0}>
            <Text bold color={ui.color('rule')}>
              {`Marketplace · ${safeText(mkt().name)} (${filteredCatalogEntries().length}/${mkt().plugins.length})`}
            </Text>
            <Show when={feedback()}>{fb => <TextLine color={ok()}>{safeText(fb())}</TextLine>}</Show>
            <Show when={catalogFiltering() || catalogQuery()}>
              <SearchBox
                value={catalogQuery()}
                placeholder="Search marketplace plugins…"
                width={size.width - 4}
                focused={catalogFiltering()}
              />
            </Show>
            <Show
              when={visibleCatalog().length > 0}
              fallback={<TextLine color={warn()}>No matching plugins in this marketplace.</TextLine>}
            >
              <OptionList
                width={size.width - 4}
                cursor={clampedCatalogCursor() - catalogFirst()}
                onCursorChange={index => setCatalogCursor(catalogFirst() + index)}
                items={visibleCatalog().map(entry => {
                  const isInstalled = installedIds().has(entry.name);
                  const glyph = isInstalled ? '✔' : '+';
                  const cat = entry.category && size.width >= 56 ? ` · ${entry.category}` : '';
                  const tag = isInstalled ? ' (installed)' : '';
                  return {
                    id: entry.name,
                    label: safeText(`${glyph} ${entry.name}${cat}${tag}`),
                    numbered: false,
                  };
                })}
              />
            </Show>
            <Show when={selectedCatalogEntry()}>
              {entry => (
                <TextLine color={muted()} width={size.width - 4} wrap="truncate">
                  {safeText(entry().description || entry().sourceSummary || 'Marketplace plugin')}
                </TextLine>
              )}
            </Show>
            <TextLine color={muted()}>
              {task.busy()
                ? 'Installing from marketplace…'
                : catalogFiltering()
                  ? 'Type to filter · Enter finish · Esc clear'
                  : size.width < 64
                    ? 'Enter install · / search · Esc back'
                    : `↑/↓ move · Enter install/manage · / search · r refresh${marketplaces().length > 1 ? ' · Tab switch' : ''} · Esc back`}
            </TextLine>
          </Box>
        )}
      </Match>
      <Match when={selectedMktName() && inspectedMkt() ? inspectedMkt() : undefined}>
        {mkt => (
          <Box flexDirection="column" width="100%" minWidth={0}>
            <Text bold color={ui.color('rule')}>
              {`Marketplace · ${safeText(mkt().name)} [${mkt().format}]`}
            </Text>
            <TextLine color={muted()}>{`${mkt().plugins.length} plugins · ${safeText(mkt().source)}`}</TextLine>
            <OptionList
              width={size.width - 4}
              cursor={mktActionCursor()}
              onCursorChange={setMktActionCursor}
              items={mktActionsForSelected().map(item => ({id: item.id, label: item.label, numbered: false}))}
            />
            <TextLine color={muted()}>Enter select · Esc back</TextLine>
          </Box>
        )}
      </Match>
      <Match when={managingMarketplaces()}>
        <Box flexDirection="column" width="100%" minWidth={0}>
          <Text bold color={ui.color('rule')}>
            Plugin Marketplaces
          </Text>
          <Show when={feedback()}>{fb => <TextLine color={ok()}>{safeText(fb())}</TextLine>}</Show>
          <OptionList
            width={size.width - 4}
            cursor={clampedMktCursor()}
            onCursorChange={setMktCursor}
            items={mktManageItems().map(row =>
              row.kind === 'mkt'
                ? {
                    id: `mkt:${row.marketplace.name}`,
                    label: safeText(
                      `${row.marketplace.name} [${row.marketplace.format}] · ${row.marketplace.plugins.length} plugins`,
                    ),
                    numbered: false,
                  }
                : {id: row.id, label: row.label, numbered: false},
            )}
          />
          <TextLine color={muted()}>
            {task.busy() ? 'Updating marketplaces…' : 'Enter select · a add · r refresh · Esc back'}
          </TextLine>
        </Box>
      </Match>
      <Match when={confirmUninstall() && selected() ? selected() : undefined}>
        {sel => (
          <Box flexDirection="column" width="100%" minWidth={0}>
            <Text bold color={warn()}>
              {`Uninstall ${safeText(sel().id)}?`}
            </Text>
            <TextLine color={muted()}>
              Plugin files, hooks, commands and MCP entries from this plugin will be removed.
            </TextLine>
            <OptionList
              width={size.width - 4}
              cursor={confirmCursor()}
              onCursorChange={setConfirmCursor}
              items={[
                {id: 'keep', label: 'Keep plugin', numbered: false},
                {id: 'uninstall', label: `Uninstall ${safeText(sel().id)}`, numbered: false},
              ]}
            />
            <TextLine color={muted()}>Enter confirm · Esc back</TextLine>
          </Box>
        )}
      </Match>
      <Match when={actionsOpen() && selected() ? selected() : undefined}>
        {sel => (
          <Box flexDirection="column" width="100%" minWidth={0}>
            <Text bold color={ui.color('rule')}>
              {`${safeText(sel().id)} v${safeText(sel().version)} · Actions`}
            </Text>
            <TextLine color={sel().trustState === 'trusted' || sel().trustState === 'no-exec' ? muted() : warn()}>
              {`SHA-256: ${sel().contentHash ? sel().contentHash.slice(0, 12) : 'invalid'} · ${sel().trustState}`}
            </TextLine>
            <Show when={sel().grants.length > 0}>
              <Box flexDirection="column">
                <For each={sel().grants.slice(0, (availableRows() ?? 24) < 18 ? 2 : 5)}>
                  {grant => (
                    <TextLine color={muted()} width={size.width - 4} wrap="truncate">
                      {`  [${grant.kind}] ${safeText(grant.summary)}`}
                    </TextLine>
                  )}
                </For>
              </Box>
            </Show>
            <OptionList
              width={size.width - 4}
              cursor={actionCursor()}
              onCursorChange={setActionCursor}
              items={pluginActions().map(item => ({id: item.id, label: item.label, numbered: false}))}
            />
            <TextLine color={muted()}>Enter select · Esc back</TextLine>
          </Box>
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
