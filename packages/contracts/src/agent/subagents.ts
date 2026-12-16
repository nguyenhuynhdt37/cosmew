import {z} from 'zod';
import {
  modelIdSchema,
  subagentTypeSchema,
  type Selection,
  type SubagentTranscriptStep,
  type SubagentType,
} from '../core/primitives';
import type {Message} from '../models/messages';
import type {TurnBudget} from '../telemetry/context-budget';
import type {Usage} from '../telemetry/usage';
import type {ToolDescriptor} from '../tools/tools';
import type {SubagentEvent} from './subagent-events';

/** Snapshot trong bộ nhớ của yêu cầu mẫu từ cha, chỉ dùng để dựng nhánh fork cùng cấu hình. */
export interface ForkedPromptPrefix {
  readonly cacheKey: string;
  readonly instructions: string;
  readonly additionalInstructions?: string;
  /** Responses có thể mã hóa chỉ thị host dưới vai trò khác khi thiết lập mức reasoning effort. */
  readonly usesReasoningEffort: boolean;
  readonly tools: readonly ToolDescriptor[];
  readonly projectMessages: readonly Message[];
  /** Lịch sử chính xác mà model nhìn thấy, đã bao gồm các tin nhắn dự án mở đầu. */
  readonly messages: readonly Message[];
  /** Các phụ thuộc lưu trữ của những điểm cắt chỉ phía model trong lịch sử chính xác. */
  readonly archiveOutputIds?: readonly string[];
}

/** Hằng số `DEFAULT_AGENT_MAX_THREADS` của Codex (`codex-rs/core/src/config/mod.rs:277`, chốt tại 090be4df). */
export const DEFAULT_AGENT_MAX_THREADS = 6;
/** Hằng số `DEFAULT_AGENT_MAX_DEPTH` của Codex (`codex-rs/core/src/config/mod.rs:287`, chốt tại 090be4df). */
export const DEFAULT_AGENT_MAX_DEPTH = 1;

export const BUILTIN_SUBAGENT_TYPES = ['explore', 'worker', 'general', 'plan'] as const;
export type BuiltinSubagentType = (typeof BUILTIN_SUBAGENT_TYPES)[number];

export const subagentStatusSchema = z.enum(['running', 'completed', 'failed', 'cancelled', 'interrupted', 'closed']);
/** `completed` cũng mang nghĩa "nhàn rỗi sau một turn": tác vụ con đã xong vẫn nhận tin nối tiếp `agent_message` tới khi đóng. */
export type SubagentStatus = z.infer<typeof subagentStatusSchema>;

/**
 * Schema đầu vào cho tool `agent` (Wave 2 S5a): kết hợp `subagent` của OpenCode
 * (`description`, `prompt`, `model`) và `spawn_agent` của Codex (`agent_type`,
 * `reasoning_effort`, `fork_context`) cùng `background` cho S5b.
 */
export const agentToolInputSchema = z.strictObject({
  agent_type: z.string().min(1).max(64),
  description: z.string().min(1).max(200),
  prompt: z.string().min(1),
  model: z.string().max(200).optional(),
  reasoning_effort: z.string().max(40).optional(),
  background: z.boolean().optional(),
  fork_context: z.boolean().optional(),
  /** S5c: chạy tác vụ con trong Git worktree riêng (`isolation` của Claude Code); chỉ hỗ trợ giá trị `worktree`. */
  isolation: z.enum(['worktree']).optional(),
});
export type AgentToolInput = z.infer<typeof agentToolInputSchema>;

/** `agent_message` (Codex `send_input`): gửi thêm tin nhắn nối tiếp tới tác vụ con đang chạy hoặc đã hoàn tất. */
export const agentMessageInputSchema = z.strictObject({
  id: z.string().min(1).max(200),
  message: z.string().min(1).max(100_000),
});
export type AgentMessageInput = z.infer<typeof agentMessageInputSchema>;
/** Lệnh `wait` của Codex: mặc định 30 giây, kẹp trong khoảng 10 giây .. 1 giờ (`multi_agents_common.rs`, `config/mod.rs`). */
export const AGENT_WAIT_DEFAULT_MS = 30_000;
export const AGENT_WAIT_MIN_MS = 10_000;
export const AGENT_WAIT_MAX_MS = 3_600_000;
export const agentWaitInputSchema = z.strictObject({
  ids: z.array(z.string().min(1).max(200)).max(64).optional(),
  timeout_ms: z.number().int().optional(),
});
export type AgentWaitInput = z.infer<typeof agentWaitInputSchema>;
export const agentCloseInputSchema = z.strictObject({id: z.string().min(1).max(200)});
export type AgentCloseInput = z.infer<typeof agentCloseInputSchema>;
export const AGENT_TOOL_NAMES = ['agent', 'agent_message', 'agent_wait', 'agent_close'] as const;

export const subagentSessionRecordSchema = z.strictObject({
  id: z.string().uuid(),
  parentConversationId: z.string().uuid(),
  parentTurnId: z.string().nullable(),
  callId: z.string().min(1).max(200),
  depth: z.number().int().min(1).max(16),
  agentType: subagentTypeSchema,
  description: z.string().min(1).max(200),
  prompt: z.string(),
  selection: z.strictObject({accountId: z.string().uuid(), modelId: modelIdSchema}).optional(),
  forkContext: z.boolean(),
  background: z.boolean(),
  isolation: z.enum(['worktree']).optional(),
  status: subagentStatusSchema,
  createdAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  errorCode: z.string().max(64).optional(),
});
export type SubagentSessionRecord = z.infer<typeof subagentSessionRecordSchema>;

export interface HostAgentRoleConfig {
  model?: string;
  reasoningEffort?: string;
  description?: string;
  developerInstructions?: string;
}

export interface HostAgentsConfig {
  enabled: boolean;
  maxThreads: number;
  maxDepth: number;
  defaultModel?: string;
  defaultReasoningEffort?: string;
  /** S5c: mức trần tùy chọn cho từng tác vụ con (`[agents] max_child_tokens / max_child_duration_ms / max_child_cost_usd`). */
  maxChildTokens?: number;
  maxChildDurationMs?: number;
  maxChildCostUSD?: number;
  roles: Record<string, HostAgentRoleConfig>;
}

/** Hạn mức và mức dùng của turn đang chạy ở cha mà các tác vụ con kế thừa (bản vá bảo mật S5c). */
export interface SubagentParentLimits {
  maxOutputTokens?: number;
  maxEstimatedCostUSD?: number;
  budget: TurnBudget;
  /** Mức dùng model của cha cộng với mức dùng subagent đã được gộp vào biên nhận của cha. */
  usage: Usage | null;
  elapsedMs: number;
}

/** Ngân sách một turn con được dùng: hạn mức mỗi yêu cầu cho `send` cùng ngân sách thực thi riêng của con. */
export interface SubagentChildLimits {
  maxOutputTokens?: number;
  maxEstimatedCostUSD?: number;
  budget: TurnBudget;
}

/** Git worktree do host quản lý cho tác vụ con cô lập (S5c). Tác vụ con chỉ được phép ghi vào `path`. */
export interface SubagentWorktree {
  path: string;
  branch: string;
  /** Thư mục Git của repository chính, chỉ được đọc (không bao giờ ghi) để `git status` chạy được trong worktree. */
  gitCommonDir: string;
}

export interface SubagentWorktreePort {
  /** Tạo worktree cho tác vụ con (hoặc mở lại nếu vẫn tồn tại); từ chối các workspace không phải Git. */
  acquire(agentId: string): {ok: true; worktree: SubagentWorktree} | {ok: false; code: string; message: string};
  /** Xóa worktree khi không có thay đổi; giữ lại (và thông báo) khi có chứa thay đổi. */
  finish(agentId: string): {changed: boolean; worktree: SubagentWorktree} | undefined;
}

export interface SubagentPromptAttribution {
  agentId: string;
  agentType: string;
  description: string;
}

export interface SubagentToolOutcome {
  status: 'ok' | 'denied' | 'error';
  code?: string;
  content: string;
  target?: string;
}

export interface SubagentExecutionPort {
  available?(): boolean;
  description?(): string;
  run(
    callId: string,
    input: unknown,
    signal?: AbortSignal,
    onEvent?: (event: SubagentEvent) => void,
  ): Promise<SubagentToolOutcome>;
  /**
   * S5b: bằng true khi session này đã có subagent; `agent_message`, `agent_wait` và `agent_close` chỉ được
   * cung cấp khi đó, giúp mọi yêu cầu không có subagent giữ nguyên giống hệt từng byte so với S5a.
   */
  hasChildren?(): boolean;
  /** S5b: các tool `agent_message`, `agent_wait` và `agent_close` (tương ứng send_input / wait / close_agent của Codex). */
  message?(input: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome>;
  wait?(input: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome>;
  close?(input: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome>;
}

/** Một loại agent cung cấp cho `agent_type` (S5b): vai trò tích hợp sẵn hoặc định nghĩa tùy chỉnh. */
export interface AgentTypeView {
  name: string;
  source: 'builtin' | 'project' | 'user';
  description: string;
  /** Danh sách tên tool giới hạn cho loại này; `null` nghĩa là mọi tool mà subagent tổng quát được nhận. */
  tools: string[] | null;
  model?: string;
  reasoningEffort?: string;
  /** Đường dẫn hiển thị ngắn gọn (`.cosmew/agents/x.md`, `~/.cosmew/agents/x.md`) của định nghĩa tùy chỉnh. */
  path?: string;
  /** ID plugin đã cài khi được cung cấp bởi plugin người dùng (ADR 0125). */
  pluginId?: string;
}
export interface AgentDefinitionDiagnostic {
  path?: string;
  code: string;
}
export interface AgentTypesReport {
  types: AgentTypeView[];
  errors: AgentDefinitionDiagnostic[];
  warnings: AgentDefinitionDiagnostic[];
}

/** Thông báo ngoài turn cho subagent chạy nền đã hoàn tất (S5b); phần tóm tắt sẽ được gửi cho model. */
export interface SubagentNotice {
  agentId: string;
  parentSessionId: string;
  agentType: string;
  description: string;
  status: 'completed' | 'failed' | 'cancelled';
  /** `steered`: đã nhập vào parent turn đang chạy; `queued`: đầu vào bền vững cho turn kế tiếp của cha. */
  delivery: 'steered' | 'queued' | 'consumed';
}

export interface SubagentSummaryView {
  id: string;
  parentConversationId: string;
  parentTurnId: string | null;
  callId: string;
  depth: number;
  agentType: SubagentType;
  description: string;
  selection: Selection;
  forkContext: boolean;
  background: boolean;
  status: SubagentStatus;
  toolCount: number;
  usage: Usage | null;
  createdAt: string;
  finishedAt: string | null;
  errorCode?: string;
  steps: SubagentTranscriptStep[];
  summary: string;
}

/** Định nghĩa agent tùy chỉnh (`.cosmew/agents/*.md`, `.futryn/agents/*.md`, `.claude/agents/*.md`, ...); toàn bộ đều là dữ liệu không tin cậy (S5b). */
export interface CustomAgentDefinition {
  name: string;
  description: string;
  /** Tên các tool ghi trong frontmatter; bằng `null` khi không có trường `tools` (kế thừa). Chỉ có thể thu hẹp phạm vi. */
  tools: string[] | null;
  model?: string;
  reasoningEffort?: string;
  source: 'project' | 'user';
  shortPath: string;
  /** Nội dung Markdown: hướng dẫn nhiệm vụ cho tác vụ con. Không bao giờ là chỉ thị hệ thống của host. */
  body: string;
  /** ID plugin đã cài khi được cung cấp bởi plugin người dùng (ADR 0125). */
  pluginId?: string;
}
export interface AgentDefinitionsReport {
  definitions: Omit<CustomAgentDefinition, 'body'>[];
  errors: AgentDefinitionDiagnostic[];
  warnings: AgentDefinitionDiagnostic[];
}
