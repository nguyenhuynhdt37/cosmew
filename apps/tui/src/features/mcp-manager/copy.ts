export type McpTranslate = (en: string, vi: string) => string;

/** Giữ nguyên đầu ra tiếng Anh hiện có khi định dạng bên ngoài khung giao diện đã bản địa hóa. */
export const englishMcpText: McpTranslate = en => en;

const MANAGER_MESSAGES: ReadonlyMap<string, string> = new Map([
  [
    'Server added. Connection and authentication are shown separately.',
    'Đã thêm máy chủ. Trạng thái kết nối và xác thực được hiển thị ở các mục riêng.',
  ],
  [
    'Server updated. Connection and authentication are shown separately.',
    'Đã cập nhật máy chủ. Trạng thái kết nối và xác thực được hiển thị ở các mục riêng.',
  ],
  [
    'Pinned package installed with lifecycle scripts disabled.',
    'Đã cài phiên bản gói cố định và tắt các tập lệnh vòng đời.',
  ],
  ['Plugin MCP configuration values saved securely.', 'Đã lưu an toàn giá trị cấu hình MCP của plugin.'],
  ['MCP configuration values saved.', 'Đã lưu giá trị cấu hình MCP.'],
  ['Invalid server entry removed.', 'Đã gỡ mục máy chủ không hợp lệ.'],
  [
    'Server removed. Data kept by the remote service was not deleted.',
    'Đã gỡ máy chủ. Dữ liệu ở dịch vụ từ xa vẫn được giữ.',
  ],
  ['Server removed.', 'Đã gỡ máy chủ.'],
  ['Stored bearer credential cleared.', 'Đã xóa thông tin xác thực bearer đã lưu.'],
  ['Bearer credential saved securely.', 'Đã lưu an toàn thông tin xác thực bearer.'],
  ['Sign-in completed.', 'Đã đăng nhập.'],
  [
    'Local credentials cleared and remote access revoked.',
    'Đã xóa thông tin xác thực trên máy này và thu hồi quyền truy cập từ xa.',
  ],
  [
    'Local credentials cleared. Remote revocation was not confirmed.',
    'Đã xóa thông tin xác thực trên máy này. Chưa xác nhận được việc thu hồi quyền truy cập từ xa.',
  ],
  ['Connection checked. Inspect status and diagnostics.', 'Đã kiểm tra kết nối. Xem trạng thái và chẩn đoán.'],
  ['MCP user configuration could not be read.', 'Không đọc được cấu hình MCP cấp người dùng.'],
]);

export function mcpManagerMessage(message: string, tr: McpTranslate): string {
  const known = MANAGER_MESSAGES.get(message);
  if (known) return tr(message, known);
  const updated = /^Updated (.+) \((.+)\) from (.+) to (.+)\.$/.exec(message);
  if (updated) return tr(message, `Đã cập nhật ${updated[1]} (${updated[2]}) từ ${updated[3]} lên ${updated[4]}.`);
  const restored = /^Rolled back (.+) \((.+)\) to (.+)\.$/.exec(message);
  if (restored) return tr(message, `Đã khôi phục ${restored[1]} (${restored[2]}) về ${restored[3]}.`);
  return message;
}
