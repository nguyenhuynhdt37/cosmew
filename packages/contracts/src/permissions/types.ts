import {z} from 'zod';
import type {HookEventName} from '../hooks/events';
import type {ConfiguredHook, HookHandlerDefinition} from '../hooks/types';

/**
 * How a prompt is answered (ADR 0055, Codex `ReviewDecision`): `once` = Approved, `session` =
 * ApprovedForSession, `always` = a persistent project allow rule (Codex's execpolicy amendment).
 * `always` is only valid when the request offered it (`decisions`).
 */
export const permissionScopeSchema = z.enum(['once', 'session', 'always', 'deny']);
export type PermissionResolutionScope = z.infer<typeof permissionScopeSchema>;
export const permissionDecisionKindSchema = z.enum(['once', 'session', 'always']);
export type PermissionDecisionKind = z.infer<typeof permissionDecisionKindSchema>;

export const permissionPromptRequestSchema = z.strictObject({
  approvalId: z.string().uuid(),
  capability: z.enum([
    'fs.read',
    'fs.write',
    'agent.state.write',
    'agent.spawn',
    'process.execute',
    'network.connect',
    'network.search',
    'mcp.call',
    'extension.service',
    'settings.read',
    'settings.trust',
  ]),
  action: z.string().min(1).max(200),
  target: z.string().min(1).max(1024),
  riskLevel: z.enum(['low', 'medium', 'high']),
  reason: z.string().max(400),
  /** Effective shell launch sandbox for display. Approval scope and policy are evaluated separately. */
  commandSandbox: z.enum(['disabled', 'escape', 'excluded', 'sandboxed']).optional(),
  /** Redacted review details. The authorization target and scope remain separate. */
  review: z
    .strictObject({
      target: z.string().max(8192).optional(),
      cwd: z.string().max(4096).optional(),
      justification: z.string().max(2048).optional(),
      arguments: z.string().max(4096).optional(),
      outsideWorkspace: z.boolean().optional(),
    })
    .optional(),
  scopeHash: z.string().min(8).max(128),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  diffPreview: z.string().optional(),
  /** Subagent that triggered this permission prompt, when requested by a child conversation (Wave 2 S5). */
  subagent: z
    .strictObject({
      agentId: z.string().min(1).max(100),
      agentType: z.string().min(1).max(64),
      description: z.string().min(1).max(200),
    })
    .optional(),
  /** The approvals this prompt may be answered with, in display order (Codex `available_decisions`). */
  decisions: z.array(permissionDecisionKindSchema).min(1).max(3).default(['once', 'session']),
  /** The project Allow rule `always` saves; present exactly when `decisions` includes `always`. */
  alwaysRule: z.string().max(520).optional(),
  status: z
    .enum(['pending', 'approved_once', 'approved_session', 'approved_always', 'denied', 'expired'])
    .default('pending'),
});
export type PermissionPromptRequest = z.infer<typeof permissionPromptRequestSchema>;

export const permissionPromptResolutionSchema = z.strictObject({
  approvalId: z.string().uuid(),
  scopeHash: z.string().min(8).max(128),
  decision: permissionScopeSchema,
  resolvedAt: z.string().datetime(),
});
export type PermissionPromptResolution = z.infer<typeof permissionPromptResolutionSchema>;

/**
 * Session permission mode (ADR 0061, supersedes the Codex model of ADR 0040/0053/0055). The four
 * modes are Claude Code's: Shift+Tab cycles them, `/permissions` shows them, `--permission-mode`
 * and `permissions.defaultMode` select the starting one.
 * - default: file edits ask; commands ask unless a rule allows them or they run inside the OS
 *   sandbox with `sandbox.autoAllowBashIfSandboxed`; reads of ordinary files are free.
 * - acceptEdits: edits inside the working directory (and `additionalDirectories`) are approved;
 *   commands follow `default`.
 * - plan: read-only research; edits, ordinary commands and network are refused.
 * - bypassPermissions: skips ordinary prompts (`--dangerously-skip-permissions`). External
 *   command working directories still require approval. The OS sandbox and hard denials still apply.
 * The mode answers only what policy and rules left as `ask`; deny rules (and protected paths) win.
 */
export const permissionModeSchema = z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;
export const PERMISSION_MODES: readonly PermissionMode[] = permissionModeSchema.options;
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'default';
/** Shift+Tab order, as Claude Code: default -> acceptEdits -> plan -> default (bypass only when the session started in it). */
export const PERMISSION_MODE_CYCLE: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan'];
export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  default: 'default',
  acceptEdits: 'accept edits',
  plan: 'plan mode',
  bypassPermissions: 'bypass permissions',
};
/** Shown whenever bypassPermissions is entered (`--dangerously-skip-permissions`, `/permissions`). */
export const BYPASS_PERMISSIONS_WARNING =
  'WARNING: bypassPermissions auto-approves ordinary file edits, commands and sandbox network requests. External working directories still require approval for commands. The OS sandbox (when enabled), deny rules and the audit trail still apply. Use it only in a disposable environment.';

/**
 * Internal enforcement mode of one command (not user configuration): `read-only` and
 * `workspace-write` are OS sandboxes, `danger-full-access` marks a command that runs without one
 * (sandbox disabled, an excluded command, or an approved `dangerouslyDisableSandbox`).
 * Subagent profiles use it as a ceiling (a read-only explorer never gets `workspace-write`).
 */
export const sandboxModeSchema = z.enum(['read-only', 'workspace-write', 'danger-full-access']);
export type SandboxModeSetting = z.infer<typeof sandboxModeSchema>;
export const SANDBOX_MODES: readonly SandboxModeSetting[] = sandboxModeSchema.options;
/** Strictness order: a running terminal cannot be tightened, only refused (`stdin-policy-tightened`). */
export const SANDBOX_MODE_RANK: Record<SandboxModeSetting, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
};

/**
 * What a permission request is about, as far as the permission mode is concerned:
 * - `read` / `secret`: a file read; a secret-looking file asks;
 * - `edit`: a file write inside the allowed directories;
 * - `sandboxed-command`: a command that runs inside the OS sandbox with `autoAllowBashIfSandboxed` on;
 * - `command`: any other command (sandbox off or auto-allow off, an excluded command, terminal input to one);
 * - `escalation`: `dangerouslyDisableSandbox` - one command outside the sandbox;
 * - `network`: a sandboxed command's connection to a domain that is not allowed yet;
 * - `other`: web, MCP and the rest.
 */
export type PermissionKind =
  'read' | 'secret' | 'edit' | 'sandboxed-command' | 'command' | 'escalation' | 'network' | 'other';

/** One-line explanation shown when Shift+Tab or /permissions changes the mode. */
export const PERMISSION_MODE_HINTS: Record<PermissionMode, string> = {
  default: 'Asks before file edits and commands that need approval. Known-safe commands can run automatically.',
  acceptEdits: 'File edits in the working directory are approved; commands follow default.',
  plan: 'Read-only. Known-safe commands are available. Edits, other commands and network are refused.',
  bypassPermissions: 'Skips ordinary prompts. Commands in external directories still require approval.',
};

/**
 * Permission rules (ADR 0028, 0061), written like Claude Code's: `Bash`, `Bash(npm run test:*)`,
 * `Read(./src/**)`, `Edit(**\/*.ts)` (`Write(...)` is an alias), `WebFetch(domain:example.com)`,
 * `WebSearch`, `mcp__server__tool` and Cosmew's own `Tool(name)`. Paths are relative to the working
 * directory (`/x` is relative to the project root, `//x` is absolute). They answer only requests
 * that would otherwise ask; hard denies (outside workspace, `.git`, Cosmew state) stay.
 */
export const PERMISSION_RULE_TOOLS = ['Bash', 'Read', 'Edit', 'WebFetch', 'WebSearch', 'Tool', 'Mcp'] as const;
export type PermissionRuleTool = (typeof PERMISSION_RULE_TOOLS)[number];
/** Rule tools whose target is a shell command. */
export const COMMAND_RULE_TOOLS: readonly PermissionRuleTool[] = ['Bash'];
const RULE_PATTERN =
  /^(?:(?:Bash|Read|Edit|Write|WebFetch|WebSearch|Tool)(?:\([^()\n\u0000-\u001f]{1,500}\))?|mcp__[A-Za-z0-9_-]+(?:__[A-Za-z0-9_*-]+)?)$/;
/** A rule as written in settings; `Write(...)` is normalized to `Edit(...)`. */
export const permissionRuleSchema = z
  .string()
  .max(520)
  .regex(RULE_PATTERN)
  .transform(rule => (rule.startsWith('Write') ? 'Edit' + rule.slice(5) : rule));
export const permissionRuleSetSchema = z.strictObject({
  allow: z.array(permissionRuleSchema).max(200),
  ask: z.array(permissionRuleSchema).max(200),
  deny: z.array(permissionRuleSchema).max(200),
});
export type PermissionRuleSet = z.infer<typeof permissionRuleSetSchema>;
export type PermissionRuleEffect = keyof PermissionRuleSet;
export interface PermissionRuleRequest {
  tool: PermissionRuleTool;
  target: string;
  /**
   * Optional explicit paths for multi-file Read/Edit requests so file names containing `, ` are
   * judged verbatim without ambiguous string splitting.
   */
  targets?: readonly string[];
  /**
   * Bash only (ADR 0040, Codex `commands_for_exec_policy`): the parsed sub-commands, or null for an
   * unparsed script, which is one opaque command no allow rule can match. Absent: legacy text split.
   */
  segments?: string[] | null;
}

/** Where a settings file lives (ADR 0061). `cli` is the launch overlay (`--allowedTools`, `--disallowedTools`) and is not stored. */
export type PermissionSettingsScope = 'user' | 'project' | 'local';
export const PERMISSION_SETTINGS_SCOPES: readonly PermissionSettingsScope[] = ['user', 'project', 'local'];

/** One settings file as `/permissions` shows it. */
export interface PermissionSettingsFileInfo {
  scope: PermissionSettingsScope;
  path: string;
  exists: boolean;
  /** Repository files count only after the user approved their exact content; user settings always do. */
  trusted: boolean;
  rules: PermissionRuleSet;
  defaultMode?: PermissionMode;
  allowedDomains: string[];
  diagnostics: string[];
}

/** A repository settings file whose content would loosen something, waiting for the user's decision. */
export interface PendingSettingsTrust {
  scope: Exclude<PermissionSettingsScope, 'user'>;
  path: string;
  hash: string;
  /** What approving would grant, one line each. */
  grants: string[];
}

/** Everything the permission engine reads from settings, already merged and trust-filtered. */
export interface PermissionSettingsSnapshot {
  rules: PermissionRuleSet;
  defaultMode?: PermissionMode;
  /** Absolute directories commands and edits may write besides the working directory. */
  additionalDirectories: string[];
  sandbox: {
    enabled: boolean;
    autoAllowBashIfSandboxed: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands: boolean;
    allowedDomains: string[];
  };
  /** Trusted lifecycle hooks merged in execution order (user -> project -> local). */
  hooks?: ConfiguredHook[];
  /** Count of hooks in untrusted repository settings files awaiting user trust approval. */
  untrustedHooksCount?: number;
  files: PermissionSettingsFileInfo[];
  pendingTrust: PendingSettingsTrust[];
  diagnostics: string[];
}

/**
 * The settings port the SDK reads (implemented by the composition root, which owns the files).
 * Writes are user actions (`/permissions`, an `always` answer) and are trusted immediately.
 */
export type SandboxSettingsPatch = Partial<
  Pick<PermissionSettingsSnapshot['sandbox'], 'enabled' | 'autoAllowBashIfSandboxed' | 'allowUnsandboxedCommands'>
> & {excludeCommand?: string};

export interface StoredSettingsHookEntry {
  id: string;
  scope: PermissionSettingsScope;
  filePath: string;
  trusted: boolean;
  event: HookEventName;
  matcher?: string;
  matcherIndex: number;
  handlerIndex: number;
  definition: HookHandlerDefinition;
  configured: ConfiguredHook;
}

export interface PermissionSettingsPort {
  /** Explicit user action; writes user settings only. */
  updateSandbox?(patch: SandboxSettingsPatch): void;
  /** Explicit user `/add-dir` action; defaults to session-only unless `persist: true` saves to local settings. */
  addAdditionalDirectory?(directory: string, options?: {persist?: boolean}): string;
  snapshot(): PermissionSettingsSnapshot;
  addRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void;
  removeRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void;
  addAllowedDomain(scope: PermissionSettingsScope, domain: string): void;
  /** Approve one exact file content: persisted (`always`) or for this session only. */
  trust(path: string, hash: string, persist: boolean): void;
  /** Lists all settings-owned hooks (active, disabled, and untrusted) with stable locators for Hooks Studio. */
  listHooks?(): StoredSettingsHookEntry[];
  /** Adds a validated hook handler into the target scope's settings file (never auto-trusts untrusted repo files). */
  addHook?(
    scope: PermissionSettingsScope,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
  ): StoredSettingsHookEntry;
  /** Updates an existing settings-owned hook entry identified by its stable locator id. */
  updateHook?(
    id: string,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
    targetScope?: PermissionSettingsScope,
  ): StoredSettingsHookEntry;
  /** Removes a settings-owned hook entry identified by its stable locator id. */
  removeHook?(id: string): boolean;
  /** Toggles `enabled` on a settings-owned hook entry identified by its stable locator id. */
  setHookEnabled?(id: string, enabled: boolean): StoredSettingsHookEntry;
  /** Returns canonical settings file paths per scope for Studio display. */
  settingsPaths?(): Readonly<Record<PermissionSettingsScope, string>>;
}
