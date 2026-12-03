import {contentHash} from '@cosmew/workspace';
import type {TextReadPage} from '../read-text-page';
import {
  projectRead,
  readEvidence,
  type OwnReadEdit,
  type ReadEvidence,
  type ReadVisibilitySnapshot,
} from '../read-visibility';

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
  private readonly edits = new Map<string, OwnReadEdit>();
  private readonly counters: ReadCounters = {
    reads: 0,
    elided: 0,
    partial: 0,
    delta: 0,
    bytesSaved: 0,
    diskBytesSaved: 0,
  };

  constructor(private readonly readElision = false) {}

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
    const priorEdit = this.edits.get(file.relative);
    const projection = force
      ? undefined
      : projectRead(page, entries, snapshot, file.absolute, file.relative, sessionId, priorEdit);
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
    if (this.edits.get(path)?.afterHash !== hash) this.edits.delete(path);
  }

  record(path: string, content: string): void {
    this.seen.set(path, contentHash(content));
    this.edits.delete(path);
  }

  recordEdit(path: string, after: string, beforeHash: string | null, sessionId: string | undefined): void {
    this.record(path, after);
    if (!this.readElision || !sessionId || !beforeHash) return;
    this.edits.set(path, {sessionId, beforeHash, afterHash: this.seen.get(path)!});
    if (this.edits.size > MAX_EVIDENCE) this.edits.delete(this.edits.keys().next().value!);
  }

  forget(path: string): void {
    this.seen.delete(path);
    this.edits.delete(path);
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
