import type {PermissionPromptRequest} from '@cosmew/contracts';
import {isNoSandboxCommand, type PermissionChoice} from './logic';

const titles: Record<string, string> = {
  'Read file': 'Đọc tệp',
  'Format edited file': 'Định dạng tệp đã sửa',
  'Bash command': 'Lệnh Bash',
  'Create file': 'Tạo tệp',
  'Write file': 'Ghi tệp',
  'Edit file': 'Sửa tệp',
  'Generate image': 'Tạo ảnh',
  'MCP tool': 'Công cụ MCP',
  'Web Search': 'Tìm kiếm trên web',
  Fetch: 'Tải nội dung',
  'Network access': 'Truy cập mạng',
  'Trust settings': 'Tin cậy cấu hình',
};

export function vietnamesePermissionTitle(title: string): string {
  return Object.hasOwn(titles, title) ? titles[title]! : title;
}

export function vietnamesePermissionQuestion(request: PermissionPromptRequest, title: string): string {
  if (title === 'Generate image') return `Bạn có muốn tạo ảnh này vào ${request.target} không?`;
  if (title === 'Create file') return `Bạn có muốn tạo ${request.target} không?`;
  if (title === 'Edit file' || title === 'Write file') return `Bạn có muốn sửa ${request.target} không?`;
  return 'Bạn có muốn tiếp tục không?';
}

export const acceptEditsCopy = {
  prefix: 'Có, chuyển sang ',
  mode: 'tự duyệt các thao tác sửa tệp và lệnh tệp thông dụng',
  session: ' trong phiên này ',
};

/** Labels describe the decision chosen by its existing ID. */
export function vietnamesePermissionChoice(
  choice: PermissionChoice,
  request: PermissionPromptRequest,
  terse: boolean,
): string {
  const trust = request.capability === 'settings.trust';
  switch (choice.id) {
    case 'once':
      return 'Cho phép lần này';
    case 'acceptEdits':
      return terse
        ? 'Tự duyệt sửa tệp (phiên này)'
        : `${acceptEditsCopy.prefix}${acceptEditsCopy.mode}${acceptEditsCopy.session}(shift+tab)`;
    case 'session':
      if (trust) return terse ? 'Tin cậy trong phiên này' : 'Tin cậy nội dung này trong phiên hiện tại';
      if (isNoSandboxCommand(request))
        return terse ? 'Cho phép cả phiên (không sandbox)' : 'Cho phép phạm vi này cả phiên (không có sandbox)';
      return terse ? 'Cho phép trong phiên này' : 'Cho phép phạm vi này trong cả phiên';
    case 'always':
      if (trust) return terse ? 'Luôn tin cậy nội dung này' : 'Luôn tin cậy nội dung này (theo mã băm)';
      if (request.alwaysRule?.startsWith('domain:')) return 'Luôn cho phép tên miền này';
      return terse ? 'Luôn cho phép (lưu quy tắc)' : 'Cho phép và lưu quy tắc vào cấu hình dự án';
    case 'deny':
      return trust ? 'Không, bỏ qua tệp cấu hình này' : 'Từ chối';
  }
}
