/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {InstalledPluginView, PluginManagementAction, PluginManagementResult} from '@cosmew/contracts';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  MasterDetailPane,
  SearchBox,
  StudioEmptyState,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  Text,
  TextLine,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useUiTheme,
  wrapText,
  type FilterableListWindow,
  type FooterActionItem,
  type InspectorActionItem,
  type MasterDetailFocusController,
  type StudioMetaRow,
  type StudioOverviewSegment,
} from '../../ui';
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

function describePluginAction(action: Extract<PluginRootRow, {kind: 'action'}>['action']): {
  title: string;
  body: string;
} {
  switch (action) {
    case 'browse':
      return {
        title: 'Browse marketplaces',
        body: 'Search curated plugin packs across your configured marketplaces and install with a single click.',
      };
    case 'marketplaces':
      return {
        title: 'Manage marketplaces',
        body: 'View registered marketplaces, refresh plugin indexes, add new sources, or remove unused catalogs.',
      };
    case 'add_official':
      return {
        title: 'Add official Claude marketplace',
        body: 'Register the official anthropics/claude-plugins-official catalog to discover verified plugins.',
      };
    case 'add_marketplace':
      return {
        title: 'Add custom marketplace',
        body: 'Connect any plugin marketplace via GitHub repository (owner/repo), HTTPS Git URL, or local directory.',
      };
    case 'install':
      return {
        title: 'Install a plugin',
        body: 'Install directly from GitHub, name@marketplace, Git URL, or local directory path.',
      };
    case 'update_all':
      return {
        title: 'Update all plugins',
        body: 'Fetch the latest version of every installed plugin. Modified executables will require SHA-256 review.',
      };
  }
}

function formatPluginSource(plugin: InstalledPluginView): string {
  const src = plugin.source;
  if (!src) return 'local';
  if (src.kind === 'marketplace') return `${safeText(src.pluginName)}@${safeText(src.marketplace)}`;
  if (src.kind === 'git') return 'git';
  return 'local';
}

function formatPluginIncludes(plugin: InstalledPluginView): string {
  const c = plugin.counts;
  return [
    c.skills ? `${c.skills} skill${c.skills === 1 ? '' : 's'}` : '',
    c.commands ? `${c.commands} cmd${c.commands === 1 ? '' : 's'}` : '',
    c.agents ? `${c.agents} agent${c.agents === 1 ? '' : 's'}` : '',
    c.hooks ? `${c.hooks} hook${c.hooks === 1 ? '' : 's'}` : '',
    c.mcpServers ? `${c.mcpServers} mcp` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

function describePluginProblem(plugin: InstalledPluginView):
  | {
      title: string;
      explanation: string;
      tone: 'warning' | 'error';
      canQuickTrust: boolean;
    }
  | undefined {
  if (plugin.trustState === 'untrusted') {
    return {
      title: 'SHA-256 approval needed',
      explanation:
        plugin.diagnostics[0] ??
        'Review the SHA-256 hash and pending grants below before allowing hooks or MCP servers to run.',
      tone: 'warning',
      canQuickTrust: Boolean(plugin.contentHash),
    };
  }
  if (plugin.trustState === 'trust-changed') {
    return {
      title: 'Plugin files changed on disk',
      explanation:
        plugin.diagnostics[0] ??
        'This plugin changed after its last SHA-256 approval. Review grants and re-approve before scripts run.',
      tone: 'warning',
      canQuickTrust: Boolean(plugin.contentHash),
    };
  }
  if (plugin.diagnostics.length > 0) {
    return {
      title: 'Plugin diagnostic',
      explanation: plugin.diagnostics[0]!,
      tone: 'error',
      canQuickTrust: false,
    };
  }
  return undefined;
}

function formatPluginTrustLabel(trustState: InstalledPluginView['trustState']): string {
  switch (trustState) {
    case 'trusted':
      return 'Trusted (SHA-256 verified)';
    case 'no-exec':
      return 'No executable hooks/MCP';
    case 'trust-changed':
      return 'Changed on disk — review SHA-256 trust';
    default:
      return 'Needs SHA-256 approval before scripts run';
  }
}

function maxVisiblePluginGrants(availableRows: number, hasProblem: boolean): number {
  if (availableRows >= 38) return hasProblem ? 8 : 10;
  if (availableRows >= 32) return hasProblem ? 6 : 8;
  if (availableRows >= 26) return 4;
  return 2;
}

function computeVisiblePluginGrants(opts: {
  availableRows: number;
  metaRowCount: number;
  descriptionLines: number;
  hasProblem: boolean;
  hasExtraDiag: boolean;
  actionCount: number;
  totalGrants: number;
}): number {
  if (opts.totalGrants <= 0) return 0;
  if (opts.availableRows < 26) return Math.min(opts.totalGrants, 2);
  const inspectorInnerRows = Math.max(10, opts.availableRows - 9);
  const fixedRows =
    2 +
    (3 + opts.metaRowCount) +
    (opts.descriptionLines > 0 ? 1 + opts.descriptionLines : 0) +
    (opts.hasProblem ? 4 : 0) +
    (opts.hasExtraDiag ? 1 : 0) +
    (opts.actionCount > 0 ? 2 + opts.actionCount : 0) +
    2;
  const room = Math.max(2, inspectorInnerRows - fixedRows);
  const cap = opts.availableRows >= 36 ? 10 : opts.availableRows >= 30 ? 8 : 4;
  const maxShow = Math.min(cap, room);
  if (opts.totalGrants <= maxShow) return opts.totalGrants;
  return Math.max(2, Math.min(cap, room - 1));
}

function buildPluginMetaRows(
  sel: InstalledPluginView,
  opts: {includeStatus: boolean; includeTrustedHash: boolean},
): StudioMetaRow[] {
  const rows: StudioMetaRow[] = [];
  if (opts.includeStatus) {
    rows.push({
      label: 'Status',
      value: `${sel.enabled ? 'Enabled' : 'Disabled'} · ${formatPluginTrustLabel(sel.trustState)}`,
      tone: pluginStatusTone(sel),
    });
  }
  rows.push({
    label: 'Source',
    value: `${formatPluginSource(sel)}${sel.format ? ` · ${sel.format}` : ''}`,
  });
  if (opts.includeTrustedHash && sel.trustedHash && sel.trustedHash !== sel.contentHash) {
    rows.push({
      label: 'Trusted hash',
      value: sel.trustedHash.slice(0, 16),
      tone: 'warning',
    });
  }
  const includes = formatPluginIncludes(sel);
  if (includes) {
    rows.push({label: 'Provides', value: includes});
  }
  if (sel.author) {
    rows.push({label: 'Author', value: sel.author});
  }
  return rows;
}

const INSTALL_SOURCE_ROWS: readonly StudioMetaRow[] = [
  {label: 'Marketplace', value: 'name@marketplace'},
  {label: 'GitHub', value: 'owner/repo'},
  {label: 'Git URL', value: 'https://host/org/repo.git'},
  {label: 'Local path', value: '/local/path or ~/my-pack'},
];

export function buildPluginsMainFooterItems(opts: {
  width: number;
  detailFocused: boolean;
  onFocusMaster?: () => void;
  onOpenCatalog?: () => void;
  onOpenInstall?: () => void;
  onReload?: () => void;
  onClose?: () => void;
}): readonly FooterActionItem[] {
  if (opts.detailFocused) {
    return [
      {id: 'move', keys: '↑/↓', label: 'action'},
      {id: 'run', keys: 'Enter', label: 'run'},
      {id: 'back', keys: '←/Esc', label: 'back to plugins', onTrigger: opts.onFocusMaster},
    ];
  }
  const narrow = opts.width < 52;
  const items: FooterActionItem[] = [];
  if (opts.width >= 72) {
    items.push({id: 'select', keys: 'Enter', label: 'select'});
  }
  items.push({
    id: 'catalog',
    label: narrow ? 'Catalog(2)' : 'Catalog (2)',
    onTrigger: opts.onOpenCatalog,
  });
  items.push({
    id: 'install',
    label: narrow ? 'Install(3)' : 'Install (3)',
    onTrigger: opts.onOpenInstall,
  });
  if (!narrow) {
    items.push({
      id: 'reload',
      label: 'Reload (r)',
      onTrigger: opts.onReload,
    });
  }
  items.push({
    id: 'close',
    keys: 'Esc',
    label: 'close',
    onTrigger: opts.onClose,
  });
  return items;
}

export function PluginsMainView(props: {
  embedded?: boolean;
  showFooter?: boolean;
  width: number;
  availableRows: number;
  supported: boolean;
  untrustedCount: number;
  pluginCount: number;
  marketplaceCount: number;
  overviewSegments?: readonly StudioOverviewSegment[];
  feedback: PluginFeedback | null;
  filtering: boolean;
  query: string;
  filteredCount: number;
  windowed: FilterableListWindow<PluginRootRow>;
  cursor: number;
  selected: InstalledPluginView | undefined;
  highlightedRow: PluginRootRow | undefined;
  focus?: MasterDetailFocusController;
  inspectorActions?: readonly InspectorActionItem[];
  busy: boolean;
  cancelling?: boolean;
  onMove: (delta: number) => void;
  onCursorChange: (index: number) => void;
  onQuickTrust?: (plugin: InstalledPluginView) => void;
  onOpenCatalog?: () => void;
  onOpenInstall?: () => void;
  onReload?: () => void;
  onClose?: () => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const detailFocused = () => Boolean(props.focus?.detailFocused());

  const optionItems = createMemo(() =>
    props.windowed.items.map(row =>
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
    ),
  );

  const emptyOverviewSegments = createMemo<readonly StudioOverviewSegment[]>(() =>
    props.marketplaceCount > 0
      ? [
          {
            label: `${props.marketplaceCount} marketplace${props.marketplaceCount === 1 ? '' : 's'}`,
            tone: 'foregroundMuted',
          },
        ]
      : [],
  );

  const footerItems = createMemo<readonly FooterActionItem[]>(() =>
    buildPluginsMainFooterItems({
      width: props.width,
      detailFocused: detailFocused(),
      onFocusMaster: () => props.focus?.focusMaster(),
      onOpenCatalog: props.onOpenCatalog,
      onOpenInstall: props.onOpenInstall,
      onReload: props.onReload,
      onClose: props.onClose,
    }),
  );

  const selectedMetaRows = createMemo<readonly StudioMetaRow[]>(() => {
    const sel = props.selected;
    if (!sel) return [];
    return buildPluginMetaRows(sel, {includeStatus: true, includeTrustedHash: true});
  });

  const renderInspector = (detailWidth: number) => {
    const sel = props.selected;
    if (sel) {
      const innerWidth = Math.max(16, detailWidth - 1);
      const problem = describePluginProblem(sel);
      const extraDiagnostics = problem ? sel.diagnostics.slice(1) : sel.diagnostics;
      const descriptionLines = sel.description ? wrapText(safeText(sel.description), Math.max(16, innerWidth - 1)) : [];
      const grantLimit = computeVisiblePluginGrants({
        availableRows: props.availableRows,
        metaRowCount: selectedMetaRows().length,
        descriptionLines: descriptionLines.length,
        hasProblem: Boolean(problem),
        hasExtraDiag: extraDiagnostics.length > 0,
        actionCount: props.inspectorActions?.length ?? 0,
        totalGrants: sel.grants.length,
      });
      return (
        <Box flexDirection="column" width={innerWidth} minWidth={0}>
          <Text bold color={ui.color('rule')} wrap="truncate-end">
            {`${safeText(sel.id)} v${safeText(sel.version)}`}
          </Text>
          <TextLine color={muted()}>
            {`SHA-256: ${sel.contentHash ? sel.contentHash.slice(0, 12) : 'invalid'} · ${sel.trustState}`}
          </TextLine>
          <StudioSection title="Details" divider width={innerWidth} marginTop={1}>
            <StudioMetaGrid width={innerWidth} rows={selectedMetaRows()} />
          </StudioSection>
          <Show when={descriptionLines.length > 0}>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <For each={descriptionLines}>{line => <TextLine>{line}</TextLine>}</For>
            </Box>
          </Show>
          <Show when={problem}>
            {card => (
              <Box marginTop={1} flexDirection="column" minWidth={0}>
                <StudioProblemCard
                  title={card().title}
                  explanation={card().explanation}
                  tone={card().tone}
                  quickFixKey={card().canQuickTrust ? 't' : undefined}
                  quickFixLabel={card().canQuickTrust ? 'Trust plugin' : undefined}
                  onQuickFix={card().canQuickTrust && props.onQuickTrust ? () => props.onQuickTrust?.(sel) : undefined}
                  isActive={!props.busy}
                  width={Math.max(16, innerWidth - 1)}
                />
              </Box>
            )}
          </Show>
          <Show when={extraDiagnostics.length > 0}>
            <TextLine color={warn()}>{safeText(extraDiagnostics[0]!)}</TextLine>
          </Show>
          <Show when={sel.grants.length > 0}>
            <StudioSection
              title={
                sel.trustState === 'trusted'
                  ? `Approved execution grants (${sel.grants.length})`
                  : `Pending execution grants (${sel.grants.length})`
              }
              tone={sel.trustState === 'trusted' ? 'foregroundMuted' : 'warning'}
              width={innerWidth}
              marginTop={1}
            >
              <For each={sel.grants.slice(0, grantLimit)}>
                {grant => (
                  <TextLine color={muted()} width={innerWidth} wrap="truncate">
                    {`  [${grant.kind}] ${safeText(grant.summary)}`}
                  </TextLine>
                )}
              </For>
              <Show when={sel.grants.length > grantLimit}>
                <TextLine color={muted()}>{`  … +${sel.grants.length - grantLimit} more`}</TextLine>
              </Show>
            </StudioSection>
          </Show>
          <Show when={props.focus && props.inspectorActions}>
            <InspectorActions
              actions={props.inspectorActions!}
              focused={detailFocused()}
              cursor={props.focus!.actionCursor()}
              onInvoke={idx => props.focus!.invokeAction(idx)}
            />
          </Show>
        </Box>
      );
    }
    const row = props.highlightedRow;
    if (row?.kind === 'action') {
      const info = describePluginAction(row.action);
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
          <Show when={props.focus && props.inspectorActions}>
            <InspectorActions
              actions={props.inspectorActions!}
              focused={detailFocused()}
              cursor={props.focus!.actionCursor()}
              onInvoke={idx => props.focus!.invokeAction(idx)}
            />
          </Show>
        </Box>
      );
    }
    return (
      <TextLine color={muted()}>
        Select a plugin or marketplace action to view details and run quick operations.
      </TextLine>
    );
  };

  return (
    <>
      <Show when={!props.embedded && props.showFooter !== false && !props.supported}>
        <Text bold color={ui.color('rule')}>
          Plugins
        </Text>
      </Show>
      <Show when={props.supported} fallback={<TextLine>Not implemented</TextLine>}>
        <Show
          when={props.pluginCount > 0}
          fallback={
            <>
              <StudioOverview total="No plugins installed" segments={emptyOverviewSegments()} width={props.width} />
              <StudioEmptyState
                intro="Extend Cosmew with curated skills, slash commands, hooks, and MCP packs."
                width={props.width}
              />
            </>
          }
        >
          <StudioOverview
            total={`${props.pluginCount} installed ${props.pluginCount === 1 ? 'plugin' : 'plugins'}`}
            segments={props.overviewSegments}
            width={props.width}
          />
        </Show>
      </Show>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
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
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={props.availableRows}
        minSplitWidth={92}
        masterRatio={0.54}
        masterMin={50}
        masterMax={62}
        focus={props.focus}
        actions={props.inspectorActions}
        master={masterWidth => (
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
                width={masterWidth}
                isActive={!props.busy && !detailFocused()}
                cursor={props.cursor - props.windowed.start}
                onCursorChange={index => props.onCursorChange(props.windowed.start + index)}
                items={optionItems()}
              />
            </Box>
          </Show>
        )}
        detail={renderInspector}
        compactDetail={() => (
          <>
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
                const problem = () => describePluginProblem(sel());
                return (
                  <>
                    <TextLine color={muted()}>
                      {`SHA-256: ${sel().contentHash ? sel().contentHash.slice(0, 12) : 'invalid'} · ${sel().trustState}${srcLabel()}${sel().grants.length ? ` · ${sel().grants.length} grant(s)` : ''}`}
                    </TextLine>
                    <Show when={props.availableRows >= 16 ? problem() : undefined}>
                      {card => (
                        <StudioProblemCard
                          title={card().title}
                          explanation={props.availableRows >= 20 ? card().explanation : undefined}
                          tone={card().tone}
                          quickFixKey={card().canQuickTrust ? 't' : undefined}
                          quickFixLabel={card().canQuickTrust ? 'Trust plugin' : undefined}
                          onQuickFix={
                            card().canQuickTrust && props.onQuickTrust ? () => props.onQuickTrust?.(sel()) : undefined
                          }
                          isActive={!props.busy}
                          width={Math.max(16, props.width - 4)}
                        />
                      )}
                    </Show>
                  </>
                );
              }}
            </Show>
            <Show
              when={
                props.availableRows >= 18 && props.selected && props.selected.grants.length > 0
                  ? props.selected
                  : undefined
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
          </>
        )}
      />
      <Show when={props.showFooter !== false}>
        <Show
          when={props.supported && !props.busy && !props.filtering}
          fallback={
            <TextLine color={muted()}>
              {props.busy
                ? props.cancelling
                  ? 'Cancelling…'
                  : 'Working on plugins… · Esc cancel'
                : props.filtering
                  ? 'Type to filter · Enter finish · Esc clear'
                  : props.width < 64
                    ? 'Esc close'
                    : '↑/↓ navigate · Esc close'}
            </TextLine>
          }
        >
          <ClickableFooterBar isActive={!props.busy} items={footerItems()} />
        </Show>
      </Show>
    </>
  );
}

function PluginDetailCard(props: {
  plugin: InstalledPluginView;
  width: number;
  availableRows?: number;
  showAllGrants?: boolean;
  warningNote?: string;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const sel = () => props.plugin;
  const innerWidth = () => Math.max(16, props.width - 1);
  const wrapWidth = () => Math.max(16, innerWidth() - 1);

  const metaRows = createMemo<readonly StudioMetaRow[]>(() =>
    buildPluginMetaRows(sel(), {includeStatus: false, includeTrustedHash: false}),
  );

  const grantLimit = () =>
    props.showAllGrants ? sel().grants.length : maxVisiblePluginGrants(props.availableRows ?? 24, false);
  const grantsToShow = () => sel().grants.slice(0, grantLimit());

  return (
    <Box flexDirection="column" width={innerWidth()} minWidth={0}>
      <Text bold color={ui.color('rule')} wrap="truncate-end">
        {`${safeText(sel().id)} v${safeText(sel().version)}`}
      </Text>
      <TextLine color={theme.color(pluginStatusTone(sel()))}>
        {`${sel().enabled ? 'Enabled' : 'Disabled'} · ${formatPluginTrustLabel(sel().trustState)}`}
      </TextLine>
      <TextLine color={muted()}>
        {`SHA-256: ${sel().contentHash ? sel().contentHash!.slice(0, 12) : 'invalid'} · ${sel().trustState}`}
      </TextLine>
      <Show when={sel().trustedHash && sel().trustedHash !== sel().contentHash ? sel().trustedHash : undefined}>
        {trusted => <TextLine color={warn()}>{`Trusted hash: ${trusted().slice(0, 16)}`}</TextLine>}
      </Show>
      <StudioSection title="Details" divider width={innerWidth()} marginTop={1}>
        <StudioMetaGrid width={innerWidth()} rows={metaRows()} />
      </StudioSection>
      <Show when={sel().description}>
        <Box marginTop={1} flexDirection="column" minWidth={0}>
          <For each={wrapText(safeText(sel().description), wrapWidth())}>{line => <TextLine>{line}</TextLine>}</For>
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
      <Show when={grantsToShow().length > 0}>
        <StudioSection
          title={
            sel().trustState === 'trusted'
              ? `Approved execution grants (${sel().grants.length}):`
              : `Pending execution grants (${sel().grants.length}):`
          }
          tone={sel().trustState === 'trusted' ? 'foregroundMuted' : 'warning'}
          divider
          width={innerWidth()}
          marginTop={1}
        >
          <For each={grantsToShow()}>
            {grant => (
              <TextLine color={muted()} width={innerWidth()} wrap="truncate">
                {`  [${grant.kind}] ${safeText(grant.summary)}`}
              </TextLine>
            )}
          </For>
          <Show when={sel().grants.length > grantsToShow().length}>
            <TextLine color={muted()}>{`  … +${sel().grants.length - grantsToShow().length} more`}</TextLine>
          </Show>
        </StudioSection>
      </Show>
      <Show when={sel().diagnostics.length > 0}>
        <StudioSection
          title={`Diagnostics (${sel().diagnostics.length}):`}
          tone="warning"
          divider
          width={innerWidth()}
          marginTop={1}
        >
          <For each={sel().diagnostics}>{diag => <TextLine color={warn()}>{`  ⚠ ${safeText(diag)}`}</TextLine>}</For>
        </StudioSection>
      </Show>
    </Box>
  );
}

export function InstallPluginView(props: {
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onCancel: () => void;
  onSubmit: (path: string) => void;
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
        backLabel="Plugins"
        current="Install plugin"
        onBack={handleBack}
        isActive={!props.busy}
        compact={props.width < 52}
      />
      <Text bold color={ui.color('rule')}>
        Install plugin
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
            <Show when={props.busy && props.showFooter !== false}>
              <TextLine color={theme.color('info')}>
                {props.cancelling ? 'Cancelling…' : 'Installing plugin… · Esc cancel'}
              </TextLine>
            </Show>
          </>
        )}
        detail={detailWidth => {
          const innerWidth = Math.max(16, detailWidth - 1);
          return (
            <Box flexDirection="column" width={innerWidth} minWidth={0}>
              <StudioSection title="Supported plugin sources" tone="accent" divider width={innerWidth}>
                <StudioMetaGrid width={innerWidth} rows={INSTALL_SOURCE_ROWS} />
              </StudioSection>
              <StudioSection title="SHA-256 security gate" tone="warning" divider width={innerWidth} marginTop={1}>
                <For
                  each={wrapText(
                    'Plugins with executable hooks or MCP servers stay paused after install until you review their grants and approve the SHA-256 content hash.',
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

export function PluginUninstallConfirmView(props: {
  plugin: InstalledPluginView;
  width: number;
  availableRows?: number;
  showFooter?: boolean;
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
            backLabel="Plugins"
            current={`Uninstall ${safeText(props.plugin.id)}`}
            onBack={() => onBack()()}
            isActive={!props.busy}
            compact={props.width < 52}
          />
        )}
      </Show>
      <Text bold color={warn()}>
        {`Uninstall ${safeText(props.plugin.id)}?`}
      </Text>
      <TextLine color={muted()}>
        Plugin files, hooks, commands and MCP entries from this plugin will be removed.
      </TextLine>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy && props.showFooter !== false}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Uninstalling plugin… · Esc cancel'}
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
              {id: 'keep', label: 'Keep plugin', numbered: false},
              {id: 'uninstall', label: `Uninstall ${safeText(props.plugin.id)}`, numbered: false},
            ]}
          />
        )}
        detail={detailWidth => (
          <PluginDetailCard
            plugin={props.plugin}
            width={detailWidth}
            availableRows={rows()}
            showAllGrants
            warningNote="Uninstalling removes plugin files, registered hooks, commands, and MCP entries."
          />
        )}
      />
      <Show when={props.showFooter !== false}>
        <TextLine color={muted()}>Enter confirm · Esc back</TextLine>
      </Show>
    </Box>
  );
}

export function PluginActionsView(props: {
  plugin: InstalledPluginView;
  width: number;
  availableRows: number;
  showFooter?: boolean;
  cursor: number;
  actions: readonly PluginActionItem[];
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
  const muted = () => theme.color('foregroundMuted');
  const fillHeight = () => Boolean(fullScreen() && dialogRows());
  const trustTone = () =>
    props.plugin.trustState === 'trusted' || props.plugin.trustState === 'no-exec' ? 'success' : 'warning';
  const hasBack = () => Boolean(props.onBack || props.actions.some(item => item.id === 'back'));
  const handleBack = () => {
    if (props.onBack) {
      props.onBack();
      return;
    }
    props.actions.find(item => item.id === 'back')?.run();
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
          backLabel="Plugins"
          current={`${safeText(props.plugin.id)} · Actions`}
          onBack={handleBack}
          isActive={!props.busy}
          compact={props.width < 52}
        />
      </Show>
      <Text bold color={ui.color('rule')}>
        {`${safeText(props.plugin.id)} v${safeText(props.plugin.version)} · Actions`}
      </Text>
      <Show when={props.feedback}>
        {fb => <TextLine color={theme.color(fb().tone)}>{safeText(fb().text)}</TextLine>}
      </Show>
      <Show when={props.busy && props.showFooter !== false}>
        <TextLine color={theme.color('info')}>
          {props.cancelling ? 'Cancelling…' : 'Applying plugin action… · Esc cancel'}
        </TextLine>
      </Show>
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={props.availableRows}
        minSplitWidth={92}
        minSplitRows={18}
        masterRatio={0.44}
        masterMin={36}
        masterMax={48}
        arrowFocus={false}
        master={(masterWidth, split) => (
          <>
            <Show when={!split}>
              <Text wrap="wrap">
                <Text color={muted()}>
                  {`SHA-256: ${props.plugin.contentHash ? props.plugin.contentHash.slice(0, 12) : 'invalid'} · `}
                </Text>
                <Text color={theme.color(trustTone())}>{props.plugin.trustState}</Text>
              </Text>
              <Show when={props.plugin.grants.length > 0}>
                <Box flexDirection="column">
                  <For each={props.plugin.grants.slice(0, props.availableRows < 18 ? 2 : 5)}>
                    {grant => (
                      <TextLine color={muted()} width={masterWidth} wrap="truncate">
                        {`  [${grant.kind}] ${safeText(grant.summary)}`}
                      </TextLine>
                    )}
                  </For>
                </Box>
              </Show>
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
          <PluginDetailCard
            plugin={props.plugin}
            width={detailWidth}
            availableRows={props.availableRows}
            showAllGrants
          />
        )}
      />
      <Show when={props.showFooter !== false}>
        <TextLine color={muted()}>Enter select · Esc back</TextLine>
      </Show>
    </Box>
  );
}
