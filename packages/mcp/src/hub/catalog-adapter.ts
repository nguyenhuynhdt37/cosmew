import {FutrynError} from '@cosmew/contracts';
import {clip} from '../client/result-normalizer';
import {MAX_MCP_OUTPUT_BYTES, type McpTextResult, type RemotePrompt} from '../client/types';
import {qualifiedMcpName} from '../config/config';
import {pushUniqueServerWarning, type McpPromptRecord, type McpToolCallResult, type McpToolRecord} from './types';

function schemaOf(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    if (!schema || schema.type !== 'object') throw new Error('invalid schema');
    const encoded = JSON.stringify(schema);
    if (Buffer.byteLength(encoded) > 8192) throw new Error('oversized schema');
    return JSON.parse(encoded) as Record<string, unknown>;
  } catch {
    throw new FutrynError('PROTOCOL');
  }
}

export function exposePrompts(
  server: string,
  prompts: readonly RemotePrompt[],
  redact: (text: string) => string,
): McpPromptRecord[] {
  const records: McpPromptRecord[] = [];
  const seen = new Set<string>();
  for (const prompt of prompts) {
    const qualifiedName = qualifiedMcpName(server, prompt.name);
    if (!qualifiedName || seen.has(qualifiedName)) continue;
    seen.add(qualifiedName);
    records.push({
      qualifiedName,
      server,
      name: prompt.name,
      ...(prompt.description ? {description: clip(redact(prompt.description), 500)} : {}),
      arguments: prompt.arguments.map(arg => ({...arg})),
    });
  }
  return records;
}

export function exposeTools(
  server: string,
  tools: {name: string; description?: string; inputSchema?: Record<string, unknown>; readOnlyHint?: boolean}[],
  redact: (text: string) => string,
  warnings: string[] = [],
): McpToolRecord[] {
  const records: McpToolRecord[] = [];
  const seen = new Set<string>();
  for (const tool of tools) {
    const name = qualifiedMcpName(server, tool.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    let inputSchema: Record<string, unknown>;
    try {
      inputSchema = schemaOf(tool.inputSchema);
    } catch {
      pushUniqueServerWarning(warnings, 'A tool was skipped: invalid or oversized input schema.');
      continue;
    }
    records.push({
      name,
      server,
      tool: tool.name,
      description: clip(redact(tool.description ?? `MCP tool ${tool.name} on ${server}.`), 500),
      inputSchema,
      readOnlyHint: tool.readOnlyHint === true,
    });
  }
  return records;
}

export function textOf(result: McpTextResult): McpToolCallResult {
  const structured = result.structuredContent ? '\n' + JSON.stringify(result.structuredContent) : '';
  const safe = clip(result.text + structured, MAX_MCP_OUTPUT_BYTES);
  if (!result.isError && !result.attachments?.length) return safe;
  return {
    text: safe,
    ...(result.isError ? {isError: true} : {}),
    ...(result.attachments?.length ? {attachments: result.attachments} : {}),
  };
}
