/** @jsxImportSource @opentui/solid */
import {createSignal, onCleanup, onMount} from 'solid-js';
import {McpManagementError} from '@cosmew/sdk';
import type {
  McpCatalogItem,
  McpImportSource,
  McpManagedServer,
  McpManagementAction,
  McpManagerSnapshot,
} from '@cosmew/sdk';
import {visibleImportSources} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {safeText, type OpenDialogSelectOption} from '../../ui';
import {catalogDetailLines} from './catalog-views';
import {shortPath} from './import';
import {
  mcpActionProgressText,
  mcpServerDescription,
  mcpServerDetailLines,
  mcpStatusBadge,
  suggestedServerName,
} from './presentation';

export type InstalledOptionValue =
  | {kind: 'problems'}
  | {kind: 'server'; name: string}
  | {kind: 'browse'}
  | {kind: 'paste'}
  | {kind: 'add-manual'}
  | {kind: 'import'}
  | {kind: 'recommended-entry'; entry: McpCatalogItem}
  | {kind: 'refresh'};

export type ImportOptionValue =
  | {kind: 'review-all'}
  | {kind: 'source'; sourceId: McpImportSource['id']}
  | {kind: 'rescan'}
  | {kind: 'browse'}
  | {kind: 'paste'}
  | {kind: 'add-manual'};

export type AddMethodOptionValue = 'paste' | 'http' | 'stdio' | 'browse' | 'import';

export function useMcpManagerActions(opts: {
  taskRun: (work: (signal: AbortSignal) => Promise<void>) => Promise<void>;
  acceptSnapshot: (snapshot: McpManagerSnapshot) => void;
  setSnapshot: (snapshot: McpManagerSnapshot) => void;
  setLoadError: (value: boolean) => void;
  setEntries: (entries: McpCatalogItem[]) => void;
  setNextCursor: (cursor: string | undefined) => void;
  setLastQuery: (query: string) => void;
  setMessage: (msg: string) => void;
  setNoticeTone: (tone: 'info' | 'success' | 'error') => void;
  onActionSettled?: (action: McpManagementAction, snapshot: McpManagerSnapshot, server?: McpManagedServer) => void;
}) {
  const client = useClient();
  const [progress, setProgress] = createSignal('');
  const [pendingServers, setPendingServers] = createSignal<ReadonlySet<string>>(new Set());
  let controller: AbortController | null = null;
  let mounted = true;

  const markPending = (name: string | undefined, active: boolean) => {
    if (!name) return;
    setPendingServers(prev => {
      const next = new Set(prev);
      if (active) next.add(name);
      else next.delete(name);
      return next;
    });
  };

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
    const targetName =
      action.type === 'add' || action.type === 'install' ? action.name : 'name' in action ? action.name : undefined;
    markPending(targetName, true);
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
          opts.setNoticeTone('info');
          opts.setMessage('Cancelled. Check current state before retrying.');
          return;
        }
        opts.setNoticeTone('success');
        opts.setMessage(result.message ?? 'Done.');
        if (result.entries) {
          opts.setEntries(result.entries);
          opts.setNextCursor(result.nextCursor);
        }
        if (result.logout) {
          opts.setMessage(
            result.logout.remoteRevoked
              ? 'Signed out and revoked remote access.'
              : 'Signed out locally on this device.',
          );
        }
        const targetServer = result.snapshot.servers.find(server => server.name === targetName);
        opts.onActionSettled?.(action, result.snapshot, targetServer);
      } catch (error) {
        if (action.type === 'login' && !operation.signal.aborted && mounted) {
          const latest = await client.mcpManager().catch(() => undefined);
          if (latest && mounted && !operation.signal.aborted) {
            opts.setSnapshot(latest);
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
        if (mounted) {
          markPending(targetName, false);
          setProgress('');
        }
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

  return {progress, pendingServers, run, refresh, cancelInFlight};
}

export function importNewCountFromSources(sources: readonly McpImportSource[]): number {
  return sources.reduce(
    (sum, source) => sum + source.candidates.filter(candidate => !candidate.alreadyConfigured).length,
    0,
  );
}

/** Build full-width 1-column options for the root Installed view (with Smart Defaults when 0 servers). */
export function buildInstalledOptions(opts: {
  snapshot: McpManagerSnapshot | undefined;
  loadError: boolean;
  pendingServers: ReadonlySet<string>;
  justAdded: readonly string[];
  recommendedEntries: readonly McpCatalogItem[];
  importSources: readonly McpImportSource[];
  compactHeight: boolean;
}): OpenDialogSelectOption<InstalledOptionValue>[] {
  if (!opts.snapshot) {
    if (!opts.loadError) return [];
    return [
      {
        id: 'retry-load',
        value: {kind: 'refresh'},
        title: 'Retry loading MCP servers',
        description: 'Could not load MCP configuration — press Enter or Ctrl+R',
        footer: 'Ctrl+R',
        footerTone: 'warning',
        detail: ['Temporary error reading MCP manager state. Press Enter or Ctrl+R to retry.'],
      },
    ];
  }

  const options: OpenDialogSelectOption<InstalledOptionValue>[] = [];
  const configPath = opts.snapshot.configPath;
  const servers = opts.snapshot.servers;

  if (opts.snapshot.problems.length > 0) {
    const count = opts.snapshot.problems.length;
    options.push({
      id: 'config-problems',
      value: {kind: 'problems'},
      title: `⚠ Configuration issues (${count})`,
      description: `${count} ${count === 1 ? 'issue' : 'issues'} found in ${shortPath(configPath)}`,
      category: 'Attention',
      footer: 'Inspect →',
      footerTone: 'warning',
      detail: [
        `${count} configuration ${count === 1 ? 'issue' : 'issues'} in ${shortPath(configPath)}.`,
        opts.snapshot.problems[0] ?? 'Press Enter to inspect all issues.',
      ],
    });
  }

  if (servers.length > 0) {
    for (const server of servers) {
      const staged = opts.justAdded.includes(server.name) && !server.enabled;
      const pending = opts.pendingServers.has(server.name);
      const badge = mcpStatusBadge(server, pending);
      options.push({
        id: `server:${server.name}`,
        value: {kind: 'server', name: server.name},
        title: server.name,
        description: mcpServerDescription(server, staged),
        current: badge.connected,
        footer: badge.text,
        footerTone: badge.tone,
        searchText: [server.transport, server.source, server.endpoint, server.installation.packageName]
          .filter(Boolean)
          .join(' '),
        detail: mcpServerDetailLines(server, configPath, {staged, compactHeight: opts.compactHeight}),
      });
    }
    return options;
  }

  // Smart Default when 0 servers are configured — never an empty void.
  const newImports = importNewCountFromSources(opts.importSources);
  const visibleSources = visibleImportSources([...opts.importSources]);
  const appNames = visibleSources.map(s => s.label).join(', ');

  options.push(
    {
      id: 'smart:browse',
      value: {kind: 'browse'},
      title: 'Browse MCP registry',
      description: 'Discover popular & official MCP servers',
      category: 'Get started',
      footer: 'Ctrl+B',
      footerTone: 'accent',
      detail: ['Connect tools like GitHub, Figma, Playwright, or Postgres from the MCP directory.'],
    },
    {
      id: 'smart:paste',
      value: {kind: 'paste'},
      title: 'Paste JSON / URL',
      description: 'Paste npx/uvx command, URL, or mcpServers JSON snippet',
      category: 'Get started',
      footer: 'Ctrl+V',
      footerTone: 'accent',
      detail: ['Tip: you can also paste JSON or a URL directly here without opening this screen first.'],
    },
    {
      id: 'smart:add-manual',
      value: {kind: 'add-manual'},
      title: 'Add local or remote server',
      description: 'Configure an HTTP URL or stdio command step by step',
      category: 'Get started',
      footer: 'Ctrl+A',
      footerTone: 'dim',
      detail: ['Guided setup for online HTTP endpoints or local executables.'],
    },
    {
      id: 'smart:import',
      value: {kind: 'import'},
      title:
        newImports > 0
          ? `Import ${newImports} ${newImports === 1 ? 'server' : 'servers'} from ${appNames}`
          : 'Import from Claude / Cursor / Codex',
      description:
        newImports > 0
          ? `Detected in ${appNames}`
          : 'Scan Claude, Cursor, VS Code, Codex, Gemini, and OpenCode settings',
      category: 'Get started',
      footer: newImports > 0 ? `${newImports} new` : 'Ctrl+I',
      footerTone: newImports > 0 ? 'accent' : 'dim',
      detail: [
        newImports > 0
          ? `Found ${newImports} new MCP ${newImports === 1 ? 'server' : 'servers'} ready to review & import.`
          : 'Reads user MCP settings from other coding tools without executing anything.',
      ],
    },
  );

  if (opts.recommendedEntries.length > 0) {
    const existingNames = servers.map(s => s.name);
    for (const entry of opts.recommendedEntries.slice(0, 6)) {
      options.push({
        id: `smart:rec:${entry.id}`,
        value: {kind: 'recommended-entry', entry},
        title: entry.name,
        description: entry.description || `Install as '${suggestedServerName(entry.id, existingNames)}'`,
        category: 'Recommended MCP servers',
        footer: entry.registryListed ? 'Registry' : 'Popular',
        footerTone: 'dim',
        detail: catalogDetailLines(entry, undefined, existingNames),
      });
    }
  }

  return options;
}

/** Build full-width 1-column options for the Import tab. */
export function buildImportOptions(sources: readonly McpImportSource[]): OpenDialogSelectOption<ImportOptionValue>[] {
  const visible = visibleImportSources([...sources]);
  const totalNew = importNewCountFromSources(visible);

  if (!visible.length) {
    return [
      {
        id: 'import:rescan',
        value: {kind: 'rescan'},
        title: 'Scan apps on this computer again',
        description: 'Re-check Claude, Cursor, VS Code, Codex, Gemini, and OpenCode',
        category: 'No external configs found',
        footer: 'Ctrl+R',
        footerTone: 'accent',
        detail: ['Scans user-level MCP configuration files only. Repository files are never executed.'],
      },
      {
        id: 'import:browse',
        value: {kind: 'browse'},
        title: 'Browse MCP registry',
        description: 'Discover popular & official MCP servers',
        category: 'Other ways to add',
        footer: 'Ctrl+B',
        footerTone: 'dim',
      },
      {
        id: 'import:paste',
        value: {kind: 'paste'},
        title: 'Paste JSON / URL',
        description: 'Paste a URL, command, or mcpServers JSON snippet',
        category: 'Other ways to add',
        footer: 'Ctrl+V',
        footerTone: 'dim',
      },
      {
        id: 'import:manual',
        value: {kind: 'add-manual'},
        title: 'Add local or remote server',
        description: 'Configure an HTTP URL or stdio command manually',
        category: 'Other ways to add',
        footer: 'Ctrl+A',
        footerTone: 'dim',
      },
    ];
  }

  return [
    {
      id: 'import:review-all',
      value: {kind: 'review-all'},
      title:
        totalNew > 0
          ? `Review & Import ${totalNew} new ${totalNew === 1 ? 'server' : 'servers'}…`
          : 'Review detected configurations…',
      description: `From ${visible.map(s => s.label).join(', ')}`,
      category: 'Action',
      footer: 'Review →',
      footerTone: 'accent',
      detail: [
        totalNew > 0
          ? `Select which of the ${totalNew} new MCP servers to import and review credentials before connecting.`
          : 'All detected servers are already configured. Press Enter to inspect.',
      ],
    },
    ...visible.map(source => {
      const count = source.candidates.filter(item => !item.alreadyConfigured).length;
      const names = source.candidates.map(c => c.name).join(', ');
      return {
        id: `source:${source.id}`,
        value: {kind: 'source' as const, sourceId: source.id},
        title: source.label,
        description: shortPath(source.path),
        category: 'Detected apps',
        footer: count > 0 ? `${count} new` : `${source.candidates.length} configured`,
        footerTone: count > 0 ? ('accent' as const) : ('dim' as const),
        searchText: `${source.label} ${source.path} ${names}`,
        detail: [
          `${source.label} · ${shortPath(source.path)}`,
          names ? `Servers: ${names}` : 'No servers parsed from this file.',
          ...(source.problems.length ? [`⚠ ${source.problems[0]}`] : []),
        ],
      };
    }),
    {
      id: 'import:rescan',
      value: {kind: 'rescan'},
      title: 'Scan apps again',
      description: 'Refresh detected configurations from other apps',
      category: 'Action',
      footer: 'Ctrl+R',
      footerTone: 'dim',
    },
  ];
}

/** Build options for the Add Method picker (opened via Ctrl+A). */
export function buildAddMethodOptions(importNewCount: number): OpenDialogSelectOption<AddMethodOptionValue>[] {
  return [
    {
      id: 'method:paste',
      value: 'paste',
      title: 'Paste JSON, URL, or command…',
      description: 'Paste npx/uvx command, HTTP URL, or mcpServers JSON',
      footer: 'Quickest',
      footerTone: 'accent',
      detail: ['Cosmew parses the snippet, masks secrets automatically, and previews before saving.'],
    },
    {
      id: 'method:http',
      value: 'http',
      title: 'Online service (HTTP URL)',
      description: 'Connect to a remote MCP endpoint over HTTP/HTTPS',
      footer: 'HTTP',
      footerTone: 'dim',
      detail: ['Prompts for URL and display name. Supports OAuth browser sign-in and keychain API keys.'],
    },
    {
      id: 'method:stdio',
      value: 'stdio',
      title: 'Local command (stdio)',
      description: 'Run an MCP executable locally on this machine',
      footer: 'stdio',
      footerTone: 'dim',
      detail: ['Prompts for display name, executable command, and optional arguments.'],
    },
    {
      id: 'method:browse',
      value: 'browse',
      title: 'Browse MCP registry',
      description: 'Search popular and official MCP directory servers',
      footer: 'Ctrl+B',
      footerTone: 'dim',
    },
    {
      id: 'method:import',
      value: 'import',
      title: 'Import from other apps',
      description: 'Claude, Cursor, VS Code, Codex, Gemini, OpenCode',
      footer: importNewCount > 0 ? `${importNewCount} new` : 'Ctrl+I',
      footerTone: importNewCount > 0 ? 'accent' : 'dim',
    },
  ];
}
