import {join} from 'node:path';
import {
  FutrynError,
  validMcpServerName,
  type McpManagementAction,
  type McpManagementResult,
  type McpManagerSnapshot,
} from '@cosmew/contracts';
import {
  McpCatalog,
  McpHub,
  McpOAuthService,
  mcpValueLooksSecret,
  parseMcpConfig,
  type McpServerSpec,
} from '@cosmew/mcp';
import {FileMcpAuthStore, FileMcpSettings} from '@cosmew/persistence';
import {registerConfigSecrets} from '@cosmew/security';
import {createManagedMcpInstaller} from './install';
import {
  abortAllPendingLogins,
  abortPendingLogin,
  loginServer,
  logoutServer,
  mapMcpOperationError,
  reconnectServer,
  updateServerCredentials,
} from './manager-auth-ops';
import {
  installManagedServer,
  removeServer,
  rollbackManagedServer,
  setServerEnabled,
  updateManagedServer,
  updateServerValues,
  upsertServer,
} from './manager-managed-ops';
import {buildMcpSettingsView, buildMcpSnapshot, resolveMcpSpec, runMcpQueryAction} from './manager-snapshot';
import {clearPluginServerValues, updateUserStdioArgs} from './manager-store';
import {
  usesGitHubPat,
  type ActionFor,
  type LoginControllerEntry,
  type McpManagerContext,
  type McpManagerOptions,
  type McpReadResult,
  type NamedAction,
  type NamedActionOutcome,
} from './manager-types';
import {McpConfigValues} from './values';

export type {McpManagerOptions};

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
  private readonly loginControllers = new Map<string, LoginControllerEntry>();
  private readonly ctx: McpManagerContext;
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
      resolveSpec: spec => resolveMcpSpec(this.ctx, spec),
      authProvider: spec => {
        if (usesGitHubPat(spec)) return undefined;
        const url = new URL(spec.url);
        return url.protocol === 'https:' || ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
          ? this.auth.getProvider(spec.url)
          : undefined;
      },
    });
    this.ctx = {
      options: this.options,
      hub: this.hub,
      auth: this.auth,
      store: this.store,
      authStore: this.authStore,
      values: this.values,
      catalog: this.catalog,
      installer: this.installer,
      oauthRequired: this.oauthRequired,
      changing: this.changing,
      loggedOut: this.loggedOut,
      loginControllers: this.loginControllers,
      read: () => this.read(),
      connect: signal => this.connect(signal),
    };
    const baseHubClose = this.hub.close.bind(this.hub);
    this.hub.close = async () => {
      this.abortPendingLogins();
      await baseHubClose();
    };
  }

  abortPendingLogins(): void {
    abortAllPendingLogins(this.ctx);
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

  private read(): McpReadResult {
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
    return updateUserStdioArgs(this.ctx, expected, args);
  }

  /** Removes stored keyring/override values for a plugin MCP server when its plugin is uninstalled. */
  async clearPluginServerValues(serverName: string): Promise<void> {
    return clearPluginServerValues(this.ctx, serverName);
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
    return buildMcpSnapshot(this.ctx, includeAuth);
  }

  /** Model-facing projection. Reads local metadata without authenticating, starting or contacting a server. */
  settingsView() {
    return buildMcpSettingsView(this.ctx);
  }

  private readonly namedHandlers: {
    [K in NamedAction['type']]: (
      action: ActionFor<NamedAction, K>,
      signal: AbortSignal | undefined,
    ) => Promise<NamedActionOutcome>;
  } = {
    add: (action, signal) => upsertServer(this.ctx, action, signal),
    edit: (action, signal) => upsertServer(this.ctx, action, signal),
    install: (action, signal) => installManagedServer(this.ctx, action, signal),
    'set-env': (action, signal) => updateServerValues(this.ctx, action, signal),
    'set-headers': (action, signal) => updateServerValues(this.ctx, action, signal),
    'secure-env': (action, signal) => updateServerValues(this.ctx, action, signal),
    remove: (action, signal) => removeServer(this.ctx, action.name, signal),
    enable: (action, signal) => setServerEnabled(this.ctx, action.name, true, signal),
    disable: (action, signal) => setServerEnabled(this.ctx, action.name, false, signal),
    update: (action, signal) => updateManagedServer(this.ctx, action, signal),
    rollback: (action, signal) => rollbackManagedServer(this.ctx, action.name, signal),
    login: (action, signal) => loginServer(this.ctx, action, signal),
    logout: (action, signal) => logoutServer(this.ctx, action.name, signal),
    credentials: (action, signal) => updateServerCredentials(this.ctx, action, signal),
    reconnect: (action, signal) => reconnectServer(this.ctx, action.name, signal),
    doctor: (action, signal) => reconnectServer(this.ctx, action.name, signal),
  };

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
      return runMcpQueryAction(this.ctx, action, signal, workspace);
    }
    const name = action.name;
    if (!validMcpServerName(name)) throw new FutrynError('INVALID_INPUT');
    if (
      action.type === 'disable' ||
      action.type === 'remove' ||
      action.type === 'logout' ||
      action.type === 'credentials'
    ) {
      await abortPendingLogin(this.ctx, name, action.type === 'logout', signal);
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
      throw mapMcpOperationError(this.ctx, action, error, signal, loginController);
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
