import {pathToFileURL} from 'node:url';
import {dirname, extname, isAbsolute} from 'node:path';
import {watch, type FSWatcher} from 'node:fs';
import {ignoredDirectory} from '@cosmew/workspace';
import {FutrynError, type ServiceProcess} from '@cosmew/contracts';
import type {ResolvedPath, WorkspaceRoot} from '@cosmew/workspace';
import {LspClient, type LspDiagnostic} from './client';
import {SERVERS, projectRoot, specFor, type ServerSpec} from './servers';

/** Starts a server process inside the command sandbox; throws when no sandbox is available. */
export type LspLauncher = (argv: string[], cwd: string) => ServiceProcess;

/** Restart budget per server (plan W4), sync size cap, retry cooldown and idle shutdown (10 minutes). */
export const LSP_LIMITS = {
  maxRestarts: 3,
  restartBaseMs: 250,
  idleMs: 10 * 60_000,
  maxErrorsPerFile: 20,
  maxSyncFileBytes: 8 * 1024 * 1024,
  failedCooldownMs: 30_000,
} as const;

const MAX_WARM_SERVERS = 3;

export type LspStatus =
  | {ok: true; spec: ServerSpec; root: string}
  | {ok: false; reason: 'no-server-for-language' | 'not-installed' | 'unavailable' | 'crashed'; message: string};

interface Entry {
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

/**
 * Language servers for one workspace (ADR 0043): started lazily per (language, project root),
 * at most one each; restarted with backoff at most 3 times; stopped after 10 idle minutes.
 * Authorized open files are re-synced before requests and by a coalesced recursive watcher.
 * Missing watcher support falls back to request-time synchronization.
 */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise<T>((resolve, reject) => {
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

export class LspManager {
  private readonly slots = new Set<Entry>();
  private slotChanged = Promise.withResolvers<void>();
  private readonly entries = new Map<string, Entry>();
  private closed = false;
  private readonly lifetime = new AbortController();
  private watcher?: FSWatcher;
  private readonly watching = new Map<string, {client: LspClient; spec: ServerSpec; absolute: string}>();
  private readonly changed = new Set<string>();
  private watchTimer?: ReturnType<typeof setTimeout>;

  private readonly ignoredCache = new Map<string, {ignored: boolean; expiresAt: number}>();

  constructor(
    private readonly options: {
      workspace: WorkspaceRoot;
      /** Undefined when the host has no command sandbox: LSP is then unavailable. */
      launch?: LspLauncher;
      available?: () => boolean;
      servers?: readonly ServerSpec[];
      idleMs?: number;
      /** Base restart/startup-retry backoff; defaults to `LSP_LIMITS.restartBaseMs`. */
      restartBaseMs?: number;
      /** Cooldown before retrying after exhausting the restart/startup budget; defaults to `LSP_LIMITS.failedCooldownMs`. */
      failedCooldownMs?: number;
      /** Request deadline; defaults to 10 s. */
      requestTimeoutMs?: number;
      /** Re-evaluate read policy before background sync; absent disables background reads. */
      canRead?(file: ResolvedPath): boolean;
    },
  ) {}

  private isIgnoredDir(dir: string): boolean {
    const now = Date.now();
    const cached = this.ignoredCache.get(dir);
    if (cached && cached.expiresAt > now) return cached.ignored;
    const ignored = ignoredDirectory(this.options.workspace, dir);
    if (this.ignoredCache.size >= 2048) this.ignoredCache.clear();
    this.ignoredCache.set(dir, {ignored, expiresAt: now + 5000});
    return ignored;
  }

  available(): boolean {
    return !this.closed && !!this.options.launch && this.options.available?.() !== false;
  }

  /** Which server would answer for a file, without starting it. */
  status(file: ResolvedPath): LspStatus {
    const spec = specFor(file.relative, this.options.servers ?? SERVERS);
    if (!spec)
      return {
        ok: false,
        reason: 'no-server-for-language',
        message: `No language server is configured for ${extname(file.relative) || 'this file'}.`,
      };
    if (!this.available())
      return {
        ok: false,
        reason: 'unavailable',
        message: 'Language servers need the native command sandbox, which is not available on this host.',
      };
    const workingRoot = file.root || this.options.workspace.root;
    const root = projectRoot(file.absolute, this.options.workspace.root, spec, workingRoot);
    const entry = this.entries.get(`${spec.id}\0${root}`);
    if (entry?.failed) {
      if (entry.failedUntil !== undefined && Date.now() >= entry.failedUntil) {
        entry.failed = undefined;
        entry.failedUntil = undefined;
        entry.restarts = 0;
        entry.startFailures = 0;
      } else {
        return {ok: false, reason: 'crashed', message: entry.failed};
      }
    }
    if (!entry?.client && !spec.commands(root, this.options.workspace.root, workingRoot).length)
      return {
        ok: false,
        reason: 'not-installed',
        message: `No ${spec.id} language server found. Install it: ${spec.install}.`,
      };
    return {ok: true, spec, root};
  }

  private async useClient<T>(
    file: ResolvedPath,
    signal: AbortSignal | undefined,
    use: (client: LspClient, spec: ServerSpec) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    const status = this.status(file);
    if (!status.ok) throw Object.assign(new FutrynError('RUNTIME_UNAVAILABLE'), {lspMessage: status.message});
    const workingRoot = file.root || this.options.workspace.root;
    const key = `${status.spec.id}\0${status.root}`;
    let entry = this.entries.get(key);
    if (!entry)
      this.entries.set(
        key,
        (entry = {
          spec: status.spec,
          root: status.root,
          workingRoot,
          restarts: 0,
          startFailures: 0,
          users: 0,
          lastUsed: 0,
        }),
      );
    entry.users++;
    try {
      let client = entry.client;
      if (client && !client.connection.closed) this.touch(entry);
      else {
        const target = entry;
        target.starting ??= this.start(target).finally(() => {
          target.starting = undefined;
          if (!target.client) this.releaseSlot(target);
        });
        client = await raceAbort(target.starting, signal);
      }
      return await use(client, entry.spec);
    } finally {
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
  }

  private notifySlotChanged(): void {
    this.slotChanged.resolve();
    this.slotChanged = Promise.withResolvers<void>();
  }

  private releaseSlot(entry: Entry): void {
    if (this.slots.delete(entry)) this.notifySlotChanged();
  }

  private reserveSlot(entry: Entry): Promise<void> | undefined {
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

  private retire(entry: Entry): Promise<void> {
    const client = entry.client;
    clearTimeout(entry.idle);
    entry.idle = undefined;
    entry.client = undefined;
    entry.restarts = 0;
    entry.startFailures = 0;
    entry.failed = undefined;
    entry.failedUntil = undefined;
    if (client) this.unwatchClient(client);
    const stopping = Promise.resolve(client?.shutdown()).finally(() => {
      entry.stopping = undefined;
      this.releaseSlot(entry);
    });
    entry.stopping = stopping;
    return stopping;
  }

  private async start(entry: Entry): Promise<LspClient> {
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
      this.unwatchClient(dead);
      // A crash: back off, then try again within the restart budget.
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
          this.unwatchClient(client);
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

  private touch(entry: Entry): void {
    if (entry.idle) clearTimeout(entry.idle);
    entry.lastUsed = performance.now();
    entry.idle = setTimeout(() => {
      if (entry.users === 0 && !entry.starting) void this.retire(entry);
    }, this.options.idleMs ?? LSP_LIMITS.idleMs);
    (entry.idle as {unref?: () => void}).unref?.();
  }

  /** Re-read the file from disk and sync it to the server. */
  private syncFile(
    client: LspClient,
    spec: ServerSpec,
    file: ResolvedPath,
  ): {uri: string; text: string; changed: boolean} {
    const {bytes, size} = this.options.workspace.readBytes(file, LSP_LIMITS.maxSyncFileBytes);
    if (size > LSP_LIMITS.maxSyncFileBytes) {
      throw Object.assign(new FutrynError('INVALID_INPUT'), {
        lspMessage: `${file.relative} exceeds the ${Math.floor(LSP_LIMITS.maxSyncFileBytes / (1024 * 1024))} MiB LSP file size limit.`,
      });
    }
    const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
    const uri = pathToFileURL(file.absolute).href;
    const changed = client.sync(uri, spec.languageId(extname(file.relative).toLowerCase()), text);
    if (this.options.canRead && !isAbsolute(file.relative) && !this.isIgnoredDir(dirname(file.relative))) {
      for (const [path, open] of this.watching) {
        if (open.client.connection.closed || !open.client.isOpen(pathToFileURL(open.absolute).href))
          this.watching.delete(path);
      }
      this.watching.set(file.relative, {client, spec, absolute: file.absolute});
      this.startWatcher();
    }
    return {uri, text, changed};
  }

  private unwatchClient(client: LspClient): void {
    for (const [path, open] of this.watching) {
      if (open.client !== client) continue;
      this.watching.delete(path);
      this.changed.delete(path);
    }
    this.stopUnusedWatcher();
  }

  private stopUnusedWatcher(): void {
    if (this.watching.size) return;
    this.watcher?.close();
    this.watcher = undefined;
    clearTimeout(this.watchTimer);
    this.watchTimer = undefined;
  }

  private startWatcher(): void {
    if (this.watcher || this.closed) return;
    try {
      this.watcher = watch(this.options.workspace.root, {recursive: true}, (_event, name) => {
        const path = name?.toString().replace(/\\/g, '/');
        if (!path || !this.watching.has(path)) return;
        this.changed.add(path);
        if (this.watchTimer) clearTimeout(this.watchTimer);
        this.watchTimer = setTimeout(() => this.flushChanges(), 50);
        this.watchTimer.unref?.();
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = undefined;
      });
      this.watcher.unref();
    } catch {
      /* unsupported watcher: requests still sync the current file */
    }
  }

  private flushChanges(): void {
    this.watchTimer = undefined;
    if (this.closed) return;
    for (const path of this.changed) {
      const open = this.watching.get(path);
      if (!open) continue;
      try {
        const file = this.options.workspace.resolve(path);
        const uri = pathToFileURL(file.absolute).href;
        if (
          file.kind !== 'file' ||
          open.client.connection.closed ||
          !open.client.isOpen(uri) ||
          !this.options.canRead?.(file) ||
          this.isIgnoredDir(dirname(path))
        ) {
          open.client.closeDocument(uri);
          this.watching.delete(path);
          continue;
        }
        this.syncFile(open.client, open.spec, file);
      } catch {
        open.client.closeDocument(pathToFileURL(open.absolute).href);
        this.watching.delete(path);
      }
    }
    this.changed.clear();
    this.stopUnusedWatcher();
  }

  /** One request about a file (already authorized by the dispatcher). */
  async request<T>(
    file: ResolvedPath,
    method: string,
    params: (uri: string, text: string) => unknown,
    signal?: AbortSignal,
  ): Promise<{result: T; text: string}> {
    return this.useClient(file, signal, async (client, spec) => {
      const {uri, text} = this.syncFile(client, spec, file);
      const result = await client.request<T>(method, params(uri, text), signal);
      return {result, text};
    });
  }

  /** A workspace-wide request answered by the server for `anchor`'s language. */
  async workspaceRequest<T>(anchor: ResolvedPath, method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    return this.useClient(anchor, signal, (client, spec) => {
      this.syncFile(client, spec, anchor);
      return client.request<T>(method, params, signal);
    });
  }

  /** Last synced document snapshot held by the server for `anchor`, without starting anything. */
  syncedDocument(anchor: ResolvedPath, targetAbsolute: string): {version: number; text: string} | undefined {
    const status = this.status(anchor);
    if (!status.ok) return undefined;
    const client = this.entries.get(`${status.spec.id}\0${status.root}`)?.client;
    if (!client || client.connection.closed) return undefined;
    return client.documentState(pathToFileURL(targetAbsolute).href);
  }

  /** Diagnostics the server already published for a file, without starting anything. */
  knownErrors(file: ResolvedPath): LspDiagnostic[] | undefined {
    const status = this.status(file);
    if (!status.ok) return undefined;
    const client = this.entries.get(`${status.spec.id}\0${status.root}`)?.client;
    return client?.knownDiagnostics(pathToFileURL(file.absolute).href)?.filter(d => (d.severity ?? 1) === 1);
  }

  /**
   * Errors after a change (plan W4, OpenCode v1 `edit.ts`): sync the new text, wait for the
   * server's push (debounced, at most 3 s) and return ERROR diagnostics not in `before` (compared
   * by message, source and code, so errors that only moved lines are not new). At most 20.
   * Undefined when no server answers for the file.
   */
  async newErrors(file: ResolvedPath, before: LspDiagnostic[] | undefined, signal?: AbortSignal) {
    if (!this.status(file).ok) return undefined;
    let acquired = false;
    const found = await this.useClient(file, signal, async (client, spec) => {
      acquired = true;
      const since = client.seq;
      const {uri, text, changed} = this.syncFile(client, spec, file);
      const after =
        (!changed ? client.knownDiagnostics(uri) : undefined) ?? (await client.waitForDiagnostics(uri, since, signal));
      return {after, text};
    }).catch(error => {
      if (!acquired) return undefined;
      throw error;
    });
    if (!found) return undefined;
    const {after, text} = found;
    if (!after) return undefined;
    const key = (d: LspDiagnostic) => JSON.stringify([d.message, d.source ?? '', d.code ?? '']);
    const old = new Map<string, number>();
    for (const d of before ?? []) old.set(key(d), (old.get(key(d)) ?? 0) + 1);
    const fresh: LspDiagnostic[] = [];
    for (const d of after.filter(d => (d.severity ?? 1) === 1)) {
      const count = old.get(key(d)) ?? 0;
      if (count > 0) old.set(key(d), count - 1);
      else fresh.push(d);
    }
    return {
      errors: fresh.slice(0, LSP_LIMITS.maxErrorsPerFile),
      more: Math.max(0, fresh.length - LSP_LIMITS.maxErrorsPerFile),
      text,
    };
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.lifetime.abort();
    this.notifySlotChanged();
    this.watcher?.close();
    this.watcher = undefined;
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watching.clear();
    this.changed.clear();
    this.ignoredCache.clear();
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

/** The human/model-readable message for an LSP failure. */
export function lspFailureMessage(error: unknown): string | undefined {
  return (error as {lspMessage?: string} | undefined)?.lspMessage;
}
