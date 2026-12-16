import type {
  AgentToolInput,
  ForkedPromptPrefix,
  Message,
  ModelInfo,
  Selection,
  SubagentChildLimits,
  SubagentPromptAttribution,
  SubagentStatus,
  SubagentTranscriptStep,
  SubagentType,
  SubagentWorktree,
  Usage,
} from '@cosmew/contracts';
import type {AgentProfile} from '../profiles/types';

export type {AgentToolInput};

export interface ActiveSubagentTask {
  agentId: string;
  parentConversationId: string;
  parentTurnId: string | null;
  callId: string;
  depth: number;
  agentType: SubagentType;
  description: string;
  modelId: string;
  reasoningEffort?: string;
  forkContext: boolean;
  background: boolean;
  status: SubagentStatus;
  startedAt: number;
  finishedAt?: number;
  toolCount: number;
  currentTool?: string;
  usage: Usage | null;
  /** Mức dùng chưa gộp do turn đang chạy báo cáo, dùng để giữ chỗ giữa các con cùng cấp mà không tính trùng. */
  turnUsage?: Usage | null;
  steps: SubagentTranscriptStep[];
  abortController: AbortController;
  /** S5b: các tin nhắn nối tiếp được xếp hàng cho turn kế tiếp của con khi điều hướng không được chấp nhận. */
  inbox: string[];
  /** Bằng true khi vòng lặp chạy nền đã chốt thoát và đang chờ kết sổ/đóng worktree. */
  settling?: boolean;
  /** Số bên gọi `agent_wait` đang chờ tác vụ con này; bỏ qua thông báo khi > 0. */
  waiters: number;
  /** Thông báo cho cha bị hoãn lại khi `waiters > 0`, sẽ được đẩy ra nếu mọi bên chờ đều hủy mà chưa giao. */
  deferredNotification?: {
    status: 'completed' | 'failed' | 'cancelled';
    summary: string;
    errorCode?: string;
  };
  /** Hoàn tất khi vòng lặp chạy của con kết thúc hoàn toàn (xong các turn, đã giải phóng slot). */
  done?: Promise<void>;
  /** Lý do phiên chạy bị hủy, để chỉ thao tác dừng từ người dùng mới báo về cha. */
  cancelReason?: 'user' | 'close' | 'shutdown' | 'parent';
  /** Bản tóm tắt đã redact / mã lỗi của turn cuối, dùng cho `agent_wait` và thông báo. */
  finalSummary?: string;
  errorCode?: string;
  /** Được gọi mỗi khi trạng thái của con thay đổi (bắt đầu/kết thúc turn). */
  listeners: Set<() => void>;
  /** S5c: giới hạn cấp cho turn đang chạy; được giữ chỗ vào hạn mức của cha cho tới khi gộp kết quả turn. */
  reservation?: SubagentChildLimits;
  /** S5c: tác vụ con chạy trong một Git worktree do host quản lý. */
  isolation?: 'worktree';
}

export interface SlotReservation {
  release(): void;
}

export interface PendingReservationEntry {
  parentId: string;
  limits: SubagentChildLimits;
}

export interface ChildRunContext {
  agentId: string;
  parentConversationId: string;
  parentTurnId: string | null;
  callId: string;
  depth: number;
  maxDepth: number;
  profile: AgentProfile;
  description: string;
  prompt: string;
  selection: Selection;
  modelInfo: ModelInfo;
  reasoningEffort?: string;
  /** Bằng true khi bên gọi truyền tường minh tham số `model` trên tool call `agent`. */
  explicitModel?: boolean;
  forkContext: boolean;
  forkedPromptPrefix?: ForkedPromptPrefix;
  initialMessages: Message[];
  attribution: SubagentPromptAttribution;
  /** S5b: turn nối tiếp trên cuộc hội thoại con sẵn có (mở lại từ kho lưu trữ). */
  resume: boolean;
  /** Ghi chú ngữ cảnh người dùng không tin cậy cho con (định nghĩa agent tùy chỉnh); không bao giờ đặt vào `ModelRequest.instructions`. */
  contextNotes: string[];
  /** S5c: hạn mức kế thừa từ turn của cha (và `[agents] max_child_*`); áp dụng cho mọi turn của con. */
  limits: SubagentChildLimits;
  /** S5c: Git worktree do host quản lý của con (là workspace và thư mục gốc duy nhất được ghi). */
  worktree?: SubagentWorktree;
}
