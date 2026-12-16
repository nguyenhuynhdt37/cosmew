import type {
  AgentDefinitionsReport,
  ConversationStore,
  CustomAgentDefinition,
  ForkedPromptPrefix,
  HookPort,
  HookRanEvent,
  HostAgentsConfig,
  Message,
  ModelEvent,
  ModelInfo,
  Selection,
  SteerOutcome,
  SubagentChildLimits,
  SubagentEvent,
  SubagentNotice,
  SubagentParentLimits,
  SubagentSessionRecord,
  SubagentSummaryView,
  SubagentWorktreePort,
  Usage,
} from '@cosmew/contracts';
import {normalizeAgentsConfig} from '../budgets/config';
import type {AgentProfile} from '../profiles/types';
import {SubagentScheduler} from './scheduler';
import type {ActiveSubagentTask, ChildRunContext, SlotReservation} from './task-types';

export interface SubagentManagerDeps {
  /** Độ sâu của cuộc hội thoại sở hữu trình quản lý này (`0` cho session gốc của người dùng). */
  depth?: number;
  /** Scheduler dùng chung trên toàn cây session gốc. */
  scheduler?: SubagentScheduler;
  getConfig(): Partial<HostAgentsConfig> | undefined;
  getParentState(): {
    sessionId: string;
    turnId?: string;
    selection: Selection;
    reasoningEffort?: string;
    analysisOnly: boolean;
    /** Các tin nhắn đã ghi nhận và hoàn tất trong turn của cha tính đến vòng hiện tại. */
    messages: Message[];
    promptPrefix?: ForkedPromptPrefix;
    /** S5c: hạn mức và mức dùng của turn đang chạy ở cha; vắng mặt khi cha không có turn hoạt động. */
    limits?: SubagentParentLimits;
  };
  lookupModel(modelRef: string, defaultAccountId: string): {selection: Selection; model: ModelInfo} | undefined;
  availableModelIds(accountId: string): string[];
  store: ConversationStore;
  runChildTurn(context: ChildRunContext, signal: AbortSignal): AsyncIterable<ModelEvent>;
  addParentUsage(usage: Usage): void;
  onSubagentEvent?(event: SubagentEvent): void;
  hooks?: HookPort;
  onHookEvent?(event: HookRanEvent): void;
  redact(text: string): string;
  /** S5b: các định nghĩa agent tùy chỉnh đã phát hiện (file dự án và người dùng); dữ liệu không tin cậy. */
  customAgents?: {report(): AgentDefinitionsReport; load(name: string): CustomAgentDefinition | undefined};
  /** S5b: điều hướng cuộc hội thoại con đang chạy (`agent_message`). */
  steerChild?(agentId: string, message: string): SteerOutcome;
  /** S5b: gửi thông báo tới cuộc hội thoại cha (điều hướng turn đang chạy hoặc xếp hàng đầu vào cho turn kế tiếp). */
  deliverToParent?(parentConversationId: string, text: string): 'steered' | 'queued';
  /** S5b: sự kiện vòng đời của các tác vụ con chạy nền (diễn ra ngoài mọi tool call của cha). */
  onBackgroundEvent?(event: SubagentEvent): void;
  /** S5b: thông báo ngoài turn dành cho giao diện UI. */
  onNotice?(notice: SubagentNotice): void;
  /** S5c: Git worktree do host quản lý cho `isolation: "worktree"`; vắng mặt nghĩa là không hỗ trợ cô lập. */
  worktrees?: SubagentWorktreePort;
  /** Chỉ dẫn rà soát chỉ đọc; việc tích hợp vẫn dùng các công cụ tệp thông thường của cha. */
  worktreeHandoff?(agentId: string): string;
  /** Ghi đè timeout tối thiểu 10 giây của `agent_wait` theo Codex (chỉ dùng cho test). */
  waitMinMs?: number;
}

export interface PreparedChildSetup {
  cfg: HostAgentsConfig;
  childDepth: number;
  profile: AgentProfile;
  parent: ReturnType<SubagentManagerDeps['getParentState']>;
  inheritedLimits: SubagentChildLimits;
  initialReservation: SubagentChildLimits;
  resolved: {selection: Selection; modelInfo: ModelInfo; reasoningEffort?: string};
  slot: SlotReservation;
  pendingReservationId: string;
  releasePendingReservation(): void;
}

export class SubagentRuntimeState {
  readonly scheduler: SubagentScheduler;
  readonly terminalSummaryCache = new Map<string, SubagentSummaryView>();
  readonly resuming = new Map<string, Promise<void>>();
  readonly closing = new Set<string>();
  readonly currentDepth: number;

  constructor(readonly deps: SubagentManagerDeps) {
    this.currentDepth = deps.depth ?? 0;
    this.scheduler =
      deps.scheduler ?? new SubagentScheduler(() => normalizeAgentsConfig(this.deps.getConfig()).maxThreads);
  }

  config(): HostAgentsConfig {
    return normalizeAgentsConfig(this.deps.getConfig());
  }

  customLookup = (name: string): CustomAgentDefinition | undefined => {
    try {
      return this.deps.customAgents?.load(name);
    } catch {
      return undefined;
    }
  };

  ownedRecord(agentId: string): {record: SubagentSessionRecord; parentId: string} | undefined {
    const parentId = this.deps.getParentState().sessionId;
    const record = this.deps.store.getSubagentSession?.(agentId);
    return record && record.parentConversationId === parentId ? {record, parentId} : undefined;
  }

  notifyListeners(task: ActiveSubagentTask): void {
    for (const listener of [...task.listeners]) {
      try {
        listener();
      } catch {
        /* observer không thể làm gián đoạn tác vụ con */
      }
    }
  }
}
