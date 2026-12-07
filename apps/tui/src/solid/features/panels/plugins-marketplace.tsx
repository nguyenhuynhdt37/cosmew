/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {PluginManagementAction, PluginMarketplaceEntryView, PluginMarketplaceView} from '@cosmew/contracts';
import type {Key} from '../../../core/hooks/keymap/key';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  MasterDetailPane,
  PillBar,
  SearchBox,
  StudioEmptyState,
  StudioMetaGrid,
  StudioSection,
  Text,
  TextLine,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useUiTheme,
  wrapText,
  type ActionPill,
  type FilterableList,
  type FilterableListWindow,
  type FooterActionItem,
  type InspectorActionItem,
  type MasterDetailFocusController,
  type StudioMetaRow,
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

const MARKETPLACE_SOURCE_ROWS: readonly StudioMetaRow[] = [
  {label: 'GitHub', value: 'owner/repo'},
  {label: 'Git URL', value: 'https://host/org/repo.git'},
  {label: 'Local path', value: '/local/path or ~/marketplace'},
];

const EMPTY_BROWSE_OFFICIAL_ROWS: readonly StudioMetaRow[] = [
  {label: 'Source', value: OFFICIAL_CLAUDE_MARKETPLACE, tone: 'info'},
  {label: 'Format', value: 'claude · curated catalog'},
];

const EMPTY_BROWSE_CUSTOM_ROWS: readonly StudioMetaRow[] = [
  {label: 'GitHub', value: 'owner/repo'},
  {label: 'Git URL', value: 'https://host/org/repo.git'},
  {label: 'Local path', value: '/local/path with marketplace.json'},
];

function countInstalledInMarketplace(
  mkt: PluginMarketplaceView,
  installedIds?: ReadonlySet<string>,
): number | undefined {
  if (!installedIds) return undefined;
  let installed = 0;
  for (const entry of mkt.plugins) {
    if (installedIds.has(`${entry.name}@${mkt.name}`) || installedIds.has(entry.name)) {
      installed++;
    }
  }
  return installed;
}

function maxCatalogPreviewItems(availableRows?: number): number {
  const rows = availableRows ?? 24;
  if (rows >= 38) return 12;
  if (rows >= 32) return 10;
  if (rows >= 26) return 8;
  return 6;
}

export function buildMarketplaceEmptyFooterItems(opts: {
  width: number;
  onAddOfficial?: () => void;
  onAddCustom?: () => void;
  onBack?: () => void;
}): readonly FooterActionItem[] {
  const narrow = opts.width < 56;
  return [
    ...(narrow ? [] : [{id: 'select', keys: 'Enter', label: 'select'}]),
    {id: 'official', label: narrow ? 'Official' : 'Add official', onTrigger: opts.onAddOfficial},
    {id: 'custom', label: narrow ? 'Custom…' : 'Add custom…', onTrigger: opts.onAddCustom},
    {id: 'back', keys: 'Esc', label: 'back', onTrigger: opts.onBack},
  ];
}

export function buildMarketplaceBrowseFooterItems(opts: {
  width: number;
  detailFocused: boolean;
  marketplaceCount: number;
  embedded?: boolean;
  onFocusMaster?: () => void;
  onStartSearch?: () => void;
  onRefresh?: () => void;
  onSwitchNextMarketplace?: () => void;
  onBack?: () => void;
}): readonly FooterActionItem[] {
  if (opts.detailFocused) {
    return [
      {id: 'move', keys: '↑/↓', label: 'action'},
      {id: 'run', keys: 'Enter', label: 'run'},
      {id: 'back', keys: '←/Esc', label: 'back to list', onTrigger: opts.onFocusMaster},
    ];
  }
  if (opts.width < 64) {
    return [
      {id: 'install', keys: 'Enter', label: 'install'},
      {id: 'search', keys: '/', label: 'search', onTrigger: opts.onStartSearch},
      {id: 'back', keys: 'Esc', label: 'back', onTrigger: opts.onBack},
    ];
  }
  const items: FooterActionItem[] = [
    {id: 'install', keys: 'Enter', label: 'install/manage'},
    {id: 'search', keys: '/', label: 'search', onTrigger: opts.onStartSearch},
    {id: 'refresh', keys: 'r', label: 'refresh', onTrigger: opts.onRefresh},
  ];
  if (opts.marketplaceCount > 1) {
    items.push({
      id: 'switch',
      keys: opts.embedded ? 'm' : 'Tab/m',
      label: 'switch',
      onTrigger: opts.onSwitchNextMarketplace,
    });
  }
  items.push({id: 'back', keys: 'Esc', label: 'back', onTrigger: opts.onBack});
  return items;
}

export function buildMarketplaceManageFooterItems(opts: {
  width: number;
  onAdd?: () => void;
  onRefreshAll?: () => void;
  onBack?: () => void;
}): readonly FooterActionItem[] {
  return [
    ...(opts.width < 52 ? [] : [{id: 'select', keys: 'Enter', label: 'select'}]),
    {id: 'add', keys: 'a', label: 'add', onTrigger: opts.onAdd},
    {id: 'refresh', keys: 'r', label: 'refresh', onTrigger: opts.onRefreshAll},
    {id: 'back', keys: 'Esc', label: 'back', onTrigger: opts.onBack},
  ];
}

function MarketplaceDetailCard(props: {
  marketplace: PluginMarketplaceView;
  width: number;
  availableRows?: number;
  installedIds?: ReadonlySet<string>;
  warningNote?: string;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const mkt = () => props.marketplace;
  const innerWidth = () => Math.max(16, props.width - 1);
  const wrapWidth = () => Math.max(16, innerWidth() - 1);
  const previewLimit = () => maxCatalogPreviewItems(props.availableRows);

  const metaRows = createMemo<readonly StudioMetaRow[]>(() => {
    const current = mkt();
    const installed = countInstalledInMarketplace(current, props.installedIds);
    const pluginsSummary =
      installed !== undefined
        ? `${installed} installed / ${current.plugins.length} total`
        : `${current.plugins.length} total`;
    const statusRow: StudioMetaRow =
      current.plugins.length === 0
        ? {label: 'Status', value: 'Empty catalog', tone: 'warning'}
        : {
            label: 'Status',
            value: current.updatedAt ? `Indexed · updated ${safeText(current.updatedAt)}` : `Ready · ${current.format}`,
            tone: 'success',
          };
    const rows: StudioMetaRow[] = [
      {label: 'Source', value: current.source},
      {label: 'Plugins', value: pluginsSummary, tone: installed && installed > 0 ? 'success' : undefined},
      statusRow,
    ];
    if (current.commitSha) {
      rows.push({label: 'Commit', value: current.commitSha.slice(0, 10)});
    }
    return rows;
  });

  return (
    <Box flexDirection="column" width={innerWidth()} minWidth={0}>
      <Text bold color={ui.color('rule')} wrap="truncate-end">
        {`${safeText(mkt().name)} [${mkt().format}]`}
      </Text>
      <StudioSection title="Details" divider width={innerWidth()} marginTop={1}>
        <StudioMetaGrid width={innerWidth()} rows={metaRows()} />
      </StudioSection>
      <Show when={mkt().description}>
        <Box marginTop={1} flexDirection="column" minWidth={0}>
          <For each={wrapText(safeText(mkt().description), wrapWidth())}>{line => <TextLine>{line}</TextLine>}</For>
        </Box>
      </Show>
      <Show when={props.warningNote}>
        {note => (
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <For each={wrapText(safeText(note()), wrapWidth())}>
              {line => <TextLine color={warn()}>{line}</TextLine>}
            </For>
          </Box>
        )}
      </Show>
      <Show when={mkt().plugins.length > 0}>
        <StudioSection title="Catalog preview:" divider width={innerWidth()} marginTop={1}>
          <For each={mkt().plugins.slice(0, previewLimit())}>
            {entry => {
              const isInstalled = () =>
                Boolean(
                  props.installedIds &&
                  (props.installedIds.has(`${entry.name}@${mkt().name}`) || props.installedIds.has(entry.name)),
                );
              return (
                <Text minWidth={0} wrap="truncate-end">
                  <Text color={theme.color(isInstalled() ? 'success' : 'foregroundMuted')}>
                    {isInstalled() ? '  ✔ ' : '  • '}
                  </Text>
                  <Text color={isInstalled() ? undefined : muted()}>
                    {`${safeText(entry.name)}${entry.category ? ` (${safeText(entry.category)})` : ''}`}
                  </Text>
                </Text>
              );
            }}
          </For>
          <Show when={mkt().plugins.length > previewLimit()}>
            <TextLine color={muted()}>{`  … +${mkt().plugins.length - previewLimit()} more plugins`}</TextLine>
          </Show>
        </StudioSection>
      </Show>
    </Box>
  );
}

function describeMarketplaceManageAction(action: Extract<MarketplaceManageRow, {kind: 'action'}>['action']): {
  title: string;
  body: string;
} {
  switch (action) {
    case 'add_official':
      return {
        title: 'Add official Claude marketplace',
        body: 'Register anthropics/claude-plugins-official to discover curated Claude/Cosmew plugin packs.',
      };
    case 'add':
      return {
        title: 'Add custom marketplace',
        body: 'Add a marketplace from GitHub (owner/repo), HTTPS Git URL, or local directory containing marketplace.json.',
      };
    case 'refresh_all':
      return {
        title: 'Refresh all marketplaces',
        body: 'Fetch the latest plugin catalog index for every registered marketplace.',
      };
    case 'back':
      return {
        title: 'Back to plugins',
        body: 'Return to the installed plugins list.',
      };
  }
}

export function AddMarketplaceView(props: {
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onCancel: () => void;
  onSubmit: (source: string) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();
  const muted = () => theme.color('foregroundMuted');
  const rows = () => props.availableRows ?? dialogRows() ?? terminal().rows ?? 24;
  const fillHeight = () => Boolean(fullScreen() && dialogRows());
  const handleBack = () => {
    if (props.onBack) props.onBack();
    else props.onCancel();
  };

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillHeight() ? 1 : undefined}
      minHeight={fillHeight() ? 0 : undefined}
    >
      <BreadcrumbBar
        backLabel="Marketplaces"
        current="Add marketplace"
        onBack={handleBack}
        isActive={!props.busy}
        compact={props.width < 52}
      />
      <Text bold color={ui.color('rule')}>
        Add plugin marketplace
      </Text>
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={rows()}
        minSplitWidth={92}
        minSplitRows={18}
        masterRatio={0.54}
        masterMin={44}
        arrowFocus={false}
        master={masterWidth => (
          <>
            <TextEntry
              multiline
              width={masterWidth}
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
            <Show when={props.busy && props.showFooter !== false}>
              <TextLine color={theme.color('info')}>
                {props.cancelling ? 'Cancelling…' : 'Adding marketplace… · Esc cancel'}
              </TextLine>
            </Show>
          </>
        )}
        detail={detailWidth => {
          const innerWidth = Math.max(16, detailWidth - 1);
          return (
            <Box flexDirection="column" width={innerWidth} minWidth={0}>
              <StudioSection title="Supported marketplace sources" tone="accent" divider width={innerWidth}>
                <StudioMetaGrid width={innerWidth} rows={MARKETPLACE_SOURCE_ROWS} />
              </StudioSection>
              <StudioSection title="SHA-256 catalog safety" tone="warning" divider width={innerWidth} marginTop={1}>
                <For
                  each={wrapText(
                    'Adding a marketplace only indexes catalog metadata. Plugins still require explicit install and SHA-256 trust review before running hooks or MCP servers.',
                    Math.max(16, innerWidth - 1),
                  )}
                >
                  {line => <TextLine color={muted()}>{line}</TextLine>}
                </For>
              </StudioSection>
            </Box>
          );
        }}
      />
    </Box>
  );
}

export function MarketplaceEmptyBrowseView(props: {
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  cursor: number;
  feedback: PluginFeedback | null;
  busy: boolean;
  cancelling?: boolean;
  onCursorChange: (index: number) => void;
  onAddOfficial: () => void;
  onAddCustom: () => void;
  onBack: () => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();
  const muted = () => theme.color('foregroundMuted');
  const rows = () => props.availableRows ?? dialogRows() ?? terminal().rows ?? 24;
  const fillHeight = () => Boolean(fullScreen() && dialogRows());

  const items = createMemo(() => [
    {id: 'browse:add_official', label: '+ Add official Claude marketplace', numbered: false},
    {id: 'browse:add_custom', label: '+ Add custom marketplace…', numbered: false},
  ]);

  const inspectorActions = createMemo<readonly InspectorActionItem[]>(() => [
    {
      id: 'official',
      label: 'Add official Claude marketplace',
      tone: 'accent',
      hint: props.cursor === 0 ? 'Enter' : undefined,
      disabled: props.busy,
      onTrigger: props.onAddOfficial,
    },
    {
      id: 'custom',
      label: 'Add custom marketplace…',
      hint: props.cursor === 1 ? 'Enter' : undefined,
      disabled: props.busy,
      onTrigger: props.onAddCustom,
    },
  ]);

  const footerItems = createMemo<readonly FooterActionItem[]>(() =>
    buildMarketplaceEmptyFooterItems({
      width: props.width,
      onAddOfficial: props.onAddOfficial,
      onAddCustom: props.onAddCustom,
      onBack: props.onBack,
    }),
  );

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillHeight() ? 1 : undefined}
      minHeight={fillHeight() ? 0 : undefined}
    >
      <StudioEmptyState
        intro="No plugin marketplaces configured yet. Add the official Claude catalog or connect a custom GitHub or local marketplace to browse plugins."
        width={props.width}
      />
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={rows()}
        minSplitWidth={92}
        minSplitRows={18}
        masterRatio={0.5}
        masterMin={44}
        arrowFocus={false}
        master={masterWidth => (
          <OptionList
            width={masterWidth}
            isActive={!props.busy}
            cursor={props.cursor}
            onCursorChange={props.onCursorChange}
            items={items()}
          />
        )}
        detail={detailWidth => {
          const innerWidth = Math.max(16, detailWidth - 1);
          const isOfficial = props.cursor === 0;
          const title = isOfficial ? 'Official Claude marketplace' : 'Custom plugin marketplace';
          const body = isOfficial
            ? 'Registers anthropics/claude-plugins-official so you can search and install verified plugin packs with one click.'
            : 'Connect any marketplace via GitHub repository (owner/repo), HTTPS Git URL, or local directory containing marketplace.json.';
          return (
            <Box flexDirection="column" width={innerWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {title}
              </Text>
              <StudioSection title="Details" divider width={innerWidth} marginTop={1}>
                <StudioMetaGrid
                  width={innerWidth}
                  rows={isOfficial ? EMPTY_BROWSE_OFFICIAL_ROWS : EMPTY_BROWSE_CUSTOM_ROWS}
                />
              </StudioSection>
              <Box marginTop={1} flexDirection="column" minWidth={0}>
                <For each={wrapText(body, Math.max(16, innerWidth - 1))}>
                  {line => <TextLine color={muted()}>{line}</TextLine>}
                </For>
              </Box>
              <InspectorActions
                actions={inspectorActions()}
                focused={false}
                cursor={props.cursor}
                onInvoke={idx => inspectorActions()[idx]?.onTrigger()}
                title="Quick actions (click or Enter):"
              />
            </Box>
          );
        }}
      />
      <Show when={props.showFooter !== false}>
        <Show
          when={!props.busy}
          fallback={
            <TextLine color={muted()}>{props.cancelling ? 'Cancelling…' : 'Adding marketplace… · Esc cancel'}</TextLine>
          }
        >
          <ClickableFooterBar isActive={!props.busy} items={footerItems()} />
        </Show>
      </Show>
    </Box>
  );
}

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
  focus?: MasterDetailFocusController;
  inspectorActions?: readonly InspectorActionItem[];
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
  const theme = useTheme();
  const ui = useUiTheme();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const detailFocused = () => Boolean(props.focus?.detailFocused());
  const fillHeight = () => Boolean(fullScreen() && dialogRows());

  const marketplacePills = createMemo<readonly ActionPill[]>(() => {
    const list = props.marketplaces;
    if (!list || list.length < 2 || !props.onSelectMarketplace) return [];
    const onSelect = props.onSelectMarketplace;
    return list.map(mkt => ({
      id: mkt.name,
      label: props.width < 52 ? mkt.name : `${mkt.name} (${mkt.plugins.length})`,
      active: mkt.name === props.marketplace.name,
      disabled: props.busy,
      onTrigger: () => onSelect(mkt.name),
    }));
  });

  const optionItems = createMemo(() =>
    props.windowed.items.map(entry => {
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
    }),
  );

  const selectedMetaRows = createMemo<readonly StudioMetaRow[]>(() => {
    const entry = props.selectedEntry;
    if (!entry) return [];
    const qualified = `${entry.name}@${props.marketplace.name}`;
    const isInstalled = props.installedIds.has(qualified) || props.installedIds.has(entry.name);
    const rows: StudioMetaRow[] = [{label: 'Marketplace', value: props.marketplace.name}];
    if (entry.category) {
      rows.push({label: 'Category', value: entry.category});
    }
    rows.push({
      label: 'Status',
      value: isInstalled ? 'Installed' : 'Available',
      tone: isInstalled ? 'success' : 'info',
    });
    if (entry.sourceSummary) {
      rows.push({label: 'Source', value: entry.sourceSummary});
    }
    return rows;
  });

  const footerItems = createMemo<readonly FooterActionItem[]>(() =>
    buildMarketplaceBrowseFooterItems({
      width: props.width,
      detailFocused: detailFocused(),
      marketplaceCount: props.marketplaceCount,
      embedded: props.embedded,
      onFocusMaster: () => props.focus?.focusMaster(),
      onStartSearch: props.onStartSearch,
      onRefresh: props.onRefresh,
      onSwitchNextMarketplace: props.onSwitchNextMarketplace,
      onBack: props.onFooterBack ?? props.onBack,
    }),
  );

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillHeight() ? 1 : undefined}
      minHeight={fillHeight() ? 0 : undefined}
    >
      <Show when={props.onBack}>
        {onBack => (
          <BreadcrumbBar
            backLabel="Plugins"
            current={safeText(props.marketplace.name)}
            onBack={() => onBack()()}
            isActive={!props.busy}
            compact={props.width < 52}
          />
        )}
      </Show>
      <Text bold color={ui.color('rule')}>
        {`Marketplace · ${safeText(props.marketplace.name)} (${props.windowed.total}/${props.marketplace.plugins.length})`}
      </Text>
      <Show when={marketplacePills().length >= 2}>
        <PillBar compact isActive={!props.busy && !props.filtering} items={marketplacePills()} />
      </Show>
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
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={props.availableRows}
        minSplitWidth={92}
        masterRatio={0.5}
        masterMin={44}
        focus={props.focus}
        actions={props.inspectorActions}
        master={masterWidth => (
          <Show
            when={props.windowed.items.length > 0}
            fallback={<TextLine color={warn()}>No matching plugins in this marketplace.</TextLine>}
          >
            <OptionList
              width={masterWidth}
              isActive={!props.busy && !detailFocused()}
              cursor={props.cursor - props.windowed.start}
              onCursorChange={index => props.onCursorChange(props.windowed.start + index)}
              items={optionItems()}
            />
          </Show>
        )}
        detail={detailWidth => {
          const innerWidth = Math.max(16, detailWidth - 1);
          return (
            <Show
              when={props.selectedEntry}
              fallback={
                <TextLine color={muted()}>Select a plugin to inspect its description and install source.</TextLine>
              }
            >
              {entry => (
                <Box flexDirection="column" width={innerWidth} minWidth={0}>
                  <Text bold color={ui.color('rule')} wrap="truncate-end">
                    {`${safeText(entry().name)}${entry().version ? ` v${safeText(entry().version!)}` : ''}`}
                  </Text>
                  <StudioSection title="Details" divider width={innerWidth} marginTop={1}>
                    <StudioMetaGrid width={innerWidth} rows={selectedMetaRows()} />
                  </StudioSection>
                  <StudioSection title="Description" width={innerWidth} marginTop={1}>
                    <For
                      each={wrapText(
                        safeText(entry().description || entry().sourceSummary || 'Marketplace plugin'),
                        Math.max(16, innerWidth - 1),
                      )}
                    >
                      {line => <TextLine>{line}</TextLine>}
                    </For>
                  </StudioSection>
                  <StudioSection title="SHA-256 security" tone="warning" width={innerWidth} marginTop={1}>
                    <For
                      each={wrapText(
                        'Executable hooks and MCP servers stay paused after install until you review grants and approve the SHA-256 hash.',
                        Math.max(16, innerWidth - 1),
                      )}
                    >
                      {line => <TextLine color={muted()}>{line}</TextLine>}
                    </For>
                  </StudioSection>
                  <Show when={props.focus && props.inspectorActions}>
                    <InspectorActions
                      actions={props.inspectorActions!}
                      focused={detailFocused()}
                      cursor={props.focus!.actionCursor()}
                      onInvoke={idx => props.focus!.invokeAction(idx)}
                    />
                  </Show>
                </Box>
              )}
            </Show>
          );
        }}
        compactDetail={() => (
          <Show when={props.selectedEntry}>
            {entry => (
              <TextLine color={muted()} width={props.width - 4} wrap="truncate">
                {safeText(entry().description || entry().sourceSummary || 'Marketplace plugin')}
              </TextLine>
            )}
          </Show>
        )}
      />
      <Show when={props.showFooter !== false}>
        <Show
          when={!props.busy && !props.filtering}
          fallback={
            <TextLine color={muted()}>
              {props.busy
                ? props.cancelling
                  ? 'Cancelling…'
                  : 'Installing from marketplace… · Esc cancel'
                : 'Type to filter · Enter finish · Esc clear'}
            </TextLine>
          }
        >
          <ClickableFooterBar isActive={!props.busy} items={footerItems()} />
        </Show>
      </Show>
    </Box>
  );
}

export function MarketplaceInspectView(props: {
  marketplace: PluginMarketplaceView;
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  installedIds?: ReadonlySet<string>;
  cursor: number;
  actions: readonly {id: string; label: string; run?: () => void}[];
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();
  const muted = () => theme.color('foregroundMuted');
  const rows = () => props.availableRows ?? dialogRows() ?? terminal().rows ?? 24;
  const fillHeight = () => Boolean(fullScreen() && dialogRows());
  const hasBack = () => Boolean(props.onBack || props.actions.some(item => item.id === 'back' && item.run));
  const handleBack = () => {
    if (props.onBack) {
      props.onBack();
      return;
    }
    props.actions.find(item => item.id === 'back')?.run?.();
  };

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillHeight() ? 1 : undefined}
      minHeight={fillHeight() ? 0 : undefined}
    >
      <Show when={hasBack()}>
        <BreadcrumbBar
          backLabel="Marketplaces"
          current={safeText(props.marketplace.name)}
          onBack={handleBack}
          isActive={!props.busy}
          compact={props.width < 52}
        />
      </Show>
      <Text bold color={ui.color('rule')}>
        {`Marketplace · ${safeText(props.marketplace.name)} [${props.marketplace.format}]`}
      </Text>
      <TextLine color={muted()}>{`Source: ${safeText(props.marketplace.source)}`}</TextLine>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy && props.showFooter !== false}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Updating marketplace… · Esc cancel'}
        </TextLine>
      </Show>
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={rows()}
        minSplitWidth={92}
        minSplitRows={18}
        masterRatio={0.44}
        masterMin={36}
        masterMax={48}
        arrowFocus={false}
        master={(masterWidth, split) => (
          <>
            <Show when={!split}>
              <TextLine color={muted()}>
                {`${props.marketplace.plugins.length} plugins · ${safeText(props.marketplace.source)}`}
              </TextLine>
            </Show>
            <OptionList
              width={masterWidth}
              isActive={!props.busy}
              cursor={props.cursor}
              onCursorChange={props.onCursorChange}
              items={props.actions.map(item => ({id: item.id, label: item.label, numbered: false}))}
            />
          </>
        )}
        detail={detailWidth => (
          <MarketplaceDetailCard
            marketplace={props.marketplace}
            width={detailWidth}
            availableRows={rows()}
            installedIds={props.installedIds}
          />
        )}
      />
      <Show when={props.showFooter !== false}>
        <TextLine color={muted()}>Enter select · Esc back</TextLine>
      </Show>
    </Box>
  );
}

export function MarketplaceRemoveConfirmView(props: {
  marketplace: PluginMarketplaceView;
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  installedIds?: ReadonlySet<string>;
  cursor: number;
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onCancel?: () => void;
  onCursorChange: (index: number) => void;
}) {
  const theme = useTheme();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const rows = () => props.availableRows ?? dialogRows() ?? terminal().rows ?? 24;
  const fillHeight = () => Boolean(fullScreen() && dialogRows());
  const backHandler = () => props.onBack ?? props.onCancel;

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillHeight() ? 1 : undefined}
      minHeight={fillHeight() ? 0 : undefined}
    >
      <Show when={backHandler()}>
        {onBack => (
          <BreadcrumbBar
            backLabel="Marketplaces"
            current={`Remove ${safeText(props.marketplace.name)}`}
            onBack={() => onBack()()}
            isActive={!props.busy}
            compact={props.width < 52}
          />
        )}
      </Show>
      <Text bold color={warn()}>
        {`Remove marketplace ${safeText(props.marketplace.name)}?`}
      </Text>
      <TextLine color={muted()}>
        Marketplace catalog registration will be removed. Installed plugins remain on disk.
      </TextLine>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy && props.showFooter !== false}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Removing marketplace… · Esc cancel'}
        </TextLine>
      </Show>
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={rows()}
        minSplitWidth={92}
        minSplitRows={18}
        masterRatio={0.44}
        masterMin={36}
        masterMax={48}
        arrowFocus={false}
        master={masterWidth => (
          <OptionList
            width={masterWidth}
            isActive={!props.busy}
            cursor={props.cursor}
            onCursorChange={props.onCursorChange}
            items={[
              {id: 'keep', label: 'Keep marketplace', numbered: false},
              {id: 'remove', label: `Remove ${safeText(props.marketplace.name)}`, numbered: false},
            ]}
          />
        )}
        detail={detailWidth => (
          <MarketplaceDetailCard
            marketplace={props.marketplace}
            width={detailWidth}
            availableRows={rows()}
            installedIds={props.installedIds}
            warningNote="Catalog registration will be removed. Already installed plugins remain untouched."
          />
        )}
      />
      <Show when={props.showFooter !== false}>
        <TextLine color={muted()}>Enter confirm · Esc back</TextLine>
      </Show>
    </Box>
  );
}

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
  const theme = useTheme();
  const ui = useUiTheme();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();
  const muted = () => theme.color('foregroundMuted');
  const rows = () => props.availableRows ?? dialogRows() ?? terminal().rows ?? 24;
  const fillHeight = () => Boolean(fullScreen() && dialogRows());
  const highlighted = () => props.items[props.cursor];

  const optionItems = createMemo(() =>
    props.items.map(row =>
      row.kind === 'mkt'
        ? {
            id: `mkt:${row.marketplace.name}`,
            label: safeText(
              `${row.marketplace.name} [${row.marketplace.format}] · ${row.marketplace.plugins.length} plugins`,
            ),
            numbered: false,
          }
        : {id: row.id, label: row.label, numbered: false},
    ),
  );

  const footerItems = createMemo<readonly FooterActionItem[]>(() =>
    buildMarketplaceManageFooterItems({
      width: props.width,
      onAdd: props.onAdd,
      onRefreshAll: props.onRefreshAll,
      onBack: props.onFooterBack ?? props.onBack,
    }),
  );

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillHeight() ? 1 : undefined}
      minHeight={fillHeight() ? 0 : undefined}
    >
      <Show when={props.onBack}>
        {onBack => (
          <BreadcrumbBar
            backLabel="Plugins"
            current="Marketplaces"
            onBack={() => onBack()()}
            isActive={!props.busy}
            compact={props.width < 52}
          />
        )}
      </Show>
      <Text bold color={ui.color('rule')}>
        Plugin Marketplaces
      </Text>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={rows()}
        minSplitWidth={92}
        minSplitRows={18}
        masterRatio={0.5}
        masterMin={44}
        arrowFocus={false}
        master={masterWidth => (
          <OptionList
            width={masterWidth}
            isActive={!props.busy}
            cursor={props.cursor}
            onCursorChange={props.onCursorChange}
            items={optionItems()}
          />
        )}
        detail={detailWidth => {
          const row = highlighted();
          if (!row) {
            return <TextLine color={muted()}>Select a marketplace or action to inspect details.</TextLine>;
          }
          if (row.kind === 'mkt') {
            return (
              <MarketplaceDetailCard
                marketplace={row.marketplace}
                width={detailWidth}
                availableRows={rows()}
                installedIds={props.installedIds}
              />
            );
          }
          const info = describeMarketplaceManageAction(row.action);
          return (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {info.title}
              </Text>
              <Box marginTop={1} flexDirection="column" minWidth={0}>
                <For each={wrapText(info.body, Math.max(16, detailWidth - 2))}>
                  {line => <TextLine color={muted()}>{line}</TextLine>}
                </For>
              </Box>
            </Box>
          );
        }}
      />
      <Show when={props.showFooter !== false}>
        <Show
          when={!props.busy}
          fallback={
            <TextLine color={muted()}>
              {props.cancelling ? 'Cancelling…' : 'Updating marketplaces… · Esc cancel'}
            </TextLine>
          }
        >
          <ClickableFooterBar isActive={!props.busy} items={footerItems()} />
        </Show>
      </Show>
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
  allowTabSwitch?: boolean;
  onSwitchMarketplace: (name: string) => void;
  onRefreshMarketplace: (name: string) => void;
}): boolean | undefined {
  if (opts.key.tab) {
    if (opts.allowTabSwitch === false) return;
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
  const lower = opts.input.toLowerCase();
  if (lower === 'm' && opts.marketplaces.length > 1) {
    const idx = opts.marketplaces.findIndex(m => m.name === opts.activeMarketplace?.name);
    const next = opts.marketplaces[(idx + 1) % opts.marketplaces.length];
    if (next) opts.onSwitchMarketplace(next.name);
    return true;
  }
  if (lower === 'r' && opts.activeMarketplace) {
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
