import type {
  InteractionEvent,
  PermissionKind,
  PermissionMode,
  PermissionPromptRequest,
  PermissionPromptResolution,
  PermissionRuleEffect,
  PermissionRuleTool,
  PermissionSettingsPort,
  SubagentPromptAttribution,
} from '@cosmew/contracts';
import type {ReactiveAgentEventKind} from '../types/client-types';
import type {CosmewBackendPorts} from '../types/ports';

export interface EnqueuePermissionInput {
  capability: PermissionPromptRequest['capability'];
  action: string;
  target: string;
  riskLevel?: PermissionPromptRequest['riskLevel'];
  reason: string;
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  review?: PermissionPromptRequest['review'];
  diffPreview?: string;
  ttlMs?: number;
  scopeKey?: string;
  /** Approvals this prompt offers; default once + session. */
  decisions?: PermissionPromptRequest['decisions'];
  /** The project Allow rule `always` saves; without it `always` is not offered. */
  alwaysRule?: string;
  /** Subagent attribution when the request comes from a nested subagent (Wave 2 S5a). */
  subagent?: SubagentPromptAttribution;
}

export interface RequestPermissionInput {
  capability: PermissionPromptRequest['capability'];
  action: string;
  target: string;
  reason: string;
  riskLevel?: PermissionPromptRequest['riskLevel'];
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  review?: PermissionPromptRequest['review'];
  scopeKey?: string;
  diffPreview?: string;
  kind?: PermissionKind;
  /** Ask even in acceptEdits. For commands, combine with ignoreAllowRules to also ask in bypass. */
  requiresApproval?: boolean;
  /** Approvals offered (ADR 0055); default once + session. */
  decisions?: PermissionPromptRequest['decisions'];
  /** The rule (or `domain:host`) an `always` answer saves. */
  alwaysRule?: string;
  /** Rule namespace judging this request. Defaults to the tool of the capability. */
  ruleTool?: PermissionRuleTool;
  /** Exact structured command/path for rules; null skips rules (display-only request). Defaults to `target`. */
  ruleTarget?: string | null;
  /** Bash: parsed sub-commands for rules, or null for an unparsed script (ADR 0040). */
  ruleSegments?: string[] | null;
  /** Additional tool rule evaluated alongside the primary rule (strictest verdict wins: deny > ask > allow). */
  extraRule?: {tool: PermissionRuleTool; target: string};
  /** Allow rules never answer this request (an escape from the sandbox); deny and ask rules still do. */
  ignoreAllowRules?: boolean;
  /** Subagent attribution when the request comes from a nested subagent (Wave 2 S5a). */
  subagent?: SubagentPromptAttribution;
}

export interface PermissionGateHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  currentAccountId(): string | null;
  cancelPlanApproval(): void;
  abortSubagentMessages(): void;
  notifyStateChange(): void;
  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): void;
  emitInteraction(event: InteractionEvent, sessionId?: string): void;
}

export interface PermissionGateState {
  permissionModeValue: PermissionMode;
  readonly settingsPort: PermissionSettingsPort;
  readonly trustOffered: Set<string>;
  readonly networkOnce: Map<string, {allowed: boolean; at: number}>;
  readonly networkAsks: Map<string, Promise<boolean>>;
  readonly trustPrompts: Map<string, {path: string; hash: string; key: string}>;
  trustPromptsEnabled: boolean;
  promptsAvailable: boolean;
  sandboxBlockedOperations: number;
  readonly sandboxDeniedCalls: Set<string>;
  readonly permissions: Map<string, {request: PermissionPromptRequest; sessionId: string | undefined}>;
  readonly sessionGrants: Map<string, string>;
  readonly permissionWaiters: Map<string, (resolution: PermissionPromptResolution) => void>;
  toolsAllowed: boolean;
  workspacePrep: Promise<void> | null;
  workspacePrepAbort: AbortController | null;
  elevatedFor: string | null | undefined;
  guarding: boolean;
}

/** The stricter of two rule verdicts (deny > ask > allow). */
export function strongest(
  a: PermissionRuleEffect | undefined,
  b: PermissionRuleEffect | undefined,
): PermissionRuleEffect | undefined {
  const rank = {deny: 3, ask: 2, allow: 1} as const;
  return (a ? rank[a] : 0) >= (b ? rank[b] : 0) ? a : b;
}

/** Kinds `plan` mode refuses outright (ADR 0061). */
export const PLAN_REFUSED_KINDS: ReadonlySet<PermissionKind> = new Set([
  'edit',
  'sandboxed-command',
  'command',
  'escalation',
  'network',
]);

/** A once/deny answer about a host is remembered this long so a command's connections do not re-prompt. */
export const NETWORK_ANSWER_TTL_MS = 30_000;
export const MAX_PERMISSION_ENTRIES = 100;
