import {join} from 'node:path';
import {FutrynError} from '@cosmew/contracts';

export type ExecutionLockMode =
  {kind: 'barrier'} | {kind: 'shared'; keys?: readonly string[]} | {kind: 'exclusive-keys'; keys: readonly string[]};

type Lock = {kind: 'barrier'} | {kind: 'shared' | 'exclusive-keys'; keys: ReadonlySet<string>};

function normalizeLock(mode: boolean | ExecutionLockMode): Lock {
  if (typeof mode === 'boolean') mode = mode ? {kind: 'barrier'} : {kind: 'shared'};
  if (mode.kind === 'barrier') return {kind: 'barrier'};
  const keys = new Set<string>();
  for (const key of mode.keys ?? []) {
    if (!key || key.includes('\0')) {
      if (mode.kind === 'exclusive-keys') return {kind: 'barrier'};
      continue;
    }
    keys.add(join(key, '.'));
  }
  return mode.kind === 'exclusive-keys' && !keys.size ? {kind: 'barrier'} : {kind: mode.kind, keys};
}

function conflicts(a: Lock, b: Lock): boolean {
  if (a.kind === 'barrier' || b.kind === 'barrier') return true;
  if (a.kind === 'shared' && b.kind === 'shared') return false;
  // Wildcard shared locks (e.g. directory-wide grep/glob or pathless lsp) can observe
  // arbitrary workspace files, so they must not overlap with exclusive-key writers.
  if ((a.kind === 'shared' && a.keys.size === 0) || (b.kind === 'shared' && b.keys.size === 0)) return true;
  for (const key of a.keys) if (b.keys.has(key)) return true;
  return false;
}

function abortError(): FutrynError {
  const error = new FutrynError('CANCELLED');
  error.name = 'AbortError';
  return error;
}

/**
 * Bounded tool concurrency. Each request takes all its keys atomically and waits behind earlier
 * conflicting requests. Barriers preserve the original exclusive mode and conflict with all calls.
 *
 * The gate only orders execution. Policy, approval and path checks stay in the injected ToolPort, so a
 * call that holds the gate still passes the whole permission pipeline.
 */
export class ExecutionGate {
  private readonly active = new Set<Lock>();
  private readonly queue: {lock: Lock; grant: (release: () => void) => void}[] = [];
  constructor(private readonly maxShared: number) {}

  /** Resolves with a release function; rejects with AbortError if cancelled before grant. */
  acquire(mode: boolean | ExecutionLockMode, signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const abort = () => {
        const at = this.queue.indexOf(waiter);
        if (at < 0) return;
        this.queue.splice(at, 1);
        reject(abortError());
        this.pump();
      };
      const waiter = {
        lock: normalizeLock(mode),
        grant: (release: () => void) => {
          signal?.removeEventListener('abort', abort);
          resolve(release);
        },
      };
      signal?.addEventListener('abort', abort, {once: true});
      this.queue.push(waiter);
      this.pump();
    });
  }

  private fits(lock: Lock): boolean {
    if (lock.kind === 'barrier') return this.active.size === 0;
    if (this.active.size >= this.maxShared) return false;
    for (const holder of this.active) if (conflicts(holder, lock)) return false;
    return true;
  }

  private pump(): void {
    const blocked: Lock[] = [];
    for (let i = 0; i < this.queue.length;) {
      if (this.active.size > 0 && this.active.size >= this.maxShared) return;
      const {lock, grant} = this.queue[i]!;
      if (!this.fits(lock) || blocked.some(earlier => conflicts(earlier, lock))) {
        // No later waiter can pass a queued barrier.
        if (lock.kind === 'barrier') return;
        blocked.push(lock);
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      this.active.add(lock);
      grant(() => {
        if (this.active.delete(lock)) this.pump();
      });
      if (lock.kind === 'barrier') return;
    }
  }
}
