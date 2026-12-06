/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {InstalledPluginView, PluginManagementAction, PluginManagementResult} from '@cosmew/contracts';
import {useTheme} from '../../contexts/theme';
import {Box, SearchBox, Text, TextLine, safeText, useUiTheme, type FilterableListWindow} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {TextEntry} from '../../ui/picker-dialog';

export type PluginFeedback = {text: string; tone: 'success' | 'error' | 'warning' | 'info'};

export function pluginStatusTone(plugin: InstalledPluginView): 'success' | 'warning' | 'foregroundMuted' {
  if (!plugin.enabled) return 'foregroundMuted';
  return plugin.trustState === 'trusted' || plugin.trustState === 'no-exec' ? 'success' : 'warning';
}

export type PluginRootRow =
  | {kind: 'plugin'; plugin: InstalledPluginView}
  | {
      kind: 'action';
      id: string;
      label: string;
      action: 'browse' | 'marketplaces' | 'add_official' | 'add_marketplace' | 'install' | 'update_all';
    };

export interface PluginActionItem {
  id: string;
  label: string;
  run: () => void;
}

export function buildPluginRootItems(opts: {
  plugins: readonly InstalledPluginView[];
  supported: boolean;
  width: number;
  marketplaceCount: number;
  totalCatalogPlugins: number;
}): PluginRootRow[] {
  const rows: PluginRootRow[] = opts.plugins.map(plugin => ({kind: 'plugin', plugin}));
  if (!opts.supported) return rows;
  const compact = opts.width < 52;
  if (opts.marketplaceCount > 0) {
    rows.push({
      kind: 'action',
      id: 'action:browse',
      label: compact
        ? `Browse catalogs (${opts.totalCatalogPlugins})…`
        : `Browse marketplaces (${opts.totalCatalogPlugins} plugins)…`,
      action: 'browse',
    });
    rows.push({
      kind: 'action',
      id: 'action:marketplaces',
      label: compact ? `Marketplaces (${opts.marketplaceCount})…` : `Manage marketplaces (${opts.marketplaceCount})…`,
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
  if (opts.plugins.length > 0) {
    rows.push({
      kind: 'action',
      id: 'action:update_all',
      label: 'Update all plugins',
      action: 'update_all',
    });
  }
  return rows;
}

export function buildPluginActions(
  sel: InstalledPluginView,
  callbacks: {
    onCloseActions: () => void;
    onDoneAction?: () => void;
    onRunAction: (action: PluginManagementAction, after?: (res: PluginManagementResult) => void) => void;
    onRequestUninstall: () => void;
  },
): PluginActionItem[] {
  const finish = () => {
    (callbacks.onDoneAction ?? callbacks.onCloseActions)();
  };
  const items: PluginActionItem[] = [];
  if (sel.contentHash && (sel.trustState === 'untrusted' || sel.trustState === 'trust-changed')) {
    items.push({
      id: 'trust',
      label: 'Trust plugin (SHA-256)',
      run: () =>
        callbacks.onRunAction({type: 'trust', id: sel.id, hash: sel.contentHash!}, res => {
          if (res.ok) finish();
        }),
    });
  }
  items.push({
    id: 'toggle',
    label: sel.enabled ? 'Disable plugin' : 'Enable plugin',
    run: () =>
      callbacks.onRunAction({type: sel.enabled ? 'disable' : 'enable', id: sel.id}, res => {
        if (res.ok) finish();
      }),
  });
  if (sel.trustState === 'trusted') {
    items.push({
      id: 'revoke',
      label: 'Revoke SHA-256 trust',
      run: () =>
        callbacks.onRunAction({type: 'revoke', id: sel.id}, res => {
          if (res.ok) finish();
        }),
    });
  }
  items.push({
    id: 'update',
    label: 'Update plugin',
    run: () =>
      callbacks.onRunAction({type: 'update', id: sel.id}, res => {
        if (res.ok) finish();
      }),
  });
  items.push({
    id: 'uninstall',
    label: 'Uninstall plugin…',
    run: callbacks.onRequestUninstall,
  });
  items.push({
    id: 'back',
    label: 'Back to plugins',
    run: callbacks.onCloseActions,
  });
  return items;
}

export function formatPluginRowLabel(plugin: InstalledPluginView): string {
  const glyph = !plugin.enabled ? '◯' : plugin.trustState === 'trusted' || plugin.trustState === 'no-exec' ? '●' : '⚠';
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
  return safeText(`${glyph} ${plugin.id} v${plugin.version} · ${stateText}${counts ? ` (${counts})` : ''}`);
}

export function PluginsMainView(props: {
  embedded?: boolean;
  width: number;
  availableRows: number;
  supported: boolean;
  untrustedCount: number;
  pluginCount: number;
  marketplaceCount: number;
  feedback: PluginFeedback | null;
  filtering: boolean;
  query: string;
  filteredCount: number;
  windowed: FilterableListWindow<PluginRootRow>;
  cursor: number;
  selected: InstalledPluginView | undefined;
  busy: boolean;
  cancelling?: boolean;
  onMove: (delta: number) => void;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');

  return (
    <>
      <Show when={!props.embedded}>
        <Text bold color={ui.color('rule')}>
          Plugins
        </Text>
      </Show>
      <TextLine>
        {props.supported
          ? `${props.pluginCount} installed${props.untrustedCount ? ` · ${props.untrustedCount} awaiting SHA-256 trust` : ''}${props.marketplaceCount ? ` · ${props.marketplaceCount} marketplace${props.marketplaceCount === 1 ? '' : 's'}` : ''}`
          : 'Not implemented'}
      </TextLine>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.supported && props.pluginCount === 0}>
        <TextLine color={muted()}>
          {props.width < 52
            ? 'No plugins installed. Select an action:'
            : props.marketplaceCount > 0
              ? 'No plugins installed. Select Browse marketplaces or press m/i to install.'
              : 'No plugins installed. Add anthropics/claude-plugins-official or press i to install.'}
        </TextLine>
      </Show>
      <Show when={props.filtering || props.query}>
        <SearchBox
          value={props.query}
          placeholder="Filter plugins…"
          width={props.width - 4}
          focused={props.filtering}
        />
      </Show>
      <Show when={props.query && props.filteredCount === 0}>
        <TextLine color={warn()}>No matching plugins. Press Esc to clear filter.</TextLine>
      </Show>
      <Show when={props.windowed.items.length > 0}>
        <Box
          flexDirection="column"
          onMouseScroll={event => {
            if (props.filteredCount > 0 && event.scroll) {
              props.onMove(event.scroll.direction === 'up' ? -1 : 1);
            }
          }}
        >
          <OptionList
            width={props.width - 4}
            cursor={props.cursor - props.windowed.start}
            onCursorChange={index => props.onCursorChange(props.windowed.start + index)}
            items={props.windowed.items.map(row =>
              row.kind === 'action'
                ? {id: row.id, label: row.label, numbered: false}
                : {
                    id: row.plugin.id,
                    label: formatPluginRowLabel(row.plugin),
                    content: () => {
                      const plugin = row.plugin;
                      const tone = pluginStatusTone(plugin);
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
                      return (
                        <Text wrap="wrap">
                          <Text color={theme.color(tone)}>{glyph}</Text>
                          {safeText(` ${plugin.id} v${plugin.version} · `)}
                          <Text color={theme.color(tone)}>{stateText}</Text>
                          {counts ? safeText(` (${counts})`) : ''}
                        </Text>
                      );
                    },
                    numbered: false,
                  },
            )}
          />
        </Box>
      </Show>
      <Show when={props.selected}>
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
        when={
          props.availableRows >= 18 && props.selected && props.selected.grants.length > 0 ? props.selected : undefined
        }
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
      <Show when={props.selected?.diagnostics.length ? props.selected!.diagnostics[0] : undefined}>
        {diag => <TextLine color={warn()}>{safeText(diag())}</TextLine>}
      </Show>
      <TextLine color={muted()}>
        {props.busy
          ? props.cancelling
            ? 'Cancelling…'
            : 'Working on plugins… · Esc cancel'
          : props.filtering
            ? 'Type to filter · Enter finish · Esc clear'
            : !props.supported
              ? props.width < 64
                ? 'Esc close'
                : '↑/↓ navigate · Esc close'
              : props.width < 64
                ? 'Enter select · m catalog · i install · Esc close'
                : '↑/↓ move · Enter select · Space toggle · t trust · m catalog · i install · Esc close'}
      </TextLine>
    </>
  );
}

export function InstallPluginView(props: {
  width: number;
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onCancel: () => void;
  onSubmit: (path: string) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  return (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Text bold color={ui.color('rule')}>
        Install plugin
      </Text>
      <TextEntry
        multiline
        width={props.width}
        isActive={!props.busy}
        label="Plugin source (owner/repo, name@marketplace, URL, or path)"
        examples="Examples: security-guidance@claude-plugins-official, obra/superpowers, ~/my-pack"
        onCancel={props.onCancel}
        onSubmit={value => {
          if (!props.busy) props.onSubmit(value);
        }}
      />
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Installing plugin… · Esc cancel'}
        </TextLine>
      </Show>
    </Box>
  );
}

export function PluginUninstallConfirmView(props: {
  plugin: InstalledPluginView;
  width: number;
  cursor: number;
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');

  return (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Text bold color={warn()}>
        {`Uninstall ${safeText(props.plugin.id)}?`}
      </Text>
      <TextLine color={muted()}>
        Plugin files, hooks, commands and MCP entries from this plugin will be removed.
      </TextLine>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Uninstalling plugin… · Esc cancel'}
        </TextLine>
      </Show>
      <OptionList
        width={props.width - 4}
        cursor={props.cursor}
        onCursorChange={props.onCursorChange}
        items={[
          {id: 'keep', label: 'Keep plugin', numbered: false},
          {id: 'uninstall', label: `Uninstall ${safeText(props.plugin.id)}`, numbered: false},
        ]}
      />
      <TextLine color={muted()}>Enter confirm · Esc back</TextLine>
    </Box>
  );
}

export function PluginActionsView(props: {
  plugin: InstalledPluginView;
  width: number;
  availableRows: number;
  cursor: number;
  actions: readonly PluginActionItem[];
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const trustTone = () =>
    props.plugin.trustState === 'trusted' || props.plugin.trustState === 'no-exec' ? 'success' : 'warning';

  return (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Text bold color={ui.color('rule')}>
        {`${safeText(props.plugin.id)} v${safeText(props.plugin.version)} · Actions`}
      </Text>
      <Text wrap="wrap">
        <Text color={muted()}>
          {`SHA-256: ${props.plugin.contentHash ? props.plugin.contentHash.slice(0, 12) : 'invalid'} · `}
        </Text>
        <Text color={theme.color(trustTone())}>{props.plugin.trustState}</Text>
      </Text>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Applying plugin action… · Esc cancel'}
        </TextLine>
      </Show>
      <Show when={props.plugin.grants.length > 0}>
        <Box flexDirection="column">
          <For each={props.plugin.grants.slice(0, props.availableRows < 18 ? 2 : 5)}>
            {grant => (
              <TextLine color={muted()} width={props.width - 4} wrap="truncate">
                {`  [${grant.kind}] ${safeText(grant.summary)}`}
              </TextLine>
            )}
          </For>
        </Box>
      </Show>
      <OptionList
        width={props.width - 4}
        cursor={props.cursor}
        onCursorChange={props.onCursorChange}
        items={props.actions.map(item => ({id: item.id, label: item.label, numbered: false}))}
      />
      <TextLine color={muted()}>Enter select · Esc back</TextLine>
    </Box>
  );
}
