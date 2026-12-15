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
  /** Unfolded usage reported by the currently executing turn, used for sibling reservation without double counting. */
  turnUsage?: Usage | null;
  steps: SubagentTranscriptStep[];
  abortController: AbortController;
  /** S5b: follow-ups queued for the child's next turn when steering was not accepted. */
  inbox: string[];
  /** True once a background loop committed to exiting and is awaiting settlement/worktree close. */
  settling?: boolean;
  /** `agent_wait` callers currently blocked on this child; a notification is skipped while > 0. */
  waiters: number;
  /** Deferred parent notification captured while `waiters > 0`, flushed if all waiters abort without delivering. */
  deferredNotification?: {
    status: 'completed' | 'failed' | 'cancelled';
    summary: string;
    errorCode?: string;
  };
  /** Resolves when the child's run loop has fully ended (turns done, slot released). */
  done?: Promise<void>;
  /** Why the run was aborted, so only a user stop notifies the parent. */
  cancelReason?: 'user' | 'close' | 'shutdown' | 'parent';
  /** Last turn's redacted summary / error code, for `agent_wait` and notifications. */
  finalSummary?: string;
  errorCode?: string;
  /** Called whenever the child's status changes (turn started/finished). */
  listeners: Set<() => void>;
  /** S5c: limits granted to the running turn; reserved against the parent's caps until the turn is folded in. */
  reservation?: SubagentChildLimits;
  /** S5c: the child runs in a host-owned Git worktree. */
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
  /** True when the caller explicitly requested a `model` argument on the `agent` tool call. */
  explicitModel?: boolean;
  forkContext: boolean;
  forkedPromptPrefix?: ForkedPromptPrefix;
  initialMessages: Message[];
  attribution: SubagentPromptAttribution;
  /** S5b: a follow-up turn on an existing child conversation (reopen it from the store). */
  resume: boolean;
  /** Untrusted user-context notes for the child (custom agent definition); never `ModelRequest.instructions`. */
  contextNotes: string[];
  /** S5c: caps inherited from the parent turn (and `[agents] max_child_*`); applied to every turn of the child. */
  limits: SubagentChildLimits;
  /** S5c: the child's host-owned Git worktree (workspace and only writable root). */
  worktree?: SubagentWorktree;
}
