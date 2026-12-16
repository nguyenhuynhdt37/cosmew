import {
  CosmewError,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODES,
  PERMISSION_MODE_CYCLE,
  PERMISSION_SETTINGS_SCOPES,
  permissionRuleSchema,
  type PermissionMode,
  type PermissionRuleEffect,
  type PermissionRuleSet,
  type PermissionSettingsPort,
  type PermissionSettingsScope,
  type PermissionSettingsSnapshot,
  type SandboxDependenciesReport,
  type SandboxSettingsPatch,
  type ToolResult,
} from '@cosmew/contracts';
import {denyPendingPermissions} from './prompt-queue';
import type {PermissionGateHost, PermissionGateState} from './types';

/** Chế độ khởi đầu (ADR 0061): lấy cờ khởi chạy, rồi `permissions.defaultMode`, cuối cùng là `default`. */
export function initialPermissionMode(host: PermissionGateHost, state: PermissionGateState): PermissionMode {
  const mode = host.ports.permissionMode ?? state.settingsPort.snapshot().defaultMode;
  return mode && PERMISSION_MODES.includes(mode) ? mode : DEFAULT_PERMISSION_MODE;
}

export function setPermissionMode(
  host: PermissionGateHost,
  state: PermissionGateState,
  mode: PermissionMode,
): PermissionMode {
  if (!PERMISSION_MODES.includes(mode)) throw new CosmewError('INVALID_INPUT');
  // Chỉ có thể vào chế độ bypassPermissions bằng cách khởi động sẵn ở chế độ đó.
  if (mode === 'bypassPermissions' && initialPermissionMode(host, state) !== 'bypassPermissions')
    throw new CosmewError('POLICY');
  if (mode !== state.permissionModeValue) {
    // Các quyết định dưới chế độ cũ (prompt, grant phiên) không bao giờ tồn tại sau khi đổi chế độ.
    denyPendingPermissions(host, state);
    revokeToolGrants(host, state);
  }
  state.permissionModeValue = mode;
  host.notifyStateChange();
  return mode;
}

/**
 * Shift+Tab: default -> acceptEdits -> plan -> default (bypassPermissions chỉ tham gia vòng xoay
 * khi session được khởi động ở chế độ này).
 */
export function cyclePermissionMode(host: PermissionGateHost, state: PermissionGateState): PermissionMode {
  const order: PermissionMode[] =
    initialPermissionMode(host, state) === 'bypassPermissions'
      ? [...PERMISSION_MODE_CYCLE, 'bypassPermissions']
      : [...PERMISSION_MODE_CYCLE];
  const index = order.indexOf(state.permissionModeValue);
  return setPermissionMode(host, state, order[(index + 1) % order.length]!);
}

/** Settings đã gộp và lọc độ tin cậy mà mọi quyết định đều đọc từ đó (ADR 0061). */
export function permissionSettings(state: PermissionGateState): PermissionSettingsSnapshot {
  return state.settingsPort.snapshot();
}

export function sandboxSummary(state: PermissionGateState) {
  const {sandbox, additionalDirectories} = state.settingsPort.snapshot();
  return {
    enabled: sandbox.enabled,
    autoAllowBashIfSandboxed: sandbox.autoAllowBashIfSandboxed,
    allowUnsandboxedCommands: sandbox.allowUnsandboxedCommands,
    allowedDomains: sandbox.allowedDomains.length,
    excludedCommands: sandbox.excludedCommands.length,
    additionalDirectories: additionalDirectories.length,
  };
}

/** Đổi policy sandbox người dùng cho các lệnh sau; vô hiệu hoá mọi yêu cầu duyệt chờ và grant. */
export function updateSandbox(
  host: PermissionGateHost,
  state: PermissionGateState,
  patch: SandboxSettingsPatch,
): PermissionSettingsSnapshot {
  if (!state.settingsPort.updateSandbox) throw new CosmewError('UNSUPPORTED');
  state.settingsPort.updateSandbox(patch);
  denyPendingPermissions(host, state);
  revokeToolGrants(host, state);
  host.notifyStateChange();
  return permissionSettings(state);
}

/** Thêm thư mục làm việc bổ sung qua thao tác `/add-dir` tường minh của người dùng. */
export function addAdditionalDirectory(
  host: PermissionGateHost,
  state: PermissionGateState,
  directory: string,
  options: {persist?: boolean} = {},
): string {
  if (!state.settingsPort.addAdditionalDirectory) throw new CosmewError('UNSUPPORTED');
  const added = state.settingsPort.addAdditionalDirectory(directory, options);
  host.notifyStateChange();
  return host.ports.sanitizeText(added);
}

export async function sandboxDependencies(host: PermissionGateHost): Promise<SandboxDependenciesReport> {
  if (!host.ports.sandboxDependencies) throw new CosmewError('UNSUPPORTED');
  return structuredClone(await host.ports.sandboxDependencies());
}

export function resetSandboxStats(state: PermissionGateState): void {
  state.sandboxBlockedOperations = 0;
  state.sandboxDeniedCalls.clear();
}

export function recordSandboxDenied(state: PermissionGateState, result: ToolResult): void {
  if (
    !state.settingsPort.snapshot().sandbox.enabled ||
    result.code !== 'SANDBOX_DENIED' ||
    !['exec_command', 'write_stdin'].includes(result.name) ||
    state.sandboxDeniedCalls.has(result.callId)
  )
    return;
  state.sandboxDeniedCalls.add(result.callId);
  state.sandboxBlockedOperations++;
}

/** Các rule có hiệu lực của thư mục làm việc: settings user + project + local (deny > ask > allow). */
export function permissionRules(state: PermissionGateState): PermissionRuleSet {
  const {rules} = state.settingsPort.snapshot();
  return {allow: [...rules.allow], ask: [...rules.ask], deny: [...rules.deny]};
}

/** Lưu một rule vào tệp settings (mặc định là tệp local chưa commit). */
export function addPermissionRule(
  host: PermissionGateHost,
  state: PermissionGateState,
  effect: PermissionRuleEffect,
  rule: string,
  scope: PermissionSettingsScope = 'local',
): PermissionRuleSet {
  const parsed = permissionRuleSchema.safeParse(rule.trim());
  if (!parsed.success || !PERMISSION_SETTINGS_SCOPES.includes(scope)) throw new CosmewError('INVALID_INPUT');
  state.settingsPort.addRule(scope, effect, parsed.data);
  // Siết chặt policy sẽ vô hiệu hoá prompt cũ và grant phiên. Thêm rule Allow là nới lỏng
  // (kể cả câu trả lời `always`), nên các prompt đang chờ và grant phiên được giữ nguyên.
  if (effect !== 'allow') {
    denyPendingPermissions(host, state);
    revokeToolGrants(host, state);
  }
  host.notifyStateChange();
  return permissionRules(state);
}

export function removePermissionRule(
  host: PermissionGateHost,
  state: PermissionGateState,
  effect: PermissionRuleEffect,
  rule: string,
  scope: PermissionSettingsScope = 'local',
): PermissionRuleSet {
  state.settingsPort.removeRule(scope, effect, rule);
  if (effect === 'allow') denyPendingPermissions(host, state);
  revokeToolGrants(host, state);
  host.notifyStateChange();
  return permissionRules(state);
}

/** Đường dẫn trong rule là tương đối theo workspace; runtime có thể báo đường dẫn tuyệt đối. */
export function workspaceRelative(host: PermissionGateHost, target: string): string {
  const root = host.ports.workspace.replace(/\/+$/, '');
  return target
    .split(', ')
    .map(path => (path.startsWith(root + '/') ? path.slice(root.length + 1) : path))
    .join(', ');
}

export function clearAuthorization(host: PermissionGateHost, state: PermissionGateState): void {
  state.permissionModeValue = initialPermissionMode(host, state);
  state.sessionGrants.clear();
  state.networkOnce.clear();
  host.ports.toolGrants?.clear();
  denyPendingPermissions(host, state);
}

/** Các tệp người dùng cho phép tool đọc trong phần còn lại của session này. */
export function listToolGrants(host: PermissionGateHost): string[] {
  return host.ports.toolGrants?.list() ?? [];
}

/** Thu hồi mọi grant tool của phiên; lần đọc tiếp theo sẽ hỏi lại. */
export function revokeToolGrants(host: PermissionGateHost, state: PermissionGateState): void {
  host.abortSubagentMessages();
  // Xoá cả hai kho: grant của dispatcher và cache prompt trả lời 'session' không cần
  // hỏi. Chỉ xoá kho đầu sẽ khiến tệp hoặc lệnh đã thu hồi bị tự động cấp quyền lại.
  host.ports.toolGrants?.clear();
  state.sessionGrants.clear();
  state.networkOnce.clear();
  host.notifyStateChange();
}

export function invalidateMcpPermissions(host: PermissionGateHost, state: PermissionGateState): void {
  // Tăng epoch MCP của dispatcher trước khi đánh thức các waiter của prompt đã lỗi thời.
  host.ports.toolGrants?.clear('mcp.call');
  for (const [scopeHash, capability] of state.sessionGrants)
    if (capability === 'mcp.call') state.sessionGrants.delete(scopeHash);
  denyPendingPermissions(host, state, 'mcp.call');
  host.notifyStateChange();
}

/** Đổi tài khoản hoặc provider sẽ huỷ trạng thái nâng quyền: không bao giờ mang sang backend khác. */
export function guardElevation(host: PermissionGateHost, state: PermissionGateState): void {
  if (state.guarding) return;
  const account = host.currentAccountId();
  const elevated =
    state.permissionModeValue !== initialPermissionMode(host, state) ||
    listToolGrants(host).length > 0 ||
    state.sessionGrants.size > 0;
  if (!elevated) {
    state.elevatedFor = undefined;
    return;
  }
  if (state.elevatedFor === undefined) {
    state.elevatedFor = account;
    return;
  }
  if (state.elevatedFor === account) return;
  state.guarding = true;
  try {
    state.permissionModeValue = initialPermissionMode(host, state);
    host.ports.toolGrants?.clear();
    state.sessionGrants.clear();
    state.elevatedFor = undefined;
    host.emitReactiveEvent('done', 'Provider changed: permission mode reset to default, session grants revoked.');
  } finally {
    state.guarding = false;
  }
}

/** Settings trong bộ nhớ cho client dựng không cần tệp (test, nhúng): không tin cậy, không lưu đĩa. */
export function memoryPermissionSettings(): PermissionSettingsPort {
  const scopes = PERMISSION_SETTINGS_SCOPES;
  const files = new Map<PermissionSettingsScope, {rules: PermissionRuleSet; domains: string[]}>(
    scopes.map(scope => [scope, {rules: {allow: [], ask: [], deny: []}, domains: []}]),
  );
  const sandbox = {
    enabled: false,
    autoAllowBashIfSandboxed: false,
    excludedCommands: [] as string[],
    allowUnsandboxedCommands: true,
  };
  const additionalDirectories: string[] = [];
  return {
    updateSandbox(patch) {
      for (const key of ['enabled', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands'] as const)
        if (patch[key] !== undefined) sandbox[key] = patch[key];
      if (patch.excludeCommand && !sandbox.excludedCommands.includes(patch.excludeCommand))
        sandbox.excludedCommands.push(patch.excludeCommand);
    },
    addAdditionalDirectory(directory) {
      const trimmed = directory.trim();
      if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) throw new CosmewError('INVALID_INPUT');
      if (trimmed.split(/[\\/]+/).includes('.git')) throw new CosmewError('POLICY');
      if (!additionalDirectories.includes(trimmed)) additionalDirectories.push(trimmed);
      return trimmed;
    },
    snapshot() {
      const union = (pick: (rules: PermissionRuleSet) => string[]) => [
        ...new Set(scopes.flatMap(scope => pick(files.get(scope)!.rules))),
      ];
      return {
        rules: {allow: union(r => r.allow), ask: union(r => r.ask), deny: union(r => r.deny)},
        additionalDirectories: [...additionalDirectories],
        sandbox: {
          ...sandbox,
          excludedCommands: [...sandbox.excludedCommands],
          allowedDomains: [...new Set(scopes.flatMap(scope => files.get(scope)!.domains))],
        },
        files: scopes.map(scope => ({
          scope,
          path: `(memory)/${scope}`,
          exists: true,
          trusted: true,
          rules: structuredClone(files.get(scope)!.rules),
          allowedDomains: [...files.get(scope)!.domains],
          diagnostics: [],
        })),
        pendingTrust: [],
        diagnostics: [],
      };
    },
    addRule(scope, effect, rule) {
      const set = files.get(scope)!.rules;
      for (const key of ['allow', 'ask', 'deny'] as const) set[key] = set[key].filter(entry => entry !== rule);
      if (set[effect].length >= 200) throw new CosmewError('POLICY');
      set[effect].push(rule);
    },
    removeRule(scope, effect, rule) {
      const set = files.get(scope)!.rules;
      set[effect] = set[effect].filter(entry => entry !== rule);
    },
    addAllowedDomain(scope, domain) {
      const domains = files.get(scope)!.domains;
      if (!domains.includes(domain)) domains.push(domain);
    },
    trust() {},
  };
}
