import type {PluginDoctorCheck} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';

const knownSummaries: ReadonlyMap<string, string> = new Map([
  ['Plugin manifest or directory layout failed validation.', 'Tệp manifest hoặc cấu trúc thư mục plugin không hợp lệ.'],
  [
    'Plugin content changed since trust approval; hooks/MCP/LSP are paused until re-trusted.',
    'Nội dung plugin đã đổi. Hook, MCP và LSP tạm dừng cho đến khi được duyệt lại.',
  ],
  [
    'Executable capabilities (hooks/MCP/LSP) require SHA-256 trust approval.',
    'Các chức năng thực thi (Hook, MCP và LSP) cần được duyệt bằng mã băm SHA-256.',
  ],
  ['SHA-256 execution trust approved.', 'Đã duyệt quyền thực thi bằng mã băm SHA-256.'],
  ['Text-only plugin (no executable capabilities).', 'Plugin chỉ có nội dung văn bản, không chạy mã.'],
  [
    'Plugin contains no discoverable skills, commands, agents, hooks, MCP, or LSP assets.',
    'Không tìm thấy kỹ năng, lệnh, tác nhân, hook, MCP hoặc LSP trong plugin.',
  ],
]);

// A remote host can still supply older or custom copy. Preserve any unfamiliar diagnostic.
const summaryPatterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Manifest valid with (\d+) diagnostics?\.$/, 'Tệp manifest hợp lệ, có $1 mục chẩn đoán.'],
  [/^Manifest valid \((.*)\)\.$/, 'Tệp manifest hợp lệ ($1).'],
  [/^Hook (.+) has an empty or unparseable command\.$/, 'Hook $1 có lệnh trống hoặc không đọc được.'],
  [/^Hook (.+): executable ("[^"]+") not found in PATH\.$/, 'Hook $1: không tìm thấy chương trình $2 trong PATH.'],
  [/^All (\d+) hook executables? available\.$/, 'Có đủ chương trình thực thi cho $1 hook.'],
  [
    /^MCP server ("[^"]+") is inactive because plugin is disabled\.$/,
    'Máy chủ MCP $1 chưa hoạt động vì plugin đang tắt.',
  ],
  [
    /^MCP server ("[^"]+") is paused awaiting SHA-256 trust approval\.$/,
    'Máy chủ MCP $1 tạm dừng để chờ duyệt mã băm SHA-256.',
  ],
  [/^MCP server ("[^"]+") is not currently loaded in MCP manager\.$/, 'Trình quản lý MCP chưa nạp máy chủ $1.'],
  [
    /^MCP server ("[^"]+") is missing required env\/headers: (.+)\.$/,
    'Máy chủ MCP $1 thiếu biến môi trường hoặc tiêu đề HTTP bắt buộc: $2.',
  ],
  [/^MCP server ("[^"]+") requires authentication\.$/, 'Máy chủ MCP $1 yêu cầu xác thực.'],
  [/^MCP server ("[^"]+") failed to connect\.$/, 'Không kết nối được với máy chủ MCP $1.'],
  [/^MCP server ("[^"]+") is disabled\.$/, 'Máy chủ MCP $1 đang tắt.'],
  [/^MCP server ("[^"]+") configured\.$/, 'Đã cấu hình máy chủ MCP $1.'],
  [/^LSP server ("[^"]+") does not specify a command\.$/, 'Máy chủ LSP $1 thiếu lệnh khởi chạy.'],
  [
    /^LSP server ("[^"]+"): executable ("[^"]+") not found in PATH\.$/,
    'Máy chủ LSP $1: không tìm thấy chương trình $2 trong PATH.',
  ],
  [/^LSP server ("[^"]+"): executable ("[^"]+") available\.$/, 'Máy chủ LSP $1: chương trình $2 đã sẵn sàng.'],
  [/^Plugin exposes (\d+) assets?\.$/, 'Plugin cung cấp $1 thành phần.'],
];

const connections: Readonly<Record<string, string>> = {
  connected: 'đã kết nối',
  connecting: 'đang kết nối',
  reconnecting: 'đang kết nối lại',
  stopped: 'đã dừng',
};

export function formatPluginDoctorCheck(check: PluginDoctorCheck, language: UiLanguage): string {
  if (language !== 'vi') return check.summary;
  const summary = check.summary;
  const exact = knownSummaries.get(summary);
  if (exact) return exact;
  const connection = /^MCP server ("[^"]+") is (\S+) \((\d+) tools?\)\.$/.exec(summary);
  if (connection) {
    const [, name, state, count] = connection;
    return `Máy chủ MCP ${name} ${connections[state!] ?? state} (${count} công cụ).`;
  }
  for (const [pattern, translation] of summaryPatterns) {
    if (pattern.test(summary)) return summary.replace(pattern, translation);
  }
  return summary;
}
