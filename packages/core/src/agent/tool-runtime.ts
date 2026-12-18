import {join} from 'node:path';
import {FutrynError} from '@cosmew/contracts';

export type ExecutionLockMode =
  | {kind: 'barrier'}
  | {kind: 'state'; key: string}
  | {kind: 'shared'; keys?: readonly string[]}
  | {kind: 'exclusive-keys'; keys: readonly string[]};

type Lock =
  {kind: 'barrier'} | {kind: 'state'; key: string} | {kind: 'shared' | 'exclusive-keys'; keys: ReadonlySet<string>};

function normalizeLock(mode: boolean | ExecutionLockMode): Lock {
  if (typeof mode === 'boolean') mode = mode ? {kind: 'barrier'} : {kind: 'shared'};
  if (mode.kind === 'barrier') return {kind: 'barrier'};
  if (mode.kind === 'state') {
    return mode.key && !mode.key.includes('\0') ? {kind: 'state', key: mode.key} : {kind: 'barrier'};
  }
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
  if (a.kind === 'state' || b.kind === 'state') {
    return a.kind === 'state' && b.kind === 'state' && a.key === b.key;
  }
  if (a.kind === 'shared' && b.kind === 'shared') return false;
  // Khoá chia sẻ dạng wildcard (vd grep/glob toàn thư mục hoặc lsp không đường dẫn) có thể đọc
  // bất kỳ file nào trong workspace nên không được chạy chồng với lệnh ghi độc quyền.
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
 * Giới hạn độ đồng thời của tool. Mỗi request chiếm nguyên tử toàn bộ khoá và đợi sau các request
 * xung đột trước đó. Barrier giữ nguyên chế độ độc quyền gốc và xung đột với mọi lệnh gọi.
 *
 * Cổng này chỉ sắp thứ tự thực thi. Policy, duyệt quyền và kiểm tra đường dẫn vẫn nằm trong ToolPort
 * được truyền vào, nên lệnh đã qua cổng vẫn phải đi hết luồng kiểm duyệt quyền.
 */
export class ExecutionGate {
  private readonly active = new Set<Lock>();
  private readonly queue: {lock: Lock; grant: (release: () => void) => void}[] = [];
  constructor(private readonly maxShared: number) {}

  /** Trả về hàm giải phóng khoá; reject với AbortError nếu bị huỷ trước khi cấp. */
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

  private activeIoSlots(): number {
    let count = 0;
    for (const holder of this.active) {
      if (holder.kind !== 'state') count++;
    }
    return count;
  }

  private fits(lock: Lock): boolean {
    if (lock.kind === 'barrier') return this.active.size === 0;
    if (lock.kind !== 'state' && this.activeIoSlots() >= this.maxShared) return false;
    for (const holder of this.active) if (conflicts(holder, lock)) return false;
    return true;
  }

  private pump(): void {
    const blocked: Lock[] = [];
    for (let i = 0; i < this.queue.length;) {
      const {lock, grant} = this.queue[i]!;
      if (!this.fits(lock) || blocked.some(earlier => conflicts(earlier, lock))) {
        // Không lệnh chờ nào phía sau được vượt qua barrier đang xếp hàng.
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
