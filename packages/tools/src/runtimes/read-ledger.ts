import type {Message} from '@cosmew/contracts';
import {contentHash} from '@cosmew/workspace';
import type {TextReadPage} from '../reading/read-text-page';
import {projectRead, readEvidence, type ReadEvidence, type ReadVisibilitySnapshot} from '../reading/read-visibility';

export interface HydratedWorkspaceFile {
  key: string;
  currentHash: string | null;
  currentLines?: string[];
}

const FILE_CHANGE_TOOL_NAMES = new Set(['write', 'edit', 'multiedit', 'apply_patch']);
const READ_HOST_SUFFIX_MARKERS = [
  '\n\n[Nested and path-scoped project instructions for files under these directories ',
  '\n\n[tool_output output_id=',
  '\n\n[tool_output unavailable: ',
  '\n\n[Hook context]\n',
] as const;

function stripHostReadSuffixes(content: string): string {
  let body = content;
  for (const marker of READ_HOST_SUFFIX_MARKERS) {
    const idx = body.indexOf(marker);
    if (idx !== -1) body = body.slice(0, idx);
  }
  return body;
}

function parseAppliedReceipt(content: string): {status?: unknown; changes?: unknown} | undefined {
  for (const candidate of [content, stripHostReadSuffixes(content)]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as {status?: unknown; changes?: unknown};
      }
    } catch {
      // Retry without trailing host annotations when the raw JSON fails to parse.
    }
  }
  return undefined;
}

function extractFullReadLines(content: string, offset: unknown): string[] | undefined {
  if (
    content.startsWith('[error:') ||
    content.startsWith('[unchanged') ||
    content.startsWith('[Read elided') ||
    content.startsWith('[…') ||
    /^\[[^\]]*already in context:/.test(content)
  ) {
    return undefined;
  }
  const body = stripHostReadSuffixes(content);
  if (
    !body ||
    body.startsWith('[error:') ||
    body.includes('[unchanged since') ||
    body.includes('[Read elided') ||
    body.includes('[…') ||
    body.includes('\n\n[')
  ) {
    return undefined;
  }
  if (body === '[file has 0 lines; offset 1 is past the end]' && (offset === undefined || offset === 1)) {
    return [];
  }
  const rawRows = body.split('\n');
  const extracted: string[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const match = /^\s*(\d+)\t(.*)$/.exec(rawRows[i]!);
    if (!match || Number(match[1]) !== i + 1) return undefined;
    extracted.push(match[2]!);
  }
  if (!extracted.length || extracted.some(line => line.endsWith('… [line truncated]'))) return undefined;
  return extracted;
}

export interface ReadCounters {
  reads: number;
  elided: number;
  partial: number;
  delta: number;
  /** Net result-body bytes saved, before the dispatcher's archive decoration. */
  bytesSaved: number;
  diskBytesSaved: number;
}

const MAX_EVIDENCE = 64;

/**
 * Which file versions the model has actually seen (ADR 0038). `edit` and `write` may change an
 * existing file only when its current content is exactly a version the model read or wrote in
 * this dispatcher, so a change is never based on a guess or on content that changed since.
 * Hashes use the same decoding as write snapshots (UTF-8, BOM kept).
 */
export class ReadLedger {
  private readonly seen = new Map<string, string>();
  private readonly visible = new WeakMap<object, Map<string, ReadEvidence>>();
  private readonly counters: ReadCounters = {
    reads: 0,
    elided: 0,
    partial: 0,
    delta: 0,
    bytesSaved: 0,
    diskBytesSaved: 0,
  };

  constructor(readonly readElision = false) {}

  readCounters(): Readonly<ReadCounters> {
    return {...this.counters};
  }

  countRead(): void {
    this.counters.reads++;
  }

  /** Keep the edit guard and the model-visible evidence independent. */
  renderRead(
    page: TextReadPage,
    file: {relative: string; absolute: string},
    redact: (s: string) => string,
    visibility?: {snapshot: ReadVisibilitySnapshot; sessionId: string; callId: string; force?: boolean},
  ): typeof page.outcome & {archiveReadProjection?: true} {
    this.counters.diskBytesSaved += page.diskBytesSaved;
    const original = page.outcome;
    if (!visibility || !page.eligible || !page.lines.length || redact(original.content) !== original.content)
      return original;

    const {snapshot, sessionId, callId, force} = visibility;
    let entries = this.visible.get(snapshot.scope);
    if (!entries) this.visible.set(snapshot.scope, (entries = new Map()));
    // A reused call ID cannot unambiguously refer back to its previous result.
    entries.delete(callId);
    const projection = force
      ? undefined
      : projectRead(page, entries, snapshot, file.absolute, file.relative, sessionId);
    const projected =
      projection && redact(projection.content) === projection.content && accept(snapshot, original.content, projection)
        ? projection
        : undefined;
    const durable = !!snapshot.project;
    const content = durable ? original.content : (projected?.content ?? original.content);
    const lines = durable ? page.lines : (projected?.lines ?? page.lines);
    if (lines.length) {
      entries.set(callId, readEvidence(page, file.absolute, sessionId, content, lines));
      if (entries.size > MAX_EVIDENCE) entries.delete(entries.keys().next().value!);
    }
    if (!projected) return original;
    this.counters[projected.kind]++;
    this.counters.bytesSaved += Math.max(0, Buffer.byteLength(original.content) - Buffer.byteLength(projected.content));
    if (durable) return {...original, bytes: undefined, archiveReadProjection: true};
    // Projected content must never establish or refresh edit authorization.
    return {ok: true, content, truncated: original.truncated};
  }

  recordBytes(path: string, bytes: Uint8Array): void {
    this.recordHash(path, contentHash(new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes)));
  }

  recordHash(path: string, hash: string): void {
    this.seen.set(path, hash);
  }

  record(path: string, content: string): void {
    this.seen.set(path, contentHash(content));
  }

  recordEdit(path: string, after: string, _beforeHash?: string | null, _sessionId?: string): void {
    this.record(path, after);
  }

  forget(path: string): void {
    this.seen.delete(path);
  }

  clear(): void {
    this.seen.clear();
  }

  /**
   * Re-seed read freshness from persisted session history after a backend restart or resume so
   * previously read/edited files remain editable without bypassing stale-file detection (ADR 0038).
   */
  hydrateFromMessages(
    messages: readonly Message[],
    resolveWorkspaceFile: (rawPath: string) => HydratedWorkspaceFile | undefined,
  ): void {
    const calls = new Map<string, {name: string; input: Record<string, unknown> | undefined}>();
    for (const message of messages) {
      if (message.role === 'assistant' && message.toolCalls) {
        for (const call of message.toolCalls) {
          const input =
            call.input && typeof call.input === 'object' && !Array.isArray(call.input)
              ? (call.input as Record<string, unknown>)
              : undefined;
          calls.set(call.id, {name: call.name, input});
        }
        continue;
      }
      if (message.role !== 'tool' || !message.toolCallId) continue;
      const call = calls.get(message.toolCallId);
      if (!call || (message.toolName && message.toolName !== call.name)) continue;

      if (FILE_CHANGE_TOOL_NAMES.has(call.name)) {
        const parsed = parseAppliedReceipt(message.content);
        if (parsed?.status !== 'applied' || !Array.isArray(parsed.changes)) continue;
        for (const change of parsed.changes) {
          if (!change || typeof change !== 'object') continue;
          const entry = change as {path?: unknown; action?: unknown; afterHash?: unknown};
          if (typeof entry.path !== 'string') continue;
          const target = resolveWorkspaceFile(entry.path);
          if (!target) continue;
          if (entry.action === 'delete' || entry.afterHash === null) {
            this.forget(target.key);
          } else if (typeof entry.afterHash === 'string' && /^[0-9a-f]{64}$/.test(entry.afterHash)) {
            this.recordHash(target.key, entry.afterHash);
          }
        }
        continue;
      }

      if (call.name !== 'read') continue;
      const rawPath = call.input?.path;
      if (typeof rawPath !== 'string' || !rawPath) continue;
      if (typeof call.input?.column === 'number' || typeof call.input?.cursor === 'string') continue;

      const extractedLines = extractFullReadLines(message.content, call.input?.offset);
      if (extractedLines === undefined) continue;
      const target = resolveWorkspaceFile(rawPath);
      if (!target) continue;

      const matchesDisk =
        target.currentHash !== null &&
        target.currentLines !== undefined &&
        extractedLines.length === target.currentLines.length &&
        extractedLines.every((line, index) => line === target.currentLines![index]);

      if (matchesDisk) {
        this.recordHash(target.key, target.currentHash!);
      } else if (target.currentHash !== null) {
        // Record a stale digest rather than forgetting so edits fail with FILE_CHANGED_SINCE_READ.
        const staleHash = contentHash(extractedLines.join('\n') + '\n.__cosmew_hydrated_stale__');
        this.recordHash(target.key, staleHash === target.currentHash ? `stale:${staleHash}` : staleHash);
      }
    }
  }

  /** `unread` when never seen, `stale` when the file changed since the model last saw it. */
  check(path: string, currentHash: string): 'current' | 'unread' | 'stale' {
    const seen = this.seen.get(path);
    if (seen === undefined) return 'unread';
    return seen === currentHash ? 'current' : 'stale';
  }
}

function accept(
  snapshot: ReadVisibilitySnapshot,
  original: string,
  projection: NonNullable<ReturnType<typeof projectRead>>,
) {
  try {
    if (
      snapshot.project &&
      projection.kind !== 'elided' &&
      Buffer.byteLength(projection.content) >= Buffer.byteLength(original)
    )
      return false;
    if (snapshot.retain(projection.dependencies) !== true) return false;
    return (
      !snapshot.project || snapshot.project(contentHash(original), projection.content, projection.dependencies) === true
    );
  } catch {
    return false;
  }
}
