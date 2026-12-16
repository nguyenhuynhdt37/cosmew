import {createHash} from 'node:crypto';
import {closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import type {TokenRecord} from './types';

export function parseTokenRecord(raw: string): TokenRecord {
  try {
    const parsed = JSON.parse(raw) as TokenRecord;
    if (parsed.v !== 1 || !parsed.access || !parsed.refresh || !parsed.clientID) throw new Error('shape');
    return parsed;
  } catch {
    throw new FutrynError('AUTH');
  }
}

export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function releaseRefreshLock(lockPath: string, lockToken: string): void {
  try {
    const stat = lstatSync(lockPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return;
    if (readFileSync(lockPath, 'utf8').includes(lockToken)) unlinkSync(lockPath);
  } catch {
    /* Khóa đã được giải phóng hoặc xóa. */
  }
}

function tryCreateLockFile(lockPath: string, payload: string, lockToken: string): (() => void) | 'exists' | 'fatal' {
  try {
    const fd = openSync(
      lockPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeFileSync(fd, payload, 'utf8');
    } finally {
      closeSync(fd);
    }
    return () => releaseRefreshLock(lockPath, lockToken);
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'exists' : 'fatal';
  }
}

function tryClearStaleLock(lockPath: string, lockStaleMs: number): 'retry' | 'wait' | 'fatal' {
  let stat;
  try {
    stat = lstatSync(lockPath);
  } catch {
    return 'retry';
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return 'fatal';
  if (Date.now() - stat.mtimeMs <= lockStaleMs) return 'wait';
  try {
    unlinkSync(lockPath);
  } catch {
    /* Tiến trình khác có thể đã xóa hoặc thay thế tệp khóa. */
  }
  return 'retry';
}

export async function acquireRefreshLock(
  lockDir: string | undefined,
  key: string,
  lockStaleMs: number,
): Promise<(() => void) | undefined> {
  if (!lockDir) return undefined;
  try {
    mkdirSync(lockDir, {recursive: true, mode: 0o700});
  } catch {
    return undefined;
  }
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 32);
  const lockPath = join(lockDir, `chatgpt-refresh-${digest}.lock`);
  const lockToken = crypto.randomUUID();
  const payload = JSON.stringify({pid: process.pid, token: lockToken, at: Date.now()});
  const waitDeadline = Date.now() + Math.max(lockStaleMs, 5_000);
  while (Date.now() <= waitDeadline) {
    const created = tryCreateLockFile(lockPath, payload, lockToken);
    if (typeof created === 'function') return created;
    if (created === 'fatal') return undefined;
    const stale = tryClearStaleLock(lockPath, lockStaleMs);
    if (stale === 'fatal') return undefined;
    if (stale === 'retry') continue;
    await Bun.sleep(25);
  }
  return undefined;
}
