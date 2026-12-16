import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {GetPromptResultSchema, ReadResourceResultSchema, ResultSchema} from '@modelcontextprotocol/sdk/types.js';
import {FutrynError, type Attachment} from '@cosmew/contracts';
import {isMcpMethodNotFound} from './discovery';
import {MAX_MCP_ATTACHMENTS, validateMcpMediaAttachment} from './media';
import {clip, safeText} from './result-normalizer';
import {MAX_MCP_OUTPUT_BYTES, type McpPromptGetResult, type McpResourceReadResult} from './types';

/** Đọc một tài nguyên MCP server hoàn toàn qua MCP JSON-RPC; ảnh/PDF hợp lệ thành đính kèm, blob nhị phân khác bị bỏ qua. */
export async function readRemoteResource(
  client: Client,
  uri: string,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
): Promise<string | McpResourceReadResult> {
  if (!uri.trim() || uri.length > 2048 || /[\x00-\x1f\x7f]/.test(uri)) throw new FutrynError('INVALID_INPUT');
  let raw: Record<string, unknown>;
  try {
    raw = await client.request({method: 'resources/read', params: {uri}}, ResultSchema, {timeout, signal});
  } catch (error) {
    if (
      isMcpMethodNotFound(error) ||
      (error && typeof error === 'object' && (error as {code?: unknown}).code === -32002)
    )
      throw new FutrynError('NOT_FOUND');
    throw error;
  }
  const parsed = ReadResourceResultSchema.safeParse(raw);
  if (!parsed.success) throw new FutrynError('PROTOCOL');
  const sections: string[] = [];
  const attachments: Attachment[] = [];
  for (const item of parsed.data.contents) {
    const headerParts = [`URI: ${redact(item.uri)}`];
    if (item.mimeType) headerParts.push(`MIME: ${redact(item.mimeType)}`);
    const header = headerParts.join(' | ');
    if ('text' in item && typeof item.text === 'string') {
      sections.push(`${header}\n${safeText(item.text, redact)}`);
    } else if ('blob' in item && typeof item.blob === 'string') {
      const mime = item.mimeType ? redact(item.mimeType) : 'application/octet-stream';
      if (attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: item.blob,
          mimeType: item.mimeType,
          name: item.uri,
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          sections.push(`${header}\n${validated.summary}`);
          continue;
        }
        if (validated.reason === 'secret') {
          sections.push(`${header}\n[MCP binary resource content (${mime}) omitted: contained a registered secret.]`);
          continue;
        }
        if (validated.reason === 'oversize') {
          sections.push(`${header}\n[MCP binary resource content (${mime}) omitted: exceeds size limit.]`);
          continue;
        }
      }
      sections.push(`${header}\n[MCP binary resource content (${mime}) is unsupported; content was omitted.]`);
    }
  }
  const text = sections.length
    ? clip(sections.join('\n\n---\n\n'), MAX_MCP_OUTPUT_BYTES)
    : '[MCP resource returned no content.]';
  return attachments.length ? {text, attachments} : text;
}

/** Mở rộng một prompt MCP server qua `prompts/get`; nội dung được redact, giới hạn kích thước và coi là dữ liệu không tin cậy. */
export async function getRemotePrompt(
  client: Client,
  name: string,
  args: Record<string, string>,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
): Promise<McpPromptGetResult> {
  if (!name.trim() || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) throw new FutrynError('INVALID_INPUT');
  let raw: Record<string, unknown>;
  try {
    raw = await client.request(
      {method: 'prompts/get', params: {name, ...(Object.keys(args).length ? {arguments: args} : {})}},
      ResultSchema,
      {timeout, signal},
    );
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
    if (isMcpMethodNotFound(error) || code === -32002) throw new FutrynError('NOT_FOUND');
    if (code === -32602) throw new FutrynError('INVALID_INPUT');
    throw error;
  }
  const parsed = GetPromptResultSchema.safeParse(raw);
  if (!parsed.success) throw new FutrynError('PROTOCOL');
  const parts: string[] = [];
  const attachments: Attachment[] = [];
  for (const message of parsed.data.messages) {
    const content = message.content;
    const rolePrefix = parsed.data.messages.length > 1 ? `[${message.role}] ` : '';
    if (content.type === 'text') {
      parts.push(`${rolePrefix}${safeText(content.text, redact)}`);
    } else if (content.type === 'image') {
      if (attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: content.data,
          mimeType: content.mimeType,
          name: `${name}-image`,
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          parts.push(`${rolePrefix}${validated.summary}`);
          continue;
        }
        if (validated.reason === 'secret') {
          parts.push(`${rolePrefix}[MCP prompt image omitted: contained a registered secret.]`);
          continue;
        }
      }
      parts.push(`${rolePrefix}[MCP prompt image content is unsupported or invalid; omitted.]`);
    } else if (content.type === 'resource') {
      const resource = content.resource;
      if ('text' in resource && typeof resource.text === 'string') {
        parts.push(`${rolePrefix}Resource ${redact(resource.uri)}:\n${safeText(resource.text, redact)}`);
      } else if ('blob' in resource && typeof resource.blob === 'string' && attachments.length < MAX_MCP_ATTACHMENTS) {
        const validated = validateMcpMediaAttachment({
          data: resource.blob,
          mimeType: resource.mimeType,
          name: resource.uri,
          redact,
        });
        if (validated.ok) {
          attachments.push(validated.attachment);
          parts.push(`${rolePrefix}Resource ${redact(resource.uri)}: ${validated.summary}`);
          continue;
        }
        parts.push(`${rolePrefix}[MCP prompt binary resource omitted.]`);
      } else {
        parts.push(`${rolePrefix}[MCP prompt binary resource omitted.]`);
      }
    } else {
      parts.push(`${rolePrefix}[MCP prompt nontext content omitted.]`);
    }
  }
  const text = clip(parts.join('\n\n').trim() || '[MCP prompt returned no content.]', MAX_MCP_OUTPUT_BYTES);
  const description = parsed.data.description ? clip(redact(parsed.data.description), 500) : undefined;
  return {
    ...(description ? {description} : {}),
    text,
    ...(attachments.length ? {attachments} : {}),
  };
}
