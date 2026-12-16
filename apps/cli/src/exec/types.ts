import type {FutrynError, HeadlessEvent, TurnStopReason} from '@cosmew/contracts';
import type {LaunchPermissionFlags} from '../bootstrap/permission-flags';
import type {Application} from '../bootstrap/startup';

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
  /** Các cờ khởi chạy chuẩn Claude Code (`--permission-mode`, `--dangerously-skip-permissions`, `--allowedTools`, `--disallowedTools`). */
  permissions?: LaunchPermissionFlags;
  json: boolean;
  verifyAccount?: boolean;
  account?: string;
  model?: string;
  effort?: string;
  fast?: boolean;
  /** ID model fallback tùy chọn dùng một lần nếu model chính lỗi RATE_LIMIT/TRANSPORT trước khi có tool nào thực thi. */
  fallbackModel?: string;
  outputLastMessage?: string;
  /** Chuỗi JSON Schema thô (hoặc `@path/to/schema.json` do CLI phân giải) áp dụng bắt buộc lên câu trả lời cuối (ADR 0124). */
  jsonSchema?: string;
  /** Số bước gọi model/tool tối đa (`TurnBudget.maxSteps`). */
  maxTurns?: number;
  /** Chi phí ước tính/báo cáo tối đa theo USD (`TurnBudget.maxCostUSD` & ngưỡng chặn trước khi chạy). */
  maxBudgetUsd?: number;
  /** Hướng dẫn hệ thống bổ sung theo tác vụ cho các lần chạy CI/CD (ưu tiên thấp hơn quy tắc host/bảo mật). */
  systemPrompt?: string;
  /** Hướng dẫn hệ thống nối thêm theo tác vụ cho các lần chạy CI/CD (ưu tiên thấp hơn quy tắc host/bảo mật). */
  appendSystemPrompt?: string;
  /** Các thư mục làm việc bổ sung được cấp cho session headless này. */
  addDirs?: string[];
  /** Tiếp tục một session ID cụ thể của workspace trước khi gửi prompt. */
  resume?: string;
  /** Tiếp tục session gần nhất của workspace trước khi gửi prompt. */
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
