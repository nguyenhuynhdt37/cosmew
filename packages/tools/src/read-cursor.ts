import {type BigIntStats, fstatSync, readSync} from 'node:fs';
import {extname} from 'node:path';
import {looksBinary, type ResolvedPath} from '@cosmew/workspace';
import {detectUtf16Head, hasUtf16Bom, type ReadOutcome} from './builtin/read';
import {sniffMedia} from './builtin/read-media';
import {sandboxConfig, type ToolDispatcherOptions} from './context';
import {LIMITS} from './limits';
import {readTargetDecision, resolveWorkspacePath} from './working-roots';

const CHUNK_BYTES = 8 * 1024;
const CALL_BYTES = 1024 * 1024;
const MAX_ACTIVE = 16;
const IDLE_MS = 10 * 60 * 1000;

export interface ReadCursorReceipt {
  line: number;
  next?: string;
  publish(): boolean;
}

type ReadSelection = {column: number} | {limit: number};
type Scan = {
  file: ResolvedPath;
  scope: string;
  stamp: string;
  expiresAt: number;
  line: number;
  targetLine: number;
  selection: ReadSelection;
  delivered: boolean;
  position: number;
  decoder: TextDecoder;
  redactor: ReturnType<NonNullable<ToolDispatcherOptions['redactStream']>>;
  pendingText: string;
  pendingCR: boolean;
  skip: number;
  skippedUnterminated: boolean;
  ended: boolean;
};

function stamp(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

export function readCursorUnavailable(): Extract<ReadOutcome, {ok: false}> {
  return {
    ok: false,
    code: 'READ_CURSOR_UNAVAILABLE',
    message: 'Read cursor unavailable. Start a fresh read at the desired line or column.',
  };
}

const outOfRange = {
  ok: false,
  code: 'INVALID_INPUT',
  message: 'The line or column is outside the file, or the column splits a Unicode character.',
} as const;

function readAt(fd: number, buffer: Buffer, length: number, position: number) {
  let filled = 0;
  while (filled < length) {
    const count = readSync(fd, buffer, filled, length - filled, position + filled);
    if (!count) break;
    filled += count;
  }
  return filled;
}

/** Holds scanner state only for live authorized file reads. A cursor never confers read permission. */
export class ReadCursor {
  private readonly active = new Map<string, Scan>();
  constructor(private readonly options: ToolDispatcherOptions) {}

  start(
    file: ResolvedPath,
    path: string,
    line: number,
    selection: ReadSelection,
    signal?: AbortSignal,
  ): ReadOutcome | undefined {
    if (!this.options.redactStream || file.kind !== 'file' || extname(file.relative).toLowerCase() === '.ipynb') return;
    return this.options.workspace.openReadVerified(file, fd => {
      signal?.throwIfAborted();
      const stat = fstatSync(fd, {bigint: true});
      const size = Number(stat.size);
      if (size <= LIMITS.readFileBytes) return;
      if (!Number.isSafeInteger(size)) return readCursorUnavailable();
      const scope = this.scope(file);
      if (!scope) return;
      const head = Buffer.allocUnsafe(CHUNK_BYTES);
      if (readAt(fd, head, head.length, 0) !== head.length) return readCursorUnavailable();
      if (sniffMedia(head)) return;
      const utf16Bom = hasUtf16Bom(head);
      const utf16 = utf16Bom ? detectUtf16Head(head, size) : undefined;
      if (utf16Bom ? !utf16 : looksBinary(head)) return;
      const scan: Scan = {
        file,
        scope,
        stamp: stamp(stat),
        expiresAt: 0,
        line: 1,
        targetLine: line,
        selection,
        delivered: false,
        position: utf16 ? 2 : 0,
        decoder: utf16 ? new TextDecoder(utf16, {ignoreBOM: true}) : new TextDecoder(),
        redactor: this.options.redactStream!(),
        pendingText: '',
        pendingCR: false,
        skip: 'column' in selection ? selection.column - 1 : 0,
        skippedUnterminated: false,
        ended: false,
      };
      return this.page(fd, size, scan, path, signal);
    });
  }

  resume(file: ResolvedPath, path: string, token: string, signal?: AbortSignal): ReadOutcome {
    const scan = this.active.get(token);
    if (!scan || scan.file.absolute !== file.absolute || scan.file.root !== file.root) return readCursorUnavailable();
    if (scan.expiresAt <= Date.now()) {
      this.active.delete(token);
      return readCursorUnavailable();
    }
    if (!this.current(scan)) return readCursorUnavailable();
    // Consume before state changes. A cancelled or failed read needs a fresh scan.
    this.active.delete(token);
    return this.options.workspace.openReadVerified(file, fd => {
      const stat = fstatSync(fd, {bigint: true});
      if (stamp(stat) !== scan.stamp) return readCursorUnavailable();
      return this.page(fd, Number(stat.size), scan, path, signal);
    });
  }

  private scope(file: ResolvedPath): string | undefined {
    const session = this.options.sessionId?.();
    if (!session) return;
    const decision = readTargetDecision(this.options, file);
    if (decision.effect === 'deny') return;
    return JSON.stringify([
      session,
      file.absolute,
      file.root,
      this.options.grants.scopeId,
      this.options.grants.generationFor('fs.read'),
      sandboxConfig(this.options).permissionMode,
      this.options.analysisOnly?.() ?? false,
      decision,
    ]);
  }

  private current(scan: Scan): boolean {
    return scan.redactor.isCurrent() && this.scope(scan.file) === scan.scope;
  }

  private page(fd: number, size: number, scan: Scan, path: string, signal?: AbortSignal): ReadOutcome {
    signal?.throwIfAborted();
    if (!this.current(scan)) return readCursorUnavailable();
    const budget = Math.min(size, scan.position + CALL_BYTES);
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let shortRead = false;
    const append = () => {
      if (scan.position >= budget) return false;
      signal?.throwIfAborted();
      const length = Math.min(buffer.length, budget - scan.position);
      if (readAt(fd, buffer, length, scan.position) !== length) {
        shortRead = true;
        return false;
      }
      scan.position += length;
      scan.ended = scan.position === size;
      let chunk = scan.redactor.push(scan.decoder.decode(buffer.subarray(0, length), {stream: !scan.ended}));
      if (scan.ended) chunk += scan.redactor.finish();
      if (scan.pendingCR && chunk.length > 0) {
        chunk = '\r' + chunk;
        scan.pendingCR = false;
      }
      if (!scan.ended && chunk.endsWith('\r')) {
        scan.pendingCR = true;
        chunk = chunk.slice(0, -1);
      } else if (scan.ended && scan.pendingCR) {
        chunk += '\r';
        scan.pendingCR = false;
      }
      scan.pendingText += chunk;
      return true;
    };

    const single = 'column' in scan.selection;
    const limit = 'limit' in scan.selection ? scan.selection.limit : 1;
    const output: string[] = [];
    let bytes = 0;
    let selectedComplete = false;
    while (output.length < limit) {
      const pending = scan.pendingText;
      if (!pending) {
        if (append()) continue;
        break;
      }
      const newline = pending.indexOf('\n');
      const complete = newline >= 0 || scan.ended;
      if (scan.line < scan.targetLine) {
        if (newline >= 0) {
          scan.pendingText = pending.slice(newline + 1);
          scan.line++;
          scan.skippedUnterminated = false;
        } else {
          scan.pendingText = '';
          scan.skippedUnterminated = true;
        }
        continue;
      }
      const end = newline < 0 ? pending.length : newline - Number(pending[newline - 1] === '\r');
      if (scan.skip) {
        if (complete && scan.skip >= end) return outOfRange;
        const consumed = Math.min(scan.skip, end);
        scan.skip -= consumed;
        scan.pendingText = pending.slice(consumed);
        continue;
      }
      if (!complete && end <= LIMITS.lineChars) {
        if (append()) continue;
        break;
      }
      if (single && !scan.delivered && 'column' in scan.selection && scan.selection.column > 1) {
        if (!end || /^[\uDC00-\uDFFF]/.test(pending)) return outOfRange;
      }
      const part = pending.slice(0, Math.min(end, LIMITS.lineChars)).replace(/[\uD800-\uDBFF]$/, '');
      const row = scan.line + '\t' + part;
      const rowBytes = Buffer.byteLength(row) + Number(output.length > 0);
      if (bytes + rowBytes > LIMITS.readOutputBytes) break;
      output.push(row);
      bytes += rowBytes;
      scan.delivered = true;
      if (!complete || part.length < end) {
        scan.pendingText = pending.slice(part.length);
        break;
      }
      scan.pendingText = newline < 0 ? '' : pending.slice(newline + 1);
      scan.line++;
      if (single) {
        selectedComplete = true;
        break;
      }
    }
    signal?.throwIfAborted();
    if (shortRead || stamp(fstatSync(fd, {bigint: true})) !== scan.stamp || !this.current(scan))
      return readCursorUnavailable();
    const more = !selectedComplete && (!scan.ended || scan.pendingText.length > 0);
    if (!more && !scan.delivered) {
      if (single) return outOfRange;
      const count = scan.line - 1 + Number(scan.skippedUnterminated);
      return {
        ok: true,
        content: '[file has ' + count + ' lines; offset ' + scan.targetLine + ' is past the end]',
        truncated: false,
      };
    }
    const next = more ? crypto.randomUUID() : undefined;
    return {
      ok: true,
      content: output.join('\n'),
      truncated: more,
      readCursor: {
        line: Math.max(scan.line, scan.targetLine),
        next,
        publish: () => {
          try {
            if (!signal?.aborted && this.current(scan)) {
              const current = resolveWorkspacePath(this.options, path);
              if (current.absolute !== scan.file.absolute || current.root !== scan.file.root) return false;
              const unchanged = this.options.workspace.openReadVerified(
                current,
                descriptor => stamp(fstatSync(descriptor, {bigint: true})) === scan.stamp,
              );
              if (unchanged) {
                if (next) this.remember(next, scan);
                return true;
              }
            }
          } catch {}
          return false;
        },
      },
    };
  }

  private remember(token: string, scan: Scan): void {
    const now = Date.now();
    for (const [token, existing] of this.active) if (existing.expiresAt <= now) this.active.delete(token);
    if (this.active.size >= MAX_ACTIVE) this.active.delete(this.active.keys().next().value!);
    scan.expiresAt = now + IDLE_MS;
    this.active.set(token, scan);
  }
}
