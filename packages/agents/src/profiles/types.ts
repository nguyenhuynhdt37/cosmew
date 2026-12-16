import {
  AGENT_TOOL_NAMES,
  type BuiltinSubagentType,
  type SandboxModeSetting,
  type SubagentType,
} from '@cosmew/contracts';

export const MUTATING_TOOLS = new Set([
  'edit',
  'write',
  'apply_patch',
  'lsp_rename',
  'generate_image',
  'exec_command',
  'write_stdin',
]);
export const AGENT_TOOLS: ReadonlySet<string> = new Set(AGENT_TOOL_NAMES);
export const SUBAGENT_BACKGROUND_CONTROL_TOOLS: ReadonlySet<string> = new Set([
  'agent_message',
  'agent_wait',
  'agent_close',
]);
export const ALWAYS_FORBIDDEN_TOOLS = new Set([
  'request_user_input',
  'memory',
  'enter_plan_mode',
  'write_plan',
  'exit_plan_mode',
]);
export const READ_ONLY_WRITE_TOOLS = new Set(['edit', 'write', 'apply_patch', 'lsp_rename', 'generate_image']);
export const ANALYSIS_ONLY_EXEC_TOOLS = new Set(['exec_command', 'write_stdin']);

export const EXPLORE_TOOLS = [
  'read',
  'glob',
  'grep',
  'lsp',
  'web_search',
  'web_fetch',
  'skill',
  'tool_output',
  'exec_command',
] as const;

export const PLAN_TOOLS = [
  'read',
  'glob',
  'grep',
  'lsp',
  'web_search',
  'web_fetch',
  'skill',
  'tool_output',
  'update_plan',
] as const;

export interface AgentProfile {
  id: SubagentType;
  name: string;
  aliases: readonly string[];
  description: string;
  developerInstructions: string;
  /** True khi vai trò chỉ được kiểm tra và không bao giờ thay đổi file trong workspace. */
  readOnly: boolean;
  /** Giới hạn trên của chế độ sandbox mà vai trò này được chạy (chỉ được thu hẹp sandbox của cha). */
  maxSandboxMode: SandboxModeSetting;
  /** Liệu lệnh có được thoát khỏi sandbox (`dangerouslyDisableSandbox`) khi policy của cha cho phép không. */
  allowEscalation: boolean;
  /** Liệu lệnh có được dùng proxy sandbox lọc theo tên miền hay không. */
  allowNetworkInSandbox: boolean;
  /** Allowlist tool tường minh; undefined nghĩa là mọi tool của cha trừ `forbiddenTools`. */
  allowedTools?: readonly string[];
  /** Các tool luôn bị giữ lại khỏi vai trò này bất kể cha có tool nào. */
  forbiddenTools: readonly string[];
  model?: string;
  reasoningEffort?: string;
  /** Trần số bước/tool call mặc định mỗi turn cho các vai trò tích hợp có giới hạn như explore và plan. */
  defaultBudget?: {maxSteps?: number; maxToolCalls?: number};
  /** S5b: đặt cho agent tuỳ chỉnh. Nội dung của chúng là dữ liệu không tin cậy, không bao giờ thành chỉ dẫn host. */
  custom?: {source: 'project' | 'user'; shortPath: string; guidance: string};
}

/** Các phần cấu hình sandbox của phiên mà vai trò subagent có thể thu hẹp (ADR 0061). */
export interface NarrowableSandbox {
  enabled: boolean;
  readOnly?: boolean;
  allowUnsandboxed: boolean;
  excludedCommands: string[];
  additionalDirectories: string[];
  network: boolean;
}

export const ROLE_DEFAULT_BUDGETS: Partial<Record<BuiltinSubagentType, {maxSteps: number; maxToolCalls: number}>> = {
  explore: {maxSteps: 24, maxToolCalls: 60},
  plan: {maxSteps: 24, maxToolCalls: 60},
};
