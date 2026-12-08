import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';
import {
  DEFAULT_AGENT_MAX_DEPTH,
  DEFAULT_AGENT_MAX_THREADS,
  DEFAULT_MEMORY_MAX_UNUSED_DAYS,
  FutrynError,
  type HostAgentsConfig,
  type Provider,
} from '@cosmew/contracts';
import {
  appendProvider,
  loadHostAgents,
  loadHostConfig,
  loadHostModelRouting,
  loadHostPermissions,
  type HostModelRoutingConfig,
  type HostPermissionConfig,
  removeProvider,
  replaceProvider,
  type HostConfigDiagnostic,
  type HostProviderEntry,
  type TokenCommand,
} from '@cosmew/models';
import type {CustomLspServerConfig} from '@cosmew/code-intel';
import type {FormatterOverride} from '@cosmew/tools';

/**
 * The user-level host config (ADR 0046): `<state directory>/config.toml`. It is read from the state
 * directory only. A workspace never contributes providers, so a cloned repository cannot point
 * prompts at its own host or make Cosmew run its commands.
 */
const MAX_BYTES = 256 * 1024;

export interface LoadedHostConfig {
  path: string;
  providers: HostProviderEntry[];
  /** Permission defaults (`sandbox_mode`, `approval_policy`, `[sandbox_workspace_write]`; ADR 0055). */
  permissions: HostPermissionConfig;
  /** Subagent configuration (`[agents]` and `[agents.<role>]`; Wave 2 S5). */
  agents: HostAgentsConfig;
  /** User-level model routing (`[model_routing]`; ADR 0188). Never read from repositories. */
  modelRouting: Omit<HostModelRoutingConfig, 'diagnostics'>;
  diagnostics: HostConfigDiagnostic[];
  /** False when the file exists but could not be used as a whole (unsafe, unreadable, not TOML). */
  usable: boolean;
  memoriesEnabled: boolean;
  memoriesAutoExtract: boolean;
  memoryMaxUnusedDays: number;
  /** User-declared custom LSP servers (`[lsp.<id>]`, ADR 0124). Never read from repositories. */
  lspServers: CustomLspServerConfig[];
  formatterEnabled: boolean;
  formatterOverrides: FormatterOverride[];
}

export class HostConfigStore {
  readonly path: string;
  constructor(
    directory: string,
    private readonly reserved: ReadonlySet<string> = new Set(),
  ) {
    this.path = join(directory, 'config.toml');
  }

  private readText(): {text: string} | {error: string} | null {
    let stat;
    try {
      stat = lstatSync(this.path);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) return {error: 'config.toml must be a regular file, not a link'};
    if (stat.size > MAX_BYTES) return {error: 'config.toml is larger than 256 KiB'};
    if (process.platform !== 'win32') {
      if (process.getuid && stat.uid !== process.getuid()) return {error: 'config.toml is owned by another user'};
      if (stat.mode & 0o022) return {error: 'config.toml is writable by other users; run chmod go-w on it'};
    }
    try {
      return {text: readFileSync(this.path, 'utf8')};
    } catch {
      return {error: 'config.toml could not be read'};
    }
  }

  load(): LoadedHostConfig {
    const base = {
      path: this.path,
      providers: [],
      memoriesEnabled: true,
      memoriesAutoExtract: false,
      memoryMaxUnusedDays: DEFAULT_MEMORY_MAX_UNUSED_DAYS,
      lspServers: [] as CustomLspServerConfig[],
      formatterEnabled: true,
      formatterOverrides: [] as FormatterOverride[],
      permissions: {diagnostics: []} as HostPermissionConfig,
      agents: {
        enabled: true,
        maxThreads: DEFAULT_AGENT_MAX_THREADS,
        maxDepth: DEFAULT_AGENT_MAX_DEPTH,
        roles: {},
      } as HostAgentsConfig,
      modelRouting: {} as Omit<HostModelRoutingConfig, 'diagnostics'>,
      diagnostics: [] as HostConfigDiagnostic[],
    };
    const read = this.readText();
    if (!read) return {...base, usable: true};
    if ('error' in read) return {...base, diagnostics: [{message: read.error}], usable: false};
    let parsed: unknown;
    try {
      parsed = Bun.TOML.parse(read.text);
    } catch {
      return {...base, diagnostics: [{message: 'config.toml is not valid TOML'}], usable: false};
    }
    const memories = (parsed as {memories?: {enabled?: unknown; max_unused_days?: unknown; auto_extract?: unknown}})
      .memories;
    const memoriesEnabled = memories?.enabled !== false;
    const memoriesAutoExtract = memories?.auto_extract === true;
    const invalidAutoExtract = memories?.auto_extract !== undefined && typeof memories.auto_extract !== 'boolean';
    const configuredDays = memories?.max_unused_days;
    const validDays = typeof configuredDays === 'number' && Number.isSafeInteger(configuredDays);
    const memoryMaxUnusedDays = validDays ? Math.min(365, Math.max(0, configuredDays)) : DEFAULT_MEMORY_MAX_UNUSED_DAYS;
    const config = loadHostConfig(parsed, this.reserved);
    const permissions = loadHostPermissions(parsed);
    const agents = loadHostAgents(parsed);
    const modelRoutingLoaded = loadHostModelRouting(parsed);
    const lsp = loadHostLspServers(parsed);
    const formatter = loadHostFormatters(parsed);
    const {diagnostics: agentDiagnostics, ...agentsConfig} = agents;
    const {diagnostics: modelRoutingDiagnostics, ...modelRouting} = modelRoutingLoaded;
    return {
      path: this.path,
      providers: config.providers,
      memoriesEnabled,
      memoriesAutoExtract,
      memoryMaxUnusedDays,
      lspServers: lsp.servers,
      formatterEnabled: formatter.enabled,
      formatterOverrides: formatter.overrides,
      permissions,
      agents: agentsConfig,
      modelRouting,
      diagnostics: [
        ...config.diagnostics,
        ...permissions.diagnostics,
        ...agentDiagnostics,
        ...modelRoutingDiagnostics,
        ...lsp.diagnostics,
        ...formatter.diagnostics,
        ...(configuredDays !== undefined && !validDays
          ? [{message: 'memories.max_unused_days must be an integer; using the default.'}]
          : []),
        ...(invalidAutoExtract ? [{message: 'memories.auto_extract must be a boolean; defaulting to false.'}] : []),
      ],
      usable: true,
    };
  }

  private write(text: string): void {
    if (Buffer.byteLength(text) > MAX_BYTES) throw new FutrynError('INVALID_INPUT');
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
    const read = this.readText();
    if (read && 'error' in read) throw new FutrynError('STORAGE');
    try {
      this.write(appendProvider(read ? read.text : '', entry));
    } catch (error) {
      throw error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT');
    }
  }

  /** Update an existing provider table in place (preserving comments and unrelated tables). */
  update(previousId: string, entry: HostProviderEntry): void {
    const read = this.readText();
    if (read && 'error' in read) throw new FutrynError('STORAGE');
    try {
      this.write(replaceProvider(read ? read.text : '', previousId, entry));
    } catch (error) {
      throw error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT');
    }
  }

  remove(id: string): boolean {
    const read = this.readText();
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

const LSP_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const LSP_EXT = /^\.[a-z0-9][a-z0-9._-]{0,15}$/i;

/** Parse user-level `[lsp.<id>]` tables from `~/.cosmew/config.toml` (ADR 0124). Never reads repo config. */
export function loadHostLspServers(parsed: unknown): {
  servers: CustomLspServerConfig[];
  diagnostics: HostConfigDiagnostic[];
} {
  const servers: CustomLspServerConfig[] = [];
  const diagnostics: HostConfigDiagnostic[] = [];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {servers, diagnostics};
  const lspSection = (parsed as {lsp?: unknown}).lsp;
  if (lspSection === undefined) return {servers, diagnostics};
  if (!lspSection || typeof lspSection !== 'object' || Array.isArray(lspSection)) {
    diagnostics.push({message: '[lsp] must be a table of language server definitions.'});
    return {servers, diagnostics};
  }
  for (const [id, raw] of Object.entries(lspSection as Record<string, unknown>)) {
    if (!LSP_ID.test(id)) {
      diagnostics.push({message: `[lsp.${id}]: invalid server id (use lowercase letters, digits, - or _).`});
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      diagnostics.push({message: `[lsp.${id}]: must be a table.`});
      continue;
    }
    const table = raw as Record<string, unknown>;
    const command = typeof table.command === 'string' ? table.command.trim() : '';
    if (!command || command.length > 512 || /[\x00-\x1f\x7f]/.test(command)) {
      diagnostics.push({message: `[lsp.${id}]: command must be a non-empty executable name or absolute path.`});
      continue;
    }
    if (!Array.isArray(table.extensions) || table.extensions.length === 0 || table.extensions.length > 20) {
      diagnostics.push({
        message: `[lsp.${id}]: extensions must be a non-empty list of file extensions (e.g. [".zig"]).`,
      });
      continue;
    }
    const extensions: string[] = [];
    let extOk = true;
    for (const item of table.extensions) {
      if (typeof item !== 'string' || !LSP_EXT.test(item)) {
        extOk = false;
        break;
      }
      extensions.push(item.toLowerCase());
    }
    if (!extOk) {
      diagnostics.push({message: `[lsp.${id}]: each extension must start with "." (e.g. ".zig").`});
      continue;
    }
    const rawArgs = table.args ?? [];
    if (
      !Array.isArray(rawArgs) ||
      rawArgs.length > 32 ||
      !rawArgs.every(a => typeof a === 'string' && !/[\x00-\x1f\x7f]/.test(a))
    ) {
      diagnostics.push({message: `[lsp.${id}]: args must be a list of strings without control characters.`});
      continue;
    }
    const rawRoots = table.roots ?? [];
    if (
      !Array.isArray(rawRoots) ||
      rawRoots.length > 20 ||
      !rawRoots.every(
        r => typeof r === 'string' && r.length > 0 && r.length <= 128 && !/[/\\]|\.\.|[\x00-\x1f\x7f]/.test(r),
      )
    ) {
      diagnostics.push({message: `[lsp.${id}]: roots must be a list of project marker filenames.`});
      continue;
    }
    const languageId =
      typeof table.language_id === 'string' && /^[a-z0-9][a-z0-9._+-]{0,31}$/i.test(table.language_id)
        ? table.language_id
        : undefined;
    if (table.language_id !== undefined && !languageId) {
      diagnostics.push({message: `[lsp.${id}]: invalid language_id; defaulting to "${id}".`});
    }
    servers.push({
      id,
      extensions: [...new Set(extensions)],
      roots: [...new Set(rawRoots as string[])],
      command,
      args: [...(rawArgs as string[])],
      ...(languageId ? {languageId} : {}),
    });
  }
  return {servers, diagnostics};
}

/** User-only formatter settings, loaded through the same trusted file reader as LSP. */
function loadHostFormatters(parsed: unknown): {
  enabled: boolean;
  overrides: FormatterOverride[];
  diagnostics: HostConfigDiagnostic[];
} {
  const overrides: FormatterOverride[] = [];
  const diagnostics: HostConfigDiagnostic[] = [];
  const raw = (parsed as {formatter?: unknown} | null)?.formatter;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (raw !== undefined) diagnostics.push({message: '[formatter] must be a table.'});
    return {enabled: true, overrides, diagnostics};
  }
  const {enabled, ...entries} = raw as Record<string, unknown>;
  if (enabled !== undefined && typeof enabled !== 'boolean')
    diagnostics.push({message: 'formatter.enabled must be a boolean.'});
  for (const [id, value] of Object.entries(entries)) {
    if (!LSP_ID.test(id) || !value || typeof value !== 'object' || Array.isArray(value)) {
      diagnostics.push({message: '[formatter] entries must be named tables with valid formatter IDs.'});
      continue;
    }
    const {command, extensions, disabled} = value as Record<string, unknown>;
    if (disabled === true) {
      overrides.push({id, disabled: true});
      continue;
    }
    if (
      (disabled !== undefined && disabled !== false) ||
      !Array.isArray(command) ||
      command.length === 0 ||
      command.length > 32 ||
      !command.every(arg => typeof arg === 'string' && arg.length <= 1024 && !/[\x00-\x1f\x7f]/.test(arg)) ||
      !(isAbsolute(command[0]) || /^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(command[0])) ||
      !Array.isArray(extensions) ||
      extensions.length === 0 ||
      extensions.length > 32 ||
      !extensions.every(ext => typeof ext === 'string' && LSP_EXT.test(ext))
    ) {
      diagnostics.push({message: `[formatter.${id}] needs an executable argv array and a list of extensions.`});
      continue;
    }
    overrides.push({id, command, extensions: [...new Set(extensions.map(ext => ext.toLowerCase()))]});
  }
  return {enabled: enabled !== false, overrides, diagnostics};
}
