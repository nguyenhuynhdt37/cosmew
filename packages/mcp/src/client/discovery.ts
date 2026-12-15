import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {
  GetPromptResultSchema,
  PromptSchema,
  ReadResourceResultSchema,
  ResourceSchema,
  ResourceTemplateSchema,
  ResultSchema,
  ToolSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {FutrynError, type Attachment} from '@cosmew/contracts';
import {MAX_MCP_ATTACHMENTS, validateMcpMediaAttachment} from './media';
import {clip, safeText} from './result-normalizer';
import {
  MAX_MCP_OUTPUT_BYTES,
  MAX_MCP_PROMPTS,
  MAX_MCP_RESOURCES,
  type McpPromptGetResult,
  type McpResourceReadResult,
  type RemotePrompt,
  type RemotePromptArgument,
  type RemoteResource,
  type RemoteResourceTemplate,
  type RemoteTool,
} from './types';

const MAX_MCP_WARNINGS = 64;
const MAX_MCP_DISCOVERY_PAGES = 4;

function pushUniqueWarning(warnings: string[], message: string): void {
  if (warnings.length >= MAX_MCP_WARNINGS || warnings.includes(message)) return;
  warnings.push(message);
}

interface McpPaginationConfig<T> {
  client: Client;
  method: string;
  listKey: string;
  timeout: number;
  signal: AbortSignal;
  warnings: string[];
  maxItems: number;
  itemLimitWarning: string;
  pageOrCursorLimitWarning: string;
  ignoreMethodNotFound?: boolean;
  parseItem(raw: unknown, warnings: string[]): T | undefined;
}

export function isMcpMethodNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ((error as {code?: unknown}).code === -32601) return true;
  if (error instanceof Error && /method not found|-32601/i.test(error.message)) return true;
  return false;
}

async function paginateMcpCursor<T>(config: McpPaginationConfig<T>): Promise<T[]> {
  const items: T[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_MCP_DISCOVERY_PAGES; page++) {
    let listed: Record<string, unknown>;
    try {
      listed = await config.client.request(
        {method: config.method, params: cursor ? {cursor} : undefined},
        ResultSchema,
        {timeout: config.timeout, signal: config.signal},
      );
    } catch (error) {
      if (config.ignoreMethodNotFound && isMcpMethodNotFound(error)) return [];
      throw error;
    }
    const rawItems = listed[config.listKey];
    if (!Array.isArray(rawItems)) throw new FutrynError('PROTOCOL');
    for (const raw of rawItems) {
      const item = config.parseItem(raw, config.warnings);
      if (item === undefined) continue;
      if (items.length >= config.maxItems) {
        pushUniqueWarning(config.warnings, config.itemLimitWarning);
        return items;
      }
      items.push(item);
    }
    const next = typeof listed.nextCursor === 'string' ? listed.nextCursor : undefined;
    if (!next) return items;
    if (items.length >= config.maxItems || page === MAX_MCP_DISCOVERY_PAGES - 1 || cursors.has(next)) {
      pushUniqueWarning(config.warnings, config.pageOrCursorLimitWarning);
      return items;
    }
    cursors.add(next);
    cursor = next;
  }
  return items;
}

/** Bound resource discovery visibly; servers without resource capability return an empty list. */
export async function discoverResources(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
  warnings: string[],
): Promise<RemoteResource[]> {
  return paginateMcpCursor({
    client,
    method: 'resources/list',
    listKey: 'resources',
    timeout,
    signal,
    warnings,
    maxItems: MAX_MCP_RESOURCES,
    itemLimitWarning: `MCP resource discovery truncated at ${MAX_MCP_RESOURCES} resources.`,
    pageOrCursorLimitWarning: `MCP resource discovery truncated (${MAX_MCP_RESOURCES} resources, 4 pages or repeated cursor).`,
    ignoreMethodNotFound: true,
    parseItem(raw, listWarnings) {
      const parsed = ResourceSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A resource was skipped: invalid resource metadata.');
        return undefined;
      }
      const item = parsed.data;
      return {
        uri: clip(redact(item.uri), 2048),
        name: clip(redact(item.name), 256),
        ...(item.description !== undefined ? {description: clip(redact(item.description), 500)} : {}),
        ...(item.mimeType !== undefined ? {mimeType: clip(redact(item.mimeType), 128)} : {}),
        ...(typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0 ? {size: item.size} : {}),
      };
    },
  });
}

/** Bound resource template discovery visibly; servers without templates return an empty list. */
export async function discoverResourceTemplates(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
  warnings: string[],
): Promise<RemoteResourceTemplate[]> {
  return paginateMcpCursor({
    client,
    method: 'resources/templates/list',
    listKey: 'resourceTemplates',
    timeout,
    signal,
    warnings,
    maxItems: MAX_MCP_RESOURCES,
    itemLimitWarning: `MCP resource template discovery truncated at ${MAX_MCP_RESOURCES} templates.`,
    pageOrCursorLimitWarning: `MCP resource template discovery truncated (${MAX_MCP_RESOURCES} templates, 4 pages or repeated cursor).`,
    ignoreMethodNotFound: true,
    parseItem(raw, listWarnings) {
      const parsed = ResourceTemplateSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A resource template was skipped: invalid template metadata.');
        return undefined;
      }
      const item = parsed.data;
      return {
        uriTemplate: clip(redact(item.uriTemplate), 2048),
        name: clip(redact(item.name), 256),
        ...(item.description !== undefined ? {description: clip(redact(item.description), 500)} : {}),
        ...(item.mimeType !== undefined ? {mimeType: clip(redact(item.mimeType), 128)} : {}),
      };
    },
  });
}

/** Read one MCP server resource strictly via MCP JSON-RPC. Valid images/PDFs become attachments; other binary blobs are omitted. */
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

/** Bound prompt discovery visibly; servers without prompt capability return an empty list. */
export async function discoverPrompts(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  redact: (text: string) => string,
  warnings: string[],
): Promise<RemotePrompt[]> {
  const capabilities = client.getServerCapabilities();
  if (capabilities && !capabilities.prompts) return [];
  return paginateMcpCursor({
    client,
    method: 'prompts/list',
    listKey: 'prompts',
    timeout,
    signal,
    warnings,
    maxItems: MAX_MCP_PROMPTS,
    itemLimitWarning: `MCP prompt discovery truncated at ${MAX_MCP_PROMPTS} prompts.`,
    pageOrCursorLimitWarning: `MCP prompt discovery truncated (${MAX_MCP_PROMPTS} prompts, 4 pages or repeated cursor).`,
    ignoreMethodNotFound: true,
    parseItem(raw, listWarnings) {
      const parsed = PromptSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A prompt was skipped: invalid prompt metadata.');
        return undefined;
      }
      const item = parsed.data;
      const args: RemotePromptArgument[] = (item.arguments ?? []).slice(0, 16).map(arg => ({
        name: clip(redact(arg.name), 64),
        ...(arg.description !== undefined ? {description: clip(redact(arg.description), 300)} : {}),
        ...(arg.required === true ? {required: true} : {}),
      }));
      return {
        name: item.name,
        ...(item.description !== undefined ? {description: clip(redact(item.description), 500)} : {}),
        arguments: args,
      };
    },
  });
}

/** Expand one MCP server prompt via `prompts/get`. Content is redacted, bounded, and treated as untrusted data. */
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

/** Bound discovery visibly; metadata is untrusted and never grants execution authority. */
export async function discoverTools(
  client: Client,
  timeout: number,
  signal: AbortSignal,
  warnings: string[],
): Promise<RemoteTool[]> {
  return paginateMcpCursor({
    client,
    method: 'tools/list',
    listKey: 'tools',
    timeout,
    signal,
    warnings,
    maxItems: 64,
    itemLimitWarning: 'MCP tool discovery truncated at 64 tools.',
    pageOrCursorLimitWarning: 'MCP tool discovery truncated (64 tools, 4 pages or repeated cursor).',
    parseItem(raw, listWarnings) {
      const parsed = ToolSchema.safeParse(raw);
      if (!parsed.success) {
        pushUniqueWarning(listWarnings, 'A tool was skipped: invalid tool metadata or input schema.');
        return undefined;
      }
      const tool = parsed.data;
      if (tool.execution?.taskSupport === 'required') {
        pushUniqueWarning(listWarnings, 'A task-only MCP tool was skipped (unsupported).');
        return undefined;
      }
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        readOnlyHint: tool.annotations?.readOnlyHint === true,
      };
    },
  });
}
