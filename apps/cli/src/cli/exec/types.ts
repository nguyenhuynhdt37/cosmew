import type {FutrynError, HeadlessEvent, TurnStopReason} from '@cosmew/contracts';
import type {LaunchPermissionFlags} from '../../bootstrap/permission-flags';
import type {Application} from '../../bootstrap/startup';

export type WithoutEnvelope<T> = T extends unknown ? Omit<T, 'seq' | 'contractVersion'> : never;

export type ExecClient = ReturnType<Application['createFutrynClient']>;
export type ExecEmit = (event: WithoutEnvelope<HeadlessEvent>) => void;
export type ExecFailed = (error: FutrynError) => void;

export interface ExecFallbackState {
  used: boolean;
}

export interface ExecOptions {
  prompt?: string;
  goal?: string;
  maxTimeMs?: number;
  workspace?: string;
  /** Claude Code launch flags (`--permission-mode`, `--dangerously-skip-permissions`, `--allowedTools`, `--disallowedTools`). */
  permissions?: LaunchPermissionFlags;
  json: boolean;
  verifyAccount?: boolean;
  account?: string;
  model?: string;
  effort?: string;
  fast?: boolean;
  /** Optional fallback model ID used once if the primary model fails with RATE_LIMIT/TRANSPORT before any tool executes. */
  fallbackModel?: string;
  outputLastMessage?: string;
  /** Raw JSON Schema string (or `@path/to/schema.json` resolved by CLI) enforced on the final answer (ADR 0124). */
  jsonSchema?: string;
  /** Maximum model/tool steps (`TurnBudget.maxSteps`). */
  maxTurns?: number;
  /** Maximum estimated/reported spend in USD (`TurnBudget.maxCostUSD` & pre-flight cap). */
  maxBudgetUsd?: number;
  /** Additional task-specific system guidance for CI/CD runs (stays below host/security rules). */
  systemPrompt?: string;
  /** Appended task-specific system guidance for CI/CD runs (stays below host/security rules). */
  appendSystemPrompt?: string;
  /** Additional working directories granted for this headless session. */
  addDirs?: string[];
  /** Resume a specific workspace session ID before sending the prompt. */
  resume?: string;
  /** Resume the most recent workspace session before sending the prompt. */
  continueLatest?: boolean;
}

export const EXEC_HELP = `cosmew exec <prompt|-|--goal <objective>> [--cd|-C <dir>] [--json]
  [--permission-mode default|acceptEdits|plan|bypassPermissions] [--dangerously-skip-permissions]
  [--allowedTools <rules>] [--disallowedTools <rules>]
  [--output-last-message|-o <file>] [--account <id-or-alias>] [--model <id>] [--fallback-model <id>]
  [--effort <level|default>] [--fast]
  [--verify-account]
  [--json-schema <json-or-@file>] [--max-turns <1..200>] [--max-budget-usd <usd>]
  [--max-time <1m..8h> (with --goal)]
  [--system-prompt <text>] [--append-system-prompt <text>]
  [--add-dir <dir>]... [--resume <session-id> | --continue]
Explicit --cd grants folder consent. Like \`claude -p\`, there is no one to ask without a TTY: anything that would
prompt is denied (file edits in default mode, commands outside the sandbox, new network domains). --allowedTools /
--disallowedTools take comma or space separated rules such as "Bash(npm test:*) Edit". --dangerously-skip-permissions
(bypassPermissions) approves everything without asking; the OS sandbox and deny rules still apply. Settings come from
~/.cosmew/settings.json and the project's .cosmew/settings.json / settings.local.json; repository settings that loosen
anything are ignored here unless approved earlier in the TUI.
--verify-account or COSMEW_EXEC_VERIFY_ACCOUNT=always checks provider access before the turn, even with a recent verification.
Exit: 0 complete, 1 turn failure/cancelled/provider authentication, 2 no account or model selection/consent, 3 provider billing, 4 goal blocked or budget limited, 64 invalid arguments.
`;

export const COST_BUDGET_EPSILON = 1e-12;
export const BUDGET_STOP_REASONS = new Set<TurnStopReason>([
  'budget_steps',
  'budget_tool_calls',
  'budget_tokens',
  'budget_time',
  'budget_cost',
]);
