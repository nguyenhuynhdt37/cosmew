import type {PermissionMode, PermissionPromptRequest, PermissionResolutionScope} from '@cosmew/contracts';
/** `acceptEdits` tương ứng "chuyển sang tự duyệt chỉnh sửa cho phiên này" của Claude Code: duyệt một lần rồi đổi chế độ. */
export type PermissionChoiceId = PermissionResolutionScope | 'acceptEdits';
export interface PermissionChoice {
  id: PermissionChoiceId;
  label: string;
  key: string;
  description?: string;
}
export const ACCEPT_EDITS_LABEL =
  'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)';
/** Hộp thoại Edit/Write (không phải nâng quyền chỉ áp dụng một lần) có thể gợi ý chuyển chế độ từ `default`. */
export function offersAcceptEdits(request: PermissionPromptRequest, mode?: PermissionMode): boolean {
  return mode === 'default' && request.capability === 'fs.write' && request.decisions.includes('once');
}
export function isNoSandboxCommand(request: PermissionPromptRequest): boolean {
  return request.commandSandbox === 'escape' || request.commandSandbox === 'excluded';
}
/** Chỉ đánh số các quyết định mà SDK thực sự cung cấp; nhãn không bao giờ mở rộng phạm vi của chúng. */
export function permissionChoices(request: PermissionPromptRequest, mode?: PermissionMode) {
  const choices: PermissionChoice[] = [];
  const trust = request.capability === 'settings.trust';
  const network = request.capability === 'network.connect' && !!request.alwaysRule?.startsWith('domain:');
  const noSandbox = isNoSandboxCommand(request);
  if (request.decisions.includes('once')) choices.push({id: 'once', key: '', label: 'Yes'});
  if (offersAcceptEdits(request, mode)) choices.push({id: 'acceptEdits', key: '', label: ACCEPT_EDITS_LABEL});
  if (request.decisions.includes('session')) {
    const base = trust
      ? 'Yes, trust this content during this session'
      : 'Yes, and don’t ask again for this scope during this session';
    choices.push({
      id: 'session',
      key: '',
      label: noSandbox ? `${base} (NO SANDBOX)` : base,
    });
  }
  if (
    request.decisions.includes('always') &&
    (request.capability !== 'process.execute' || !isEscalation(request)) &&
    (request.alwaysRule || trust)
  )
    choices.push({
      id: 'always',
      key: '',
      label: trust
        ? 'Yes, always trust this content (by hash)'
        : network
          ? 'Yes, always allow this domain'
          : 'Yes, and save this rule in project settings',
      description: trust
        ? 'Ask again when the file changes'
        : network
          ? `sandbox.network.allowedDomains: ${request.alwaysRule!.slice(7)}`
          : `Allow: ${request.alwaysRule}`,
    });
  choices.push({id: 'deny', key: '', label: trust ? 'No, skip this settings file' : 'No'});
  return choices.map((choice, index) => ({...choice, key: String(index + 1)}));
}
export function isEscalation(request: PermissionPromptRequest): boolean {
  if (request.commandSandbox !== undefined) return isNoSandboxCommand(request);
  // Các caller cũ và prompt nhập liệu terminal có thể vẫn dùng chuỗi hiển thị.
  return /NO SANDBOX|dangerouslyDisableSandbox|WITHOUT (?:the )?sandbox/i.test(`${request.action} ${request.reason}`);
}
export function permissionChoiceLabel(
  choice: PermissionChoice,
  request: PermissionPromptRequest,
  terse: boolean,
): string {
  if (!terse) return choice.label;
  if (request.capability === 'settings.trust' && choice.id === 'session') return 'Yes, trust for this session';
  if (request.capability === 'settings.trust' && choice.id === 'always') return 'Yes, always trust this content';
  if (request.alwaysRule?.startsWith('domain:') && choice.id === 'always') return 'Yes, always allow this domain';
  if (choice.id === 'session' && isNoSandboxCommand(request)) return 'Yes, this session (NO SANDBOX)';
  return COMPACT_LABELS[choice.id] ?? choice.label;
}
/** Thao tác ghi có diff bắt đầu từ `/dev/null` sẽ tạo tệp mới. */
export function createsFile(request: PermissionPromptRequest): boolean {
  return /^--- \/dev\/null$/m.test(request.diffPreview ?? '');
}
export function permissionTitle(request: PermissionPromptRequest, toolName = request.action): string {
  if (request.capability === 'fs.read') return 'Read file';
  if (request.capability === 'process.execute')
    return request.action === 'Format edited file' ? request.action : 'Bash command';
  if (
    request.capability === 'fs.write' &&
    (request.action.startsWith('Generate image') || toolName === 'generate_image')
  )
    return 'Generate image';
  if (/apply_patch|\bedit\b|\bwrite\b/.test(toolName) || request.capability === 'fs.write') {
    if (createsFile(request)) return 'Create file';
    return /\bwrite\b/.test(toolName) ? 'Write file' : 'Edit file';
  }
  if (/mcp__/i.test(toolName) || request.capability === 'mcp.call') return 'MCP tool';
  if (/web_search/i.test(toolName) || request.capability === 'network.search') return 'Web Search';
  if (/fetch/i.test(toolName)) return 'Fetch';
  if (request.capability === 'network.connect') return 'Network access';
  if (request.capability === 'settings.trust') return 'Trust settings';
  return toolName;
}
/** Dòng câu hỏi dưới phần nội dung: `Do you want to make this edit to a.txt?` / `Do you want to proceed?`. */
export function permissionQuestion(request: PermissionPromptRequest, title: string): string {
  if (title === 'Generate image') return `Do you want to generate this image to ${request.target}?`;
  if (title === 'Create file') return `Do you want to create ${request.target}?`;
  if (title === 'Edit file' || title === 'Write file') return `Do you want to make this edit to ${request.target}?`;
  return 'Do you want to proceed?';
}

export function previewTarget(target: string, maxLines: number): string {
  const lines = target.split('\n');
  const room = Math.max(1, Math.floor(maxLines));
  if (lines.length <= room) return target;
  return `${lines.slice(0, room).join('\n')}\n… ${lines.length - room} more lines`;
}
/** Cách diễn đạt một dòng cho terminal thấp: mọi lựa chọn vẫn giữ đúng phạm vi và nằm gọn trên màn hình. */
export const COMPACT_LABELS: Partial<Record<PermissionChoiceId, string>> = {
  acceptEdits: 'Yes, auto-approve edits (session)',
  session: 'Yes, for this session',
  always: 'Yes, always (save rule)',
};
