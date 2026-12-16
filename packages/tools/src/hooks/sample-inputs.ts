import type {HookEventName, HookInput} from '@cosmew/contracts';

const BASE_SAMPLE_METADATA = {
  sessionId: 'session-sample-001',
  turnId: 'turn-sample-001',
  cwd: '/workspace/sample-project',
  model: 'claude-sonnet-4-5',
  permissionMode: 'default',
} as const;

export const SAMPLE_INPUT_BUILDERS: Readonly<Record<HookEventName, () => HookInput>> = {
  PreToolUse: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PreToolUse',
    toolName: 'exec_command',
    toolUseId: 'toolu_sample_pre_01',
    toolInput: {command: 'git status --short'},
  }),
  PostToolUse: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostToolUse',
    toolName: 'edit',
    toolUseId: 'toolu_sample_post_01',
    toolInput: {path: 'src/index.ts', file_path: 'src/index.ts'},
    toolResult: {status: 'ok', content: 'Updated src/index.ts (3 lines changed).'},
  }),
  PostToolUseFailure: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostToolUseFailure',
    toolName: 'exec_command',
    toolUseId: 'toolu_sample_fail_01',
    toolInput: {command: 'npm test'},
    toolResult: {status: 'error', code: 'NON_ZERO_EXIT', content: 'Command exited with code 1'},
    errorMessage: 'Command exited with code 1',
  }),
  PostToolBatch: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostToolBatch',
    toolBatch: {
      count: 3,
      toolNames: ['read', 'grep', 'edit'],
      failedCount: 0,
    },
  }),
  PermissionRequest: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PermissionRequest',
    toolName: 'exec_command',
    toolUseId: 'toolu_sample_perm_01',
    toolInput: {command: 'npm run build'},
    permissionReason: 'Shell commands require approval in default permission mode.',
    permissionTarget: 'Bash(npm run build)',
  }),
  Notification: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'Notification',
    notificationType: 'permission_prompt',
    notificationTitle: 'Approval needed',
    notificationMessage: 'Cosmew is waiting for your approval to run a command.',
  }),
  Stop: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'Stop',
    stopHookActive: false,
    lastAssistantMessage: 'Implemented the requested changes and verified the test suite.',
  }),
  SessionStart: () => ({
    sessionId: BASE_SAMPLE_METADATA.sessionId,
    cwd: BASE_SAMPLE_METADATA.cwd,
    model: BASE_SAMPLE_METADATA.model,
    permissionMode: BASE_SAMPLE_METADATA.permissionMode,
    event: 'SessionStart',
    source: 'startup',
  }),
  SessionEnd: () => ({
    sessionId: BASE_SAMPLE_METADATA.sessionId,
    cwd: BASE_SAMPLE_METADATA.cwd,
    model: BASE_SAMPLE_METADATA.model,
    permissionMode: BASE_SAMPLE_METADATA.permissionMode,
    event: 'SessionEnd',
    reason: 'exit',
  }),
  UserPromptSubmit: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'UserPromptSubmit',
    prompt: 'Refactor the parser and add unit tests for edge cases.',
  }),
  PreCompact: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PreCompact',
    trigger: 'auto',
  }),
  PostCompact: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostCompact',
    trigger: 'auto',
  }),
  SubagentStart: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'SubagentStart',
    agentId: 'subagent-sample-01',
    agentType: 'explore',
  }),
  SubagentStop: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'SubagentStop',
    agentId: 'subagent-sample-01',
    agentType: 'explore',
    stopHookActive: false,
    lastAssistantMessage: 'Completed codebase exploration and summarized relevant symbols.',
  }),
  Interrupt: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'Interrupt',
    reason: 'other',
  }),
  ConfigChange: () => ({
    sessionId: BASE_SAMPLE_METADATA.sessionId,
    cwd: BASE_SAMPLE_METADATA.cwd,
    model: BASE_SAMPLE_METADATA.model,
    permissionMode: BASE_SAMPLE_METADATA.permissionMode,
    event: 'ConfigChange',
    configSource: 'project_settings',
    configFilePath: '.cosmew/settings.json',
  }),
  WorktreeCreate: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'WorktreeCreate',
    worktreePath: '/workspace/.cosmew/worktrees/feature-sample',
    worktreeBranch: 'feature/sample',
  }),
  WorktreeRemove: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'WorktreeRemove',
    worktreePath: '/workspace/.cosmew/worktrees/feature-sample',
    worktreeBranch: 'feature/sample',
  }),
  PreModelRequest: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PreModelRequest',
    samplingKind: 'sampling',
  }),
  PostModelRequest: () => ({
    ...BASE_SAMPLE_METADATA,
    event: 'PostModelRequest',
    samplingKind: 'sampling',
    modelRequestStatus: 'completed',
    tokenUsage: {
      inputTokens: 1200,
      outputTokens: 350,
      totalTokens: 1550,
    },
  }),
};

/** Tạo payload `HookInput` mẫu sát thực tế cho bất kỳ sự kiện nào trong 20 sự kiện vòng đời thuộc `HOOK_EVENTS`. */
export function buildSampleHookInput(event: HookEventName, overrides?: Partial<HookInput>): HookInput {
  const base = SAMPLE_INPUT_BUILDERS[event]();
  if (!overrides) return base;
  return {
    ...base,
    ...overrides,
    event: overrides.event ?? event,
  };
}
