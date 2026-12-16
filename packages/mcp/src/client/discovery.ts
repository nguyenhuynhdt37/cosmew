import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {
  PromptSchema,
  ResourceSchema,
  ResourceTemplateSchema,
  ResultSchema,
  ToolSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {FutrynError} from '@cosmew/contracts';
import {clip} from './result-normalizer';
import {
  MAX_MCP_PROMPTS,
  MAX_MCP_RESOURCES,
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

/** Giới hạn tường minh việc khám phá tài nguyên; server không hỗ trợ capability tài nguyên trả danh sách rỗng. */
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

/** Giới hạn tường minh việc khám phá mẫu tài nguyên; server không hỗ trợ mẫu trả danh sách rỗng. */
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

/** Giới hạn tường minh việc khám phá prompt; server không hỗ trợ capability prompt trả danh sách rỗng. */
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

/** Giới hạn tường minh việc khám phá; metadata không đáng tin cậy và không bao giờ cấp quyền thực thi. */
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
