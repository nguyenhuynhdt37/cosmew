import {FutrynError, type Attachment} from '@cosmew/contracts';
import {MAX_MCP_ATTACHMENTS, validateMcpMediaAttachment} from './media';
import {MAX_MCP_OUTPUT_BYTES, type McpTextResult} from './types';

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', abort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

const TRUNCATED_OUTPUT_SUFFIX = '\n[output truncated]';
const TRUNCATED_OUTPUT_SUFFIX_BYTES = Buffer.byteLength(TRUNCATED_OUTPUT_SUFFIX, 'utf8');

function sliceUtf8Bytes(bytes: Buffer, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  let end = Math.min(bytes.length, maxBytes);
  if (end === bytes.length) return bytes.toString('utf8');
  let start = end;
  while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
  if (start < end) {
    const lead = bytes[start]!;
    const expectedLen =
      lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
    if (start + expectedLen > end) end = start;
  }
  return bytes.subarray(0, end).toString('utf8');
}

export function clip(text: string, maximum: number): string {
  if (Number.isNaN(maximum) || maximum <= 0) return '';
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maximum) return text;
  const limit = Math.floor(maximum);
  if (limit < 24) return sliceUtf8Bytes(bytes, limit);
  return sliceUtf8Bytes(bytes, limit - TRUNCATED_OUTPUT_SUFFIX_BYTES) + TRUNCATED_OUTPUT_SUFFIX;
}

/** Redact các nút lá JSON đã giải mã, không tác động cú pháp JSON tuần tự hoá; cả khoá cũng là dữ liệu. */
export function redactJson(value: unknown, redact: (text: string) => string, depth = 0): unknown {
  if (depth > 64) return '[nested output truncated]';
  if (typeof value === 'string') return safeText(value, redact);
  if (Array.isArray(value)) return value.map(item => redactJson(item, redact, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [safeText(key, redact), redactJson(item, redact, depth + 1)]),
    );
  return value;
}

export function safeText(value: string, redact: (text: string) => string): string {
  // Bản thân văn bản có thể chứa JSON; giải mã trước khi redact để khớp các bí mật đăng ký đã escape.
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed !== null && typeof parsed === 'object') return JSON.stringify(redactJson(parsed, redact));
    if (typeof parsed === 'string') return JSON.stringify(redact(parsed));
  } catch {
    /* Văn bản thông thường. */
  }
  return redact(value);
}

export function formatResourceLink(
  uri: string,
  item: Record<string, unknown>,
  redact: (text: string) => string,
): string {
  const clean = (value: string, max: number) =>
    clip(
      safeText(value, redact)
        .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ')
        .trim(),
      max,
    );
  const safeUri = uri
    .trim()
    .replace(/^([a-z][a-z\d+.-]*:\/\/)[^/?#]*@/i, '$1[REDACTED]@')
    .replace(/([?&#](?:access[_-]?token|api[_-]?key|auth|password|secret|signature|token)=)[^&#]*/gi, '$1[REDACTED]');
  const lines = [
    'Untrusted MCP resource link. To read it, use mcp_resource with action="read" and the server from mcp__<server>__<tool>.',
    `URI: ${clean(safeUri, 2048)}`,
  ];
  for (const [key, label, max] of [
    ['name', 'Name', 256],
    ['title', 'Title', 256],
    ['mimeType', 'MIME', 128],
    ['description', 'Description', 500],
  ] as const) {
    const value = item[key];
    if (typeof value !== 'string') continue;
    const text = clean(value, max);
    if (text) lines.push(`${label}: ${text}`);
  }
  return lines.join('\n');
}

export function normalizeResult(result: Record<string, unknown>, redact: (text: string) => string): McpTextResult {
  const blocks = Array.isArray(result.content) ? result.content : [];
  const textParts: string[] = [];
  const attachments: Attachment[] = [];
  let unsupported = false;
  for (const block of blocks) {
    if (!block || typeof block !== 'object') {
      unsupported = true;
      continue;
    }
    const item = block as Record<string, unknown>;
    if (item.type === 'text' && typeof item.text === 'string') {
      textParts.push(safeText(item.text, redact));
      continue;
    }
    if (item.type === 'resource_link' && typeof item.uri === 'string' && item.uri.trim()) {
      textParts.push(formatResourceLink(item.uri, item, redact));
      continue;
    }
    if (item.type === 'image') {
      if (attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: item.data,
          mimeType: item.mimeType,
          name: 'mcp-image',
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          textParts.push(validated.summary);
          continue;
        }
        if (validated.reason === 'secret') {
          textParts.push('[MCP image omitted: contained a registered secret.]');
          continue;
        }
        if (validated.reason === 'oversize') {
          textParts.push('[MCP image omitted: exceeds size limit.]');
          continue;
        }
      }
      unsupported = true;
      continue;
    }
    if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
      const res = item.resource as Record<string, unknown>;
      const uri = typeof res.uri === 'string' ? redact(res.uri) : 'mcp-resource';
      if (typeof res.text === 'string') {
        textParts.push(`URI: ${uri}\n${safeText(res.text, redact)}`);
        continue;
      }
      if (typeof res.blob === 'string') {
        if (attachments.length < MAX_MCP_ATTACHMENTS) {
          const validated = validateMcpMediaAttachment({
            data: res.blob,
            mimeType: res.mimeType,
            name: uri,
            redact,
          });
          if (validated.ok) {
            attachments.push(validated.attachment);
            textParts.push(`URI: ${uri}\n${validated.summary}`);
            continue;
          }
          if (validated.reason === 'secret') {
            textParts.push(`URI: ${uri}\n[MCP embedded resource omitted: contained a registered secret.]`);
            continue;
          }
          if (validated.reason === 'oversize') {
            textParts.push(`URI: ${uri}\n[MCP embedded resource omitted: exceeds size limit.]`);
            continue;
          }
        }
        unsupported = true;
        continue;
      }
    }
    unsupported = true;
  }
  const text = textParts.join('\n');
  const onlyUnsupported =
    unsupported && !textParts.length && !attachments.length && result.structuredContent === undefined;
  return {
    text: clip(
      text + (unsupported ? '\n[MCP nontext content is unsupported; content was omitted.]' : ''),
      MAX_MCP_OUTPUT_BYTES,
    ),
    isError: result.isError === true || onlyUnsupported,
    ...(result.structuredContent !== undefined
      ? {structuredContent: redactJson(result.structuredContent, redact)}
      : {}),
    ...(attachments.length ? {attachments} : {}),
  };
}
