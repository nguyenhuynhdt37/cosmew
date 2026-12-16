import type {McpCatalogItem, McpImportSource, McpManagerSnapshot} from '@cosmew/sdk';
import {englishMcpText, type McpTranslate} from '../copy';
import {visibleImportSources} from '../setup';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {mcpServerDescription, mcpServerDetailLines, mcpStatusBadge} from '../presentation';
import {suggestedServerName} from '../presentation-actions';
import type {InstalledOptionValue} from '../types';
import {catalogDetailLines} from './catalog-helpers';
import {shortPath} from './studio-tabs';

export function importNewCountFromSources(sources: readonly McpImportSource[]): number {
  return sources.reduce(
    (sum, source) => sum + source.candidates.filter(candidate => !candidate.alreadyConfigured).length,
    0,
  );
}

/** Tạo tùy chọn 1 cột toàn chiều rộng cho view gốc Installed (kèm Smart Defaults khi có 0 máy chủ). */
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

  // Mặc định thông minh Smart Default khi chưa cấu hình máy chủ nào — không để khoảng trống rỗng.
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
