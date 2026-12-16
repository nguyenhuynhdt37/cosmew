/** Các sự kiện hook vòng đời được hỗ trợ (ADR 0120, ADR 0164, ADR 0165). Hook không bao giờ mang theo sự cấp quyền. */
export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'PermissionRequest',
  'Notification',
  'Stop',
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'Interrupt',
  'ConfigChange',
  'WorktreeCreate',
  'WorktreeRemove',
  'PreModelRequest',
  'PostModelRequest',
] as const;
export type HookEventName = (typeof HOOK_EVENTS)[number];

/** Mô tả ngắn gọn dễ đọc cho từng sự kiện hook vòng đời tích hợp sẵn. */
export const HOOK_EVENT_DESCRIPTIONS: Readonly<Record<HookEventName, string>> = {
  PreToolUse: 'Before tool execution',
  PostToolUse: 'After tool execution',
  PostToolUseFailure: 'After tool execution fails',
  PostToolBatch: 'After a batch of tool calls resolves',
  PermissionRequest: 'Before showing a permission prompt',
  Notification: 'When Cosmew emits a notification',
  Stop: 'Right before Cosmew ends its turn',
  SessionStart: 'When a session starts or resumes',
  SessionEnd: 'Right before a session ends',
  UserPromptSubmit: 'When the user submits a prompt',
  PreCompact: 'Before context compaction',
  PostCompact: 'After context compaction',
  SubagentStart: 'When a subagent is spawned',
  SubagentStop: 'Right before a subagent ends its turn',
  Interrupt: 'When an active turn is interrupted',
  ConfigChange: 'When settings or hook files change',
  WorktreeCreate: 'When an isolated worktree is created',
  WorktreeRemove: 'When an isolated worktree is removed',
  PreModelRequest: 'Before a model request',
  PostModelRequest: 'After a model request, including failures',
};

/** Bí danh tên sự kiện được các harness lập trình khác sử dụng (vd DeepSeek Harness `dsh`). */
export const HOOK_EVENT_ALIASES: Readonly<Record<string, HookEventName>> = {
  PreToolExecution: 'PreToolUse',
  PostToolExecution: 'PostToolUse',
  PostToolExecutionFailure: 'PostToolUseFailure',
  PostToolExecutionBatch: 'PostToolBatch',
  SessionStop: 'SessionEnd',
};

/** Chuẩn hóa tên sự kiện hook chính thức và các bí danh đã biết từ harness khác (vd `dsh`). */
export function normalizeHookEventName(name: string): HookEventName | undefined {
  if ((HOOK_EVENTS as readonly string[]).includes(name)) return name as HookEventName;
  return HOOK_EVENT_ALIASES[name];
}

/** Các sự kiện có trường `matcher` dùng để lọc mục tiêu trong quá trình điều phối hook. */
export const HOOK_EVENTS_WITH_MATCHERS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Notification',
  'SessionStart',
  'SessionEnd',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'ConfigChange',
] as const;

export const HOOK_UNBLOCKABLE_EVENTS: ReadonlySet<HookEventName> = new Set([
  'SessionEnd',
  'Interrupt',
  'PostModelRequest',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'WorktreeRemove',
]);
export const HOOK_NO_MCP_EVENTS: ReadonlySet<HookEventName> = new Set(['SessionEnd', 'Interrupt']);
export const HOOK_NO_MODEL_EVAL_EVENTS: ReadonlySet<HookEventName> = new Set([
  'SessionEnd',
  'Interrupt',
  'PreModelRequest',
  'PostModelRequest',
]);
export const HOOK_SHORT_TIMEOUT_EVENTS: ReadonlySet<HookEventName> = new Set(['SessionEnd', 'Interrupt']);
