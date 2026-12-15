import type {CommandRuntime, CommandSandbox, PermissionDecision} from '@cosmew/contracts';
import {isMcpServerUnconditionallyDenied, isToolUnconditionallyDenied} from '@cosmew/contracts';
import {evaluateRead} from '@cosmew/security';
import {
  DEFAULT_SANDBOX_CONFIG,
  SETTINGS_VIEW_SECTIONS,
  type ApprovalDecision,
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

/** Session grant target for one command: bound to the text, the canonical directory and the sandbox policy. */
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
 * The sandbox a command actually gets: the OS sandbox of the configured kind when the runtime can
 * enforce it, `danger-full-access` (no sandbox) when settings disable it and the runtime can run
 * that. A runtime that cannot enforce a workspace-write sandbox is stepped down to read-only, never
 * up. Undefined means nothing can run: there is never a silent fallback to no sandbox.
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

/** Fast deep clone for plain JSON descriptor payloads, falling back to structuredClone for exotic values. */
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
 * Advisory discovery check: true only when every possible call to `toolName` is unconditionally
 * denied by named-tool policy or blanket permission rules. Execution still enforces full policy.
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

/** Advisory discovery check: true when every MCP tool/resource on `serverName` is denied. */
export function isMcpServerDiscoveryDenied(
  options: Pick<ToolDispatcherOptions, 'toolPolicy' | 'permissionRules'>,
  serverName: string,
): boolean {
  if (options.toolPolicy?.(`mcp__${serverName}`) === 'deny') return true;
  return isMcpServerUnconditionallyDenied(options.permissionRules?.(), serverName);
}
