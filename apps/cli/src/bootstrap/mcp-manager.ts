import {randomUUID} from 'node:crypto';
import {basename, dirname, join, resolve} from 'node:path';
import {lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {
  FutrynError,
  MCP_OAUTH_ISSUES,
  validMcpServerName,
  type CredentialVault,
  type McpManagedServer,
  type McpManagerSnapshot,
  type McpManagementAction,
  type McpManagementResult,
} from '@cosmew/contracts';
import {FileMcpSettings, FileMcpAuthStore} from '@cosmew/persistence';
import {registerConfigSecrets, terminalText} from '@cosmew/security';
import {
  McpHub,
  McpCatalog,
  McpOAuthError,
  McpOAuthService,
  parseMcpConfig,
  parseMcpEntry,
  parseMcpSnippet,
  hasMcpHostReference,
  mcpValueLooksSecret,
  mcpValueNeedsInput,
  resolveMcpValues,
  recommendedMcpRecipes,
  type McpElicitationRequest,
  type McpElicitationResult,
  type McpRoot,
  type McpSamplingRequest,
  type McpSamplingResult,
  type McpServerSpec,
} from '@cosmew/mcp';
import {createManagedMcpInstaller, type ManagedMcpInstallation, type ManagedMcpInstallerOptions} from './mcp-install';

import {discoverMcpImports, mcpImportIdentity} from './mcp-import';
import {McpConfigValues, mcpEntries as object, mcpValueView} from './mcp-values';

/** GitHub Remote MCP needs a host-registered app for browser OAuth. */
function usesGitHubPat(spec: McpServerSpec): boolean {
  if (spec.transport !== 'http') return false;
  const url = new URL(spec.url);
  return (
    url.origin === 'https://api.githubcopilot.com' &&
    !url.search &&
    (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/'))
  );
}

interface PreviousInstallation {
  installationId: string;
  packageName: string;
  version: string;
  integrity: string;
  bin?: string;
  binName?: string;
  updatedAt: string;
}

interface Metadata {
  source?: McpManagedServer['source'];
  catalogId?: string;
  installationId?: string;
  packageName?: string;
  version?: string;
  integrity?: string;
  bin?: string;
  binName?: string;
  previousInstallations?: PreviousInstallation[];
}

const MAX_PREVIOUS_INSTALLATIONS = 5;

function parsePreviousInstallations(raw: unknown): PreviousInstallation[] {
  if (!Array.isArray(raw)) return [];
  const out: PreviousInstallation[] = [];
  for (const item of raw) {
    const entry = object(item);
    if (
      typeof entry.installationId === 'string' &&
      typeof entry.packageName === 'string' &&
      typeof entry.version === 'string' &&
      typeof entry.integrity === 'string' &&
      typeof entry.updatedAt === 'string'
    ) {
      out.push({
        installationId: entry.installationId,
        packageName: entry.packageName,
        version: entry.version,
        integrity: entry.integrity,
        ...(typeof entry.bin === 'string' ? {bin: entry.bin} : {}),
        ...(typeof entry.binName === 'string' ? {binName: entry.binName} : {}),
        updatedAt: entry.updatedAt,
      });
    }
  }
  return out.slice(0, MAX_PREVIOUS_INSTALLATIONS);
}
export interface McpManagerOptions {
  directory: string;
  vault: CredentialVault;
  redact(text: string): string;
  registerSecret(secret: string): void;
  openURL(url: string): Promise<void>;
  fetch?: typeof fetch;
  installRunner?: ManagedMcpInstallerOptions['runner'];
  onChange?(): void;
  onStatusChange?(): void;
  /** Additional MCP server specs from enabled, SHA-256 trusted user plugins (ADR 0125). User mcp.json always wins on clash. */
  extraSpecs?: () => readonly McpServerSpec[];
  roots?: () => readonly McpRoot[];
  onSampling?: (request: McpSamplingRequest, signal: AbortSignal) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
}
type QueryAction = Extract<McpManagementAction, {type: 'parse' | 'import-scan' | 'search' | 'recommended'}>;
type NamedAction = Exclude<McpManagementAction, QueryAction>;
type ActionFor<U extends {type: string}, K extends string> = U extends unknown
  ? K extends U['type']
    ? U
    : never
  : never;
type NamedActionOutcome = {message?: string; logout?: McpManagementResult['logout']};

function serializeLockfile(lockfile: unknown): string | undefined {
  return lockfile === undefined ? undefined : typeof lockfile === 'string' ? lockfile : JSON.stringify(lockfile);
}

/** One user-managed lifecycle for manual/catalog servers; never exposed as a model tool. */
export class McpManager {
  readonly hub: McpHub;
  readonly auth: McpOAuthService;
  private readonly store: FileMcpSettings;
  private readonly authStore: FileMcpAuthStore;
  private readonly values: McpConfigValues;
  private readonly catalog: McpCatalog;
  private readonly installer: ReturnType<typeof createManagedMcpInstaller>;
  private readonly oauthRequired = new Set<string>();
  private readonly changing = new Set<string>();
  private readonly loggedOut = new Set<string>();
  private readonly loginControllers = new Map<
    string,
    {controller: AbortController; url: string; done: Promise<void>}
  >();
  private lastIdentity = '';
  constructor(private readonly options: McpManagerOptions) {
    this.store = new FileMcpSettings(options.directory);
    this.catalog = new McpCatalog(options.fetch);
    this.installer = createManagedMcpInstaller({
      stateDirectory: options.directory,
      fetcher: options.fetch,
      runner: options.installRunner,
    });
    this.authStore = new FileMcpAuthStore(options.directory, options.vault);
    this.values = new McpConfigValues(this.authStore, options.registerSecret);
    this.auth = new McpOAuthService({
      store: this.authStore,
      openURL: options.openURL,
      fetch: options.fetch,
      registerSecret: options.registerSecret,
    });
    let specs: McpServerSpec[] = [],
      problems: string[] = [];
    try {
      const parsed = parseMcpConfig(JSON.stringify(this.store.read().document));
      specs = this.mergeExtraSpecs(parsed.servers);
      problems = parsed.problems;
    } catch {
      problems = ['MCP user configuration could not be read.'];
    }
    this.register(specs);
    this.lastIdentity = JSON.stringify(specs);
    this.hub = new McpHub(specs, {
      configPath: join(options.directory, 'mcp.json'),
      problems,
      redact: options.redact,
      fetch: options.fetch,
      onStatusChange: options.onStatusChange,
      onToolsChanged: options.onChange,
      roots: options.roots,
      onSampling: options.onSampling,
      onElicitation: options.onElicitation,
      onElicitationComplete: options.onElicitationComplete,
      resolveSpec: spec => this.resolveSpec(spec),
      authProvider: spec => {
        if (usesGitHubPat(spec)) return undefined;
        const url = new URL(spec.url);
        return url.protocol === 'https:' || ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
          ? this.auth.getProvider(spec.url)
          : undefined;
      },
    });
    const baseHubClose = this.hub.close.bind(this.hub);
    this.hub.close = async () => {
      this.abortPendingLogins();
      await baseHubClose();
    };
  }

  abortPendingLogins(): void {
    for (const entry of this.loginControllers.values()) {
      entry.controller.abort();
    }
  }
  private register(specs: McpServerSpec[]) {
    for (const spec of specs) {
      const values = spec.transport === 'http' ? spec.headers : spec.env;
      registerConfigSecrets(values, this.options.registerSecret);
      for (const [key, value] of Object.entries(values))
        if (mcpValueLooksSecret(key, value)) this.options.registerSecret(value);
    }
  }
  private mergeExtraSpecs(userSpecs: McpServerSpec[]): McpServerSpec[] {
    const extras = this.options.extraSpecs?.() ?? [];
    if (!extras.length) return userSpecs;
    const existing = new Set(userSpecs.map(s => s.name));
    const merged = [...userSpecs];
    for (const extra of extras) {
      if (existing.has(extra.name)) continue;
      existing.add(extra.name);
      merged.push({...extra, configurationOrigin: 'plugin'});
    }
    return merged;
  }
  private read() {
    const saved = this.store.read();
    const parsed = parseMcpConfig(JSON.stringify(saved.document));
    const merged = this.mergeExtraSpecs(parsed.servers);
    this.register(merged);
    return {...saved, ...parsed, servers: merged};
  }
  userSpecs(): McpServerSpec[] {
    return this.read().servers.filter(spec => spec.configurationOrigin !== 'plugin');
  }

  notifyRootsChanged(): Promise<void> {
    return this.hub.notifyRootsChanged();
  }

  /** Change argv only. Compare the selected user spec and atomically update its revision. */
  async updateUserStdioArgs(expected: Extract<McpServerSpec, {transport: 'stdio'}>, args: string[]): Promise<boolean> {
    const {name} = expected;
    if (!validMcpServerName(name) || this.changing.has(name)) throw new FutrynError('POLICY');
    this.changing.add(name);
    try {
      const saved = this.read();
      const current = saved.servers.find(spec => spec.name === name);
      if (!current || current.configurationOrigin === 'plugin' || JSON.stringify(current) !== JSON.stringify(expected))
        throw new FutrynError('POLICY');
      const entry = {...object(saved.document.mcpServers[name]), args};
      const problems: string[] = [];
      if (parseMcpEntry(name, entry, problems)?.transport !== 'stdio' || problems.length)
        throw new FutrynError('INVALID_INPUT');
      if (JSON.stringify(args) !== JSON.stringify(expected.args)) {
        this.store.update(saved.revision, document => {
          document.mcpServers[name] = entry;
        });
        // Replacing a changed spec stops the old process and connects the new spec.
        await this.connect();
      } else {
        await this.hub.reconnect(name);
      }
      return this.hub.servers().some(server => server.name === name);
    } finally {
      this.changing.delete(name);
    }
  }
  private pluginValuesPath(): string {
    return join(this.options.directory, 'plugin-mcp-values.json');
  }

  private readPluginValues(): Record<string, {env?: Record<string, string>; headers?: Record<string, string>}> {
    const path = this.pluginValuesPath();
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 128 * 1024) return {};
      const parsed = object(JSON.parse(readFileSync(path, 'utf8')));
      const out: Record<string, {env?: Record<string, string>; headers?: Record<string, string>}> = {};
      for (const [serverName, rawServer] of Object.entries(parsed)) {
        if (!validMcpServerName(serverName)) continue;
        const entry = object(rawServer);
        const pickMap = (rawMap: unknown): Record<string, string> | undefined => {
          const rec = object(rawMap);
          const clean: Record<string, string> = {};
          for (const [k, v] of Object.entries(rec)) {
            if (typeof v === 'string' && k.length > 0 && k.length <= 128 && !/[\r\n\0]/.test(k)) clean[k] = v;
          }
          return Object.keys(clean).length > 0 ? clean : undefined;
        };
        const env = pickMap(entry.env);
        const headers = pickMap(entry.headers);
        if (env || headers) out[serverName] = {...(env ? {env} : {}), ...(headers ? {headers} : {})};
      }
      return out;
    } catch {
      return {};
    }
  }

  private writePluginValues(
    doc: Record<string, {env?: Record<string, string>; headers?: Record<string, string>}>,
  ): void {
    const path = this.pluginValuesPath();
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', {mode: 0o600});
    renameSync(tmp, path);
  }

  private getPluginOverrides(serverName: string, field: 'env' | 'headers'): Record<string, string> {
    return this.readPluginValues()[serverName]?.[field] ?? {};
  }

  /** Removes stored keyring/override values for a plugin MCP server when its plugin is uninstalled. */
  async clearPluginServerValues(serverName: string): Promise<void> {
    if (!validMcpServerName(serverName)) return;
    const all = this.readPluginValues();
    const previous = all[serverName];
    if (!previous) return;
    delete all[serverName];
    this.writePluginValues(all);
    await this.values.cleanup(serverName, previous);
  }

  private async resolveSpec(spec: McpServerSpec): Promise<McpServerSpec> {
    const field = spec.transport === 'stdio' ? 'env' : 'headers';
    const entries = spec.transport === 'stdio' ? spec.env : spec.headers;
    let bearer: string | undefined;
    if (spec.transport === 'http') {
      try {
        bearer = (await this.auth.bearer(spec.url)) ?? undefined;
      } catch {
        /* Non-OAuth transports remain valid; errors are visible in auth status. */
      }
    }
    let values: Record<string, string>;
    if (spec.configurationOrigin === 'plugin') {
      const overrides = this.getPluginOverrides(spec.name, field);
      const pluginOnly: Record<string, string> = {};
      const userOverrides: Record<string, string> = {};
      for (const [key, val] of Object.entries(entries)) {
        // When a stored OAuth/PAT bearer exists for this endpoint, drop unresolved plugin placeholder Authorization.
        if (field === 'headers' && key.toLowerCase() === 'authorization' && bearer && !Object.hasOwn(overrides, key)) {
          continue;
        }
        if (!Object.hasOwn(overrides, key)) pluginOnly[key] = val;
      }
      for (const [key, val] of Object.entries(overrides)) {
        userOverrides[key] = val;
      }
      // Security invariant: plugin-declared keys never read ambient host process.env implicitly.
      const resolvedPlugin = await resolveMcpValues(
        pluginOnly,
        {},
        (key, id) => this.authStore.readServerValue(spec.name, field, key, id),
        this.options.registerSecret,
      );
      const resolvedUser = await resolveMcpValues(
        userOverrides,
        process.env,
        (key, id) => this.authStore.readServerValue(spec.name, field, key, id),
        this.options.registerSecret,
      );
      values = {...resolvedPlugin, ...resolvedUser};
    } else {
      values = await resolveMcpValues(
        entries,
        process.env,
        (key, id) => this.authStore.readServerValue(spec.name, field, key, id),
        this.options.registerSecret,
      );
    }
    if (spec.transport === 'stdio') return {...spec, env: values};
    if (bearer) return {...spec, headers: {...values, Authorization: `Bearer ${bearer}`}};
    return {...spec, headers: values};
  }
  async connect(signal?: AbortSignal) {
    const specs = this.read().servers;
    for (const spec of specs) if (spec.transport === 'http' && this.loggedOut.has(spec.url)) spec.enabled = false;
    const identity = JSON.stringify(specs);
    if (identity !== this.lastIdentity) {
      this.options.onChange?.();
      this.lastIdentity = identity;
    }
    return this.hub.replaceSpecs(specs, signal);
  }
  async snapshot(includeAuth = true): Promise<McpManagerSnapshot> {
    const configPath = join(this.options.directory, 'mcp.json');
    try {
      const saved = this.read(),
        live = this.hub.snapshot();
      const tools = this.hub.tools();
      const servers: McpManagedServer[] = [];
      const pluginOverridesDoc = this.readPluginValues();
      for (const spec of saved.servers) {
        const entry = object(saved.document.mcpServers[spec.name]);
        const meta = object(entry.cosmew) as Metadata;
        const pluginOverride = spec.configurationOrigin === 'plugin' ? pluginOverridesDoc[spec.name] : undefined;
        const effectiveEnv = spec.transport === 'stdio' ? {...spec.env, ...(pluginOverride?.env ?? {})} : {};
        const effectiveHeaders = spec.transport === 'http' ? {...spec.headers, ...(pluginOverride?.headers ?? {})} : {};
        const observed = live.servers.find(server => server.name === spec.name);
        const connection =
          spec.enabled === false
            ? 'disabled'
            : this.loggedOut.has(spec.transport === 'http' ? spec.url : '')
              ? 'needs-auth'
              : (observed?.state ?? 'stopped');
        let auth: McpManagedServer['auth'] = {state: 'not-required'};
        if (spec.transport === 'http') {
          auth = {state: 'unknown'};
          if (includeAuth)
            try {
              const status = await this.auth.status(spec.url);
              auth =
                status.status === 'needs-login'
                  ? {
                      state:
                        connection === 'needs-auth' || this.oauthRequired.has(spec.url) || status.issue
                          ? 'needs-login'
                          : connection === 'connected'
                            ? 'not-required'
                            : 'unknown',
                    }
                  : {state: status.status, ...(status.scopes ? {scopes: status.scopes} : {})};
              if (status.issue) auth = {...auth, issue: status.issue};
            } catch {
              auth = {state: 'unknown'};
            }
          const authHeaderEntry = Object.entries(effectiveHeaders).find(
            ([key]) => key.toLowerCase() === 'authorization',
          );
          if (authHeaderEntry) {
            const [authKey, authVal] = authHeaderEntry;
            const unresolvedPluginAuth =
              spec.configurationOrigin === 'plugin' &&
              !Object.hasOwn(pluginOverride?.headers ?? {}, authKey) &&
              (hasMcpHostReference(authVal) || mcpValueNeedsInput(authVal, authKey));
            if (!unresolvedPluginAuth && !mcpValueNeedsInput(authVal, authKey)) {
              auth = {state: 'authorized'};
            } else if (auth.state === 'unknown') {
              auth = {state: 'needs-login'};
            }
          }
          if (usesGitHubPat(spec)) {
            auth = {
              ...auth,
              ...(connection === 'needs-auth' || auth.state === 'unknown' ? {state: 'needs-login'} : {}),
              method: 'github-pat',
            };
          }
        }
        let installation: McpManagedServer['installation'] =
          spec.transport === 'http' ? {state: 'not-applicable'} : {state: 'unmanaged'};
        if (spec.transport === 'stdio' && meta.installationId) {
          const installed = this.installer.list().find(item => item.installationId === meta.installationId);
          let ready =
            installed?.state === 'ready' &&
            installed.packageName === meta.packageName &&
            installed.version === meta.version;
          const expectedRoot = join(
            this.options.directory,
            'mcp-packages',
            meta.installationId,
            'node_modules',
            meta.packageName ?? '',
          );
          try {
            const executable = spec.args[0];
            ready = Boolean(
              ready &&
              executable &&
              resolve(executable) === join(expectedRoot, installed!.bin ?? '') &&
              lstatSync(executable).isFile() &&
              !lstatSync(executable).isSymbolicLink(),
            );
          } catch {
            ready = false;
          }
          const previous = parsePreviousInstallations(meta.previousInstallations);
          installation = {
            state: ready ? 'ready' : 'missing',
            id: meta.installationId,
            packageName: meta.packageName,
            version: meta.version,
            ...((installed?.integrity ?? meta.integrity) ? {integrity: installed?.integrity ?? meta.integrity} : {}),
            ...(previous[0]?.version ? {previousVersion: previous[0].version} : {}),
            ...(previous.length ? {rollbackCount: previous.length} : {}),
          };
        }
        const endpoint =
          spec.transport === 'http'
            ? (() => {
                const url = new URL(spec.url);
                return url.origin + url.pathname;
              })()
            : undefined;
        const source =
          spec.configurationOrigin === 'plugin'
            ? 'plugin'
            : ['manual', 'registry', 'recommended', 'plugin'].includes(meta.source ?? '')
              ? meta.source!
              : 'manual';
        const promptCount = this.hub.prompts().filter(prompt => prompt.server === spec.name).length;
        const viewValues = (entries: Record<string, string>, userKeys?: Readonly<Record<string, string>>) => {
          const items = mcpValueView(entries, text => terminalText(this.options.redact(text)));
          if (spec.configurationOrigin !== 'plugin') return items;
          // Plugin-declared ${VAR} references without a user override are missing until configured by the user.
          return items.map(item =>
            item.kind === 'host-env' && !(userKeys && Object.hasOwn(userKeys, item.key))
              ? {...item, kind: 'missing' as const}
              : item,
          );
        };
        servers.push({
          name: spec.name,
          transport: spec.transport,
          source,
          enabled: spec.enabled !== false,
          connection,
          auth,
          installation,
          toolCount: observed?.tools ?? 0,
          ...(promptCount ? {promptCount} : {}),
          ...(spec.transport === 'stdio' && Object.keys(effectiveEnv).length
            ? {env: viewValues(effectiveEnv, pluginOverride?.env)}
            : {}),
          ...(spec.transport === 'http' && Object.keys(effectiveHeaders).length
            ? {headers: viewValues(effectiveHeaders, pluginOverride?.headers)}
            : {}),
          tools: tools
            .filter(tool => tool.server === spec.name)
            .map(tool => ({name: this.options.redact(tool.name), description: this.options.redact(tool.description)})),
          ...(endpoint ? {endpoint: this.options.redact(endpoint)} : {}),
          ...(observed?.error ? {diagnostic: this.options.redact(observed.error)} : {}),
          ...(meta.catalogId ? {catalogId: this.options.redact(meta.catalogId)} : {}),
        });
      }
      for (const [name, raw] of Object.entries(saved.document.mcpServers)) {
        if (servers.some(server => server.name === name)) continue;
        const entry = object(raw);
        servers.push({
          name: this.options.redact(name),
          transport: typeof entry.url === 'string' ? 'http' : 'stdio',
          source: 'manual',
          enabled: entry.enabled !== false,
          connection: 'failed',
          auth: {state: 'unknown'},
          installation: {state: 'unmanaged'},
          toolCount: 0,
          tools: [],
          diagnostic: 'Invalid or unsupported configuration. Edit or remove this entry.',
        });
      }
      return {
        supported: true,
        configPath,
        servers,
        problems: [...new Set([...saved.problems, ...live.problems])].map(text => this.options.redact(text)),
      };
    } catch {
      return {
        supported: true,
        configPath,
        servers: [],
        problems: ['MCP user configuration could not be read. Fix the file before making changes.'],
      };
    }
  }

  /** Model-facing projection. Reads local metadata without authenticating, starting or contacting a server. */
  settingsView() {
    const management = '/mcp';
    try {
      const {servers, problems} = this.read();
      const live = new Map(this.hub.snapshot().servers.map(server => [server.name, server]));
      const visible = (value: string) => terminalText(this.options.redact(value)).slice(0, 128);
      return {
        management,
        addServer: '/mcp add',
        servers: servers.slice(0, 16).map(spec => {
          const observed = live.get(spec.name);
          const executable = spec.transport === 'stdio' ? basename(spec.command.replaceAll('\\', '/')) : undefined;
          return {
            name: visible(spec.name),
            transport: spec.transport,
            connection:
              spec.enabled === false
                ? 'disabled'
                : spec.transport === 'http' && this.loggedOut.has(spec.url)
                  ? 'needs-auth'
                  : (observed?.state ?? 'stopped'),
            toolCount: observed?.tools ?? 0,
            ...(executable ? {executable: visible(executable)} : {}),
          };
        }),
        ...(servers.length > 16 ? {omittedServers: servers.length - 16} : {}),
        ...(problems.length ? {configurationIssues: problems.length} : {}),
      };
    } catch {
      return {management, available: false, message: 'MCP user configuration could not be read.'};
    }
  }
  private change(
    name: string,
    update: (entry: Record<string, unknown> | undefined) => Record<string, unknown> | undefined,
  ) {
    const saved = this.read();
    this.store.update(saved.revision, document => {
      const original = Object.hasOwn(document.mcpServers, name) ? object(document.mcpServers[name]) : undefined;
      const entry = update(original);
      if (entry) document.mcpServers[name] = entry;
      else delete document.mcpServers[name];
    });
    this.options.onChange?.();
  }
  private removeUnreferencedInstallation(installationId: string) {
    const current = this.read();
    const stillReferenced = current.servers.some(other => {
      const m = object(object(current.document.mcpServers[other.name]).cosmew);
      if (m.installationId === installationId) return true;
      return parsePreviousInstallations(m.previousInstallations).some(p => p.installationId === installationId);
    });
    if (!stillReferenced) {
      try {
        this.installer.remove(installationId);
      } catch {
        /* already removed or missing */
      }
    }
  }
  private async removeValues(name: string) {
    let previous: Record<string, unknown> | undefined;
    this.change(name, entry => {
      previous = entry;
      return undefined;
    });
    await this.values.cleanup(name, previous);
  }

  private async clearInlineAuthorization(name: string) {
    let previous: Record<string, unknown> | undefined;
    let next: Record<string, unknown> | undefined;
    this.change(name, entry => {
      if (!entry) throw new FutrynError('NOT_FOUND');
      previous = entry;
      next = {
        ...entry,
        headers: Object.fromEntries(
          Object.entries(object(entry.headers)).filter(([key]) => key.toLowerCase() !== 'authorization'),
        ),
      };
      return next;
    });
    await this.values.cleanup(name, previous, next);
  }

  private async saveValues(
    name: string,
    next: Record<string, unknown>,
    saved: ReturnType<McpManager['read']>,
    secrets: Record<string, string> | undefined,
    signal?: AbortSignal,
    previewOriginName?: string,
  ) {
    const problems: string[] = [];
    const spec = parseMcpEntry(name, next, problems);
    if (!spec || problems.length) throw new FutrynError('INVALID_INPUT');
    const field = spec.transport === 'http' ? 'headers' : 'env';
    const entries = spec.transport === 'http' ? spec.headers : spec.env;
    const previous = Object.hasOwn(saved.document.mcpServers, name)
      ? object(saved.document.mcpServers[name])
      : undefined;
    let committed = false;
    try {
      await this.values.publish(
        name,
        field,
        mcpImportIdentity(spec),
        entries,
        previous,
        secrets,
        values => {
          signal?.throwIfAborted();
          this.options.onChange?.();
          this.store.update(saved.revision, document => {
            document.mcpServers[name] = {...next, [field]: values};
          });
          committed = true;
        },
        previewOriginName,
      );
    } finally {
      if (committed) await this.connect(signal?.aborted ? undefined : signal);
    }
  }

  private readonly queryHandlers: {
    [K in QueryAction['type']]: (
      action: ActionFor<QueryAction, K>,
      signal: AbortSignal | undefined,
      workspace: string,
    ) => Promise<McpManagementResult>;
  } = {
    parse: async action => {
      if (typeof action.text !== 'string') throw new FutrynError('INVALID_INPUT');
      const {candidates, problems} = parseMcpSnippet(action.text);
      return {snapshot: await this.snapshot(false), candidates: candidates.map(this.values.preview('parse')), problems};
    },
    'import-scan': async (_action, _signal, workspace) => {
      const sources = discoverMcpImports(this.read().servers, workspace);
      const preview = this.values.preview('import-scan');
      const importSources = sources.map(source => ({
        ...source,
        candidates: source.candidates.map(candidate => ({
          ...preview(candidate),
          alreadyConfigured: candidate.alreadyConfigured,
        })),
      }));
      return {snapshot: await this.snapshot(false), importSources};
    },
    search: async (action, signal) => {
      const page = await this.catalog.search(action.query, {cursor: action.cursor, signal});
      return {snapshot: await this.snapshot(), ...page};
    },
    recommended: async () => ({snapshot: await this.snapshot(), entries: recommendedMcpRecipes()}),
  };

  private readonly namedHandlers: {
    [K in NamedAction['type']]: (
      action: ActionFor<NamedAction, K>,
      signal: AbortSignal | undefined,
    ) => Promise<NamedActionOutcome>;
  } = {
    add: (action, signal) => this.upsertServer(action, signal),
    edit: (action, signal) => this.upsertServer(action, signal),
    install: (action, signal) => this.installManagedServer(action, signal),
    'set-env': (action, signal) => this.updateServerValues(action, signal),
    'set-headers': (action, signal) => this.updateServerValues(action, signal),
    'secure-env': (action, signal) => this.updateServerValues(action, signal),
    remove: (action, signal) => this.removeServer(action.name, signal),
    enable: (action, signal) => this.setServerEnabled(action.name, true, signal),
    disable: (action, signal) => this.setServerEnabled(action.name, false, signal),
    update: (action, signal) => this.updateManagedServer(action, signal),
    rollback: (action, signal) => this.rollbackManagedServer(action.name, signal),
    login: (action, signal) => this.loginServer(action, signal),
    logout: (action, signal) => this.logoutServer(action.name, signal),
    credentials: (action, signal) => this.updateServerCredentials(action, signal),
    reconnect: (action, signal) => this.reconnectServer(action.name, signal),
    doctor: (action, signal) => this.reconnectServer(action.name, signal),
  };

  private existingServerContext(name: string) {
    const saved = this.read();
    const spec = saved.servers.find(server => server.name === name);
    if (!spec) throw new FutrynError('NOT_FOUND');
    const previous = object(saved.document.mcpServers[name]);
    const meta = object(previous.cosmew) as Metadata;
    const originalIdentity = JSON.stringify(spec);
    const ensureCurrent = () => {
      if (JSON.stringify(this.read().servers.find(server => server.name === name)) !== originalIdentity) {
        throw new FutrynError('POLICY');
      }
    };
    return {saved, spec, previous, meta, ensureCurrent};
  }

  private async upsertServer(
    action: Extract<NamedAction, {type: 'add' | 'edit'}>,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    const {name, config} = action;
    if (config.transport !== 'http' && config.transport !== 'stdio') throw new FutrynError('INVALID_INPUT');
    const saved = this.read();
    const exists = Object.hasOwn(saved.document.mcpServers, name);
    if (action.type === 'add' && (exists || saved.servers.some(server => server.name === name))) {
      throw new FutrynError('INVALID_INPUT');
    }
    if (action.type === 'edit' && !exists) throw new FutrynError('NOT_FOUND');
    if (
      action.type === 'add' &&
      action.previewOriginName !== undefined &&
      !validMcpServerName(action.previewOriginName)
    ) {
      throw new FutrynError('INVALID_INPUT');
    }
    const previous = object(saved.document.mcpServers[name]);
    const previousMeta = object(previous.cosmew);
    if (action.type === 'edit' && previousMeta.installationId) throw new FutrynError('UNSUPPORTED');
    const baseRaw =
      config.transport === 'http'
        ? {url: config.url, headers: config.headers ?? (config.url === previous.url ? previous.headers : undefined)}
        : {command: config.command, args: config.args ?? [], env: config.env ?? previous.env};
    const catalogId = action.type === 'add' ? action.catalogId : previousMeta.catalogId;
    await this.saveValues(
      name,
      {
        ...baseRaw,
        enabled: config.enabled ?? previous.enabled ?? true,
        cosmew: {
          source: action.type === 'add' ? (action.source ?? 'manual') : (previousMeta.source ?? 'manual'),
          ...(typeof catalogId === 'string' ? {catalogId: catalogId.slice(0, 256)} : {}),
        },
      },
      saved,
      action.secrets,
      signal,
      action.type === 'add' ? action.previewOriginName : undefined,
    );
    return {
      message:
        action.type === 'add'
          ? 'Server added. Connection and authentication are shown separately.'
          : 'Server updated. Connection and authentication are shown separately.',
    };
  }

  private async installManagedServer(
    action: Extract<NamedAction, {type: 'install'}>,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    const {name} = action;
    if (this.read().servers.some(server => server.name === name)) throw new FutrynError('INVALID_INPUT');
    const installed = await this.installer.install(
      {...action, id: name, lockfile: serializeLockfile(action.lockfile)},
      signal,
    );
    try {
      signal?.throwIfAborted();
      this.change(name, previous => {
        if (previous) throw new FutrynError('INVALID_INPUT');
        const {transport: _transport, ...config} = installed.spec;
        return {
          ...config,
          enabled: true,
          cosmew: {
            source: action.catalogId ? 'registry' : 'manual',
            catalogId: action.catalogId,
            installationId: installed.installationId,
            packageName: installed.packageName,
            version: installed.version,
            integrity: installed.integrity,
            bin: installed.bin,
            ...(action.bin ? {binName: action.bin} : {}),
          },
        };
      });
    } catch (error) {
      this.installer.remove(installed.installationId);
      throw error;
    }
    await this.connect(signal);
    return {message: 'Pinned package installed with lifecycle scripts disabled.'};
  }

  private async updateServerValues(
    action: Extract<NamedAction, {type: 'set-env' | 'set-headers' | 'secure-env'}>,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    const {saved, spec, previous} = this.existingServerContext(action.name);
    const field = spec.transport === 'http' ? 'headers' : 'env';
    const entries = spec.transport === 'http' ? spec.headers : spec.env;
    const update = action.type === 'set-env' ? action.env : action.type === 'set-headers' ? action.headers : {};
    const secrets = action.type === 'secure-env' ? undefined : action.secrets;
    if (
      (action.type === 'set-env' && field !== 'env') ||
      (action.type === 'set-headers' && field !== 'headers') ||
      object(update) !== update ||
      Object.keys(secrets ?? {}).some(key => !Object.hasOwn(update, key) || update[key] === null)
    ) {
      throw new FutrynError('INVALID_INPUT');
    }
    if (spec.configurationOrigin === 'plugin') {
      const allOverrides = this.readPluginValues();
      const prevPlugin = allOverrides[action.name] ?? {};
      const currentOverrides = prevPlugin[field] ?? {};
      const mergedOverrides: Record<string, string> = {...currentOverrides};
      for (const [k, v] of Object.entries(update)) {
        if (v === null) delete mergedOverrides[k];
        else mergedOverrides[k] = v;
      }
      if (action.type === 'secure-env') {
        for (const [k, v] of Object.entries(entries)) {
          if (!Object.hasOwn(mergedOverrides, k)) mergedOverrides[k] = v;
        }
      }
      let committed = false;
      try {
        await this.values.publish(
          action.name,
          field,
          mcpImportIdentity(spec),
          mergedOverrides,
          prevPlugin,
          secrets,
          published => {
            signal?.throwIfAborted();
            const nextEntry = {...prevPlugin, [field]: published};
            if (Object.keys(published).length === 0) delete nextEntry[field];
            if (!nextEntry.env && !nextEntry.headers) delete allOverrides[action.name];
            else allOverrides[action.name] = nextEntry;
            this.writePluginValues(allOverrides);
            this.options.onChange?.();
            committed = true;
          },
        );
      } finally {
        if (committed) {
          await this.connect(signal?.aborted ? undefined : signal);
          await this.hub.reconnect(action.name, signal?.aborted ? undefined : signal);
        }
      }
      return {message: 'Plugin MCP configuration values saved securely.'};
    }
    if (!Object.hasOwn(saved.document.mcpServers, action.name)) throw new FutrynError('UNSUPPORTED');
    const values = Object.fromEntries(Object.entries({...entries, ...update}).filter(([, value]) => value !== null));
    await this.saveValues(action.name, {...previous, [field]: values}, saved, secrets, signal);
    return {message: 'MCP configuration values saved.'};
  }

  private async setServerEnabled(
    name: string,
    enabled: boolean,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    const {spec} = this.existingServerContext(name);
    if (enabled && spec.transport === 'http') this.loggedOut.delete(spec.url);
    this.change(name, entry => ({...entry!, enabled}));
    await this.connect(signal);
    return {};
  }

  private commitManagedChange(
    name: string,
    pkg: ManagedMcpInstallation,
    meta: Pick<Metadata, 'source' | 'catalogId'>,
    extra: {binName?: string; previousInstallations?: PreviousInstallation[]},
    ensureCurrent: () => void,
  ) {
    ensureCurrent();
    this.change(name, entry => {
      if (!entry) throw new FutrynError('NOT_FOUND');
      const {transport: _transport, ...config} = pkg.spec;
      return {
        ...config,
        env: object(entry.env),
        enabled: entry.enabled !== false,
        cosmew: {
          source: meta.source ?? 'manual',
          ...(meta.catalogId ? {catalogId: meta.catalogId} : {}),
          installationId: pkg.installationId,
          packageName: pkg.packageName,
          version: pkg.version,
          integrity: pkg.integrity,
          bin: pkg.bin,
          ...(extra.binName ? {binName: extra.binName} : {}),
          ...(extra.previousInstallations ? {previousInstallations: extra.previousInstallations} : {}),
        },
      };
    });
  }

  private async updateManagedServer(
    action: ActionFor<NamedAction, 'update'>,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    const {name} = action;
    const {spec, meta, ensureCurrent} = this.existingServerContext(name);
    if (spec.transport !== 'stdio' || !meta.installationId || !meta.packageName) throw new FutrynError('UNSUPPORTED');
    const previousList = parsePreviousInstallations(meta.previousInstallations);
    const currentRecord = this.installer.list().find(item => item.installationId === meta.installationId);
    const selectedBinName = action.bin ?? meta.binName;
    const installed = await this.installer.install(
      {
        id: name,
        packageName: meta.packageName,
        version: action.version,
        integrity: action.integrity,
        bin: selectedBinName,
        lockfile: serializeLockfile(action.lockfile),
      },
      signal,
    );
    const nextPrevious: PreviousInstallation[] = [
      ...(currentRecord
        ? [
            {
              installationId: currentRecord.installationId,
              packageName: currentRecord.packageName,
              version: currentRecord.version,
              integrity: currentRecord.integrity,
              ...(currentRecord.bin ? {bin: currentRecord.bin} : {}),
              ...(meta.binName ? {binName: meta.binName} : {}),
              updatedAt: new Date().toISOString(),
            },
          ]
        : []),
      ...previousList.filter(item => item.installationId !== currentRecord?.installationId),
    ];
    const keptPrevious = nextPrevious.slice(0, MAX_PREVIOUS_INSTALLATIONS);
    const evicted = nextPrevious.slice(MAX_PREVIOUS_INSTALLATIONS);
    try {
      signal?.throwIfAborted();
      this.commitManagedChange(
        name,
        installed,
        meta,
        {binName: selectedBinName, previousInstallations: keptPrevious},
        ensureCurrent,
      );
    } catch (error) {
      this.installer.remove(installed.installationId);
      throw error;
    }
    await this.connect(signal);
    for (const stale of evicted) {
      this.removeUnreferencedInstallation(stale.installationId);
    }
    return {
      message: `Updated ${name} (${installed.packageName}) from ${meta.version ?? 'unknown'} to ${installed.version}.`,
    };
  }

  private async rollbackManagedServer(name: string, signal: AbortSignal | undefined): Promise<NamedActionOutcome> {
    const {spec, meta, ensureCurrent} = this.existingServerContext(name);
    if (spec.transport !== 'stdio' || !meta.installationId || !meta.packageName) throw new FutrynError('UNSUPPORTED');
    const previousList = parsePreviousInstallations(meta.previousInstallations);
    const target = previousList[0];
    if (!target) throw new FutrynError('NOT_FOUND');
    const restored = this.installer.resolveExecutable(
      target.installationId,
      target.packageName,
      target.version,
      target.integrity,
    );
    const discardedId = meta.installationId;
    signal?.throwIfAborted();
    this.commitManagedChange(
      name,
      restored,
      meta,
      {
        binName: target.binName,
        ...(previousList.length > 1 ? {previousInstallations: previousList.slice(1)} : {}),
      },
      ensureCurrent,
    );
    await this.connect(signal);
    if (discardedId !== restored.installationId) {
      this.removeUnreferencedInstallation(discardedId);
    }
    return {message: `Rolled back ${name} (${restored.packageName}) to ${restored.version}.`};
  }

  private async removeServer(name: string, signal: AbortSignal | undefined): Promise<NamedActionOutcome> {
    const saved = this.read();
    const spec = saved.servers.find(server => server.name === name);
    if (!spec) {
      if (Object.hasOwn(saved.document.mcpServers, name)) {
        await this.removeValues(name);
        await this.connect(signal);
        return {message: 'Invalid server entry removed.'};
      }
      throw new FutrynError('NOT_FOUND');
    }
    const {meta, ensureCurrent} = this.existingServerContext(name);
    let logout: McpManagementResult['logout'];
    await this.hub.setEnabled(name, false, signal);
    if (
      spec.transport === 'http' &&
      !saved.servers.some(other => other.name !== name && other.transport === 'http' && other.url === spec.url)
    ) {
      logout = await this.auth.logout(spec.url);
    }
    ensureCurrent();
    await this.removeValues(name);
    await this.connect(signal);
    const candidates = [
      ...(meta.installationId ? [meta.installationId] : []),
      ...parsePreviousInstallations(meta.previousInstallations).map(item => item.installationId),
    ];
    for (const id of new Set(candidates)) this.removeUnreferencedInstallation(id);
    return {
      logout,
      message:
        spec.transport === 'http'
          ? 'Server removed. Data kept by the remote service was not deleted.'
          : 'Server removed.',
    };
  }

  private async setServerBearer(
    name: string,
    spec: McpServerSpec,
    ensureCurrent: () => void,
    bearer: string | null | undefined,
    expectedEndpoint: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
    if (expectedEndpoint !== undefined) {
      const endpoint = new URL(spec.url);
      if (endpoint.origin + endpoint.pathname !== expectedEndpoint) throw new FutrynError('POLICY');
    }
    if (bearer === undefined) throw new FutrynError('INVALID_INPUT');
    if (this.hub.snapshot().servers.some(server => server.name === name)) {
      await this.hub.setEnabled(name, false, signal);
    }
    signal?.throwIfAborted();
    ensureCurrent();
    if (bearer === null) await this.auth.clearBearer(spec.url);
    else await this.auth.setBearer(spec.url, bearer);
    this.loggedOut.delete(spec.url);
    ensureCurrent();
    if (spec.configurationOrigin !== 'plugin') await this.clearInlineAuthorization(name);
    this.options.onChange?.();
    await this.connect(signal);
    await this.hub.setEnabled(name, spec.enabled !== false, signal);
    return {message: bearer === null ? 'Stored bearer credential cleared.' : 'Bearer credential saved securely.'};
  }

  private async loginServer(
    action: Extract<NamedAction, {type: 'login'}>,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    const {name} = action;
    const {spec, ensureCurrent} = this.existingServerContext(name);
    const github = usesGitHubPat(spec);
    if (github && action.bearer === undefined) {
      throw new Error(`GitHub MCP requires a personal access token. Use cosmew mcp credentials ${name}.`);
    }
    if (!github && action.bearer !== undefined) throw new FutrynError('INVALID_INPUT');
    if (action.bearer !== undefined) {
      return this.setServerBearer(name, spec, ensureCurrent, action.bearer, undefined, signal);
    }
    if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
    this.oauthRequired.add(spec.url);
    await this.auth.login(spec.url, {signal});
    ensureCurrent();
    this.loggedOut.delete(spec.url);
    this.options.onChange?.();
    await this.connect(signal);
    await this.hub.setEnabled(name, spec.enabled !== false, signal);
    await this.hub.reconnect(name, signal);
    return {message: 'Sign-in completed.'};
  }

  private async logoutServer(name: string, signal: AbortSignal | undefined): Promise<NamedActionOutcome> {
    const {saved, spec, ensureCurrent} = this.existingServerContext(name);
    if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
    for (const peer of saved.servers) {
      if (peer.transport === 'http' && peer.url === spec.url) await this.hub.setEnabled(peer.name, false, signal);
    }
    const logout = await this.auth.logout(spec.url);
    ensureCurrent();
    for (const peer of saved.servers) {
      if (peer.transport === 'http' && peer.url === spec.url && peer.configurationOrigin !== 'plugin') {
        await this.clearInlineAuthorization(peer.name);
      }
    }
    this.loggedOut.add(spec.url);
    this.oauthRequired.add(spec.url);
    this.options.onChange?.();
    return {
      logout,
      message: logout.remoteRevoked
        ? 'Local credentials cleared and remote access revoked.'
        : 'Local credentials cleared. Remote revocation was not confirmed.',
    };
  }

  private async updateServerCredentials(
    action: Extract<NamedAction, {type: 'credentials'}>,
    signal: AbortSignal | undefined,
  ): Promise<NamedActionOutcome> {
    const {spec, ensureCurrent} = this.existingServerContext(action.name);
    return this.setServerBearer(action.name, spec, ensureCurrent, action.bearer, action.expectedEndpoint, signal);
  }

  private async reconnectServer(name: string, signal: AbortSignal | undefined): Promise<NamedActionOutcome> {
    const {spec} = this.existingServerContext(name);
    if (spec.transport === 'http') this.loggedOut.delete(spec.url);
    await this.connect(signal);
    await this.hub.setEnabled(name, spec.enabled !== false, signal);
    await this.hub.reconnect(name, signal);
    return {message: 'Connection checked. Inspect status and diagnostics.'};
  }

  private async abortPendingLogin(name: string, includeSameUrl: boolean, signal?: AbortSignal): Promise<void> {
    const waiters: Promise<void>[] = [];
    const direct = this.loginControllers.get(name);
    if (direct) {
      direct.controller.abort();
      waiters.push(direct.done);
    }
    if (includeSameUrl) {
      let targetUrl = direct?.url;
      if (!targetUrl) {
        try {
          const spec = this.read().servers.find(server => server.name === name);
          if (spec?.transport === 'http') targetUrl = spec.url;
        } catch {
          /* Config problems are handled by the requested action. */
        }
      }
      if (targetUrl) {
        for (const [peerName, entry] of this.loginControllers) {
          if (peerName !== name && entry.url === targetUrl) {
            entry.controller.abort();
            waiters.push(entry.done);
          }
        }
      }
    }
    if (!waiters.length) return;
    if (!signal) {
      await Promise.allSettled(waiters);
      return;
    }
    if (signal.aborted) throw new FutrynError('CANCELLED');
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new FutrynError('CANCELLED'));
      signal.addEventListener('abort', onAbort, {once: true});
      Promise.allSettled(waiters).then(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  }

  async perform(
    action: McpManagementAction,
    signal?: AbortSignal,
    workspace = process.cwd(),
  ): Promise<McpManagementResult> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (
      action.type === 'parse' ||
      action.type === 'import-scan' ||
      action.type === 'search' ||
      action.type === 'recommended'
    ) {
      const handle = this.queryHandlers[action.type] as (
        action: QueryAction,
        signal: AbortSignal | undefined,
        workspace: string,
      ) => Promise<McpManagementResult>;
      return handle(action, signal, workspace);
    }
    const name = action.name;
    if (!validMcpServerName(name)) throw new FutrynError('INVALID_INPUT');
    if (
      action.type === 'disable' ||
      action.type === 'remove' ||
      action.type === 'logout' ||
      action.type === 'credentials'
    ) {
      await this.abortPendingLogin(name, action.type === 'logout', signal);
    }
    if (this.changing.has(name)) throw new FutrynError('RUNTIME_UNAVAILABLE');
    let loginController: AbortController | undefined;
    let releaseLoginTracking: (() => void) | undefined;
    if (action.type === 'login') {
      loginController = new AbortController();
      const done = new Promise<void>(resolve => {
        releaseLoginTracking = resolve;
      });
      let url = '';
      try {
        const spec = this.read().servers.find(server => server.name === name);
        if (spec?.transport === 'http') url = spec.url;
      } catch {
        /* Config problems are handled by loginServer. */
      }
      this.loginControllers.set(name, {controller: loginController, url, done});
    }
    this.changing.add(name);
    const effectiveSignal =
      loginController && signal
        ? AbortSignal.any([signal, loginController.signal])
        : (loginController?.signal ?? signal);
    try {
      const handle = this.namedHandlers[action.type] as (
        action: NamedAction,
        signal: AbortSignal | undefined,
      ) => Promise<NamedActionOutcome>;
      const outcome = await handle(action, effectiveSignal);
      return {
        snapshot: await this.snapshot(),
        ...(outcome.message ? {message: outcome.message} : {}),
        ...(outcome.logout ? {logout: outcome.logout} : {}),
      };
    } catch (error) {
      if (signal?.aborted || loginController?.signal.aborted) throw new FutrynError('CANCELLED');
      if (error instanceof FutrynError) throw error;
      if (error instanceof McpOAuthError) {
        const issue = new FutrynError('AUTH');
        if (error.issue === 'registration-failed' && error.registrationStatus === 403) {
          issue.message =
            'The OAuth provider refused to register Cosmew (HTTP 403). Check whether the provider supports Cosmew or requires client approval.';
          throw issue;
        }
        issue.message =
          MCP_OAUTH_ISSUES[error.issue] +
          (action.type === 'login'
            ? ` If the provider supplies a bearer token, use cosmew mcp credentials ${action.name}.`
            : '');
        throw issue;
      }
      const safe = new FutrynError('INVALID_INPUT');
      safe.message = this.options
        .redact(error instanceof Error ? error.message : 'MCP operation failed.')
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .slice(0, 300);
      throw safe;
    } finally {
      this.changing.delete(name);
      if (loginController) {
        const current = this.loginControllers.get(name);
        if (current?.controller === loginController) this.loginControllers.delete(name);
        releaseLoginTracking?.();
      }
    }
  }
}
