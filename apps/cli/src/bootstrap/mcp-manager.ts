import {basename, join, resolve} from 'node:path';
import {lstatSync} from 'node:fs';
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
  mcpValueLooksSecret,
  resolveMcpValues,
  recommendedMcpRecipes,
  type McpElicitationRequest,
  type McpElicitationResult,
  type McpRoot,
  type McpSamplingRequest,
  type McpSamplingResult,
  type McpServerSpec,
} from '@cosmew/mcp';
import {createManagedMcpInstaller, type ManagedMcpInstallerOptions} from './mcp-install';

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
  private async resolveSpec(spec: McpServerSpec): Promise<McpServerSpec> {
    const field = spec.transport === 'stdio' ? 'env' : 'headers';
    const entries = spec.transport === 'stdio' ? spec.env : spec.headers;
    const values =
      spec.configurationOrigin === 'plugin'
        ? entries
        : await resolveMcpValues(
            entries,
            process.env,
            (key, id) => this.authStore.readServerValue(spec.name, field, key, id),
            this.options.registerSecret,
          );
    if (spec.transport === 'stdio') return {...spec, env: values};
    try {
      const bearer = await this.auth.bearer(spec.url);
      if (bearer) return {...spec, headers: {...values, Authorization: `Bearer ${bearer}`}};
    } catch {
      /* Non-OAuth transports remain valid; errors are visible in auth status. */
    }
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
      for (const spec of saved.servers) {
        const entry = object(saved.document.mcpServers[spec.name]);
        const meta = object(entry.cosmew) as Metadata;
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
          if (Object.keys(spec.headers).some(key => key.toLowerCase() === 'authorization'))
            auth = {state: 'authorized'};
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
        const source = ['manual', 'registry', 'recommended', 'plugin'].includes(meta.source ?? '')
          ? meta.source!
          : 'manual';
        const promptCount = this.hub.prompts().filter(prompt => prompt.server === spec.name).length;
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
          ...(spec.transport === 'stdio' && Object.keys(spec.env).length
            ? {env: mcpValueView(spec.env, text => terminalText(this.options.redact(text)))}
            : {}),
          ...(spec.transport === 'http' && Object.keys(spec.headers).length
            ? {headers: mcpValueView(spec.headers, text => terminalText(this.options.redact(text)))}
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
      await this.values.publish(name, field, mcpImportIdentity(spec), entries, previous, secrets, values => {
        signal?.throwIfAborted();
        this.options.onChange?.();
        this.store.update(saved.revision, document => {
          document.mcpServers[name] = {...next, [field]: values};
        });
        committed = true;
      });
    } finally {
      if (committed) await this.connect(signal?.aborted ? undefined : signal);
    }
  }

  async perform(
    action: McpManagementAction,
    signal?: AbortSignal,
    workspace = process.cwd(),
  ): Promise<McpManagementResult> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (action.type === 'parse') {
      if (typeof action.text !== 'string') throw new FutrynError('INVALID_INPUT');
      const {candidates, problems} = parseMcpSnippet(action.text);
      return {snapshot: await this.snapshot(false), candidates: candidates.map(this.values.preview('parse')), problems};
    }
    if (action.type === 'import-scan') {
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
    }
    if (action.type === 'search') {
      const page = await this.catalog.search(action.query, {cursor: action.cursor, signal});
      return {snapshot: await this.snapshot(), ...page};
    }
    if (action.type === 'recommended') return {snapshot: await this.snapshot(), entries: recommendedMcpRecipes()};
    const name = action.name;
    if (!validMcpServerName(name)) throw new FutrynError('INVALID_INPUT');
    if (this.changing.has(name)) throw new FutrynError('RUNTIME_UNAVAILABLE');
    this.changing.add(name);
    try {
      let message: string | undefined, logout: McpManagementResult['logout'];
      if (action.type === 'add' || action.type === 'edit') {
        const config = action.config;
        if (config.transport !== 'http' && config.transport !== 'stdio') throw new FutrynError('INVALID_INPUT');
        const saved = this.read();
        const exists = Object.hasOwn(saved.document.mcpServers, name);
        if (action.type === 'add' && (exists || saved.servers.some(server => server.name === name)))
          throw new FutrynError('INVALID_INPUT');
        if (action.type === 'edit' && !exists) throw new FutrynError('NOT_FOUND');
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
        );
        message =
          action.type === 'add'
            ? 'Server added. Connection and authentication are shown separately.'
            : 'Server updated. Connection and authentication are shown separately.';
      } else if (action.type === 'install') {
        if (this.read().servers.some(server => server.name === name)) throw new FutrynError('INVALID_INPUT');
        const installed = await this.installer.install(
          {
            ...action,
            id: name,
            lockfile:
              action.lockfile === undefined
                ? undefined
                : typeof action.lockfile === 'string'
                  ? action.lockfile
                  : JSON.stringify(action.lockfile),
          },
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
        message = 'Pinned package installed with lifecycle scripts disabled.';
      } else {
        const saved = this.read();
        const spec = saved.servers.find(server => server.name === name);
        const previous = object(saved.document.mcpServers[name]);
        if (!spec) {
          if (action.type === 'remove' && Object.hasOwn(saved.document.mcpServers, name)) {
            await this.removeValues(name);
            await this.connect(signal);
            return {snapshot: await this.snapshot(), message: 'Invalid server entry removed.'};
          }
          throw new FutrynError('NOT_FOUND');
        }
        if (action.type === 'set-env' || action.type === 'set-headers' || action.type === 'secure-env') {
          if (!Object.hasOwn(saved.document.mcpServers, name)) throw new FutrynError('UNSUPPORTED');
          const field = spec.transport === 'http' ? 'headers' : 'env';
          const entries = spec.transport === 'http' ? spec.headers : spec.env;
          const update = action.type === 'set-env' ? action.env : action.type === 'set-headers' ? action.headers : {};
          const secrets = action.type === 'secure-env' ? undefined : action.secrets;
          if (
            (action.type === 'set-env' && field !== 'env') ||
            (action.type === 'set-headers' && field !== 'headers') ||
            object(update) !== update ||
            Object.keys(secrets ?? {}).some(key => !Object.hasOwn(update, key) || update[key] === null)
          )
            throw new FutrynError('INVALID_INPUT');
          const values = Object.fromEntries(
            Object.entries({...entries, ...update}).filter(([, value]) => value !== null),
          );
          await this.saveValues(name, {...previous, [field]: values}, saved, secrets, signal);
          return {snapshot: await this.snapshot(), message: 'MCP configuration values saved.'};
        }
        if (action.type === 'login') {
          const github = usesGitHubPat(spec);
          if (github && action.bearer === undefined)
            throw new Error(`GitHub MCP requires a personal access token. Use cosmew mcp credentials ${name}.`);
          if (!github && action.bearer !== undefined) throw new FutrynError('INVALID_INPUT');
        }
        const meta = object(object(saved.document.mcpServers[name]).cosmew) as Metadata;
        const originalIdentity = JSON.stringify(spec);
        const ensureCurrent = () => {
          if (JSON.stringify(this.read().servers.find(server => server.name === name)) !== originalIdentity)
            throw new FutrynError('POLICY');
        };
        if (action.type === 'enable' || action.type === 'disable') {
          if (action.type === 'enable' && spec.transport === 'http') this.loggedOut.delete(spec.url);
          this.change(name, entry => ({...entry!, enabled: action.type === 'enable'}));
          await this.connect(signal);
        } else if (action.type === 'update') {
          if (spec.transport !== 'stdio' || !meta.installationId || !meta.packageName)
            throw new FutrynError('UNSUPPORTED');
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
              lockfile:
                action.lockfile === undefined
                  ? undefined
                  : typeof action.lockfile === 'string'
                    ? action.lockfile
                    : JSON.stringify(action.lockfile),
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
            ensureCurrent();
            this.change(name, entry => {
              if (!entry) throw new FutrynError('NOT_FOUND');
              const {transport: _transport, ...config} = installed.spec;
              return {
                ...config,
                env: object(entry.env),
                enabled: entry.enabled !== false,
                cosmew: {
                  source: meta.source ?? 'manual',
                  ...(meta.catalogId ? {catalogId: meta.catalogId} : {}),
                  installationId: installed.installationId,
                  packageName: installed.packageName,
                  version: installed.version,
                  integrity: installed.integrity,
                  bin: installed.bin,
                  ...(selectedBinName ? {binName: selectedBinName} : {}),
                  previousInstallations: keptPrevious,
                },
              };
            });
          } catch (error) {
            this.installer.remove(installed.installationId);
            throw error;
          }
          await this.connect(signal);
          for (const stale of evicted) {
            this.removeUnreferencedInstallation(stale.installationId);
          }
          message = `Updated ${name} (${installed.packageName}) from ${meta.version ?? 'unknown'} to ${installed.version}.`;
        } else if (action.type === 'rollback') {
          if (spec.transport !== 'stdio' || !meta.installationId || !meta.packageName)
            throw new FutrynError('UNSUPPORTED');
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
          ensureCurrent();
          this.change(name, entry => {
            if (!entry) throw new FutrynError('NOT_FOUND');
            const {transport: _transport, ...config} = restored.spec;
            return {
              ...config,
              env: object(entry.env),
              enabled: entry.enabled !== false,
              cosmew: {
                source: meta.source ?? 'manual',
                ...(meta.catalogId ? {catalogId: meta.catalogId} : {}),
                installationId: restored.installationId,
                packageName: restored.packageName,
                version: restored.version,
                integrity: restored.integrity,
                bin: restored.bin,
                ...(target.binName ? {binName: target.binName} : {}),
                ...(previousList.length > 1 ? {previousInstallations: previousList.slice(1)} : {}),
              },
            };
          });
          await this.connect(signal);
          if (discardedId !== restored.installationId) {
            this.removeUnreferencedInstallation(discardedId);
          }
          message = `Rolled back ${name} (${restored.packageName}) to ${restored.version}.`;
        } else if (action.type === 'remove') {
          await this.hub.setEnabled(name, false, signal);
          if (
            spec.transport === 'http' &&
            !saved.servers.some(other => other.name !== name && other.transport === 'http' && other.url === spec.url)
          )
            logout = await this.auth.logout(spec.url);
          ensureCurrent();
          await this.removeValues(name);
          await this.connect(signal);
          const candidates = [
            ...(meta.installationId ? [meta.installationId] : []),
            ...parsePreviousInstallations(meta.previousInstallations).map(item => item.installationId),
          ];
          for (const id of new Set(candidates)) this.removeUnreferencedInstallation(id);
          message =
            spec.transport === 'http'
              ? 'Server removed. Data kept by the remote service was not deleted.'
              : 'Server removed.';
        } else if (action.type === 'login' && action.bearer === undefined) {
          if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
          this.oauthRequired.add(spec.url);
          await this.auth.login(spec.url, {signal});
          ensureCurrent();
          this.loggedOut.delete(spec.url);
          this.options.onChange?.();
          await this.connect(signal);
          await this.hub.setEnabled(name, spec.enabled !== false, signal);
          await this.hub.reconnect(name, signal);
          message = 'Sign-in completed.';
        } else if (action.type === 'logout') {
          if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
          for (const peer of saved.servers)
            if (peer.transport === 'http' && peer.url === spec.url) await this.hub.setEnabled(peer.name, false, signal);
          logout = await this.auth.logout(spec.url);
          ensureCurrent();
          for (const peer of saved.servers)
            if (peer.transport === 'http' && peer.url === spec.url && peer.configurationOrigin !== 'plugin')
              await this.clearInlineAuthorization(peer.name);
          this.loggedOut.add(spec.url);
          this.oauthRequired.add(spec.url);
          this.options.onChange?.();
          message = logout.remoteRevoked
            ? 'Local credentials cleared and remote access revoked.'
            : 'Local credentials cleared. Remote revocation was not confirmed.';
        } else if (action.type === 'credentials' || action.type === 'login') {
          if (spec.transport !== 'http') throw new FutrynError('UNSUPPORTED');
          if (action.type === 'credentials' && action.expectedEndpoint !== undefined) {
            const endpoint = new URL(spec.url);
            if (endpoint.origin + endpoint.pathname !== action.expectedEndpoint) throw new FutrynError('POLICY');
          }
          const bearer = action.bearer;
          if (bearer === undefined) throw new FutrynError('INVALID_INPUT');
          if (this.hub.snapshot().servers.some(server => server.name === name))
            await this.hub.setEnabled(name, false, signal);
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
          message = action.bearer === null ? 'Stored bearer credential cleared.' : 'Bearer credential saved securely.';
        } else if (action.type === 'reconnect' || action.type === 'doctor') {
          if (spec.transport === 'http') this.loggedOut.delete(spec.url);
          await this.connect(signal);
          await this.hub.setEnabled(name, spec.enabled !== false, signal);
          await this.hub.reconnect(name, signal);
          message = 'Connection checked. Inspect status and diagnostics.';
        }
      }
      return {snapshot: await this.snapshot(), ...(message ? {message} : {}), ...(logout ? {logout} : {})};
    } catch (error) {
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      if (error instanceof FutrynError) throw error;
      if (error instanceof McpOAuthError) {
        const issue = new FutrynError('AUTH');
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
    }
  }
}
