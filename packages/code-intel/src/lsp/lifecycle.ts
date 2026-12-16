import {FutrynError, type ServiceProcess} from '@cosmew/contracts';
import {LspClient} from './client';
import {LSP_LIMITS, raceAbort, type LspManagerOptions, type ServerSpec} from './types';
import type {LspDocumentWatcher} from './watcher';

export const MAX_WARM_SERVERS = 3;

export interface LspServerEntry {
  spec: ServerSpec;
  root: string;
  workingRoot: string;
  client?: LspClient;
  starting?: Promise<LspClient>;
  startingClient?: LspClient;
  restarts: number;
  startFailures: number;
  failed?: string;
  failedUntil?: number;
  idle?: ReturnType<typeof setTimeout>;
  users: number;
  lastUsed: number;
  stopping?: Promise<void>;
}

/** Quản lý nhóm slot LSP sẵn sàng, thu hồi khi nhàn rỗi, backoff khởi động lại và vòng đời chạy tiến trình. */
export class LspServerLifecycle {
  private readonly slots = new Set<LspServerEntry>();
  private slotChanged = Promise.withResolvers<void>();
  private readonly entries = new Map<string, LspServerEntry>();
  private closed = false;
  private readonly lifetime = new AbortController();

  constructor(
    private readonly options: LspManagerOptions,
    private readonly documentWatcher: LspDocumentWatcher,
  ) {}

  get isClosed(): boolean {
    return this.closed;
  }

  getEntry(key: string): LspServerEntry | undefined {
    return this.entries.get(key);
  }

  getOrCreateEntry(key: string, spec: ServerSpec, root: string, workingRoot: string): LspServerEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        spec,
        root,
        workingRoot,
        restarts: 0,
        startFailures: 0,
        users: 0,
        lastUsed: 0,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  notifySlotChanged(): void {
    this.slotChanged.resolve();
    this.slotChanged = Promise.withResolvers<void>();
  }

  releaseSlot(entry: LspServerEntry): void {
    if (this.slots.delete(entry)) this.notifySlotChanged();
  }

  reserveSlot(entry: LspServerEntry): Promise<void> | undefined {
    if (this.closed || entry.users === 0) throw new FutrynError('CANCELLED');
    if (entry.stopping) return entry.stopping.then(() => this.reserveSlot(entry));
    if (this.slots.has(entry) || this.slots.size < MAX_WARM_SERVERS) {
      this.slots.add(entry);
      return;
    }
    const victim = [...this.slots]
      .filter(slot => slot.users === 0 && !slot.starting && !slot.stopping)
      .sort((a, b) => a.lastUsed - b.lastUsed)[0];
    const ready = victim ? this.retire(victim) : this.slotChanged.promise;
    return ready.then(() => this.reserveSlot(entry));
  }

  retire(entry: LspServerEntry): Promise<void> {
    const client = entry.client;
    clearTimeout(entry.idle);
    entry.idle = undefined;
    entry.client = undefined;
    entry.restarts = 0;
    entry.startFailures = 0;
    entry.failed = undefined;
    entry.failedUntil = undefined;
    if (client) this.documentWatcher.unwatchClient(client);
    const stopping = Promise.resolve(client?.shutdown()).finally(() => {
      entry.stopping = undefined;
      this.releaseSlot(entry);
    });
    entry.stopping = stopping;
    return stopping;
  }

  touch(entry: LspServerEntry): void {
    if (entry.idle) clearTimeout(entry.idle);
    entry.lastUsed = performance.now();
    entry.idle = setTimeout(() => {
      if (entry.users === 0 && !entry.starting) void this.retire(entry);
    }, this.options.idleMs ?? LSP_LIMITS.idleMs);
    (entry.idle as {unref?: () => void}).unref?.();
  }

  async ensureStarted(entry: LspServerEntry, signal: AbortSignal | undefined): Promise<LspClient> {
    entry.starting ??= this.start(entry).finally(() => {
      entry.starting = undefined;
      if (!entry.client) this.releaseSlot(entry);
    });
    return raceAbort(entry.starting, signal);
  }

  releaseUser(entry: LspServerEntry): void {
    if (--entry.users === 0) {
      if (entry.client && !entry.client.connection.closed && !this.closed) this.touch(entry);
      else if (entry.client?.connection.closed && !entry.starting && !entry.stopping) {
        clearTimeout(entry.idle);
        entry.idle = undefined;
        this.releaseSlot(entry);
      }
      this.notifySlotChanged();
    }
  }

  async start(entry: LspServerEntry): Promise<LspClient> {
    const signal = this.lifetime.signal;
    const restartBaseMs = this.options.restartBaseMs ?? LSP_LIMITS.restartBaseMs;
    const failedCooldownMs = this.options.failedCooldownMs ?? LSP_LIMITS.failedCooldownMs;
    const admitted = this.reserveSlot(entry);
    if (admitted) await admitted;
    signal.throwIfAborted();
    if (entry.client) {
      const dead = entry.client;
      clearTimeout(entry.idle);
      entry.idle = undefined;
      this.documentWatcher.unwatchClient(dead);
      // Khi bị crash: áp dụng backoff rồi thử khởi động lại trong hạn mức cho phép.
      if (entry.restarts >= LSP_LIMITS.maxRestarts) {
        entry.client = undefined;
        entry.failed = `The ${entry.spec.id} language server crashed ${entry.restarts + 1} times and was not restarted.`;
        entry.failedUntil = Date.now() + failedCooldownMs;
        throw Object.assign(new FutrynError('RUNTIME_UNAVAILABLE'), {lspMessage: entry.failed});
      }
      entry.client = undefined;
      await Bun.sleep(restartBaseMs * 2 ** entry.restarts);
      signal.throwIfAborted();
      entry.restarts++;
    } else if (entry.startFailures > 0) {
      await Bun.sleep(restartBaseMs * 2 ** (entry.startFailures - 1));
      signal.throwIfAborted();
    }
    const commands = entry.spec.commands(entry.root, this.options.workspace.root, entry.workingRoot);
    let lastError: unknown;
    for (const argv of commands) {
      signal.throwIfAborted();
      let process: ServiceProcess;
      try {
        process = this.options.launch!(argv, entry.root);
      } catch (error) {
        lastError = error;
        continue;
      }
      const client = new LspClient(process, entry.root);
      entry.startingClient = client;
      if (this.options.requestTimeoutMs) client.timeoutMs = this.options.requestTimeoutMs;
      try {
        await client.initialize(signal);
        signal.throwIfAborted();
        if (this.closed) throw new FutrynError('CANCELLED');
        entry.startingClient = undefined;
        entry.client = client;
        entry.startFailures = 0;
        entry.failed = undefined;
        entry.failedUntil = undefined;
        client.connection.onClose(() => {
          this.documentWatcher.unwatchClient(client);
          if (entry.client === client && entry.users === 0 && !entry.starting && !entry.stopping) {
            clearTimeout(entry.idle);
            entry.idle = undefined;
            this.releaseSlot(entry);
          }
        });
        this.touch(entry);
        return client;
      } catch (error) {
        lastError = error;
        entry.startingClient = undefined;
        if (signal?.aborted) client.terminate();
        else await client.shutdown();
        if (signal?.aborted) throw new FutrynError('CANCELLED');
      }
    }
    if (lastError instanceof FutrynError && lastError.code === 'CANCELLED') throw lastError;
    entry.startFailures++;
    const message = `The ${entry.spec.id} language server did not start.`;
    if (entry.startFailures > LSP_LIMITS.maxRestarts) {
      entry.failed = message;
      entry.failedUntil = Date.now() + failedCooldownMs;
    }
    throw Object.assign(new FutrynError('RUNTIME_UNAVAILABLE'), {lspMessage: message});
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.lifetime.abort();
    this.notifySlotChanged();
    this.documentWatcher.close();
    for (const entry of this.entries.values()) entry.startingClient?.terminate();
    await Promise.allSettled(
      [...this.entries.values()].map(entry => {
        if (entry.idle) clearTimeout(entry.idle);
        return Promise.allSettled([entry.client?.shutdown(), entry.starting, entry.stopping]);
      }),
    );
    this.entries.clear();
  }
}
