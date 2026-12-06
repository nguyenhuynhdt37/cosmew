/** @jsxImportSource @opentui/solid */
import {createSignal, onCleanup, onMount, Show, type Accessor} from 'solid-js';
import {McpManagementError} from '@cosmew/sdk';
import type {
  McpCatalogItem,
  McpImportSource,
  McpManagedServer,
  McpManagementAction,
  McpManagerSnapshot,
} from '@cosmew/sdk';
import {importLabel} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {safeText, SearchBox, TextLine, type FilterableListWindow} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {Overview, ProblemLines, ServerLabel} from './components';
import {mcpActionProgressText, serverRow} from './presentation';
import {buildCatalogChoices, McpCatalogDetails} from './catalog-views';
import {
  buildSelectedServerChoices,
  McpServerDetailSection,
  type McpChoice,
  type McpServerActionContext,
} from './server-detail';
import {buildManualServerForm, McpServerFormView, type McpForm, type McpFormCallbacks} from './server-form';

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
  setAdvanced: (value: boolean) => void;
  setToolsView: (value: boolean) => void;
  setQuery: (value: string) => void;
  setFiltering: (value: boolean) => void;
  setCursor: (index: number) => void;
  setMessage: (msg: string) => void;
  setNoticeTone: (tone: 'info' | 'success' | 'error') => void;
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
    setProgress(mcpActionProgressText(action));
    const operation = new AbortController();
    controller = operation;
    void opts.taskRun(async signal => {
      const abort = () => operation.abort();
      signal.addEventListener('abort', abort, {once: true});
      try {
        const result = await client.manageMcp(action, operation.signal);
        if (!mounted) return;
        // Snapshot remains authoritative even after cancellation: the operation may have completed.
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
            `Local credentials: ${result.logout.localCleared ? 'cleared' : 'not cleared'}; remote revocation: ${result.logout.remoteStatus}.`,
          );
        if (action.type === 'add' || action.type === 'install') opts.setAdding(false);
        if (action.type === 'add' || action.type === 'install' || action.type === 'remove') {
          opts.setAdvanced(false);
          opts.setToolsView(false);
          opts.setQuery('');
          opts.setFiltering(false);
        }
        opts.setSelected(current =>
          result.snapshot.servers.find(
            server =>
              server.name === (action.type === 'add' || action.type === 'install' ? action.name : current?.name),
          ),
        );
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
                : 'MCP action failed. Open Connection diagnostics for details.',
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
          operation.signal.aborted
            ? 'Cancelled. Check current state before retrying.'
            : 'Status refreshed. Use Connect or Reconnect to check a live connection.',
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

export function buildConfiguredRootChoices(opts: {
  snapshot: McpManagerSnapshot | undefined;
  loadError: boolean;
  serverList: readonly McpManagedServer[];
  rawQuery: string;
  sources: McpImportSource[];
  justAdded: readonly string[];
  onSetFlow: (flow: 'paste' | 'import') => void;
  onSelectServer: (server: McpManagedServer) => void;
  onStartAdding: () => void;
  onSwitchView: (view: 'Discover' | 'Recommended') => void;
  onRefresh: () => void;
  onOpenProblems: () => void;
}): McpChoice[] {
  if (!opts.snapshot && !opts.loadError) return [];
  const maxNameWidth = Math.min(32, Math.max(0, ...opts.serverList.map(item => item.name.length)));
  const empty = !opts.snapshot?.servers.length;
  const incoming = importLabel(opts.sources);
  const manualChoice: McpChoice = {
    id: 'manual',
    label: 'Set up manually…',
    choose: opts.onStartAdding,
  };
  return [
    ...(!opts.rawQuery && opts.snapshot?.problems.length
      ? [
          {
            id: 'problems',
            label: `Configuration diagnostics (${opts.snapshot.problems.length})`,
            choose: opts.onOpenProblems,
          },
        ]
      : []),
    ...(empty && !opts.rawQuery
      ? [
          {id: 'add', label: 'Paste a link or setup command…', choose: () => opts.onSetFlow('paste')},
          ...(incoming ? [{id: 'import', label: incoming, choose: () => opts.onSetFlow('import')}] : []),
        ]
      : []),
    ...opts.serverList.map(server => ({
      id: `server:${server.name}`,
      label: serverRow(server),
      content: () => (
        <ServerLabel
          server={server}
          nameWidth={maxNameWidth}
          staged={opts.justAdded.includes(server.name) && !server.enabled}
        />
      ),
      choose: () => opts.onSelectServer(server),
    })),
    ...(!opts.rawQuery
      ? [
          ...(!empty
            ? [
                {id: 'add', label: 'Add server…', choose: () => opts.onSetFlow('paste')},
                ...(incoming ? [{id: 'import', label: incoming, choose: () => opts.onSetFlow('import')}] : []),
                {id: 'discover', label: 'Browse MCP registry…', choose: () => opts.onSwitchView('Discover')},
              ]
            : []),
          {
            id: 'recommended',
            label: empty ? 'Browse recommended servers…' : 'Recommended servers…',
            choose: () => opts.onSwitchView('Recommended'),
          },
          manualChoice,
          ...(opts.loadError ? [{id: 'refresh', label: 'Refresh status', choose: opts.onRefresh}] : []),
        ]
      : []),
  ];
}

export function buildMcpDialogChoices(opts: {
  rawQuery: string;
  problemsView: boolean;
  snapshot: McpManagerSnapshot | undefined;
  loadError: boolean;
  toolsView: boolean;
  selected: McpManagedServer | undefined;
  advanced: boolean;
  adding: boolean;
  confirmation: {action: McpManagementAction; summary: string} | undefined;
  view: 'Configured' | 'Discover' | 'Recommended';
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
  onSetNoticeTone: (tone: 'info' | 'success' | 'error') => void;
  onSetMessage: (msg: string) => void;
  onSetFlow: (flow: 'paste' | 'import') => void;
  onSelectServer: (server: McpManagedServer) => void;
  onStartAdding: () => void;
  onSwitchView: (next: 'Configured' | 'Discover' | 'Recommended') => void;
  onRefresh: () => void;
  onOpenProblems: () => void;
  onSetCatalog: (item: McpCatalogItem) => void;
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
        opts.onSetMessage(tool.description.slice(0, 2000) || 'No description supplied.');
      },
    }));
  }
  if (opts.confirmation) {
    const conf = opts.confirmation;
    return [
      {id: 'cancel', label: 'Cancel', choose: opts.onCancelConfirmation},
      {id: 'confirm', label: 'Confirm', choose: () => opts.onConfirmAction(conf.action)},
    ];
  }
  if (opts.view === 'Configured') {
    if (opts.selected) return buildSelectedServerChoices(opts.selected, opts.advanced, opts.actionContext);
    if (opts.adding) {
      return [
        {
          id: 'remote',
          label: 'Remote server (HTTP URL)',
          choose: () => buildManualServerForm('http', opts.formCallbacks),
        },
        {
          id: 'local',
          label: 'Local server (stdio executable)',
          choose: () => buildManualServerForm('stdio', opts.formCallbacks),
        },
      ];
    }
    return buildConfiguredRootChoices({
      snapshot: opts.snapshot,
      loadError: opts.loadError,
      serverList: opts.filterServers(opts.rawQuery),
      rawQuery: opts.rawQuery,
      sources: opts.sources,
      justAdded: opts.justAdded,
      onSetFlow: opts.onSetFlow,
      onSelectServer: opts.onSelectServer,
      onStartAdding: opts.onStartAdding,
      onSwitchView: opts.onSwitchView,
      onRefresh: opts.onRefresh,
      onOpenProblems: opts.onOpenProblems,
    });
  }
  return buildCatalogChoices({
    view: opts.view,
    catalog: opts.catalog,
    entries: opts.entries,
    hasServers: Boolean(opts.snapshot?.servers.length),
    lastQuery: opts.lastQuery,
    nextCursor: opts.nextCursor,
    openForm: opts.formCallbacks.openForm,
    ask: opts.formCallbacks.ask,
    run: opts.actionContext.run,
    switchView: opts.onSwitchView,
    setCatalog: opts.onSetCatalog,
    setCursor: opts.onSetCursor,
    setMessage: opts.onSetMessage,
  });
}

export function McpManagerBody(props: {
  embedded?: boolean;
  title: string;
  width: number;
  atRoot: boolean;
  compactFooter: boolean;
  snapshot: McpManagerSnapshot | undefined;
  loadError: boolean;
  view: 'Configured' | 'Discover' | 'Recommended';
  selected: McpManagedServer | undefined;
  adding: boolean;
  problemsView: boolean;
  form: McpForm | undefined;
  confirmation: {action: McpManagementAction; summary: string} | undefined;
  catalog: McpCatalogItem | undefined;
  justAdded: readonly string[];
  focusedServer: McpManagedServer | undefined;
  filteredServersCount: number;
  filteredToolsCount: number;
  toolsView: boolean;
  advanced: boolean;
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
  enterAction: string;
  onPasteForm?: (raw: string) => void;
}) {
  const theme = useTheme();
  return (
    <>
      <Show when={!props.embedded || !props.atRoot}>
        <Show when={props.embedded} fallback={null}>
          <TextLine bold color={theme.color('accent')}>
            {props.title}
          </TextLine>
        </Show>
      </Show>
      <Show when={!props.snapshot}>
        <TextLine color={theme.color(props.loadError ? 'error' : 'info')}>
          {props.loadError ? 'Could not load MCP servers. Press f to retry.' : 'Loading servers…'}
        </TextLine>
      </Show>
      <Show when={props.snapshot?.supported === false}>
        <TextLine>Management unsupported by this backend.</TextLine>
      </Show>
      <Show when={!props.problemsView && (props.snapshot?.problems.length ?? 0) > 0}>
        <TextLine color={theme.color('warning')}>
          {`${props.snapshot!.problems.length} configuration ${props.snapshot!.problems.length === 1 ? 'issue' : 'issues'} — open Configuration diagnostics for details.`}
        </TextLine>
      </Show>
      <Show
        when={
          props.snapshot &&
          !props.selected &&
          !props.adding &&
          !props.problemsView &&
          !props.form &&
          !props.confirmation &&
          props.view === 'Configured'
        }
      >
        <Overview servers={props.snapshot?.servers ?? []} width={props.width} staged={props.justAdded} />
        <Show when={props.focusedServer}>{server => <ProblemLines server={server()} />}</Show>
        <Show when={props.query}>
          <TextLine color={theme.color('foregroundMuted')}>
            {`${props.filteredServersCount} of ${props.snapshot?.servers.length ?? 0} servers`}
          </TextLine>
        </Show>
      </Show>
      <Show when={props.selected && !props.form && !props.confirmation ? props.selected : undefined}>
        {sel => (
          <McpServerDetailSection
            server={sel()}
            advanced={props.advanced}
            configPath={props.snapshot?.configPath ?? ''}
            staged={props.justAdded.includes(sel().name) && !sel().enabled}
            compact={props.width < 64}
            toolsView={props.toolsView}
          />
        )}
      </Show>
      <Show when={props.catalog && !props.form && !props.confirmation ? props.catalog : undefined}>
        {cat => <McpCatalogDetails catalog={cat()} />}
      </Show>

      <Show when={props.canFilter && (props.filtering || props.query)}>
        <SearchBox
          value={props.query}
          placeholder={
            props.toolsView ? 'Filter tools by name or description…' : 'Filter servers by name, URL or source…'
          }
          width={props.width - 4}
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
        <TextLine color={theme.color('warning')}>No matches. Press Esc to clear the filter.</TextLine>
      </Show>
      <Show
        when={props.form}
        fallback={
          <OptionList
            width={props.width - 4}
            items={props.windowed.items.map(choice => ({...choice, numbered: !!props.confirmation}))}
            cursor={props.cursor - props.windowed.start}
            onCursorChange={n => props.onCursorChange(props.windowed.start + n)}
            isActive={!props.busy}
          />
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
      <Show when={!props.form && props.windowed.below > 0}>
        <TextLine>{`  ↓ ${props.windowed.below} more`}</TextLine>
      </Show>
      <Show when={props.message}>{msg => <TextLine color={theme.color(props.noticeTone)}>{msg()}</TextLine>}</Show>
      <Show when={props.progress()}>{prog => <TextLine color={theme.color('info')}>{prog()}</TextLine>}</Show>
      <Show
        when={
          !props.compactFooter &&
          !props.form &&
          !props.confirmation &&
          !props.busy &&
          !props.selected &&
          props.view === 'Configured' &&
          props.snapshot?.servers.length
        }
      >
        <TextLine color={theme.color('foregroundMuted')}>
          {'a add · d registry · r recommended · f refresh · / filter'}
        </TextLine>
      </Show>
      <TextLine color={theme.color('foregroundMuted')}>
        {props.filtering
          ? 'Type to filter · Enter finish · Esc clear'
          : props.form
            ? `Enter ${props.form.at + 1 === props.form.labels.length ? 'review' : 'next'} · Tab switch fields · Esc back`
            : props.compactFooter && !props.selected && props.view === 'Configured' && props.snapshot?.servers.length
              ? `Enter ${props.enterAction} · a add · Esc close`
              : `↑/↓ move · Enter ${props.enterAction} · Esc ${props.busy ? 'cancel' : props.atRoot && !props.adding && !props.catalog && !props.problemsView ? 'close' : 'back'}`}
      </TextLine>
    </>
  );
}
