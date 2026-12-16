import {
  containsRegisteredSecret,
  MAX_ATTACHMENT_BYTES,
  sniffMedia,
  validMedia,
  type Attachment,
  type MediaMime,
} from '@cosmew/contracts';

/** Giới hạn kích thước media cho payload không tin cậy từ tool, tài nguyên và prompt MCP (ADR 0121). */
export const MAX_MCP_ATTACHMENT_BYTES = Math.min(5 * 1024 * 1024, MAX_ATTACHMENT_BYTES);
export const MAX_MCP_ATTACHMENTS = 4;

export type McpMediaMime = MediaMime;

const ALLOWED_MIMES: ReadonlySet<string> = new Set<McpMediaMime>([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
]);

export function sniffMcpMedia(bytes: Uint8Array): McpMediaMime | null {
  return sniffMedia(bytes);
}

export function validMcpMedia(bytes: Uint8Array, mime: McpMediaMime): boolean {
  return validMedia(bytes, mime);
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}

export type McpMediaValidation =
  | {ok: true; attachment: Attachment; summary: string}
  | {ok: false; reason: 'unsupported' | 'invalid' | 'oversize' | 'secret'};

/**
 * Kiểm tra media base64 không tin cậy từ MCP server theo magic bytes, cấu trúc container tối thiểu,
 * giới hạn kích thước và redact bí mật đã đăng ký trước khi đính kèm cho model thị giác.
 */
export function validateMcpMediaAttachment(input: {
  data: unknown;
  mimeType?: unknown;
  name?: string;
  redact: (text: string) => string;
}): McpMediaValidation {
  const declared = typeof input.mimeType === 'string' ? input.mimeType.trim().toLowerCase() : undefined;
  if (declared && !ALLOWED_MIMES.has(declared)) return {ok: false, reason: 'unsupported'};
  if (typeof input.data !== 'string') return {ok: false, reason: 'invalid'};
  const clean = input.data.replace(/\s+/g, '');
  if (!clean.length) return {ok: false, reason: 'invalid'};
  const maxBase64Len = Math.ceil(MAX_MCP_ATTACHMENT_BYTES / 3) * 4;
  if (clean.length > maxBase64Len) return {ok: false, reason: 'oversize'};
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(clean)) {
    return {ok: false, reason: 'invalid'};
  }
  const bytes = Buffer.from(clean, 'base64');
  if (!bytes.length) return {ok: false, reason: 'invalid'};
  if (bytes.length > MAX_MCP_ATTACHMENT_BYTES) return {ok: false, reason: 'oversize'};
  const sniffed = sniffMcpMedia(bytes);
  if (!sniffed) return {ok: false, reason: declared ? 'invalid' : 'unsupported'};
  if (declared && declared !== sniffed) return {ok: false, reason: 'invalid'};
  if (!validMcpMedia(bytes, sniffed)) return {ok: false, reason: 'invalid'};
  if (containsRegisteredSecret(bytes, input.redact)) return {ok: false, reason: 'secret'};
  const fallbackName = sniffed === 'application/pdf' ? 'mcp-resource.pdf' : 'mcp-image';
  const safeName =
    (input.name ? input.redact(input.name) : fallbackName).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200) ||
    fallbackName;
  const kind = sniffed === 'application/pdf' ? 'PDF' : 'image';
  return {
    ok: true,
    attachment: {
      mime: sniffed,
      data: clean,
      name: safeName,
    },
    summary: `[Attached MCP ${kind} (${sniffed}, ${formatByteSize(bytes.length)})]`,
  };
}
