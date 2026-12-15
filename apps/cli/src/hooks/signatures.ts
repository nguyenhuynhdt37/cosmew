import {constants, closeSync, fstatSync, lstatSync, openSync, readSync} from 'node:fs';
import type {HookEventName, HookHandlerDefinition} from '@cosmew/contracts';

export const MAX_HOOK_IMPORT_FILE_BYTES = 256 * 1024;
const MAX_SUMMARY_CHARS = 160;

/** Read a bounded regular file and refuse symlinks at the final component or TOCTOU swaps. */
export function readBoundedHookFile(path: string, limit = MAX_HOOK_IMPORT_FILE_BYTES): string {
  const before = lstatSync(path);
  if (!before.isFile()) throw new Error('Expected a regular file, without a symbolic link.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) {
      throw new Error('The file changed during discovery.');
    }
    if (stat.size > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    return buffer.subarray(0, length).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Formats a concise single-line summary for a validated hook handler definition. */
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

/** Deterministic deduplication signature across event, matcher, handler type, and target payload. */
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
