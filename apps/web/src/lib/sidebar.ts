const page = (slug: string, label: string, vi: string) => ({
  slug: `docs/${slug}`,
  label,
  translations: {vi},
});

export const DOCS_SIDEBAR = [
  {
    label: 'Start',
    translations: {vi: 'Bắt đầu'},
    items: [
      page('overview', 'Overview', 'Tổng quan'),
      page('getting-started', 'Install', 'Cài đặt'),
      page('quickstart', 'Quickstart', 'Phiên làm việc đầu tiên'),
      page('concepts', 'Concepts', 'Khái niệm cơ bản'),
    ],
  },
  {
    label: 'Using Cosmew',
    translations: {vi: 'Sử dụng Cosmew'},
    items: [
      page('terminal-ui', 'Terminal UI', 'Giao diện terminal'),
      page('sessions', 'Sessions & history', 'Phiên và lịch sử'),
      page('background-tasks', 'Background tasks & subagents', 'Tác vụ nền và trợ lý phụ'),
      page('commands-and-shortcuts', 'Slash commands', 'Lệnh dấu gạch chéo'),
      page('keyboard-shortcuts', 'Keyboard shortcuts', 'Phím tắt'),
      page('settings', 'Settings', 'Thiết lập'),
      page('models-and-effort', 'Models & effort', 'Mô hình và mức suy luận'),
      page('context-and-compaction', 'Context & compaction', 'Ngữ cảnh và nén lịch sử'),
      page('checkpoints', 'Checkpoints, undo & rewind', 'Điểm lưu, hoàn tác và quay lại'),
    ],
  },
  {
    label: 'Providers',
    translations: {vi: 'Nhà cung cấp'},
    items: [
      page('providers-and-auth', 'Providers & authentication', 'Nhà cung cấp và xác thực'),
      page('model-catalog', 'Model catalog', 'Danh mục mô hình'),
    ],
  },
  {
    label: 'Safety',
    translations: {vi: 'An toàn'},
    items: [
      page('permissions-and-sandbox', 'Permissions', 'Phân quyền'),
      page('sandbox', 'Sandbox', 'Sandbox'),
      page('security-and-trust', 'Security & trust', 'Bảo mật và độ tin cậy'),
      page('hooks', 'Hooks', 'Hook vòng đời'),
    ],
  },
  {
    label: 'Extend',
    translations: {vi: 'Mở rộng'},
    items: [
      page('mcp-and-subagents', 'MCP', 'MCP'),
      page('skills', 'Skills', 'Kỹ năng'),
      page('plugins', 'Plugins & marketplaces', 'Plugin và kho tiện ích'),
      page('custom-agents', 'Custom agents', 'Trợ lý tùy chỉnh'),
      page('memory', 'Memory', 'Bộ nhớ'),
    ],
  },
  {
    label: 'Automate',
    translations: {vi: 'Tự động hóa'},
    items: [
      page('cli-and-automation', 'cosmew exec', 'cosmew exec'),
      page('web-companion', 'Web companion', 'Giao diện web cục bộ'),
      page('acp', 'ACP', 'ACP'),
      page('ci', 'CI usage', 'Sử dụng trong CI'),
    ],
  },
  {
    label: 'Reference',
    translations: {vi: 'Tra cứu'},
    items: [
      page('tools', 'Tool reference', 'Danh mục công cụ'),
      page('configuration', 'Configuration reference', 'Tệp và biến cấu hình'),
      page('cli', 'CLI reference', 'Tra cứu CLI'),
      page('contracts', 'Contracts & versioning', 'Hợp đồng và phiên bản'),
      page('architecture', 'Architecture', 'Kiến trúc'),
      page('troubleshooting', 'Troubleshooting & FAQ', 'Khắc phục sự cố'),
      page('changelog', 'Changelog & releases', 'Nhật ký và bản phát hành'),
      page('roadmap', 'Roadmap', 'Lộ trình'),
    ],
  },
];
