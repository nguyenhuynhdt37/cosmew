import {z} from 'zod';
import type {Attachment, Selection} from '../core/primitives';
import type {Message} from '../models/messages';
import type {TurnReceipt} from '../telemetry/context-budget';
import type {Usage} from '../telemetry/usage';
import type {PlanProposal, PlanState} from '../tools/tools';
import type {
  ActiveTaskCheckpoint,
  ContextSnapshot,
  ExecutionEventData,
  InheritedContinuation,
  RecoveredConversation,
} from './recovery';
import type {SubagentSessionRecord, SubagentStatus} from './subagents';

export interface StoredMessage extends Message {
  inheritedContinuation?: InheritedContinuation;
  revision: number;
  state: 'pending' | 'committed' | 'interrupted';
}

/**
 * Dấu đánh dấu bền vững trong `conversations.workspace` cho cuộc trò chuyện độc lập dự án (ADR 0196). Không bao giờ
 * là đường dẫn chuẩn hóa hợp lệ nên không thể đụng độ workspace thật. NULL giữ nguyên nghĩa "chủ sở hữu cũ không rõ".
 */
export const GLOBAL_WORKSPACE_ID = 'cosmew:global' as const;

/** `project`: gắn với `workspace`; `global`: chỉ trò chuyện, tiếp tục được từ mọi dự án; `unknown`: chủ sở hữu NULL cũ. */
export type SessionScope = 'project' | 'global' | 'unknown';

/** Trạng thái thực thi trực tiếp của session đã lưu. Tùy chọn: host cũ hơn có thể bỏ qua. */
export interface SessionActivity {
  /** `running`: đang chạy một turn. `waiting`: turn đang chờ hộp thoại xin quyền. `idle`: không có gì đang chạy. */
  state: 'running' | 'waiting' | 'idle';
  /** Thời điểm bắt đầu chuẩn ISO của turn đang chạy, nếu biết. */
  startedAt?: string;
  /** Các lệnh shell chạy nền và dev server vẫn đang chạy cho session này. */
  shellTasks: number;
  /** Các subagent chạy nền vẫn đang hoạt động cho session này. */
  agentTasks: number;
}

export interface SessionSummary {
  id: string;
  title: string;
  selection: Selection;
  revision: number;
  messageCount: number;
  lastState: 'idle' | 'pending' | 'committed' | 'interrupted';
  preview: string;
  /** Đường dẫn workspace chuẩn hóa; chỉ có mặt khi `scope === 'project'`. */
  workspace?: string;
  /** Host cũ bỏ qua trường này; coi phạm vi vắng mặt là `project`. */
  scope?: SessionScope;
  /** Do host thiết lập cho session dự án: bằng true khi session thuộc đúng workspace chuẩn hóa của client. */
  local?: boolean;
  activity?: SessionActivity;
}

export function sessionScopeFromWorkspace(raw: string | null | undefined): SessionScope {
  if (raw === GLOBAL_WORKSPACE_ID) return 'global';
  return raw ? 'project' : 'unknown';
}

/** Các session client này có thể tiếp tục: thuộc dự án của nó cùng các cuộc trò chuyện độc lập dự án. */
export function isSessionInScope(
  session: Pick<SessionSummary, 'scope' | 'workspace' | 'local'>,
  workspace: string,
): boolean {
  if (session.scope === 'global') return true;
  if (session.scope === 'unknown') return false;
  // `local` được tính theo đường dẫn chuẩn hóa của host; `workspace` có thể là đường dẫn symlink chưa phân giải.
  if (session.local !== undefined) return session.local;
  return session.workspace === undefined || session.workspace === workspace;
}

export interface SessionRecord extends SessionSummary {
  messages: StoredMessage[];
  turns?: TurnReceipt[];
  /** Các yêu cầu tính phí không có biên nhận agent turn (vd tóm tắt một session vừa fork). */
  additionalUsage?: Usage;
  recovery?: RecoveredConversation;
}

export const diffLineSchema = z.strictObject({
  type: z.enum(['context', 'add', 'del', 'hunk']),
  oldLine: z.number().int().positive().nullable(),
  newLine: z.number().int().positive().nullable(),
  content: z.string(),
});
export type DiffLine = z.infer<typeof diffLineSchema>;

export const workspaceDiffFileSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  status: z.enum(['modified', 'added', 'deleted', 'renamed', 'untracked']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  lines: z.array(diffLineSchema).max(5000),
  layer: z.enum(['staged', 'unstaged', 'untracked']).optional(),
  oldPath: z.string().optional(),
  binary: z.boolean().optional(),
  truncated: z.boolean().optional(),
});
export type WorkspaceDiffFile = z.infer<typeof workspaceDiffFileSchema>;

export type WorkspaceDiffBase = 'session' | 'uncommitted' | 'branch';
export interface WorkspaceDiffOptions {
  base?: WorkspaceDiffBase;
}
export interface WorkspaceDiffCapability {
  available: boolean;
  reason?: string;
}
export interface WorkspaceDiffReport {
  /** Phép so sánh hiệu lực; Current trong TUI ứng với session. Host cũ có thể bỏ qua trường này. */
  base?: WorkspaceDiffBase;
  capabilities?: Record<WorkspaceDiffBase, WorkspaceDiffCapability>;
  workspace: string;
  gitAvailable: boolean;
  branch?: string;
  state?: 'ready' | 'not-repository' | 'git-unavailable' | 'denied' | 'error';
  message?: string;
  truncated?: boolean;
  files: WorkspaceDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
}

/**
 * Phản hồi cho đầu vào điều hướng (Codex `TurnInputSubmission` / `NotSubmittedReason`, ADR 0033). Đầu vào
 * được chấp nhận sẽ lưu bền vững và giao cho model trước yêu cầu tiếp theo của turn đang chạy.
 */
export type SteerOutcome =
  | {accepted: true; turnId: string; steerId: string}
  | {accepted: false; reason: 'no_active_turn' | 'turn_mismatch' | 'not_steerable' | 'empty_input'};

/** Kết quả của lệnh `/compact` thủ công (ADR 0054). `compacted: false` giữ nguyên ngữ cảnh model nhìn thấy. */
export interface CompactionOutcome {
  compacted: boolean;
  strategy?: 'model' | 'excerpt';
  tokensBefore: number;
  tokensAfter: number;
  usage: Usage | null;
  fallback?: boolean;
  /** Lý do không có thay đổi (`empty`, `not_needed`, hoặc mã lỗi thất bại). */
  reason?: string;
}

export type PromptHistoryScope = 'session' | 'project' | 'everywhere';
export interface PromptHistoryEntry {
  id: string;
  sessionId: string;
  content: string;
  timestamp: string;
}
export interface RetractQueuedOptions {
  includeShell?: boolean;
  /** Lệnh shell chỉ đủ điều kiện khi là mục duy nhất trong hàng đợi (kiểm tra nguyên tử). */
  shellOnlyWhenAlone?: boolean;
  /** Bao gồm thông báo tổng hợp do host tạo (`<subagent>`, `<task-notification>`); false khi người dùng rút lại. */
  includeSynthetic?: boolean;
}
export interface QueuedInputEntry {
  id: string;
  type: 'text' | 'shell';
  content: string;
}

export interface ConversationStore {
  create(selection: Selection): string;
  /** Cập nhật tại chỗ lựa chọn model/tài khoản đang dùng của một cuộc hội thoại nhàn rỗi (ADR 0112). */
  updateSelection?(id: string, selection: Selection): void;
  /** Nhật ký thực thi bền vững v4 tùy chọn. SQLite trên production triển khai ranh giới này. */
  /** `carried` liệt kê các điều hướng chưa giao (theo steerId) mà turn này tiêu thụ làm đầu vào trước `user`. */
  beginExecution?(id: string, user: Message, receipt: TurnReceipt, carried?: string[], queuedInputId?: string): number;
  /** Đầu vào người dùng được nhận sau khi turn đang chạy ngừng nhận điều hướng. Không bao giờ cấp quyền thực thi. */
  enqueueNextTurn?(id: string, content: string): {id: string; content: string};
  moveQueuedInputToInbox?(id: string, live: readonly {steerId: string; content: string}[]): void;
  retractQueuedInput?(
    id: string,
    live?: readonly {steerId: string; content: string}[],
    options?: RetractQueuedOptions & {claimedIds?: readonly string[]},
  ): {steerId: string; content: string}[];
  listNextTurn?(id: string): readonly {id: string; content: string}[];
  recordExecution?(id: string, turnId: string, event: ExecutionEventData): number;
  /** Hành động tường minh từ host; các id có phạm vi giới hạn trong cuộc hội thoại này. */
  supersedeRequirement?(id: string, requirementId: string, byId: string): void;
  recover?(id: string): RecoveredConversation;
  saveTask?(id: string, task: ActiveTaskCheckpoint): void;
  saveContextSnapshot?(id: string, snapshot: ContextSnapshot): void;
  /** Media của một kết quả tool (ADR 0041), lưu tách khỏi tin nhắn và journal, có giới hạn theo từng session. */
  saveAttachments?(id: string, callId: string, attachments: Attachment[]): void;
  /** Các thư mục tương đối trong workspace có tệp AGENTS.md lồng nhau mà session đã nạp (ADR 0041); lưu bền vững. */
  addInstructionDirectory?(id: string, directory: string): void;
  listInstructionDirectories?(id: string): string[];
  /** Kế hoạch hiện tại của session (`update_plan`, ADR 0042); lưu bền vững và thay thế trọn gói. */
  savePlan?(id: string, plan: PlanState): void;
  savePlanProposal?(id: string, proposal: PlanProposal): PlanProposal | void;
  loadPlanProposal?(id: string): PlanProposal | null;
  loadPlan?(id: string): PlanState | null;
  /** Metadata bền vững của subagent được liên kết với một cuộc hội thoại cha (Wave 2 S5). */
  saveSubagentSession?(record: SubagentSessionRecord): void;
  updateSubagentSession?(
    id: string,
    patch: {
      status: SubagentStatus;
      finishedAt?: string | null;
      errorCode?: string | null;
    },
  ): void;
  getSubagentSession?(id: string): SubagentSessionRecord | undefined;
  listSubagentSessions?(parentConversationId: string): SubagentSessionRecord[];
  append(id: string, message: Message, state: 'pending' | 'committed', receipt?: TurnReceipt): number;
  appendContext?(id: string, message: Message, source?: InheritedContinuation): number;
  /** Ghi nhận nguyên tử tin nhắn người dùng đang chờ, các vòng gọi tool của turn (`intermediate`) và câu trả lời cuối. */
  complete(id: string, revision: number, message: Message, receipt?: TurnReceipt, intermediate?: Message[]): void;
  interrupt(id: string, revision: number, receipt?: TurnReceipt, appliedSteps?: Message[]): void;
  observeTurn?(id: string, revision: number, receipt: TurnReceipt): void;
  /** Cộng mức dùng của lời gọi compaction thủ công vào biên nhận turn agent mới nhất (mức dùng session, ADR 0054). */
  addUsage?(id: string, usage: Usage): void;
  list?(): SessionSummary[];
  get?(id: string): SessionRecord | undefined;
  delete?(id: string): boolean;
}
