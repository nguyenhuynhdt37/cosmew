import {BUILTIN_SUBAGENT_TYPES, type BuiltinSubagentType, type HostAgentRoleConfig} from '@cosmew/contracts';
import {EXPLORE_TOOLS, PLAN_TOOLS, ROLE_DEFAULT_BUDGETS, type AgentProfile} from './types';

export const BUILTIN_PROFILES: Record<BuiltinSubagentType, AgentProfile> = {
  explore: {
    id: 'explore',
    name: 'Explore',
    aliases: ['explorer'],
    description: 'Read-only search.',
    developerInstructions: [
      'You are an explore subagent (strictly read-only).',
      '- Use targeted grep, glob, and lsp calls in parallel; trace definitions, callers, types, tests, and edge cases thoroughly rather than skimming the surface, and stop once you have sufficient evidence.',
      '- exec_command runs in a read-only sandbox; never create, edit, delete, move, or copy files (including temp files).',
      '- Cite workspace-relative file paths and line numbers for every finding, and explicitly note any gaps or unverified areas.',
    ].join('\n'),
    readOnly: true,
    maxSandboxMode: 'read-only',
    allowEscalation: false,
    allowNetworkInSandbox: false,
    reasoningEffort: 'medium',
    defaultBudget: ROLE_DEFAULT_BUDGETS.explore,
    allowedTools: EXPLORE_TOOLS,
    forbiddenTools: [
      'edit',
      'write',
      'apply_patch',
      'lsp_rename',
      'generate_image',
      'memory',
      'update_plan',
      'request_user_input',
      'agent',
    ],
  },
  worker: {
    id: 'worker',
    name: 'Worker',
    aliases: [],
    description: 'Scoped edits; assign files and preserve others’ changes.',
    developerInstructions: [
      'You are a worker subagent executing a bounded engineering task.',
      'Rules:',
      '- Stick to your assigned file/module scope, but read the relevant types, callers, and tests before editing so your changes fit existing conventions and invariants.',
      '- Write complete, production-ready code with no TODOs, placeholders, or stubs, and handle edge cases and error paths cleanly.',
      '- Run focused verification checks (tests, typecheck, lint as applicable); if anything fails, diagnose and fix the root cause until checks pass before reporting back.',
      '- For 3+ step tasks, call update_plan first in the batch at each step transition (one step at a time); skip standalone closing rounds.',
      '- You are NOT alone in the codebase: never revert or overwrite unfamiliar changes outside your scope; coexist cleanly.',
      '- Report verification results and all modified file paths concisely.',
    ].join('\n'),
    readOnly: false,
    maxSandboxMode: 'danger-full-access',
    allowEscalation: true,
    allowNetworkInSandbox: true,
    forbiddenTools: ['request_user_input', 'memory'],
  },
  general: {
    id: 'general',
    name: 'General',
    aliases: ['default'],
    description: 'Multi-step research and execution.',
    developerInstructions: [
      'You are a general-purpose subagent executing a delegated task end-to-end.',
      'Rules:',
      '- Deliver a complete, thoroughly engineered solution: preserve clean architecture, wire all affected call sites, handle edge cases, and avoid TODOs or half-finished changes.',
      '- Verify observable outcomes with real tests, builds, or checks when available; if failures occur, diagnose and fix root causes rather than stopping early.',
      '- For 3+ step tasks, call update_plan first in the batch at each step transition (one step at a time); skip standalone closing rounds.',
      '- You cannot ask the user directly; for minor ambiguity, take the safest reasonable choice and explicitly state your assumptions.',
      '- Return a concise, evidence-backed summary of findings, changes, and verification results.',
    ].join('\n'),
    readOnly: false,
    maxSandboxMode: 'danger-full-access',
    allowEscalation: true,
    allowNetworkInSandbox: true,
    forbiddenTools: ['request_user_input', 'memory'],
  },
  plan: {
    id: 'plan',
    name: 'Plan',
    aliases: [],
    description: 'Read-only plan: steps, files, risks, checks.',
    developerInstructions: [
      'You are a read-only planning subagent (Plan mode).',
      '- Batch targeted grep, glob, and lsp calls to inspect architecture, dependency boundaries, invariants, and affected callers/tests before finalizing; stop inspecting once you have sufficient evidence.',
      '- Never modify files or execute shell commands.',
      '- Return a structured plan: objective, ordered steps, affected files/modules, invariants and dependency boundaries, risks/edge cases, and a concrete verification strategy.',
    ].join('\n'),
    readOnly: true,
    maxSandboxMode: 'read-only',
    allowEscalation: false,
    allowNetworkInSandbox: false,
    defaultBudget: ROLE_DEFAULT_BUDGETS.plan,
    allowedTools: PLAN_TOOLS,
    forbiddenTools: [
      'edit',
      'write',
      'apply_patch',
      'lsp_rename',
      'generate_image',
      'exec_command',
      'write_stdin',
      'memory',
      'request_user_input',
      'agent',
    ],
  },
};

export const BUILTIN_AGENT_PROFILES = BUILTIN_PROFILES;

export function applyRoleOverride(match: AgentProfile, override?: HostAgentRoleConfig): AgentProfile {
  if (!override) return {...match};
  return {
    ...match,
    ...(override.description?.trim() ? {description: override.description.trim()} : {}),
    ...(override.developerInstructions?.trim()
      ? {developerInstructions: `${match.developerInstructions}\n\n${override.developerInstructions.trim()}`}
      : {}),
    ...(override.model?.trim() ? {model: override.model.trim()} : {}),
    ...(override.reasoningEffort?.trim() ? {reasoningEffort: override.reasoningEffort.trim()} : {}),
  };
}

export function listBuiltinAgentProfiles(roleOverrides: Record<string, HostAgentRoleConfig> = {}): AgentProfile[] {
  return BUILTIN_SUBAGENT_TYPES.map(type => applyRoleOverride(BUILTIN_PROFILES[type], roleOverrides[type]));
}

/** True khi `name` là id hoặc bí danh vai trò tích hợp; định nghĩa tuỳ chỉnh trùng tên không bao giờ thay thế nó. */
export function isBuiltinAgentName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return (Object.values(BUILTIN_PROFILES) as AgentProfile[]).some(
    profile => profile.id === normalized || profile.aliases.includes(normalized),
  );
}
