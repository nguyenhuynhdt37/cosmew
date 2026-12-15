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
  /** Depth of the conversation owning this manager (`0` for the root user session). */
  depth?: number;
  /** Shared scheduler across the root session tree. */
  scheduler?: SubagentScheduler;
  getConfig(): Partial<HostAgentsConfig> | undefined;
  getParentState(): {
    sessionId: string;
    turnId?: string;
    selection: Selection;
    reasoningEffort?: string;
    analysisOnly: boolean;
    /** Committed + completed in-turn messages of the parent up to the current round. */
    messages: Message[];
    promptPrefix?: ForkedPromptPrefix;
    /** S5c: caps and usage of the parent's running turn; absent when it has no active turn. */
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
  /** S5b: discovered custom agent definitions (project and user files); untrusted data. */
  customAgents?: {report(): AgentDefinitionsReport; load(name: string): CustomAgentDefinition | undefined};
  /** S5b: steer a running child conversation (`agent_message`). */
  steerChild?(agentId: string, message: string): SteerOutcome;
  /** S5b: deliver a notification to the parent conversation (steer a running turn or queue next-turn input). */
  deliverToParent?(parentConversationId: string, text: string): 'steered' | 'queued';
  /** S5b: lifecycle events of background children (they happen outside any parent tool call). */
  onBackgroundEvent?(event: SubagentEvent): void;
  /** S5b: out-of-turn notice for the UI. */
  onNotice?(notice: SubagentNotice): void;
  /** S5c: host-owned Git worktrees for `isolation: "worktree"`; absent means isolation is unsupported. */
  worktrees?: SubagentWorktreePort;
  /** Read-only review instructions; integration still uses the parent's ordinary file tools. */
  worktreeHandoff?(agentId: string): string;
  /** Override Codex's 10 s minimum `agent_wait` timeout (tests only). */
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
        /* observers cannot break the child */
      }
    }
  }
}
