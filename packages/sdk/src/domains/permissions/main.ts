import type {
  PermissionMode,
  PermissionPromptRequest,
  PermissionPromptResolution,
  PermissionResolutionScope,
  PermissionRuleEffect,
  PermissionRuleSet,
  PermissionSettingsScope,
  PermissionSettingsSnapshot,
  SandboxDependenciesReport,
  SandboxSettingsPatch,
  ToolResult,
} from '@cosmew/contracts';
import {
  approvePendingSettings,
  authorizeNetwork,
  awaitWorkspacePrep,
  requestPermission,
  reviewSettingsTrust,
  setToolsEnabled,
  trustWorkspace,
  workspaceTrusted,
} from './network-and-trust';
import {
  deleteSessionPermissions,
  denyPendingPermissions,
  dismissPermissionDialog,
  enqueuePermissionRequest,
  listPendingPermissions,
  listPermissions,
  resolvePermission,
} from './prompt-queue';
import {
  addAdditionalDirectory,
  addPermissionRule,
  clearAuthorization,
  cyclePermissionMode,
  guardElevation,
  initialPermissionMode,
  invalidateMcpPermissions,
  listToolGrants,
  memoryPermissionSettings,
  permissionRules,
  permissionSettings,
  recordSandboxDenied,
  removePermissionRule,
  resetSandboxStats,
  revokeToolGrants,
  sandboxDependencies,
  sandboxSummary,
  setPermissionMode,
  updateSandbox,
} from './settings-and-rules';
import type {
  EnqueuePermissionInput,
  PermissionDenialReason,
  PermissionGateHost,
  PermissionGateState,
  RequestPermissionInput,
} from './types';

export type {EnqueuePermissionInput, PermissionDenialReason, PermissionGateHost, RequestPermissionInput};

/**
 * Quản lý chế độ quyền của session, lưu trữ rule, cấu hình sandbox hệ điều hành,
 * hộp thoại tin cậy SHA-256 cho settings repo, grant của tool và cổng kiểm soát tên miền mạng.
 */
export class PermissionGateController {
  private readonly state: PermissionGateState;

  constructor(private readonly host: PermissionGateHost) {
    const settingsPort = host.ports.permissionSettings ?? memoryPermissionSettings();
    this.state = {
      permissionModeValue: 'default',
      settingsPort,
      trustOffered: new Set(),
      networkOnce: new Map(),
      networkAsks: new Map(),
      trustPrompts: new Map(),
      trustPromptsEnabled: true,
      promptsAvailable: true,
      sandboxBlockedOperations: 0,
      sandboxDeniedCalls: new Set(),
      permissions: new Map(),
      sessionGrants: new Map(),
      permissionWaiters: new Map(),
      toolsAllowed: false,
      workspacePrep: null,
      workspacePrepAbort: null,
      elevatedFor: undefined,
      guarding: false,
    };
    this.state.permissionModeValue = initialPermissionMode(host, this.state);
  }

  initialPermissionMode(): PermissionMode {
    return initialPermissionMode(this.host, this.state);
  }

  permissionMode(): PermissionMode {
    return this.state.permissionModeValue;
  }

  /** Khôi phục chế độ tại chỗ khi quay lui lịch sử giữ nguyên chế độ trước đó. */
  restorePermissionMode(mode: PermissionMode): void {
    this.state.permissionModeValue = mode;
  }

  setPermissionMode(mode: PermissionMode): PermissionMode {
    return setPermissionMode(this.host, this.state, mode);
  }

  cyclePermissionMode(): PermissionMode {
    return cyclePermissionMode(this.host, this.state);
  }

  permissionSettings(): PermissionSettingsSnapshot {
    return permissionSettings(this.state);
  }

  sandboxSummary() {
    return sandboxSummary(this.state);
  }

  updateSandbox(patch: SandboxSettingsPatch): PermissionSettingsSnapshot {
    return updateSandbox(this.host, this.state, patch);
  }

  addAdditionalDirectory(directory: string, options: {persist?: boolean} = {}): string {
    return addAdditionalDirectory(this.host, this.state, directory, options);
  }

  sandboxDependencies(): Promise<SandboxDependenciesReport> {
    return sandboxDependencies(this.host);
  }

  resetSandboxStats(): void {
    resetSandboxStats(this.state);
  }

  getSandboxBlockedOperations(): number {
    return this.state.sandboxBlockedOperations;
  }

  recordSandboxDenied(result: ToolResult): void {
    recordSandboxDenied(this.state, result);
  }

  permissionRules(): PermissionRuleSet {
    return permissionRules(this.state);
  }

  addPermissionRule(
    effect: PermissionRuleEffect,
    rule: string,
    scope: PermissionSettingsScope = 'local',
  ): PermissionRuleSet {
    return addPermissionRule(this.host, this.state, effect, rule, scope);
  }

  removePermissionRule(
    effect: PermissionRuleEffect,
    rule: string,
    scope: PermissionSettingsScope = 'local',
  ): PermissionRuleSet {
    return removePermissionRule(this.host, this.state, effect, rule, scope);
  }

  clearAuthorization(): void {
    clearAuthorization(this.host, this.state);
  }

  denyPendingPermissions(capability?: string): void {
    denyPendingPermissions(this.host, this.state, capability);
  }

  deleteSessionPermissions(sessionId: string): void {
    deleteSessionPermissions(this.state, sessionId);
  }

  setToolsEnabled(enabled: boolean): void {
    setToolsEnabled(this.host, this.state, enabled);
  }

  toolsEnabled(): boolean {
    return this.state.toolsAllowed;
  }

  awaitWorkspacePrep(signal: AbortSignal): Promise<void> {
    return awaitWorkspacePrep(this.state, signal);
  }

  workspaceTrusted(): boolean {
    return workspaceTrusted(this.host);
  }

  trustWorkspace(): void {
    trustWorkspace(this.host, this.state);
  }

  listToolGrants(): string[] {
    return listToolGrants(this.host);
  }

  revokeToolGrants(): void {
    revokeToolGrants(this.host, this.state);
  }

  invalidateMcpPermissions(): void {
    invalidateMcpPermissions(this.host, this.state);
  }

  guardElevation(): void {
    guardElevation(this.host, this.state);
  }

  listPermissions(): PermissionPromptRequest[] {
    return listPermissions(this.host, this.state);
  }

  listPendingPermissions(): PermissionPromptRequest[] {
    return listPendingPermissions(this.host, this.state);
  }

  enqueuePermissionRequest(input: EnqueuePermissionInput): PermissionPromptRequest {
    return enqueuePermissionRequest(this.host, this.state, input);
  }

  resolvePermission(
    approvalId: string,
    scopeHash: string,
    decision: PermissionResolutionScope,
  ): PermissionPromptResolution {
    return resolvePermission(this.host, this.state, approvalId, scopeHash, decision, rule =>
      addPermissionRule(this.host, this.state, 'allow', rule),
    );
  }

  requestPermission(
    input: RequestPermissionInput,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
    onDenialReason?: (reason: PermissionDenialReason) => void,
  ): Promise<PermissionResolutionScope> {
    return requestPermission(this.host, this.state, input, signal, onPromptUnavailable, onDenialReason);
  }

  authorizeNetwork(
    host: string,
    port: number,
    signal?: AbortSignal,
    onDenialReason?: (reason: PermissionDenialReason) => void,
  ): Promise<boolean> {
    return authorizeNetwork(this.host, this.state, host, port, signal, onDenialReason);
  }

  approvePendingSettings(path: string, persist: boolean): void {
    approvePendingSettings(this.host, this.state, path, persist);
  }

  setPromptsAvailable(available: boolean): void {
    this.state.promptsAvailable = available;
  }

  /** Phiên chạy không giao diện không bao giờ hỏi về settings repo; chúng giữ trạng thái không tin cậy (bỏ qua phần nới quyền). */
  setSettingsTrustPrompts(enabled: boolean): void {
    this.state.trustPromptsEnabled = enabled;
  }

  reviewSettingsTrust(): void {
    reviewSettingsTrust(this.host, this.state);
  }

  dismissPermissionDialog(approvalId: string): PermissionPromptResolution {
    return dismissPermissionDialog(this.host, this.state, approvalId);
  }
}
