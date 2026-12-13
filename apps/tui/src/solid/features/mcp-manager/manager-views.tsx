/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {englishMcpText, mcpManagerMessage, type McpTranslate} from '../../../core/features/mcp-manager/copy';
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
  const tr = useTranslateText();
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
    setProgress(mcpActionProgressText(action, tr));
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
          opts.setMessage(
            tr(
              'Cancelled. Check current state before retrying.',
              'Đã hủy. Kiểm tra trạng thái hiện tại trước khi thử lại.',
            ),
          );
          return;
        }
        opts.setNoticeTone('success');
        opts.setMessage(
          result.message === undefined ? tr('Done.', 'Hoàn tất.') : mcpManagerMessage(result.message, tr),
        );
        if (result.entries) {
          opts.setEntries(result.entries);
          opts.setNextCursor(result.nextCursor);
        }
        if (result.logout) {
          opts.setMessage(
            result.logout.remoteRevoked
              ? tr('Signed out and revoked remote access.', 'Đã đăng xuất và thu hồi quyền truy cập từ xa.')
              : tr('Signed out locally on this device.', 'Đã đăng xuất trên thiết bị này.'),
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
              ? tr(
                  'Cancelled. Check current state before retrying.',
                  'Đã hủy. Kiểm tra trạng thái hiện tại trước khi thử lại.',
                )
              : error instanceof McpManagementError
                ? tr(safeText(error.message), `Thao tác với MCP thất bại. ${safeText(error.message)}`)
                : tr(
                    'Action failed. Check details below and retry.',
                    'Thao tác thất bại. Xem chi tiết bên dưới rồi thử lại.',
                  ),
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
    setProgress(tr('Refreshing status…', 'Đang làm mới trạng thái…'));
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
            ? tr(
                'Cancelled. Check current state before retrying.',
                'Đã hủy. Kiểm tra trạng thái hiện tại trước khi thử lại.',
              )
            : tr('Status refreshed.', 'Đã làm mới trạng thái.'),
        );
      } catch {
        if (mounted) {
          opts.setNoticeTone('error');
          opts.setMessage(tr('Could not refresh status. Try again.', 'Không làm mới được trạng thái. Hãy thử lại.'));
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
    setProgress(tr('Cancelling… waiting for cleanup', 'Đang hủy và chờ dọn dẹp…'));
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
export function buildInstalledOptions(
  opts: {
    snapshot: McpManagerSnapshot | undefined;
    loadError: boolean;
    pendingServers: ReadonlySet<string>;
    justAdded: readonly string[];
    recommendedEntries: readonly McpCatalogItem[];
    importSources: readonly McpImportSource[];
    compactHeight: boolean;
  },
  tr: McpTranslate = englishMcpText,
): OpenDialogSelectOption<InstalledOptionValue>[] {
  if (!opts.snapshot) {
    if (!opts.loadError) return [];
    return [
      {
        id: 'retry-load',
        value: {kind: 'refresh'},
        title: tr('Retry loading MCP servers', 'Thử tải lại máy chủ MCP'),
        description: tr(
          'Could not load MCP configuration — press Enter or Ctrl+R',
          'Không tải được cấu hình MCP. Nhấn Enter hoặc Ctrl+R.',
        ),
        footer: 'Ctrl+R',
        footerTone: 'warning',
        detail: [
          tr(
            'Temporary error reading MCP manager state. Press Enter or Ctrl+R to retry.',
            'Lỗi tạm thời khi đọc trạng thái quản lý MCP. Nhấn Enter hoặc Ctrl+R để thử lại.',
          ),
        ],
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
      title: tr(`⚠ Configuration issues (${count})`, `⚠ Vấn đề cấu hình (${count})`),
      description: tr(
        `${count} ${count === 1 ? 'issue' : 'issues'} found in ${shortPath(configPath)}`,
        `${count} vấn đề trong ${shortPath(configPath)}`,
      ),
      category: tr('Attention', 'Cần xử lý'),
      footer: tr('Inspect →', 'Xem chi tiết →'),
      footerTone: 'warning',
      detail: [
        tr(
          `${count} configuration ${count === 1 ? 'issue' : 'issues'} in ${shortPath(configPath)}.`,
          `Có ${count} vấn đề cấu hình trong ${shortPath(configPath)}.`,
        ),
        opts.snapshot.problems[0] ?? tr('Press Enter to inspect all issues.', 'Nhấn Enter để xem tất cả vấn đề.'),
      ],
    });
  }

  if (servers.length > 0) {
    for (const server of servers) {
      const staged = opts.justAdded.includes(server.name) && !server.enabled;
      const pending = opts.pendingServers.has(server.name);
      const badge = mcpStatusBadge(server, pending, tr);
      options.push({
        id: `server:${server.name}`,
        value: {kind: 'server', name: server.name},
        title: server.name,
        description: mcpServerDescription(server, staged, tr),
        current: badge.connected,
        footer: badge.text,
        footerTone: badge.tone,
        searchText: [server.transport, server.source, server.endpoint, server.installation.packageName]
          .filter(Boolean)
          .join(' '),
        detail: mcpServerDetailLines(server, configPath, {staged, compactHeight: opts.compactHeight}, tr),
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
      title: tr('Browse MCP registry', 'Khám phá danh mục MCP'),
      description: tr('Discover popular & official MCP servers', 'Khám phá các máy chủ MCP phổ biến và chính thức'),
      category: tr('Get started', 'Bắt đầu'),
      footer: 'Ctrl+B',
      footerTone: 'accent',
      detail: [
        tr(
          'Connect tools like GitHub, Figma, Playwright, or Postgres from the MCP directory.',
          'Kết nối các công cụ như GitHub, Figma, Playwright hoặc Postgres từ danh mục MCP.',
        ),
      ],
    },
    {
      id: 'smart:paste',
      value: {kind: 'paste'},
      title: tr('Paste JSON / URL', 'Dán JSON hoặc URL'),
      description: tr(
        'Paste npx/uvx command, URL, or mcpServers JSON snippet',
        'Dán lệnh npx/uvx, URL hoặc đoạn JSON mcpServers',
      ),
      category: tr('Get started', 'Bắt đầu'),
      footer: 'Ctrl+V',
      footerTone: 'accent',
      detail: [
        tr(
          'Tip: you can also paste JSON or a URL directly here without opening this screen first.',
          'Mẹo: Bạn có thể dán JSON hoặc URL trực tiếp vào đây.',
        ),
      ],
    },
    {
      id: 'smart:add-manual',
      value: {kind: 'add-manual'},
      title: tr('Add local or remote server', 'Thêm máy chủ cục bộ hoặc từ xa'),
      description: tr(
        'Configure an HTTP URL or stdio command step by step',
        'Thiết lập từng bước URL HTTP hoặc lệnh stdio',
      ),
      category: tr('Get started', 'Bắt đầu'),
      footer: 'Ctrl+A',
      footerTone: 'dim',
      detail: [
        tr(
          'Guided setup for online HTTP endpoints or local executables.',
          'Hướng dẫn thiết lập điểm cuối HTTP hoặc chương trình chạy cục bộ.',
        ),
      ],
    },
    {
      id: 'smart:import',
      value: {kind: 'import'},
      title:
        newImports > 0
          ? tr(
              `Import ${newImports} ${newImports === 1 ? 'server' : 'servers'} from ${appNames}`,
              `Nhập ${newImports} máy chủ từ ${appNames}`,
            )
          : tr('Import from Claude / Cursor / Codex', 'Nhập từ Claude, Cursor hoặc Codex'),
      description:
        newImports > 0
          ? tr(`Detected in ${appNames}`, `Phát hiện trong ${appNames}`)
          : tr(
              'Scan Claude, Cursor, VS Code, Codex, Gemini, and OpenCode settings',
              'Quét thiết lập của Claude, Cursor, VS Code, Codex, Gemini và OpenCode',
            ),
      category: tr('Get started', 'Bắt đầu'),
      footer: newImports > 0 ? tr(`${newImports} new`, `${newImports} mục mới`) : 'Ctrl+I',
      footerTone: newImports > 0 ? 'accent' : 'dim',
      detail: [
        newImports > 0
          ? tr(
              `Found ${newImports} new MCP ${newImports === 1 ? 'server' : 'servers'} ready to review & import.`,
              `Phát hiện ${newImports} máy chủ MCP mới có thể xem và nhập.`,
            )
          : tr(
              'Reads user MCP settings from other coding tools without executing anything.',
              'Chỉ đọc thiết lập MCP của người dùng từ các công cụ lập trình khác.',
            ),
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
        description:
          entry.description ||
          tr(
            `Install as '${suggestedServerName(entry.id, existingNames)}'`,
            `Cài với tên '${suggestedServerName(entry.id, existingNames)}'`,
          ),
        category: tr('Recommended MCP servers', 'Máy chủ MCP đề xuất'),
        footer: entry.registryListed ? tr('Registry', 'Danh mục chính thức') : tr('Popular', 'Phổ biến'),
        footerTone: 'dim',
        detail: catalogDetailLines(entry, undefined, existingNames, tr),
      });
    }
  }

  return options;
}

/** Build full-width 1-column options for the Import tab. */
export function buildImportOptions(
  sources: readonly McpImportSource[],
  tr: McpTranslate = englishMcpText,
): OpenDialogSelectOption<ImportOptionValue>[] {
  const visible = visibleImportSources([...sources]);
  const totalNew = importNewCountFromSources(visible);

  if (!visible.length) {
    return [
      {
        id: 'import:rescan',
        value: {kind: 'rescan'},
        title: tr('Scan apps on this computer again', 'Quét lại các ứng dụng trên máy này'),
        description: tr(
          'Re-check Claude, Cursor, VS Code, Codex, Gemini, and OpenCode',
          'Kiểm tra lại Claude, Cursor, VS Code, Codex, Gemini và OpenCode',
        ),
        category: tr('No external configs found', 'Chưa thấy cấu hình từ ứng dụng khác'),
        footer: 'Ctrl+R',
        footerTone: 'accent',
        detail: [
          tr(
            'Scans user-level MCP configuration files only. Repository files are never executed.',
            'Chỉ quét tệp cấu hình MCP cấp người dùng. Tệp trong kho mã sẽ không được chạy.',
          ),
        ],
      },
      {
        id: 'import:browse',
        value: {kind: 'browse'},
        title: tr('Browse MCP registry', 'Khám phá danh mục MCP'),
        description: tr('Discover popular & official MCP servers', 'Khám phá các máy chủ MCP phổ biến và chính thức'),
        category: tr('Other ways to add', 'Cách thêm khác'),
        footer: 'Ctrl+B',
        footerTone: 'dim',
      },
      {
        id: 'import:paste',
        value: {kind: 'paste'},
        title: tr('Paste JSON / URL', 'Dán JSON hoặc URL'),
        description: tr('Paste a URL, command, or mcpServers JSON snippet', 'Dán URL, lệnh hoặc đoạn JSON mcpServers'),
        category: tr('Other ways to add', 'Cách thêm khác'),
        footer: 'Ctrl+V',
        footerTone: 'dim',
      },
      {
        id: 'import:manual',
        value: {kind: 'add-manual'},
        title: tr('Add local or remote server', 'Thêm máy chủ cục bộ hoặc từ xa'),
        description: tr('Configure an HTTP URL or stdio command manually', 'Tự cấu hình URL HTTP hoặc lệnh stdio'),
        category: tr('Other ways to add', 'Cách thêm khác'),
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
          ? tr(
              `Review & Import ${totalNew} new ${totalNew === 1 ? 'server' : 'servers'}…`,
              `Kiểm tra và nhập ${totalNew} máy chủ mới…`,
            )
          : tr('Review detected configurations…', 'Kiểm tra các cấu hình đã phát hiện…'),
      description: tr(`From ${visible.map(s => s.label).join(', ')}`, `Từ ${visible.map(s => s.label).join(', ')}`),
      category: tr('Action', 'Thao tác'),
      footer: tr('Review →', 'Kiểm tra →'),
      footerTone: 'accent',
      detail: [
        totalNew > 0
          ? tr(
              `Select which of the ${totalNew} new MCP servers to import and review credentials before connecting.`,
              `Chọn máy chủ cần nhập trong ${totalNew} máy chủ MCP mới. Kiểm tra thông tin xác thực trước khi kết nối.`,
            )
          : tr(
              'All detected servers are already configured. Press Enter to inspect.',
              'Các máy chủ đã phát hiện đều có cấu hình. Nhấn Enter để xem.',
            ),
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
        category: tr('Detected apps', 'Ứng dụng đã phát hiện'),
        footer:
          count > 0
            ? tr(`${count} new`, `${count} mục mới`)
            : tr(`${source.candidates.length} configured`, `${source.candidates.length} đã cấu hình`),
        footerTone: count > 0 ? ('accent' as const) : ('dim' as const),
        searchText: `${source.label} ${source.path} ${names}`,
        detail: [
          `${source.label} · ${shortPath(source.path)}`,
          names
            ? tr(`Servers: ${names}`, `Máy chủ: ${names}`)
            : tr('No servers parsed from this file.', 'Không đọc được máy chủ nào từ tệp này.'),
          ...(source.problems.length ? [`⚠ ${source.problems[0]}`] : []),
        ],
      };
    }),
    {
      id: 'import:rescan',
      value: {kind: 'rescan'},
      title: tr('Scan apps again', 'Quét lại ứng dụng'),
      description: tr(
        'Refresh detected configurations from other apps',
        'Cập nhật cấu hình phát hiện từ ứng dụng khác',
      ),
      category: tr('Action', 'Thao tác'),
      footer: 'Ctrl+R',
      footerTone: 'dim',
    },
  ];
}

/** Build options for the Add Method picker (opened via Ctrl+A). */
export function buildAddMethodOptions(
  importNewCount: number,
  tr: McpTranslate = englishMcpText,
): OpenDialogSelectOption<AddMethodOptionValue>[] {
  return [
    {
      id: 'method:paste',
      value: 'paste',
      title: tr('Paste JSON, URL, or command…', 'Dán JSON, URL hoặc lệnh…'),
      description: tr(
        'Paste npx/uvx command, HTTP URL, or mcpServers JSON',
        'Dán lệnh npx/uvx, URL HTTP hoặc JSON mcpServers',
      ),
      footer: tr('Quickest', 'Nhanh nhất'),
      footerTone: 'accent',
      detail: [
        tr(
          'Cosmew parses the snippet, masks secrets automatically, and previews before saving.',
          'Cosmew đọc nội dung, tự động che thông tin bí mật và cho xem trước khi lưu.',
        ),
      ],
    },
    {
      id: 'method:http',
      value: 'http',
      title: tr('Online service (HTTP URL)', 'Dịch vụ trực tuyến (URL HTTP)'),
      description: tr(
        'Connect to a remote MCP endpoint over HTTP/HTTPS',
        'Kết nối điểm cuối MCP từ xa qua HTTP hoặc HTTPS',
      ),
      footer: 'HTTP',
      footerTone: 'dim',
      detail: [
        tr(
          'Prompts for URL and display name. Supports OAuth browser sign-in and keychain API keys.',
          'Nhập URL và tên hiển thị. Hỗ trợ OAuth qua trình duyệt và lưu khóa API trong kho khóa.',
        ),
      ],
    },
    {
      id: 'method:stdio',
      value: 'stdio',
      title: tr('Local command (stdio)', 'Lệnh cục bộ (stdio)'),
      description: tr('Run an MCP executable locally on this machine', 'Chạy chương trình MCP cục bộ trên máy này'),
      footer: 'stdio',
      footerTone: 'dim',
      detail: [
        tr(
          'Prompts for display name, executable command, and optional arguments.',
          'Nhập tên hiển thị, lệnh thực thi và tham số tùy chọn.',
        ),
      ],
    },
    {
      id: 'method:browse',
      value: 'browse',
      title: tr('Browse MCP registry', 'Khám phá danh mục MCP'),
      description: tr(
        'Search popular and official MCP directory servers',
        'Tìm máy chủ trong danh mục phổ biến và chính thức',
      ),
      footer: 'Ctrl+B',
      footerTone: 'dim',
    },
    {
      id: 'method:import',
      value: 'import',
      title: tr('Import from other apps', 'Nhập từ ứng dụng khác'),
      description: 'Claude, Cursor, VS Code, Codex, Gemini, OpenCode',
      footer: importNewCount > 0 ? tr(`${importNewCount} new`, `${importNewCount} mục mới`) : 'Ctrl+I',
      footerTone: importNewCount > 0 ? 'accent' : 'dim',
    },
  ];
}
