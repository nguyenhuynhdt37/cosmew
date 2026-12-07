/** @jsxImportSource @opentui/solid */
import {createSignal, For, onCleanup, onMount, Show, type Accessor} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {McpManagementError} from '@cosmew/sdk';
import type {
  McpCatalogItem,
  McpCatalogRecipe,
  McpImportCandidate,
  McpImportSource,
  McpManagedServer,
  McpManagementAction,
  McpManagerSnapshot,
} from '@cosmew/sdk';
import {visibleImportSources} from '../../../core/features/mcp-manager/setup';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  ClickableFooterBar,
  SearchBox,
  StudioSection,
  Text,
  TextLine,
  safeText,
  useDialogFullScreen,
  useUiTheme,
  type FilterableListWindow,
  type FooterActionItem,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {buildCatalogChoices, buildCatalogRecipeChoices, McpCatalogDetails} from './catalog-views';
import {CatalogInspector, Overview, ProblemLines, ServerDetails, ServerLabel, ServerToolsPreview} from './components';
import {shortPath} from './import';
import {McpStudioTabs, type McpStudioTab} from './mcp-studio-tabs';
import {PasteSetup} from './paste';
import {
  catalogInstalledServer,
  mcpActionProgressText,
  needsServerAttention,
  serverRow,
  suggestedServerName,
} from './presentation';
import {
  buildSelectedServerChoices,
  McpServerDetailSection,
  type McpChoice,
  type McpServerActionContext,
} from './server-detail';
import {buildManualServerForm, McpServerFormView, type McpForm, type McpFormCallbacks} from './server-form';

export interface InstallPrompt {
  catalog: McpCatalogItem;
  recipe: McpCatalogRecipe;
  name: string;
}

export function useMcpManagerActions(opts: {
  taskRun: (work: (signal: AbortSignal) => Promise<void>) => Promise<void>;
  acceptSnapshot: (snapshot: McpManagerSnapshot) => void;
  setSnapshot: (snapshot: McpManagerSnapshot) => void;
  setSelected: (updater: (current: McpManagedServer | undefined) => McpManagedServer | undefined) => void;
  setLoadError: (value: boolean) => void;
  setEntries: (entries: McpCatalogItem[]) => void;
  setNextCursor: (cursor: string | undefined) => void;
  setCatalog: (catalog: McpCatalogItem | undefined) => void;
  setLastQuery: (query: string) => void;
  setAdding: (value: boolean) => void;
  setToolsView: (value: boolean) => void;
  setQuery: (value: string) => void;
  setFiltering: (value: boolean) => void;
  setCursor: (index: number) => void;
  setMessage: (msg: string) => void;
  setNoticeTone: (tone: 'info' | 'success' | 'error') => void;
  onActionSettled?: (action: McpManagementAction, snapshot: McpManagerSnapshot, server?: McpManagedServer) => void;
}) {
  const client = useClient();
  const [progress, setProgress] = createSignal('');
  let controller: AbortController | null = null;
  let mounted = true;

  onMount(() => {
    void client
      .mcpManager()
      .then(result => {
        if (mounted) opts.setSnapshot(result);
      })
      .catch(() => {
        if (mounted) opts.setLoadError(true);
      });
  });

  onCleanup(() => {
    mounted = false;
    controller?.abort();
  });

  const run = (action: McpManagementAction) => {
    if (controller) return;
    opts.setMessage('');
    if (action.type === 'search') opts.setLastQuery(action.query);
    if (action.type === 'recommended') opts.setLastQuery('');
    setProgress(mcpActionProgressText(action));
    const operation = new AbortController();
    controller = operation;
    void opts.taskRun(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const result = await client.manageMcp(action, operation.signal);
        if (!mounted) return;
        opts.acceptSnapshot(result.snapshot);
        if (operation.signal.aborted) {
          opts.setMessage('Cancelled. Check current state before retrying.');
          return;
        }
        opts.setNoticeTone('success');
        opts.setMessage(result.message ?? 'Done.');
        if (result.entries) {
          opts.setEntries(result.entries);
          opts.setNextCursor(result.nextCursor);
          opts.setCursor(0);
          opts.setCatalog(undefined);
        }
        if (result.logout)
          opts.setMessage(
            result.logout.remoteRevoked
              ? 'Signed out and revoked remote access.'
              : 'Signed out locally on this device.',
          );
        if (action.type === 'add' || action.type === 'install') opts.setAdding(false);
        if (action.type === 'add' || action.type === 'install' || action.type === 'remove') {
          opts.setToolsView(false);
          opts.setQuery('');
          opts.setFiltering(false);
        }
        const targetName =
          action.type === 'add' || action.type === 'install' ? action.name : 'name' in action ? action.name : undefined;
        const targetServer = result.snapshot.servers.find(server => server.name === targetName);
        opts.setSelected(current =>
          result.snapshot.servers.find(server => server.name === (targetName ?? current?.name)),
        );
        opts.onActionSettled?.(action, result.snapshot, targetServer);
      } catch (error) {
        if (action.type === 'login' && !operation.signal.aborted && mounted) {
          const latest = await client.mcpManager().catch(() => undefined);
          if (latest && mounted && !operation.signal.aborted) {
            opts.setSnapshot(latest);
            opts.setSelected(current => latest.servers.find(server => server.name === current?.name));
          }
        }
        if (mounted) {
          opts.setNoticeTone('error');
          opts.setMessage(
            operation.signal.aborted
              ? 'Cancelled. Check current state before retrying.'
              : error instanceof McpManagementError
                ? safeText(error.message)
                : 'Action failed. Check details below and retry.',
          );
        }
      } finally {
        signal.removeEventListener('abort', abort);
        controller = null;
        if (mounted) setProgress('');
      }
    });
  };

  const refresh = () => {
    if (controller) return;
    const operation = new AbortController();
    controller = operation;
    setProgress('Refreshing status…');
    opts.setMessage('');
    void opts.taskRun(async () => {
      try {
        const latest = await client.mcpManager();
        if (!mounted) return;
        opts.acceptSnapshot(latest);
        opts.setLoadError(false);
        opts.setNoticeTone('info');
        opts.setMessage(
          operation.signal.aborted ? 'Cancelled. Check current state before retrying.' : 'Status refreshed.',
        );
      } catch {
        if (mounted) {
          opts.setNoticeTone('error');
          opts.setMessage('Could not refresh status. Try again.');
        }
      } finally {
        controller = null;
        if (mounted) setProgress('');
      }
    });
  };

  const cancelInFlight = (): boolean => {
    if (!controller) return false;
    controller.abort();
    setProgress('Cancelling… waiting for cleanup');
    return true;
  };

  return {progress, run, refresh, cancelInFlight};
}

function importTotalCount(sources: readonly McpImportSource[]): number {
  return sources.reduce(
    (sum, source) => sum + source.candidates.filter(candidate => !candidate.alreadyConfigured).length,
    0,
  );
}

export function buildMcpDialogChoices(opts: {
  tab: McpStudioTab;
  width: number;
  splitColumns: boolean;
  rawQuery: string;
  problemsView: boolean;
  snapshot: McpManagerSnapshot | undefined;
  loadError: boolean;
  toolsView: boolean;
  selected: McpManagedServer | undefined;
  adding: boolean;
  confirmation: {action: McpManagementAction; summary: string} | undefined;
  installPrompt: InstallPrompt | undefined;
  catalog: McpCatalogItem | undefined;
  entries: readonly McpCatalogItem[];
  lastQuery: string;
  nextCursor: string | undefined;
  sources: McpImportSource[];
  justAdded: readonly string[];
  filterServers: (q: string) => McpManagedServer[];
  filterTools: (q: string) => McpManagedServer['tools'];
  actionContext: McpServerActionContext;
  formCallbacks: McpFormCallbacks;
  onCancelConfirmation: () => void;
  onConfirmAction: (action: McpManagementAction) => void;
  onCancelInstallPrompt: () => void;
  onUpdateInstallPromptName: (name: string) => void;
  onRunCatalogAction: (action: McpManagementAction) => void;
  onChooseRecipe: (item: McpCatalogItem, recipe: McpCatalogRecipe, defaultName: string) => void;
  onOpenInstalled: (server: McpManagedServer) => void;
  onOpenSnippet: (snippet: string) => void;
  onResetPopular: () => void;
  onSetNoticeTone: (tone: 'info' | 'success' | 'error') => void;
  onSetMessage: (msg: string) => void;
  onSetFlow: (flow: 'paste' | 'import') => void;
  onRescanImport: () => void;
  onSelectServer: (server: McpManagedServer) => void;
  onStartAdding: () => void;
  onSwitchTab: (next: McpStudioTab) => void;
  onRefresh: () => void;
  onOpenProblems: () => void;
  onSetCatalog: (item: McpCatalogItem | undefined) => void;
  onSetCursor: (index: number) => void;
}): McpChoice[] {
  if (opts.problemsView) {
    return (opts.snapshot?.problems ?? []).map((problem, index) => ({
      id: String(index),
      label: problem,
      choose: () => {
        opts.onSetNoticeTone('error');
        opts.onSetMessage(problem);
      },
    }));
  }
  if (opts.toolsView && opts.selected && !opts.confirmation) {
    return opts.filterTools(opts.rawQuery).map(tool => ({
      id: tool.name,
      label: tool.name,
      choose: () => {
        opts.onSetNoticeTone('info');
        opts.onSetMessage(tool.description.slice(0, 2000) || 'No description provided.');
      },
    }));
  }
  if (opts.confirmation) {
    const conf = opts.confirmation;
    return [
      {id: 'confirm', label: 'Confirm', choose: () => opts.onConfirmAction(conf.action)},
      {id: 'cancel', label: 'Cancel', choose: opts.onCancelConfirmation},
    ];
  }
  if (opts.installPrompt) {
    return buildCatalogRecipeChoices({
      catalog: opts.installPrompt.catalog,
      recipe: opts.installPrompt.recipe,
      defaultName: opts.installPrompt.name,
      existingNames: opts.formCallbacks.existingNames,
      openForm: opts.formCallbacks.openForm,
      run: opts.onRunCatalogAction,
      onCancel: opts.onCancelInstallPrompt,
      onUpdateName: opts.onUpdateInstallPromptName,
    });
  }
  if (opts.adding) {
    return [
      {
        id: 'remote',
        label: 'Online service (URL)',
        choose: () => buildManualServerForm('http', opts.formCallbacks),
      },
      {
        id: 'local',
        label: 'Local tool (command on this computer)',
        choose: () => buildManualServerForm('stdio', opts.formCallbacks),
      },
    ];
  }

  if (opts.tab === 'Installed') {
    if (opts.selected && !opts.splitColumns) {
      return buildSelectedServerChoices(opts.selected, opts.actionContext);
    }
    if (!opts.snapshot && !opts.loadError) return [];
    const servers = opts.filterServers(opts.rawQuery);
    const maxNameWidth = Math.min(24, Math.max(0, ...servers.map(item => item.name.length)));
    const compactLabel = opts.splitColumns || opts.width < 56;
    const empty = !opts.snapshot?.servers.length;
    const newImports = importTotalCount(opts.sources);

    return [
      ...(!opts.rawQuery && opts.snapshot?.problems.length
        ? [
            {
              id: 'problems',
              label: `⚠ Configuration issues (${opts.snapshot.problems.length})`,
              choose: opts.onOpenProblems,
            },
          ]
        : []),
      ...servers.map(server => ({
        id: `server:${server.name}`,
        label: serverRow(server),
        content: () => (
          <ServerLabel
            server={server}
            nameWidth={maxNameWidth}
            staged={opts.justAdded.includes(server.name) && !server.enabled}
            compact={compactLabel}
          />
        ),
        choose: () => opts.onSelectServer(server),
      })),
      ...(!opts.rawQuery
        ? empty
          ? [
              {id: 'browse', label: 'Browse popular MCP tools…', choose: () => opts.onSwitchTab('Browse')},
              {id: 'add', label: 'Paste a link, command, or JSON…', choose: () => opts.onSwitchTab('Add')},
              ...(newImports > 0
                ? [
                    {
                      id: 'import',
                      label: `Import ${newImports} ${newImports === 1 ? 'tool' : 'tools'} from other apps…`,
                      choose: () => opts.onSetFlow('import'),
                    },
                  ]
                : []),
              {id: 'manual', label: 'Set up URL or command manually…', choose: opts.onStartAdding},
              ...(opts.loadError ? [{id: 'refresh', label: 'Retry loading', choose: opts.onRefresh}] : []),
            ]
          : [
              {id: 'add', label: '+ Add MCP tool…', choose: () => opts.onSwitchTab('Add')},
              ...(opts.loadError ? [{id: 'refresh', label: 'Retry loading', choose: opts.onRefresh}] : []),
            ]
        : []),
    ];
  }

  if (opts.tab === 'Browse') {
    return buildCatalogChoices({
      catalog: opts.catalog,
      entries: opts.entries,
      servers: opts.snapshot?.servers ?? [],
      lastQuery: opts.lastQuery,
      nextCursor: opts.nextCursor,
      width: opts.width,
      existingNames: opts.formCallbacks.existingNames,
      openForm: opts.formCallbacks.openForm,
      ask: opts.formCallbacks.ask,
      run: opts.actionContext.run,
      setCatalog: opts.onSetCatalog,
      setCursor: opts.onSetCursor,
      onOpenInstalled: opts.onOpenInstalled,
      onOpenSnippet: opts.onOpenSnippet,
      onResetPopular: opts.onResetPopular,
      onChooseRecipe: opts.onChooseRecipe,
    });
  }

  if (opts.tab === 'Import') {
    const visible = visibleImportSources(opts.sources);
    const totalNew = importTotalCount(visible);
    if (!visible.length) {
      return [
        {id: 'rescan', label: 'Scan apps on this computer again', choose: opts.onRescanImport},
        {id: 'go-browse', label: 'Browse popular MCP tools…', choose: () => opts.onSwitchTab('Browse')},
        {id: 'go-add', label: 'Add a tool manually…', choose: () => opts.onSwitchTab('Add')},
      ];
    }
    return [
      {
        id: 'import-start',
        label:
          totalNew > 0
            ? `Review & Import ${totalNew} new ${totalNew === 1 ? 'tool' : 'tools'}…`
            : 'Review detected configurations…',
        choose: () => opts.onSetFlow('import'),
      },
      ...visible.map(source => {
        const count = source.candidates.filter(item => !item.alreadyConfigured).length;
        return {
          id: `source:${source.id}`,
          label: `${source.label} · ${shortPath(source.path)} (${count > 0 ? `${count} new` : `${source.candidates.length} configured`})`,
          choose: () => opts.onSetFlow('import'),
        };
      }),
      {id: 'rescan', label: 'Scan again', choose: opts.onRescanImport},
    ];
  }

  return [];
}

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export function McpManagerBody(props: {
  embedded?: boolean;
  title: string;
  width: number;
  availableRows?: number;
  tab: McpStudioTab;
  onSelectTab: (tab: McpStudioTab) => void;
  importCount: number;
  footerItems: readonly FooterActionItem[];
  footerActive: boolean;
  showFooter?: boolean;
  snapshot: McpManagerSnapshot | undefined;
  loadError: boolean;
  selected: McpManagedServer | undefined;
  detailFocused: boolean;
  actionCursor: number;
  onActionCursorChange: (index: number) => void;
  onInvokeDetailAction: (server: McpManagedServer, index: number, choice: McpChoice) => void;
  actionContext: McpServerActionContext;
  adding: boolean;
  problemsView: boolean;
  form: McpForm | undefined;
  confirmation: {action: McpManagementAction; summary: string} | undefined;
  installPrompt: InstallPrompt | undefined;
  catalog: McpCatalogItem | undefined;
  entries: readonly McpCatalogItem[];
  lastQuery: string;
  browseQuery: string;
  browseSearching: boolean;
  onFocusBrowseSearch: () => void;
  justAdded: readonly string[];
  focusedServer: McpManagedServer | undefined;
  filteredServersCount: number;
  filteredToolsCount: number;
  toolsView: boolean;
  canFilter: boolean;
  filtering: boolean;
  query: string;
  windowed: FilterableListWindow<McpChoice>;
  cursor: number;
  onCursorChange: (index: number) => void;
  busy: boolean;
  message: string;
  noticeTone: 'info' | 'success' | 'error';
  progress: Accessor<string>;
  onPasteForm?: (raw: string) => void;
  pasteProps: {
    draftText?: Accessor<string>;
    onDraftTextChange?: (value: string) => void;
    onSnapshot: (snapshot: McpManagerSnapshot) => void;
    onAdded: (server: McpManagedServer, options?: {connectAttempted?: boolean}) => void;
    onBack: () => void;
    onOpenManual: (transport: 'http' | 'stdio') => void;
    onOpenReview?: (candidates: McpImportCandidate[], problems: string[]) => void;
    onOpenDiscard?: () => void;
    onReviewChange: (inReview: boolean) => void;
    onDraftChange: (hasDraft: boolean) => void;
    pasteInReview: boolean;
    pasteHasDraft: boolean;
  };
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const fullScreen = useDialogFullScreen();
  const inputEnabled = useInputEnabled(() => !props.busy);
  const fillHeight = () => Boolean(fullScreen() && !props.embedded);

  const servers = () => props.snapshot?.servers ?? [];
  const attentionCount = () => servers().filter(needsServerAttention).length;
  const splitInstalled = () =>
    props.tab === 'Installed' &&
    !props.toolsView &&
    !props.problemsView &&
    !props.form &&
    !props.confirmation &&
    !props.adding &&
    servers().length > 0 &&
    props.width >= 84;

  const isTopLevelTabView = () =>
    !props.toolsView &&
    !props.problemsView &&
    !props.form &&
    !props.confirmation &&
    !props.installPrompt &&
    !props.adding &&
    !props.catalog &&
    !props.pasteProps.pasteInReview &&
    (!props.selected || splitInstalled());

  const activeCatalogPreview = () => {
    if (props.tab !== 'Browse' || props.catalog || props.installPrompt) return undefined;
    const itemId = props.windowed.items[props.cursor - props.windowed.start]?.id;
    if (!itemId?.startsWith('catalog:')) return undefined;
    const id = itemId.slice('catalog:'.length);
    return props.entries.find(entry => entry.id === id);
  };

  const splitBrowse = () =>
    props.tab === 'Browse' &&
    !props.form &&
    !props.confirmation &&
    !props.installPrompt &&
    !props.catalog &&
    Boolean(activeCatalogPreview()) &&
    props.width >= 84;

  const leftPaneWidth = () => Math.max(30, Math.min(42, Math.floor((props.width - 6) * 0.44)));
  const rightPaneWidth = () => Math.max(26, props.width - leftPaneWidth() - 5);
  const rightContentWidth = () => Math.max(16, rightPaneWidth() - 5);
  const detailServer = () => (splitInstalled() ? (props.selected ?? props.focusedServer) : undefined);
  const detailChoices = () => (detailServer() ? buildSelectedServerChoices(detailServer()!, props.actionContext) : []);
  const actionsMarginTop = () => ((props.availableRows ?? 24) >= 32 ? 1 : 0);
  const toolsPreviewLayout = () => {
    const server = detailServer();
    const totalRows = props.availableRows ?? terminal().rows ?? 24;
    if (!server || !server.tools.length || (props.availableRows ?? 24) < 24) return {maxTools: 0, marginTop: 0};
    if (props.embedded && totalRows < 28) return {maxTools: 0, marginTop: 0};
    const topAndFooter =
      (props.embedded ? 4 : 6) +
      (fillHeight() ? 1 : 0) +
      (props.filtering || props.query ? 4 : 0) +
      ((props.snapshot?.problems.length ?? 0) > 0 ? 1 : 0) +
      (props.message || props.progress() ? 1 : 0);
    const metaRows = 5 + (server.endpoint ? 1 : 0) + (props.snapshot?.configPath ? 1 : 0);
    const guidanceRows = rightContentWidth() < 52 ? 2 : 1;
    const problemRows = describeMcpProblem(server) ? 3 : 0;
    const inspectorUsed =
      2 + 2 + metaRows + guidanceRows + problemRows + actionsMarginTop() + 1 + detailChoices().length;
    const remaining = totalRows - topAndFooter - inspectorUsed;
    if (remaining < 2) return {maxTools: 0, marginTop: 0};
    const marginTop = remaining >= 4 ? 1 : 0;
    const slots = remaining - marginTop - 1;
    if (slots <= 0) return {maxTools: 0, marginTop: 0};
    const maxTools = server.tools.length > slots ? Math.min(10, Math.max(1, slots - 1)) : Math.min(10, slots);
    return {maxTools, marginTop};
  };

  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={fillHeight() ? 1 : 0}
      minHeight={fillHeight() ? 0 : undefined}
    >
      <Show when={props.embedded}>
        <TextLine bold color={theme.color('accent')}>
          {props.title}
        </TextLine>
      </Show>

      <Show when={isTopLevelTabView()}>
        <McpStudioTabs
          tab={props.tab}
          onSelect={props.onSelectTab}
          serverCount={servers().length}
          needsAttentionCount={attentionCount()}
          importCount={props.importCount}
          width={props.width}
          embedded={props.embedded}
          isActive={!props.busy && !props.filtering && !props.browseSearching && !props.pasteProps.pasteHasDraft}
        />
      </Show>

      <Show when={!props.snapshot && props.tab === 'Installed'}>
        <TextLine color={theme.color(props.loadError ? 'error' : 'info')}>
          {props.loadError ? 'Could not load MCP tools. Press f to retry.' : 'Loading MCP tools…'}
        </TextLine>
      </Show>
      <Show when={props.snapshot?.supported === false}>
        <TextLine>MCP management is unavailable on this backend.</TextLine>
      </Show>
      <Show when={props.tab === 'Installed' && !props.problemsView && (props.snapshot?.problems.length ?? 0) > 0}>
        <TextLine color={theme.color('warning')}>
          {`${props.snapshot!.problems.length} config ${props.snapshot!.problems.length === 1 ? 'issue' : 'issues'} found — select Configuration issues for details.`}
        </TextLine>
      </Show>

      <Show when={props.tab === 'Installed' && isTopLevelTabView() && props.snapshot}>
        <Overview servers={servers()} width={props.width} staged={props.justAdded} />
        <Show when={!splitInstalled() && props.focusedServer}>{server => <ProblemLines server={server()} />}</Show>
        <Show when={props.query}>
          <TextLine color={theme.color('foregroundMuted')}>
            {`${props.filteredServersCount} of ${servers().length} tools`}
          </TextLine>
        </Show>
      </Show>

      <Show when={props.tab === 'Browse' && isTopLevelTabView()}>
        <SearchBox
          value={props.browseQuery}
          placeholder="Search MCP directory (Press / or click to type)…"
          width={props.width - 4}
          focused={props.browseSearching}
          mutedBorder={!props.browseSearching}
          onClick={props.onFocusBrowseSearch}
        />
        <Show when={!props.entries.length && props.busy}>
          <TextLine color={theme.color('info')}>◌ Loading MCP directory…</TextLine>
        </Show>
        <Show when={!props.entries.length && !props.busy && props.lastQuery}>
          <TextLine color={theme.color('warning')}>
            {`No MCPs matched "${props.lastQuery}". Clear search to see popular tools.`}
          </TextLine>
        </Show>
      </Show>

      <Show when={props.tab === 'Import' && isTopLevelTabView()}>
        <TextLine color={theme.color('foregroundMuted')}>
          {props.importCount > 0
            ? `Found ${props.importCount} new ${props.importCount === 1 ? 'MCP tool' : 'MCP tools'} from other coding apps on this computer.`
            : 'Scans user settings from Claude Desktop, Claude Code, Cursor, VS Code, Codex, Gemini CLI, and OpenCode.'}
        </TextLine>
      </Show>

      <Show
        when={
          props.selected && !splitInstalled() && !props.form && !props.confirmation && !props.installPrompt
            ? props.selected
            : undefined
        }
      >
        {sel => (
          <McpServerDetailSection
            server={sel()}
            configPath={props.snapshot?.configPath ?? ''}
            staged={props.justAdded.includes(sel().name) && !sel().enabled}
            compact={props.width < 64}
            toolsView={props.toolsView}
          />
        )}
      </Show>

      <Show
        when={
          (props.catalog || props.installPrompt?.catalog) && !props.form && !props.confirmation
            ? (props.installPrompt?.catalog ?? props.catalog)
            : undefined
        }
      >
        {cat => (
          <McpCatalogDetails
            catalog={cat()}
            installedServer={catalogInstalledServer(cat(), servers())}
            previewName={props.installPrompt?.name}
          />
        )}
      </Show>

      <Show when={props.canFilter && (props.filtering || props.query)}>
        <SearchBox
          value={props.query}
          placeholder={props.toolsView ? 'Filter tools by name or description…' : 'Filter installed MCPs…'}
          width={(splitInstalled() ? leftPaneWidth() : props.width) - 4}
          focused={props.filtering}
        />
      </Show>
      <Show when={props.toolsView && props.query}>
        <TextLine color={theme.color('foregroundMuted')}>
          {`${props.filteredToolsCount} of ${props.selected?.tools.length ?? 0} tools`}
        </TextLine>
      </Show>
      <Show
        when={
          props.canFilter &&
          props.query &&
          (props.toolsView ? props.filteredToolsCount === 0 : props.filteredServersCount === 0)
        }
      >
        <TextLine color={theme.color('warning')}>No matches. Press Esc to clear filter.</TextLine>
      </Show>

      <Show
        when={props.tab === 'Add' && isTopLevelTabView()}
        fallback={
          <Show
            when={props.form}
            fallback={
              <Show
                when={splitInstalled()}
                fallback={
                  <Show
                    when={splitBrowse()}
                    fallback={
                      <OptionList
                        width={props.width - 4}
                        items={props.windowed.items.map(choice => ({
                          ...choice,
                          numbered: Boolean(props.confirmation || props.installPrompt),
                        }))}
                        cursor={props.cursor - props.windowed.start}
                        onCursorChange={n => props.onCursorChange(props.windowed.start + n)}
                        isActive={!props.busy}
                      />
                    }
                  >
                    <Box
                      flexDirection="row"
                      columnGap={1}
                      width={props.width - 4}
                      minWidth={0}
                      flexGrow={fillHeight() ? 1 : 0}
                      minHeight={fillHeight() ? 0 : undefined}
                    >
                      <Box
                        flexDirection="column"
                        width={leftPaneWidth()}
                        flexShrink={0}
                        minWidth={0}
                        minHeight={fillHeight() ? 0 : undefined}
                      >
                        <OptionList
                          width={leftPaneWidth() - 1}
                          items={props.windowed.items}
                          cursor={props.cursor - props.windowed.start}
                          onCursorChange={n => props.onCursorChange(props.windowed.start + n)}
                          isActive={!props.busy && !props.browseSearching}
                          singleLine
                        />
                        <Show when={props.windowed.below > 0}>
                          <TextLine>{`  ↓ ${props.windowed.below} more`}</TextLine>
                        </Show>
                      </Box>
                      <Box
                        flexDirection="column"
                        width={rightPaneWidth()}
                        flexGrow={1}
                        minWidth={0}
                        minHeight={fillHeight() ? 0 : undefined}
                        overflow={fillHeight() ? 'hidden' : undefined}
                        paddingLeft={2}
                        paddingRight={1}
                        borderLeft
                        borderStyle="single"
                        borderColor={ui.color('dim')}
                      >
                        <Show when={activeCatalogPreview()}>
                          {item => (
                            <CatalogInspector
                              catalog={item()}
                              installedServer={catalogInstalledServer(item(), servers())}
                              previewName={
                                catalogInstalledServer(item(), servers())
                                  ? undefined
                                  : suggestedServerName(
                                      item().id,
                                      servers().map(s => s.name),
                                    )
                              }
                              width={rightContentWidth()}
                              availableRows={props.availableRows}
                            />
                          )}
                        </Show>
                      </Box>
                    </Box>
                  </Show>
                }
              >
                <Box
                  flexDirection="row"
                  columnGap={1}
                  width={props.width - 4}
                  minWidth={0}
                  flexGrow={fillHeight() ? 1 : 0}
                  minHeight={fillHeight() ? 0 : undefined}
                >
                  <Box
                    flexDirection="column"
                    width={leftPaneWidth()}
                    flexShrink={0}
                    minWidth={0}
                    minHeight={fillHeight() ? 0 : undefined}
                  >
                    <OptionList
                      width={leftPaneWidth() - 1}
                      items={props.windowed.items}
                      cursor={props.detailFocused ? -1 : props.cursor - props.windowed.start}
                      onCursorChange={n => props.onCursorChange(props.windowed.start + n)}
                      isActive={!props.busy}
                      singleLine
                    />
                    <Show when={props.windowed.below > 0}>
                      <TextLine>{`  ↓ ${props.windowed.below} more`}</TextLine>
                    </Show>
                  </Box>
                  <Box
                    flexDirection="column"
                    width={rightPaneWidth()}
                    flexGrow={1}
                    minWidth={0}
                    minHeight={fillHeight() ? 0 : undefined}
                    overflow={fillHeight() ? 'hidden' : undefined}
                    paddingLeft={2}
                    paddingRight={1}
                    borderLeft
                    borderStyle="single"
                    borderColor={props.detailFocused ? ui.color('selected') : ui.color('dim')}
                  >
                    <Show
                      when={detailServer()}
                      fallback={
                        <TextLine color={theme.color('foregroundMuted')}>
                          Press Enter to add an online service, paste JSON/commands, or browse popular MCP tools.
                        </TextLine>
                      }
                    >
                      {server => (
                        <>
                          <ServerDetails
                            server={server()}
                            configPath={props.snapshot?.configPath ?? ''}
                            staged={props.justAdded.includes(server().name) && !server().enabled}
                            compact
                            inspectorWidth={rightContentWidth()}
                            inspectorRows={props.availableRows ?? terminal().rows ?? 24}
                          />
                          <StudioSection
                            title="Actions (click or → then Enter):"
                            width={rightContentWidth()}
                            marginTop={actionsMarginTop()}
                            tone={props.detailFocused ? 'accent' : 'foregroundMuted'}
                          >
                            <For each={detailChoices()}>
                              {(choice, at) => {
                                const highlighted = () => props.detailFocused && props.actionCursor === at();
                                return (
                                  <Box
                                    minWidth={0}
                                    onMouseDown={event => {
                                      if (!isPrimaryClick(event)) return;
                                      event.stopPropagation();
                                      if (inputEnabled() && !props.busy) {
                                        props.onInvokeDetailAction(server(), at(), choice);
                                      }
                                    }}
                                  >
                                    <Text
                                      bold={highlighted()}
                                      color={highlighted() ? ui.color('selected') : undefined}
                                      wrap="truncate-end"
                                    >
                                      {`${highlighted() ? '❯ ' : '  '}${safeText(choice.label)}`}
                                    </Text>
                                  </Box>
                                );
                              }}
                            </For>
                          </StudioSection>
                          <Show when={toolsPreviewLayout().maxTools > 0}>
                            <ServerToolsPreview
                              server={server()}
                              width={rightContentWidth()}
                              availableRows={props.availableRows}
                              maxTools={toolsPreviewLayout().maxTools}
                              marginTop={toolsPreviewLayout().marginTop}
                            />
                          </Show>
                        </>
                      )}
                    </Show>
                  </Box>
                </Box>
              </Show>
            }
          >
            {currentForm => (
              <McpServerFormView
                form={currentForm()}
                width={props.width}
                isActive={!props.busy}
                onPaste={props.onPasteForm}
              />
            )}
          </Show>
        }
      >
        <PasteSetup
          embedded
          width={props.width}
          snapshot={props.snapshot}
          draftText={props.pasteProps.draftText}
          onDraftTextChange={props.pasteProps.onDraftTextChange}
          onSnapshot={props.pasteProps.onSnapshot}
          onAdded={props.pasteProps.onAdded}
          onBack={props.pasteProps.onBack}
          onOpenManual={props.pasteProps.onOpenManual}
          onOpenReview={props.pasteProps.onOpenReview}
          onOpenDiscard={props.pasteProps.onOpenDiscard}
          onReviewChange={props.pasteProps.onReviewChange}
          onDraftChange={props.pasteProps.onDraftChange}
        />
      </Show>

      <Show
        when={!splitInstalled() && !splitBrowse() && !props.form && props.tab !== 'Add' && props.windowed.below > 0}
      >
        <TextLine>{`  ↓ ${props.windowed.below} more`}</TextLine>
      </Show>
      <Show when={props.message}>{msg => <TextLine color={theme.color(props.noticeTone)}>{msg()}</TextLine>}</Show>
      <Show when={props.progress()}>{prog => <TextLine color={theme.color('info')}>{prog()}</TextLine>}</Show>

      <Show when={props.showFooter}>
        <ClickableFooterBar items={props.footerItems} isActive={props.footerActive} />
      </Show>
    </Box>
  );
}
