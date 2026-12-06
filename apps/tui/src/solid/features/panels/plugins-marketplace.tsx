/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {PluginManagementAction, PluginMarketplaceEntryView, PluginMarketplaceView} from '@cosmew/contracts';
import type {Key} from '../../../core/hooks/keymap/key';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  SearchBox,
  Text,
  TextLine,
  safeText,
  useUiTheme,
  type FilterableList,
  type FilterableListWindow,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {TextEntry} from '../../ui/picker-dialog';
import type {PluginFeedback} from './plugin-detail';

export const OFFICIAL_CLAUDE_MARKETPLACE = 'anthropics/claude-plugins-official';

export type MarketplaceManageRow =
  | {kind: 'mkt'; marketplace: PluginMarketplaceView}
  | {kind: 'action'; id: string; label: string; action: 'add_official' | 'add' | 'refresh_all' | 'back'};

export function buildMarketplaceManageItems(
  marketplaces: readonly PluginMarketplaceView[],
  width: number,
): MarketplaceManageRow[] {
  const items: MarketplaceManageRow[] = marketplaces.map(marketplace => ({kind: 'mkt', marketplace}));
  const hasOfficial = marketplaces.some(m => m.name === 'claude-plugins-official');
  if (!hasOfficial) {
    items.push({
      kind: 'action',
      id: 'mkt:add_official',
      label: width < 52 ? 'Add Claude marketplace…' : 'Add official Claude marketplace…',
      action: 'add_official',
    });
  }
  items.push({
    kind: 'action',
    id: 'mkt:add',
    label: width < 52 ? 'Add marketplace…' : 'Add marketplace (GitHub or path)…',
    action: 'add',
  });
  if (marketplaces.length > 0) {
    items.push({kind: 'action', id: 'mkt:refresh_all', label: 'Refresh all marketplaces', action: 'refresh_all'});
  }
  items.push({kind: 'action', id: 'mkt:back', label: 'Back to plugins', action: 'back'});
  return items;
}

export function buildMarketplaceInspectActions(
  mkt: PluginMarketplaceView,
  callbacks: {
    onBrowse: (name: string) => void;
    onRefresh: (name: string) => void;
    onRemove: (name: string) => void;
    onBack: () => void;
  },
) {
  return [
    {
      id: 'browse',
      label: `Browse plugins (${mkt.plugins.length})`,
      run: () => callbacks.onBrowse(mkt.name),
    },
    {
      id: 'refresh',
      label: 'Refresh marketplace',
      run: () => callbacks.onRefresh(mkt.name),
    },
    {
      id: 'remove',
      label: 'Remove marketplace',
      run: () => callbacks.onRemove(mkt.name),
    },
    {
      id: 'back',
      label: 'Back to marketplaces',
      run: callbacks.onBack,
    },
  ];
}

export function AddMarketplaceView(props: {
  width: number;
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onCancel: () => void;
  onSubmit: (source: string) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  return (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Text bold color={ui.color('rule')}>
        Add plugin marketplace
      </Text>
      <TextEntry
        multiline
        width={props.width}
        isActive={!props.busy}
        label="Marketplace source (owner/repo, HTTPS Git URL, or local directory)"
        examples="Examples: anthropics/claude-plugins-official, ~/my-marketplace"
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
          {props.cancelling ? 'Cancelling…' : 'Adding marketplace… · Esc cancel'}
        </TextLine>
      </Show>
    </Box>
  );
}

export function MarketplaceBrowserView(props: {
  marketplace: PluginMarketplaceView;
  width: number;
  marketplaceCount: number;
  feedback: PluginFeedback | null;
  filtering: boolean;
  query: string;
  windowed: FilterableListWindow<PluginMarketplaceEntryView>;
  cursor: number;
  selectedEntry: PluginMarketplaceEntryView | undefined;
  installedIds: ReadonlySet<string>;
  busy: boolean;
  cancelling?: boolean;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');

  return (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Text bold color={ui.color('rule')}>
        {`Marketplace · ${safeText(props.marketplace.name)} (${props.windowed.total}/${props.marketplace.plugins.length})`}
      </Text>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.filtering || props.query}>
        <SearchBox
          value={props.query}
          placeholder="Search marketplace plugins…"
          width={props.width - 4}
          focused={props.filtering}
        />
      </Show>
      <Show
        when={props.windowed.items.length > 0}
        fallback={<TextLine color={warn()}>No matching plugins in this marketplace.</TextLine>}
      >
        <OptionList
          width={props.width - 4}
          cursor={props.cursor - props.windowed.start}
          onCursorChange={index => props.onCursorChange(props.windowed.start + index)}
          items={props.windowed.items.map(entry => {
            const qualified = `${entry.name}@${props.marketplace.name}`;
            const isInstalled = props.installedIds.has(qualified) || props.installedIds.has(entry.name);
            const glyph = isInstalled ? '✔' : '+';
            const cat = entry.category && props.width >= 56 ? ` · ${entry.category}` : '';
            const tag = isInstalled ? ' (installed)' : '';
            return {
              id: entry.name,
              label: safeText(`${glyph} ${entry.name}${cat}${tag}`),
              content: () => (
                <Text wrap="wrap">
                  <Text color={theme.color(isInstalled ? 'success' : 'foregroundMuted')}>{glyph}</Text>
                  {safeText(` ${entry.name}${cat}`)}
                  <Show when={isInstalled}>
                    <Text color={theme.color('success')}>{tag}</Text>
                  </Show>
                </Text>
              ),
              numbered: false,
            };
          })}
        />
      </Show>
      <Show when={props.selectedEntry}>
        {entry => (
          <TextLine color={muted()} width={props.width - 4} wrap="truncate">
            {safeText(entry().description || entry().sourceSummary || 'Marketplace plugin')}
          </TextLine>
        )}
      </Show>
      <TextLine color={muted()}>
        {props.busy
          ? props.cancelling
            ? 'Cancelling…'
            : 'Installing from marketplace… · Esc cancel'
          : props.filtering
            ? 'Type to filter · Enter finish · Esc clear'
            : props.width < 64
              ? 'Enter install · / search · Esc back'
              : `↑/↓ move · Enter install/manage · / search · r refresh${props.marketplaceCount > 1 ? ' · Tab switch' : ''} · Esc back`}
      </TextLine>
    </Box>
  );
}

export function MarketplaceInspectView(props: {
  marketplace: PluginMarketplaceView;
  width: number;
  cursor: number;
  actions: readonly {id: string; label: string}[];
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');

  return (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Text bold color={ui.color('rule')}>
        {`Marketplace · ${safeText(props.marketplace.name)} [${props.marketplace.format}]`}
      </Text>
      <TextLine color={muted()}>
        {`${props.marketplace.plugins.length} plugins · ${safeText(props.marketplace.source)}`}
      </TextLine>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Updating marketplace… · Esc cancel'}
        </TextLine>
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

export function MarketplaceRemoveConfirmView(props: {
  marketplace: PluginMarketplaceView;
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
        {`Remove marketplace ${safeText(props.marketplace.name)}?`}
      </Text>
      <TextLine color={muted()}>
        Marketplace catalog registration will be removed. Installed plugins remain on disk.
      </TextLine>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Removing marketplace… · Esc cancel'}
        </TextLine>
      </Show>
      <OptionList
        width={props.width - 4}
        cursor={props.cursor}
        onCursorChange={props.onCursorChange}
        items={[
          {id: 'keep', label: 'Keep marketplace', numbered: false},
          {id: 'remove', label: `Remove ${safeText(props.marketplace.name)}`, numbered: false},
        ]}
      />
      <TextLine color={muted()}>Enter confirm · Esc back</TextLine>
    </Box>
  );
}

export function MarketplaceManageView(props: {
  width: number;
  feedback: PluginFeedback | null;
  cursor: number;
  items: readonly MarketplaceManageRow[];
  busy: boolean;
  cancelling?: boolean;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');

  return (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <Text bold color={ui.color('rule')}>
        Plugin Marketplaces
      </Text>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <OptionList
        width={props.width - 4}
        cursor={props.cursor}
        onCursorChange={props.onCursorChange}
        items={props.items.map(row =>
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
        {props.busy
          ? props.cancelling
            ? 'Cancelling…'
            : 'Updating marketplaces… · Esc cancel'
          : 'Enter select · a add · r refresh · Esc back'}
      </TextLine>
    </Box>
  );
}

export type MarketplaceRunAction = (action: PluginManagementAction) => void;

export function submitMarketplaceBrowse(opts: {
  catalogList: FilterableList<PluginMarketplaceEntryView>;
  activeMarketplace: PluginMarketplaceView | undefined;
  installedIds: ReadonlySet<string>;
  onOpenInstalled: (name: string) => void;
  onInstallEntry: (sourcePath: string) => void;
}): void {
  if (opts.catalogList.filtering()) {
    opts.catalogList.setFiltering(false);
    return;
  }
  const entry = opts.catalogList.selected();
  const mkt = opts.activeMarketplace;
  if (!entry || !mkt) return;
  const qualified = `${entry.name}@${mkt.name}`;
  if (opts.installedIds.has(qualified)) {
    opts.onOpenInstalled(qualified);
    return;
  }
  if (opts.installedIds.has(entry.name)) {
    opts.onOpenInstalled(entry.name);
    return;
  }
  opts.onInstallEntry(qualified);
}

export function handleMarketplaceCatalogKey(opts: {
  input: string;
  key: Key;
  marketplaces: readonly PluginMarketplaceView[];
  activeMarketplace: PluginMarketplaceView | undefined;
  catalogList: FilterableList<PluginMarketplaceEntryView>;
  onSwitchMarketplace: (name: string) => void;
  onRefreshMarketplace: (name: string) => void;
}): boolean | undefined {
  if (opts.key.tab) {
    if (opts.marketplaces.length > 1) {
      const idx = opts.marketplaces.findIndex(m => m.name === opts.activeMarketplace?.name);
      const next = opts.marketplaces[(idx + 1) % opts.marketplaces.length];
      if (next) opts.onSwitchMarketplace(next.name);
    }
    return true;
  }
  if (opts.catalogList.filtering()) return opts.catalogList.handleFilterKey(opts.input, opts.key);
  if (opts.input === '/') {
    opts.catalogList.setFiltering(true);
    opts.catalogList.setIndex(0);
    return true;
  }
  if (opts.input.toLowerCase() === 'r' && opts.activeMarketplace) {
    opts.onRefreshMarketplace(opts.activeMarketplace.name);
    return true;
  }
}

export function handleMarketplaceManageKey(opts: {
  input: string;
  onAdd: () => void;
  onRefreshAll: () => void;
}): boolean | undefined {
  const lower = opts.input.toLowerCase();
  if (lower === 'a') {
    opts.onAdd();
    return true;
  }
  if (lower === 'r') {
    opts.onRefreshAll();
    return true;
  }
}
