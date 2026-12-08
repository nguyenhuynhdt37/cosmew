/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {PluginMarketplaceEntryView, PluginMarketplaceView} from '@cosmew/contracts';
import {
  OpenDialogConfirm,
  OpenDialogPrompt,
  OpenDialogSelect,
  Text,
  safeText,
  useUiTheme,
  wrapText,
  type FilterableListWindow,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
} from '../../ui';
import type {PluginFeedback} from './plugin-detail';

export const OFFICIAL_CLAUDE_MARKETPLACE = 'anthropics/claude-plugins-official';

export type MarketplaceManageRow =
  | {kind: 'mkt'; marketplace: PluginMarketplaceView}
  | {kind: 'action'; id: string; label: string; action: 'add_official' | 'add' | 'refresh_all' | 'back'};

export type MarketplaceListEntry =
  {kind: 'marketplace'; marketplace: PluginMarketplaceView} | {kind: 'add-official'} | {kind: 'add-custom'};

export function countInstalledInMarketplace(mkt: PluginMarketplaceView, installedIds?: ReadonlySet<string>): number {
  if (!installedIds) return 0;
  let installed = 0;
  for (const entry of mkt.plugins) {
    if (installedIds.has(`${entry.name}@${mkt.name}`) || installedIds.has(entry.name)) {
      installed++;
    }
  }
  return installed;
}

export function buildMarketplaceDetailLines(
  mkt: PluginMarketplaceView,
  installedIds?: ReadonlySet<string>,
): readonly string[] {
  const installed = countInstalledInMarketplace(mkt, installedIds);
  const lines: string[] = [];
  if (mkt.description) lines.push(safeText(mkt.description));
  const metaParts = [
    `Source: ${safeText(mkt.source)}`,
    `[${mkt.format}]`,
    `${installed} installed / ${mkt.plugins.length} total`,
    mkt.updatedAt ? `updated ${safeText(mkt.updatedAt)}` : '',
  ].filter(Boolean);
  lines.push(metaParts.join(' · '));
  if (mkt.plugins.length > 0) {
    const preview = mkt.plugins
      .slice(0, 6)
      .map(p => safeText(p.name))
      .join(', ');
    const more = mkt.plugins.length > 6 ? `, +${mkt.plugins.length - 6} more` : '';
    lines.push(`Catalog: ${preview}${more}`);
  } else {
    lines.push('Empty catalog · Press Enter to refresh or remove this marketplace.');
  }
  return lines;
}

export function buildMarketplaceSelectOptions(
  marketplaces: readonly PluginMarketplaceView[],
  installedIds: ReadonlySet<string>,
): {
  options: OpenDialogSelectOption<string>[];
  byValue: Map<string, MarketplaceListEntry>;
} {
  const byValue = new Map<string, MarketplaceListEntry>();
  const options: OpenDialogSelectOption<string>[] = [];

  for (const mkt of marketplaces) {
    const value = `mkt:${mkt.name}`;
    byValue.set(value, {kind: 'marketplace', marketplace: mkt});
    const count = mkt.plugins.length;
    options.push({
      id: value,
      value,
      title: mkt.name,
      description: `${safeText(mkt.description || mkt.source)} · [${mkt.format}]`,
      footer: `${count} ${count === 1 ? 'plugin' : 'plugins'}`,
      footerTone: count > 0 ? 'path' : 'warning',
      searchText: `${mkt.name} ${mkt.source} ${mkt.description} ${mkt.format}`,
      detail: buildMarketplaceDetailLines(mkt, installedIds),
    });
  }

  if (marketplaces.length === 0) {
    const officialKey = 'starter:add-official';
    byValue.set(officialKey, {kind: 'add-official'});
    options.push({
      id: officialKey,
      value: officialKey,
      title: 'Add official Claude marketplace',
      description: OFFICIAL_CLAUDE_MARKETPLACE,
      footer: 'Recommended',
      footerTone: 'accent',
      detail: [
        'Registers anthropics/claude-plugins-official so you can browse and install verified plugin packs.',
        'Adding a marketplace only indexes catalog metadata; executables still require SHA-256 trust approval.',
      ],
    });

    const customKey = 'starter:add-custom';
    byValue.set(customKey, {kind: 'add-custom'});
    options.push({
      id: customKey,
      value: customKey,
      title: 'Add custom marketplace…',
      description: 'GitHub owner/repo, HTTPS Git URL, or local directory',
      footer: 'Add',
      detail: [
        'Connect any marketplace containing marketplace.json via GitHub (owner/repo), HTTPS Git URL, or local path.',
      ],
    });
  }

  return {options, byValue};
}

export type MarketplaceActionKind = 'browse' | 'refresh' | 'remove';

export function MarketplaceActionsDialog(props: {
  marketplace: PluginMarketplaceView;
  installedIds: ReadonlySet<string>;
  notice?: OpenDialogStatusNotice;
  busy?: boolean;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onAction: (action: MarketplaceActionKind) => void;
  onClose: () => void;
}) {
  const options = createMemo<OpenDialogSelectOption<MarketplaceActionKind>[]>(() => {
    const mkt = props.marketplace;
    return [
      {
        id: 'mkt-action:browse',
        value: 'browse',
        title: 'Browse marketplace',
        description: `Browse ${mkt.plugins.length} ${mkt.plugins.length === 1 ? 'plugin' : 'plugins'} in ${safeText(mkt.name)}`,
        footer: 'Browse',
        footerTone: 'accent',
      },
      {
        id: 'mkt-action:refresh',
        value: 'refresh',
        title: 'Refresh marketplace',
        description: `Fetch latest catalog index from ${safeText(mkt.source)}`,
        footer: 'Refresh',
      },
      {
        id: 'mkt-action:remove',
        value: 'remove',
        title: 'Remove marketplace',
        description: 'Unregister this catalog (already installed plugins remain on disk)',
        footer: 'Remove',
        footerTone: 'error',
      },
    ];
  });

  return (
    <OpenDialogSelect<MarketplaceActionKind>
      title={props.marketplace.name}
      subtitle={`[${props.marketplace.format}] · ${props.marketplace.plugins.length} plugins`}
      filterable={false}
      options={options()}
      detailLines={() => buildMarketplaceDetailLines(props.marketplace, props.installedIds)}
      notice={props.notice}
      selectLabel="run"
      closeLabel="esc back"
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive !== false && !props.busy}
      onSelect={opt => props.onAction(opt.value)}
      onClose={props.onClose}
    />
  );
}

export function AddMarketplacePromptDialog(props: {
  error?: string;
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onChange?: (value: string) => void;
  onConfirm: (source: string) => void;
  onCancel: () => void;
}) {
  return (
    <OpenDialogPrompt
      title="Add Marketplace"
      subtitle="GitHub · HTTPS Git URL · Local path"
      description={[
        'Register a plugin marketplace from GitHub (owner/repo), HTTPS Git URL, or local directory containing marketplace.json.',
        'Security: registering a marketplace only indexes metadata; plugins still require explicit install and SHA-256 trust.',
      ]}
      placeholder="anthropics/claude-plugins-official, https://host/org/repo.git, or /local/path"
      submitLabel="Add"
      error={props.error}
      busy={props.busy}
      busyText={props.busyText ?? 'Adding marketplace…'}
      actions={[
        {
          id: 'fill-official',
          title: 'use official',
          keybind: 'ctrl+o',
          chord: 'ctrl+o',
          onTrigger: ({setValue}) => setValue(OFFICIAL_CLAUDE_MARKETPLACE),
        },
      ]}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onChange={props.onChange}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    />
  );
}

export function MarketplaceRemoveConfirmDialog(props: {
  marketplace: PluginMarketplaceView;
  installedIds?: ReadonlySet<string>;
  error?: string;
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ui = useUiTheme();
  const details = createMemo(() => buildMarketplaceDetailLines(props.marketplace, props.installedIds));

  return (
    <OpenDialogConfirm
      title={`Remove marketplace ${safeText(props.marketplace.name)}?`}
      subtitle={`[${props.marketplace.format}]`}
      message={`Unregister "${safeText(props.marketplace.name)}" from your marketplace list. Already installed plugins remain untouched on disk.`}
      details={details()}
      confirmLabel="Remove"
      cancelLabel="Cancel"
      confirmTone="error"
      defaultFocus="cancel"
      busy={props.busy}
      busyText={props.busyText ?? 'Removing marketplace…'}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    >
      <Show when={props.error}>
        {err => (
          <For each={wrapText(safeText(err()), Math.max(16, props.width - 8))}>
            {line => <Text color={ui.color('error')}>{line}</Text>}
          </For>
        )}
      </Show>
    </OpenDialogConfirm>
  );
}

/** Backwards-compatible OpenDialogSelect wrapper for external test imports. */
export function MarketplaceBrowserView(props: {
  marketplace: PluginMarketplaceView;
  marketplaces?: readonly PluginMarketplaceView[];
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  marketplaceCount: number;
  embedded?: boolean;
  feedback: PluginFeedback | null;
  filtering: boolean;
  query: string;
  windowed: FilterableListWindow<PluginMarketplaceEntryView>;
  cursor: number;
  selectedEntry: PluginMarketplaceEntryView | undefined;
  installedIds: ReadonlySet<string>;
  busy: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onFooterBack?: () => void;
  onSelectMarketplace?: (name: string) => void;
  onStartSearch?: () => void;
  onRefresh?: () => void;
  onSwitchNextMarketplace?: () => void;
  onCursorChange: (index: number) => void;
}) {
  const options = createMemo<OpenDialogSelectOption<string>[]>(() =>
    props.marketplace.plugins.map(entry => {
      const qualified = `${entry.name}@${props.marketplace.name}`;
      const installed = props.installedIds.has(qualified) || props.installedIds.has(entry.name);
      return {
        id: qualified,
        value: qualified,
        title: entry.name,
        description: safeText(entry.description || entry.sourceSummary),
        category: entry.category ? safeText(entry.category) : undefined,
        footer: installed ? 'Installed ✓' : 'Available',
        footerTone: installed ? 'success' : undefined,
      };
    }),
  );

  return (
    <OpenDialogSelect
      title={`Marketplace · ${safeText(props.marketplace.name)}`}
      placeholder={`Search ${props.marketplace.plugins.length} plugins in ${safeText(props.marketplace.name)}…`}
      options={options()}
      query={props.query}
      notice={props.feedback ?? undefined}
      closeLabel="esc back"
      width={props.width}
      embedded={props.embedded}
      isActive={!props.busy}
      onClose={() => (props.onBack ?? props.onFooterBack)?.()}
    />
  );
}

/** Backwards-compatible OpenDialogSelect wrapper for external test imports. */
export function MarketplaceManageView(props: {
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  installedIds?: ReadonlySet<string>;
  feedback: PluginFeedback | null;
  cursor: number;
  items: readonly MarketplaceManageRow[];
  busy: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onAdd?: () => void;
  onRefreshAll?: () => void;
  onFooterBack?: () => void;
  onCursorChange: (index: number) => void;
}) {
  const options = createMemo<OpenDialogSelectOption<string>[]>(() =>
    props.items.map(row =>
      row.kind === 'mkt'
        ? {
            id: `mkt:${row.marketplace.name}`,
            value: row.marketplace.name,
            title: row.marketplace.name,
            description: safeText(row.marketplace.description || row.marketplace.source),
            footer: `${row.marketplace.plugins.length} plugins`,
            footerTone: row.marketplace.plugins.length > 0 ? 'path' : 'warning',
            detail: buildMarketplaceDetailLines(row.marketplace, props.installedIds),
          }
        : {
            id: row.id,
            value: row.id,
            title: row.label,
          },
    ),
  );

  return (
    <OpenDialogSelect
      title="Marketplaces"
      placeholder="Search marketplaces…"
      options={options()}
      notice={props.feedback ?? undefined}
      closeLabel="esc back"
      width={props.width}
      isActive={!props.busy}
      onClose={() => (props.onBack ?? props.onFooterBack)?.()}
    />
  );
}
