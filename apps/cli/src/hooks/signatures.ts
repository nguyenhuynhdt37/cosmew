import type {HookEventName, HookHandlerDefinition} from '@cosmew/contracts';
import {readBoundedFile} from '../shared/read-bounded-file';

export const MAX_HOOK_IMPORT_FILE_BYTES = 256 * 1024;
const MAX_SUMMARY_CHARS = 160;

/** Đọc tệp thường có giới hạn dung lượng và từ chối symlink ở thành phần cuối hoặc hoán đổi TOCTOU. */
export function readBoundedHookFile(path: string, limit = MAX_HOOK_IMPORT_FILE_BYTES): string {
  return readBoundedFile(path, limit);
}

/** Định dạng bản tóm tắt một dòng ngắn gọn cho định nghĩa hook handler đã kiểm tra hợp lệ. */
export function summarizeHookDefinition(definition: HookHandlerDefinition): string {
  const raw =
    definition.type === 'mcp_tool'
      ? `mcp__${definition.server}__${definition.tool}`
      : definition.type === 'http'
        ? definition.url
        : definition.type === 'prompt' || definition.type === 'agent'
          ? definition.prompt.replace(/\s+/g, ' ').trim()
          : definition.command.replace(/\s+/g, ' ').trim();
  return raw.length > MAX_SUMMARY_CHARS ? raw.slice(0, MAX_SUMMARY_CHARS - 3) + '...' : raw;
}

/** Chữ ký chống trùng lặp tất định dựa trên event, matcher, loại handler và payload đích. */
export function hookSignature(item: {
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
}): string {
  const matcher = item.matcher?.trim() || '';
  const def = item.definition;
  if (def.type === 'command') {
    return JSON.stringify([item.event, matcher, def.type, def.command.trim(), def.commandWindows?.trim() ?? '']);
  }
  if (def.type === 'http') {
    return JSON.stringify([item.event, matcher, def.type, def.url.trim()]);
  }
  if (def.type === 'mcp_tool') {
    return JSON.stringify([item.event, matcher, def.type, def.server, def.tool]);
  }
  return JSON.stringify([
    item.event,
    matcher,
    def.type,
    def.prompt.replace(/\s+/g, ' ').trim(),
    def.model?.trim() ?? '',
  ]);
}
