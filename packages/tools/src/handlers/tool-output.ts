import {readOptimizationFlags} from '@cosmew/contracts';
import {z} from 'zod';
import type {ToolDispatcherOptions} from '../context';
import {outputPermissionContext} from '../output-archive';
import {countCodePoints, pageOutput, searchOutputRegex, seekCodePoint, seekLine} from '../output-search';
import {readTargetDecision, resolveWorkspacePath} from '../working-roots';
import type {ToolHandler} from './types';
const schema = z.strictObject({
  output_id: z.string().uuid(),
  offset: z
    .number()
    .int()
    .min(0)
    .max(1024 * 1024)
    .default(0),
  limit: z.number().int().min(1).max(10000).default(8000),
  query: z.string().min(1).max(500).optional(),
});
const MAX_PAGE_BYTES = 48 * 1024;
const MAX_QUERY_LEAD_BYTES = 512;
const MAX_LONG_LINE_LEAD_BYTES = 256;

function displayWidth(code: number, showRewrites: boolean): number {
  const displayCode = showRewrites && code === 13 ? 0x240d : code;
  return displayCode < 0x80 ? 1 : displayCode < 0x800 ? 2 : displayCode <= 0xffff ? 3 : 4;
}

function sliceDisplayBytes(text: string, start: number, end: number, showRewrites: boolean): number {
  let bytes = 0;
  for (let i = start; i < end;) {
    const code = text.codePointAt(i)!;
    bytes += displayWidth(code, showRewrites);
    i += code > 0xffff ? 2 : 1;
  }
  return bytes;
}

/**
 * Include leading context on the matched line when the page budget comfortably holds both the
 * prefix and the match itself, without backing up past the caller's search start `from`.
 */
function queryPageStart(
  text: string,
  match: {start: number; end: number},
  from: number,
  limitBytes: number,
  showRewrites: boolean,
): number {
  const matchBytes = sliceDisplayBytes(text, match.start, match.end, showRewrites);
  if (limitBytes < matchBytes + 64) return match.start;
  const maxLeadBytes = Math.min(MAX_QUERY_LEAD_BYTES, Math.floor((limitBytes - matchBytes) / 2));
  if (maxLeadBytes <= 0) return match.start;
  const lineBreak = match.start > 0 ? text.lastIndexOf('\n', match.start - 1) : -1;
  const candidateFloor = Math.max(from, lineBreak + 1);
  if (candidateFloor >= match.start) return match.start;
  if (sliceDisplayBytes(text, candidateFloor, match.start, showRewrites) <= maxLeadBytes) return candidateFloor;
  const cap = Math.min(MAX_LONG_LINE_LEAD_BYTES, maxLeadBytes);
  let cursor = match.start;
  let used = 0;
  while (cursor > candidateFloor) {
    const prevUnit = cursor - 1;
    const stepStart =
      prevUnit > candidateFloor &&
      text.charCodeAt(prevUnit) >= 0xdc00 &&
      text.charCodeAt(prevUnit) <= 0xdfff &&
      text.charCodeAt(prevUnit - 1) >= 0xd800 &&
      text.charCodeAt(prevUnit - 1) <= 0xdbff
        ? prevUnit - 1
        : prevUnit;
    const code = text.codePointAt(stepStart)!;
    const width = displayWidth(code, showRewrites);
    if (used + width > cap) break;
    used += width;
    cursor = stepStart;
  }
  return cursor;
}
const extendedSchema = schema
  .extend({
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_PAGE_BYTES)
      .default(24 * 1024),
    regex: z.boolean().optional(),
    line: z.number().int().min(1).optional(),
  })
  .refine(data => (!data.regex || !!data.query) && (data.line === undefined || data.offset === 0));

export function toolOutputHandler(options: ToolDispatcherOptions): ToolHandler {
  const enabled = readOptimizationFlags().outputFolding;
  return {
    descriptor: {
      name: 'tool_output',
      capability: 'agent.state',
      parallel: true,
      description: enabled
        ? 'Page redacted capture without rerunning. Start at offset (Unicode code points) or line (1-based). Limit is in UTF-8 bytes (default 24 KiB). Query finds the first match from the start position. Set regex:true for bounded Unicode multiline regex. Continue with next_offset or next_search_offset.'
        : 'Page redacted evidence without rerunning. Literal query starts at offset (Unicode code points); limit in UTF-8 bytes. Coverage and next_offset refer to capture only. Missing/expired output is unavailable.',
      inputSchema: {
        type: 'object',
        properties: {
          output_id: {type: 'string'},
          offset: {type: 'integer', minimum: 0},
          limit: {type: 'integer', minimum: 1, maximum: enabled ? MAX_PAGE_BYTES : 10000},
          query: {type: 'string'},
          ...(enabled ? {regex: {type: 'boolean'}, line: {type: 'integer', minimum: 1}} : {}),
        },
        required: ['output_id'],
        additionalProperties: false,
      },
    },
    available: () => !!options.outputArchive,
    prepare(input) {
      const parsed = enabled ? extendedSchema.safeParse(input) : schema.safeParse(input);
      if (!parsed.success)
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: enabled
            ? 'Expected output_id, non-negative offset or 1-based line, limit 1..49152 and optional query (1..500 characters). Regex requires query.'
            : 'Expected output_id, non-negative offset, limit 1..10000 and optional literal query (1..500 characters).',
        };
      const config = options.outputArchive!,
        scope = config.scope();
      const unavailable = (content: string) => ({status: 'error', code: 'OUTPUT_UNAVAILABLE', content}) as const;
      const lookup = () => {
        try {
          return (
            config.store.get(scope, parsed.data.output_id) ??
            unavailable('Output is missing, expired, evicted or belongs to another session/workspace.')
          );
        } catch {
          return unavailable('Archived output storage is unavailable. The original operation was not repeated.');
        }
      };
      const artifact = lookup();
      if ('status' in artifact) return artifact;
      const valid = () =>
        artifact.permissionContext === outputPermissionContext(options) &&
        JSON.stringify(config.scope()) === JSON.stringify(scope);
      const source = artifact.source;
      return {
        kind: 'output',
        source,
        valid,
        async execute(signal) {
          signal?.throwIfAborted();
          const denied = {
            status: 'denied' as const,
            code: 'DENIED',
            content:
              'Output access was invalidated by changed permissions, revoked grants or session/workspace identity.',
          };
          if (!valid()) return denied;
          // Approval may outlive a stored record or allow another capture to evict it.
          const current = lookup();
          if ('status' in current) return current;
          // New secrets may have been registered since capture. Offsets refer to the current redacted view.
          const text = options.redact(artifact.content);
          const data = parsed.data;
          const regex = 'regex' in data && data.regex === true;
          const line = 'line' in data && typeof data.line === 'number' ? data.line : undefined;
          const from = line === undefined ? seekCodePoint(text, data.offset) : seekLine(text, line);
          let match: {start: number; end: number} | null = null;
          if (data.query && regex) {
            if (text.length > 4 * 1024 * 1024)
              return {
                status: 'error',
                code: 'OUTPUT_QUERY_UNAVAILABLE',
                content: 'The current redacted view exceeds the regex search budget. Use a literal query or page it.',
              };
            const sourceState = () => {
              if (source.kind === 'read' || source.kind === 'search') {
                try {
                  const file = resolveWorkspacePath(options, source.target);
                  if (file.relative !== source.target) return;
                  const decision = readTargetDecision(options, file);
                  if (decision.effect === 'deny') return;
                  return JSON.stringify([file.absolute, file.kind, decision]);
                } catch {
                  return;
                }
              }
              if (source.kind === 'mcp' && source.identity && options.mcp) {
                const mcp = options.mcp as typeof options.mcp & {servers?: () => readonly {identity: string}[]};
                const matches =
                  source.tool === 'mcp_resource' && mcp.servers
                    ? mcp.servers().some(server => server.identity === source.identity)
                    : mcp
                        .tools()
                        .some(
                          tool => tool.name === source.tool && (!tool.identity || tool.identity === source.identity),
                        );
                if (!matches) return;
              }
              return source.kind;
            };
            const before = sourceState();
            if (before === undefined) return denied;
            const search = await searchOutputRegex(text, data.query, from, signal);
            signal?.throwIfAborted();
            if (!valid() || options.toolPolicy?.('tool_output') === 'deny' || sourceState() !== before) return denied;
            const retained = lookup();
            if ('status' in retained) return retained;
            if (options.redact(artifact.content) !== text)
              return {
                status: 'error',
                code: 'OUTPUT_VIEW_CHANGED',
                content: 'Redaction changed during search. Retry the query.',
              };
            if ('error' in search) {
              const errors = {
                invalid: ['INVALID_INPUT', 'Invalid Unicode regular expression.'],
                timeout: [
                  'OUTPUT_QUERY_TIMEOUT',
                  'Regex search reached its deadline. Narrow the pattern or use a literal query.',
                ],
                busy: ['OUTPUT_QUERY_BUSY', 'Regex search is busy. Retry or use a literal query.'],
                unavailable: ['OUTPUT_QUERY_UNAVAILABLE', 'Regex worker is unavailable. Use a literal query.'],
              } as const;
              const [code, content] = errors[search.error];
              return {status: 'error', code, content};
            }
            match = search.match;
          } else if (data.query) {
            const index = text.indexOf(data.query, from);
            if (index >= 0) match = {start: index, end: index + data.query.length};
          }

          const total = countCodePoints(text);
          // Command artifacts written while the flag was on can outlive the setting.
          const showRewrites = enabled || source.kind === 'command';
          const budget = enabled ? 56000 : 12288;
          const effectiveLimit = Math.min(data.limit, Math.max(1, budget - 512));
          const index = data.query
            ? match
              ? enabled
                ? queryPageStart(text, match, from, effectiveLimit, showRewrites)
                : match.start
              : text.length
            : from;
          const start =
            index === from && line === undefined ? Math.min(data.offset, total) : countCodePoints(text, index);
          let page = pageOutput(text, index, data.limit, enabled, showRewrites);
          if (!page && index < text.length)
            return {
              status: 'error',
              code: 'OUTPUT_PAGE_TOO_SMALL',
              content: 'The byte limit cannot hold the next Unicode character. Retry with limit at least 4.',
            };
          const end = start + countCodePoints(page);
          const matchStartCp = match ? countCodePoints(text, match.start) : total;
          const searchEnd = match ? Math.max(matchStartCp + 1, countCodePoints(text, match.end)) : total;
          const metadata = {
            output_id: artifact.outputId,
            source,
            offset_unit: 'unicode_code_points',
            view: 'currently_redacted_capture',
            coverage: {start, end, total},
            next_offset: end < total ? end : null,
            ...(data.query
              ? {
                  query: data.query,
                  search_from: line === undefined ? data.offset : countCodePoints(text, from),
                  found: !!match,
                  ...(enabled ? {next_search_offset: searchEnd <= total && match ? searchEnd : null} : {}),
                }
              : {}),
            ...(showRewrites && text.includes('\r') ? {display: 'U+240D represents carriage return'} : {}),
            source_truncated: artifact.sourceTruncated,
            note: artifact.sourceTruncated
              ? 'Captured output is truncated; omitted producer/process bytes are unavailable.'
              : 'Coverage describes captured output, not a fresh source read.',
          };
          let header = JSON.stringify(metadata);
          while (Buffer.byteLength(header) + 1 + Buffer.byteLength(page) > budget && page.length) {
            page = pageOutput(text, index, Math.max(0, budget - Buffer.byteLength(header) - 1), enabled, showRewrites);
            metadata.coverage.end = start + countCodePoints(page);
            metadata.next_offset = metadata.coverage.end < total ? metadata.coverage.end : null;
            header = JSON.stringify(metadata);
          }
          return {status: 'ok', content: header + '\n' + page};
        },
      };
    },
  };
}
