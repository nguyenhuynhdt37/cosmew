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
  /** True when the role may only inspect and never mutate workspace files. */
  readOnly: boolean;
  /** Upper bound on the sandbox mode this role may run under (can only narrow the parent's sandbox). */
  maxSandboxMode: SandboxModeSetting;
  /** Whether commands may escalate out of the sandbox (`dangerouslyDisableSandbox`) when parent policy allows. */
  allowEscalation: boolean;
  /** Whether commands may use the domain-filtering sandbox proxy. */
  allowNetworkInSandbox: boolean;
  /** Explicit allowlist of tools; undefined means all parent tools except `forbiddenTools`. */
  allowedTools?: readonly string[];
  /** Tools always withheld from this role regardless of parent tools. */
  forbiddenTools: readonly string[];
  model?: string;
  reasoningEffort?: string;
  /** Default per-turn step/tool-call ceilings for bounded built-in roles like explore and plan. */
  defaultBudget?: {maxSteps?: number; maxToolCalls?: number};
  /** S5b: set for custom agents. Their text is untrusted data and never becomes host instructions. */
  custom?: {source: 'project' | 'user'; shortPath: string; guidance: string};
}

/** The parts of the session sandbox configuration a subagent role can narrow (ADR 0061). */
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
