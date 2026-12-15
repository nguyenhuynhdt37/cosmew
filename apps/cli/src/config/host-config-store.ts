import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import {FutrynError, type Provider} from '@cosmew/contracts';
import {
  appendProvider,
  removeProvider,
  replaceProvider,
  type HostProviderEntry,
  type TokenCommand,
} from '@cosmew/models';
import {
  HOST_CONFIG_MAX_BYTES,
  loadHostConfigFromFile,
  readHostConfigText,
  type LoadedHostConfig,
} from './host-config-loader';

export class HostConfigStore {
  readonly path: string;
  constructor(
    directory: string,
    private readonly reserved: ReadonlySet<string> = new Set(),
  ) {
    this.path = join(directory, 'config.toml');
  }

  load(): LoadedHostConfig {
    return loadHostConfigFromFile(this.path, this.reserved);
  }

  private write(text: string): void {
    if (Buffer.byteLength(text) > HOST_CONFIG_MAX_BYTES) throw new FutrynError('INVALID_INPUT');
    // Atomic replace so a crash cannot leave a half-written config; owner-only like the rest of the state.
    const temp = `${this.path}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(this.path), {recursive: true, mode: 0o700});
      const fd = openSync(
        temp,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        fchmodSync(fd, 0o600);
        writeFileSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.path);
    } catch {
      try {
        unlinkSync(temp);
      } catch {
        /* The temporary file may not have been created. */
      }
      throw new FutrynError('STORAGE');
    }
  }

  /** Add one provider table; refuses an id that is already defined or a file that is not usable. */
  add(entry: HostProviderEntry): void {
    const read = readHostConfigText(this.path);
    if (read && 'error' in read) throw new FutrynError('STORAGE');
    try {
      this.write(appendProvider(read ? read.text : '', entry));
    } catch (error) {
      throw error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT');
    }
  }

  /** Update an existing provider table in place (preserving comments and unrelated tables). */
  update(previousId: string, entry: HostProviderEntry): void {
    const read = readHostConfigText(this.path);
    if (read && 'error' in read) throw new FutrynError('STORAGE');
    try {
      this.write(replaceProvider(read ? read.text : '', previousId, entry));
    } catch (error) {
      throw error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT');
    }
  }

  remove(id: string): boolean {
    const read = readHostConfigText(this.path);
    if (!read) return false;
    if ('error' in read) throw new FutrynError('STORAGE');
    let next: string;
    try {
      next = removeProvider(read.text, id);
    } catch {
      throw new FutrynError('INVALID_INPUT');
    }
    if (next === read.text) return false;
    this.write(next);
    return true;
  }
}

/**
 * Runs a provider's token command (Codex `auth`): an executable started directly, never through a
 * shell, with a hard timeout and a bounded stdout. The token is cached for `refreshIntervalMs`, never
 * logged, and handed to the redactor so it cannot reach output or storage.
 */
export class TokenCommandRunner {
  /** One entry per provider, valid only for the exact destination and command it was fetched for. */
  private readonly cache = new Map<string, {fingerprint: string; token: string; at: number}>();
  private readonly inFlight = new Map<
    string,
    {fingerprint: string; controller: AbortController; promise: Promise<string>; waiters: number; invalidated: boolean}
  >();
  constructor(
    private readonly commands: (providerId: string) => TokenCommand | undefined,
    private readonly redact: (token: string) => void,
    private readonly now: () => number = Date.now,
    private readonly cwd: string = process.env.HOME ?? process.cwd(),
  ) {}

  async token(provider: Provider, signal?: AbortSignal): Promise<string | undefined> {
    const command = this.commands(provider.id);
    if (!command) return undefined;
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    // A token is bound to {id, base_url, command, args, env_key}: if the config changes any of them the
    // cached token is never sent to the new destination and the command runs again.
    const fingerprint = new Bun.CryptoHasher('sha256')
      .update(JSON.stringify([provider.id, provider.baseURL, command.command, command.args, provider.envKey ?? null]))
      .digest('hex');
    const cached = this.cache.get(provider.id);
    if (
      cached &&
      cached.fingerprint === fingerprint &&
      command.refreshIntervalMs > 0 &&
      this.now() - cached.at < command.refreshIntervalMs
    )
      return cached.token;
    this.cache.delete(provider.id);

    const key = `${provider.id}:${fingerprint}`;
    let flight = this.inFlight.get(key);
    if (!flight) {
      const controller = new AbortController();
      const created = {
        fingerprint,
        controller,
        waiters: 0,
        invalidated: false,
        promise: Promise.resolve(''),
      };
      created.promise = this.run(command, controller.signal)
        .then(token => {
          if (!created.invalidated && command.refreshIntervalMs > 0 && this.inFlight.get(key) === created) {
            this.cache.set(provider.id, {fingerprint, token, at: this.now()});
          }
          return token;
        })
        .finally(() => {
          if (this.inFlight.get(key) === created) this.inFlight.delete(key);
        });
      // Prevent unhandled rejections if callers cancel before the subprocess settles.
      created.promise.catch(() => {});
      this.inFlight.set(key, created);
      flight = created;
    }

    flight.waiters++;
    try {
      if (!signal) return await flight.promise;
      return await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new FutrynError('CANCELLED'));
        signal.addEventListener('abort', onAbort, {once: true});
        flight.promise.then(
          token => {
            signal.removeEventListener('abort', onAbort);
            resolve(token);
          },
          error => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
    } finally {
      flight.waiters--;
      if (flight.waiters <= 0 && signal?.aborted) {
        flight.controller.abort();
        if (this.inFlight.get(key) === flight) this.inFlight.delete(key);
      }
    }
  }

  /** Forget the cached token, e.g. after a 401, so the next request reruns the command. */
  invalidate(providerId: string): void {
    this.cache.delete(providerId);
    const prefix = `${providerId}:`;
    for (const [key, flight] of this.inFlight) {
      if (key.startsWith(prefix)) {
        flight.invalidated = true;
        this.inFlight.delete(key);
      }
    }
  }

  private async run(command: TokenCommand, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    let child;
    try {
      child = Bun.spawn([command.command, ...command.args], {
        cwd: this.cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
        env: process.env as Record<string, string>,
      });
    } catch {
      throw new FutrynError('RUNTIME_UNAVAILABLE');
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), command.timeoutMs);
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, {once: true});
    try {
      const reader = child.stdout.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 16 * 1024) {
          child.kill('SIGKILL');
          throw new FutrynError('PROTOCOL');
        }
        chunks.push(part.value);
      }
      const code = await child.exited;
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      if (code !== 0) throw new FutrynError(child.signalCode ? 'TIMEOUT' : 'AUTH');
      const token = Buffer.concat(chunks).toString('utf8').trim();
      if (!token || /[\r\n\x00-\x1f\x7f\s]/.test(token)) throw new FutrynError('PROTOCOL');
      this.redact(token);
      return token;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
}
