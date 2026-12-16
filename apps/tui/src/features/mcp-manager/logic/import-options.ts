import type {McpImportSource} from '@cosmew/sdk';
import {englishMcpText, type McpTranslate} from '../copy';
import {visibleImportSources} from '../setup';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {AddMethodOptionValue, ImportOptionValue} from '../types';
import {importNewCountFromSources} from './installed-options';
import {shortPath} from './studio-tabs';

/** Tạo các tùy chọn 1 cột toàn chiều rộng cho tab Import. */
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

/** Tạo các tùy chọn cho trình chọn phương thức thêm Add Method (mở bằng Ctrl+A). */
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
