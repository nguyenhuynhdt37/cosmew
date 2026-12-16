import {join} from 'node:path';
import type {McpManagementAction, McpManagementResult, McpManagerSnapshot} from '@cosmew/contracts';
import {McpCatalog, McpHub, McpOAuthService, parseMcpConfig, type McpServerSpec} from '@cosmew/mcp';
import {FileMcpAuthStore, FileMcpSettings} from '@cosmew/persistence';
import {createManagedMcpInstaller} from './install';
import {abortAllPendingLogins} from './manager/auth-ops';
import {createHubAuthProvider, loadInitialMcpConfig, performMcpAction} from './manager/dispatch';
import {buildMcpSettingsView, buildMcpSnapshot, resolveMcpSpec} from './manager/snapshot';
import {clearPluginServerValues, mergeExtraMcpSpecs, registerSpecSecrets, updateUserStdioArgs} from './manager/store';
import type {LoginControllerEntry, McpManagerContext, McpManagerOptions, McpReadResult} from './manager/types';
import {McpConfigValues} from './manager/values';

export type {McpManagerOptions};

/** Một vòng đời do người dùng quản lý cho các server thủ công/danh mục; không bao giờ lộ ra làm tool của model. */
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
    const {specs, problems} = loadInitialMcpConfig(this.store, options);
    registerSpecSecrets(specs, options.registerSecret);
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
      authProvider: createHubAuthProvider(this.auth),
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

  private read(): McpReadResult {
    const saved = this.store.read();
    const parsed = parseMcpConfig(JSON.stringify(saved.document));
    const merged = mergeExtraMcpSpecs(parsed.servers, this.options.extraSpecs);
    registerSpecSecrets(merged, this.options.registerSecret);
    return {...saved, ...parsed, servers: merged};
  }

  userSpecs(): McpServerSpec[] {
    return this.read().servers.filter(spec => spec.configurationOrigin !== 'plugin');
  }

  notifyRootsChanged(): Promise<void> {
    return this.hub.notifyRootsChanged();
  }

  /** Chỉ thay đổi argv. So sánh spec người dùng đã chọn và cập nhật revision một cách nguyên tử. */
  async updateUserStdioArgs(expected: Extract<McpServerSpec, {transport: 'stdio'}>, args: string[]): Promise<boolean> {
    return updateUserStdioArgs(this.ctx, expected, args);
  }

  /** Xóa các giá trị keyring/ghi đè đã lưu của một plugin MCP server khi plugin tương ứng bị gỡ cài đặt. */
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

  /** Góc nhìn dành cho model. Chỉ đọc metadata cục bộ mà không xác thực, khởi chạy hay liên hệ server. */
  settingsView() {
    return buildMcpSettingsView(this.ctx);
  }

  async perform(
    action: McpManagementAction,
    signal?: AbortSignal,
    workspace = process.cwd(),
  ): Promise<McpManagementResult> {
    return performMcpAction(this.ctx, action, signal, workspace);
  }
}
