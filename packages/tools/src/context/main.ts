import type {CommandRuntime, CommandSandbox, PermissionDecision} from '@cosmew/contracts';
import {isMcpServerUnconditionallyDenied, isToolUnconditionallyDenied} from '@cosmew/contracts';
import {evaluateRead} from '@cosmew/security';
import {
  DEFAULT_SANDBOX_CONFIG,
  SETTINGS_VIEW_SECTIONS,
  type ApprovalDecision,
  type ApprovalDenialReason,
  type ApprovalRequest,
  type Audit,
  type CheckpointRestore,
  type FormatterConfig,
  type FormatterOverride,
  type ReadCursorReceipt,
  type ReadVisibilityPort,
  type SandboxConfig,
  type SettingsViewSection,
  type ToolAuditRecord,
  type ToolDispatcherOptions,
  type ToolOutput,
} from './types';

export {
  DEFAULT_SANDBOX_CONFIG,
  SETTINGS_VIEW_SECTIONS,
  type ApprovalDecision,
  type ApprovalDenialReason,
  type ApprovalRequest,
  type Audit,
  type CheckpointRestore,
  type FormatterConfig,
  type FormatterOverride,
  type ReadCursorReceipt,
  type ReadVisibilityPort,
  type SandboxConfig,
  type SettingsViewSection,
  type ToolAuditRecord,
  type ToolDispatcherOptions,
  type ToolOutput,
};

export const sandboxConfig = (options: ToolDispatcherOptions): SandboxConfig =>
  options.sandbox?.() ?? DEFAULT_SANDBOX_CONFIG;

/** Đích session grant cho một lệnh: gắn chặt nội dung lệnh, thư mục chuẩn hoá và sandbox policy. */
export function commandGrantTarget(
  command: string,
  workdirAbsolute: string,
  runtimeId: string,
  executionKey?: string,
): string {
  return JSON.stringify({
    exec: command,
    cwd: workdirAbsolute,
    sandbox: runtimeId,
    ...(executionKey ? {executionKey} : {}),
  });
}

/**
 * Sandbox thực tế áp cho lệnh: OS sandbox đúng loại đã cấu hình khi runtime thực thi được,
 * `danger-full-access` (không sandbox) khi cấu hình tắt sandbox và runtime cho phép chạy vậy.
 * Runtime không thực thi được sandbox workspace-write sẽ hạ xuống chỉ đọc, không bao giờ nâng quyền.
 * Undefined nghĩa là không thể chạy: không bao giờ âm thầm fallback sang không sandbox.
 */
export function effectiveSandboxMode(
  options: ToolDispatcherOptions,
  runtime: CommandRuntime,
): CommandSandbox['mode'] | undefined {
  const modes = runtime.capabilities?.().modes ?? ['read-only'];
  const config = sandboxConfig(options);
  if (!config.enabled) return modes.includes('danger-full-access') ? 'danger-full-access' : undefined;
  const configured = config.readOnly ? 'read-only' : 'workspace-write';
  return modes.includes(configured) ? configured : modes.includes('read-only') ? 'read-only' : undefined;
}

export function readDecision(
  options: Pick<ToolDispatcherOptions, 'stateDirectory' | 'readPolicy' | 'skills'>,
  relative: string,
  absolute: string,
  skillRead = false,
): PermissionDecision {
  const stateSkill = skillRead && options.skills?.isStateSkillFile(absolute, options.stateDirectory);
  const builtin = evaluateRead(relative, absolute, {stateDirectory: stateSkill ? undefined : options.stateDirectory});
  if (builtin.effect === 'deny') return builtin;
  const project = options.readPolicy?.(relative, absolute);
  if (project === 'deny') return {effect: 'deny', reason: 'project-read-rule'};
  if (project === 'ask' && builtin.effect === 'allow') return {effect: 'ask', reason: 'project-read-rule'};
  return builtin;
}

/** Sao chép sâu nhanh cho payload mô tả JSON thuần, fallback sang structuredClone với giá trị đặc biệt. */
export function clonePlainJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) out[i] = clonePlainJson(value[i]);
    return out as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in record) {
    if (Object.hasOwn(record, key)) out[key] = clonePlainJson(record[key]);
  }
  return out as T;
}

/**
 * Kiểm tra khuyến nghị khi khám phá: chỉ đúng khi mọi lệnh gọi `toolName` đều bị từ chối vô điều
 * kiện bởi policy theo tên tool hoặc rule tổng quát. Lúc thực thi vẫn áp đủ policy đầy đủ.
 */
export function isToolDiscoveryDenied(
  options: Pick<ToolDispatcherOptions, 'toolPolicy' | 'permissionRules'>,
  toolName: string,
): boolean {
  if (options.toolPolicy?.(toolName) === 'deny') return true;
  if (
    (toolName === 'agent_message' || toolName === 'agent_wait' || toolName === 'agent_close') &&
    options.toolPolicy?.('agent') === 'deny'
  ) {
    return true;
  }
  return isToolUnconditionallyDenied(options.permissionRules?.(), toolName);
}

/** Kiểm tra khuyến nghị khi khám phá: đúng khi mọi tool/tài nguyên MCP trên `serverName` đều bị cấm. */
export function isMcpServerDiscoveryDenied(
  options: Pick<ToolDispatcherOptions, 'toolPolicy' | 'permissionRules'>,
  serverName: string,
): boolean {
  if (options.toolPolicy?.(`mcp__${serverName}`) === 'deny') return true;
  return isMcpServerUnconditionallyDenied(options.permissionRules?.(), serverName);
}
