import {
  attributeUsage,
  combineUsage,
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  AGENT_WAIT_MIN_MS,
  FutrynError,
  agentCloseInputSchema,
  agentMessageInputSchema,
  agentToolInputSchema,
  agentWaitInputSchema,
  type AgentDefinitionsReport,
  type AgentToolInput,
  type AgentTypeView,
  type AgentTypesReport,
  type CustomAgentDefinition,
  type ForkedPromptPrefix,
  type SteerOutcome,
  type SubagentChildLimits,
  type SubagentParentLimits,
  type SubagentType,
  type SubagentWorktree,
  type SubagentWorktreePort,
  type SubagentToolOutcome,
  type ConversationStore,
  type HostAgentsConfig,
  type HookPort,
  type HookRanEvent,
  type Message,
  type ModelEvent,
  type ModelInfo,
  type Selection,
  type SubagentEvent,
  type SubagentExecutionPort,
  type SubagentNotice,
  type SubagentPromptAttribution,
  type SubagentSessionRecord,
  type SubagentSummaryView,
  type SubagentTranscriptStep,
  type Usage,
} from '@cosmew/contracts';
import {
  computeChildReservation,
  deductChildLimits,
  exceedsAgentDepth,
  inheritChildLimits,
  parentCapsExceeded,
  reserveForChildren,
  nextAgentDepth,
  normalizeAgentsConfig,
  resolveSubagentModelAndEffort,
} from './budgets';
import {
  buildAgentToolDescription,
  listBuiltinAgentProfiles,
  normalizeCustomTools,
  renderAgentCatalog,
  resolveAgentProfile,
  type AgentProfile,
} from './profiles';
import {SubagentScheduler, type ActiveSubagentTask, type SlotReservation} from './scheduler';
import {
  cloneTranscriptSteps,
  extractTranscriptSteps,
  formatSubagentNotification,
  formatSubagentResultContent,
  formatSubagentToolCallTarget,
  parseSubagentResultContent,
  truncateBalanced,
  type ParsedSubagentResult,
} from './transcript-format';

export {
  formatSubagentNotification,
  formatSubagentToolCallTarget,
  formatSubagentResultContent,
  parseSubagentResultContent,
  truncateBalanced,
  type ParsedSubagentResult,
};

const INHERITED_CONTEXT_PREAMBLE =
  '[Inherited parent conversation context: the preceding messages belong to your parent session and are provided as background context only. Earlier tasks, roles, and action-specific approvals belong to the parent. Follow your own subagent role and complete the assigned task below.]';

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

/**
 * Filter parent messages safe to copy into a `fork_context: true` child conversation.
 * Incomplete or unanswered tool calls from the parent's currently executing round are omitted so
 * the child never starts with an orphan tool call.
 */
export function prepareForkedParentMessages(messages: readonly Message[]): Message[] {
  const answeredToolCallIds = new Set(messages.filter(m => m.role === 'tool' && m.toolCallId).map(m => m.toolCallId!));
  const forked: Message[] = [];
  for (const message of messages) {
    if (message.role === 'assistant' && message.toolCalls?.length) {
      const answeredCalls = message.toolCalls.filter(call => answeredToolCallIds.has(call.id));
      if (!answeredCalls.length) {
        if (message.content.trim()) {
          forked.push({role: 'assistant', content: message.content});
        }
        continue;
      }
      const {providerReplay, reasoning, ...visible} = message;
      // A signed response describes its original ordered calls. Filtering a partial response
      // invalidates that continuation; do not accidentally turn it into legacy reasoning replay.
      const unchanged = answeredCalls.length === message.toolCalls.length;
      forked.push({
        ...visible,
        toolCalls: answeredCalls,
        ...(unchanged && providerReplay ? {providerReplay} : {}),
        ...(unchanged && reasoning !== undefined ? {reasoning} : {}),
      });
      continue;
    }
    if (message.role === 'tool') {
      if (message.toolCallId && answeredToolCallIds.has(message.toolCallId)) {
        forked.push({...message});
      }
      continue;
    }
    forked.push({...message});
  }
  return forked;
}

interface PendingReservationEntry {
  parentId: string;
  limits: SubagentChildLimits;
}

// Track pre-registration reservations per shared SubagentScheduler so concurrent spawns
// awaiting hooks/worktrees cannot oversubscribe the parent's remaining budget.
const schedulerPendingReservations = new WeakMap<SubagentScheduler, Map<string, PendingReservationEntry>>();

function getPendingReservationMap(scheduler: SubagentScheduler): Map<string, PendingReservationEntry> {
  let map = schedulerPendingReservations.get(scheduler);
  if (!map) {
    map = new Map();
    schedulerPendingReservations.set(scheduler, map);
  }
  return map;
}

interface PreparedChildSetup {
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

export class SubagentManager implements SubagentExecutionPort {
  readonly scheduler: SubagentScheduler;
  private readonly terminalSummaryCache = new Map<string, SubagentSummaryView>();
  private readonly resuming = new Map<string, Promise<void>>();
  private readonly closing = new Set<string>();
  private readonly currentDepth: number;

  constructor(private readonly deps: SubagentManagerDeps) {
    this.currentDepth = deps.depth ?? 0;
    this.scheduler =
      deps.scheduler ?? new SubagentScheduler(() => normalizeAgentsConfig(this.deps.getConfig()).maxThreads);
  }

  config(): HostAgentsConfig {
    return normalizeAgentsConfig(this.deps.getConfig());
  }

  available(): boolean {
    const cfg = this.config();
    if (!cfg.enabled) return false;
    return !exceedsAgentDepth(nextAgentDepth(this.currentDepth), cfg.maxDepth);
  }

  description(): string {
    return buildAgentToolDescription(this.config().roles);
  }

  private customLookup = (name: string): CustomAgentDefinition | undefined => {
    try {
      return this.deps.customAgents?.load(name);
    } catch {
      return undefined;
    }
  };

  hasChildren(): boolean {
    try {
      const parentId = this.deps.getParentState().sessionId;
      return (this.deps.store.listSubagentSessions?.(parentId) ?? []).length > 0;
    } catch {
      return false;
    }
  }

  /** Agent types offered to the model/UI: built-ins first, then custom definitions in precedence order. */
  agentTypes(): AgentTypesReport {
    const cfg = this.config();
    const types: AgentTypeView[] = listBuiltinAgentProfiles(cfg.roles).map(profile => ({
      name: profile.id,
      source: 'builtin',
      description: this.deps.redact(profile.description),
      tools: profile.allowedTools ? [...profile.allowedTools] : null,
      ...(profile.model ? {model: profile.model} : {}),
      ...(profile.reasoningEffort ? {reasoningEffort: profile.reasoningEffort} : {}),
    }));
    const custom = this.deps.customAgents?.report() ?? {definitions: [], errors: [], warnings: []};
    const warnings = [...custom.warnings, ...renderAgentCatalog(custom.definitions).warnings];
    for (const definition of custom.definitions) {
      const normalized = definition.tools ? normalizeCustomTools(definition.tools) : undefined;
      for (const name of normalized?.unknown ?? [])
        warnings.push({path: definition.shortPath, code: `UNKNOWN_TOOL:${this.deps.redact(name).slice(0, 40)}`});
      types.push({
        name: definition.name,
        source: definition.source,
        description: this.deps.redact(definition.description),
        tools: normalized ? normalized.tools : null,
        ...(definition.model ? {model: definition.model} : {}),
        ...(definition.reasoningEffort ? {reasoningEffort: definition.reasoningEffort} : {}),
        path: definition.shortPath,
      });
    }
    return {types, errors: custom.errors, warnings};
  }

  /** Model-facing catalog of custom agents; delivered as untrusted project context, never instructions. */
  catalogInstructions(): string {
    if (!this.available()) return '';
    const report = this.deps.customAgents?.report();
    if (!report?.definitions.length) return '';
    return renderAgentCatalog(report.definitions.map(d => ({...d, description: this.deps.redact(d.description)}))).text;
  }

  private prepareChildSetup(options: {
    mode: 'run' | 'resume';
    agentType: string;
    description: string;
    requestedModel?: string;
    requestedEffort?: string;
    defaultAccountId?: string;
    taskReasoningEffort?: string;
    background: boolean;
    isolated: boolean;
    parentIdOverride?: string;
  }): {ok: true; value: PreparedChildSetup} | {ok: false; outcome: SubagentToolOutcome} {
    const {
      mode,
      agentType,
      description,
      requestedModel,
      requestedEffort,
      defaultAccountId,
      taskReasoningEffort,
      background,
      isolated,
      parentIdOverride,
    } = options;
    const cfg = this.config();
    const childDepth = nextAgentDepth(this.currentDepth);
    const targetField = mode === 'run' ? {target: description} : {};

    if (mode === 'run') {
      if (!cfg.enabled) {
        return {
          ok: false,
          outcome: {
            status: 'denied',
            code: 'DENIED',
            content: 'Subagents are disabled by configuration.',
            ...targetField,
          },
        };
      }
      if (exceedsAgentDepth(childDepth, cfg.maxDepth)) {
        return {
          ok: false,
          outcome: {
            status: 'error',
            code: 'AGENT_DEPTH_LIMIT',
            content: 'Agent depth limit reached. Solve the task yourself.',
            ...targetField,
          },
        };
      }
      if (this.scheduler.closed) {
        return {
          ok: false,
          outcome: {
            status: 'error',
            code: 'CANCELLED',
            content: 'The session is closing; no subagent was started.',
            ...targetField,
          },
        };
      }
    } else if (this.currentDepth > 0) {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'UNSUPPORTED',
          content: 'Idle subagents can only be resumed from the root session; nothing was started.',
        },
      };
    }

    const profile = resolveAgentProfile(agentType, cfg.roles, this.customLookup);
    if (!profile) {
      if (mode === 'resume') {
        return {
          ok: false,
          outcome: {
            status: 'error',
            code: 'INVALID_INPUT',
            content: `The agent type "${this.deps.redact(agentType)}" of this subagent is no longer available.`,
          },
        };
      }
      const custom = (this.deps.customAgents?.report().definitions ?? []).map(d => d.name);
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'INVALID_INPUT',
          content: `Unknown agent_type "${this.deps.redact(agentType)}". Available agent types: explore, worker, general, plan${custom.length ? `, ${custom.map(n => this.deps.redact(n)).join(', ')}` : ''}.`,
          ...targetField,
        },
      };
    }

    if (mode === 'run' && background && this.currentDepth > 0) {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'UNSUPPORTED',
          content: 'Background subagents can only be started from the root session; run this one synchronously.',
          ...targetField,
        },
      };
    }

    const parent = this.deps.getParentState();
    if (parent.analysisOnly && !profile.readOnly) {
      return {
        ok: false,
        outcome: {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content:
            mode === 'resume'
              ? 'Plan and Review modes permit only read-only subagents. Nothing was executed.'
              : 'Plan and Review modes permit only read-only subagents (explore, plan). Nothing was executed.',
          ...targetField,
        },
      };
    }

    if (isolated) {
      if (this.currentDepth > 0) {
        return {
          ok: false,
          outcome: {
            status: 'error',
            code: 'UNSUPPORTED',
            content: 'Worktree isolation can only be requested from the root session.',
            ...targetField,
          },
        };
      }
      if (parent.analysisOnly) {
        return {
          ok: false,
          outcome: {
            status: 'denied',
            code: 'MODE_RESTRICTED',
            content: 'Plan and Review modes do not create worktrees. Nothing was executed.',
            ...targetField,
          },
        };
      }
      if (!this.deps.worktrees) {
        return {
          ok: false,
          outcome: {
            status: 'error',
            code: 'UNSUPPORTED',
            content: 'Worktree isolation is not available in this session.',
            ...targetField,
          },
        };
      }
    }

    const effectiveProfile = taskReasoningEffort ? {...profile, reasoningEffort: taskReasoningEffort} : profile;
    const resolvedModel = this.resolveModel(
      effectiveProfile,
      parent,
      cfg,
      requestedModel,
      requestedEffort,
      defaultAccountId,
    );
    if (!resolvedModel.ok) {
      const modelMissingOnResume =
        mode === 'resume' &&
        requestedModel &&
        !this.deps.lookupModel(requestedModel, defaultAccountId ?? parent.selection.accountId);
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: resolvedModel.code,
          content: modelMissingOnResume
            ? 'The model of this subagent is no longer available.'
            : this.deps.redact(resolvedModel.message),
          ...targetField,
        },
      };
    }

    const remainingSlotsBeforeReserve = Math.max(1, this.scheduler.maxThreads() - this.scheduler.activeCount());
    const slot = this.scheduler.tryReserveSlot();
    if (!slot.ok) {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'AGENT_LIMIT_REACHED',
          content: `Agent thread limit reached (max_threads = ${slot.maxThreads}). Wait for running subagents to finish.`,
          ...targetField,
        },
      };
    }

    const parentReservationKey = parentIdOverride ?? parent.sessionId;
    const reserved = this.reservedForChildren(parentReservationKey);
    const inherited = inheritChildLimits(parent.limits, reserved, cfg, profile.defaultBudget);
    if (!inherited.ok) {
      slot.reservation.release();
      return {
        ok: false,
        outcome: {status: 'error', code: 'AGENT_BUDGET_EXHAUSTED', content: inherited.message, ...targetField},
      };
    }

    const initialReservation = computeChildReservation(
      parent.limits,
      reserved,
      inherited.limits,
      cfg,
      remainingSlotsBeforeReserve,
    );
    const pendingMap = getPendingReservationMap(this.scheduler);
    const pendingReservationId = crypto.randomUUID();
    pendingMap.set(pendingReservationId, {parentId: parentReservationKey, limits: initialReservation});
    let reservationReleased = false;
    const releasePendingReservation = () => {
      if (reservationReleased) return;
      reservationReleased = true;
      pendingMap.delete(pendingReservationId);
    };

    return {
      ok: true,
      value: {
        cfg,
        childDepth,
        profile,
        parent,
        inheritedLimits: inherited.limits,
        initialReservation,
        resolved: resolvedModel.value,
        slot: slot.reservation,
        pendingReservationId,
        releasePendingReservation,
      },
    };
  }

  private async settleChildRun(options: {
    agentId: string;
    task: ActiveSubagentTask | undefined;
    callId: string;
    agentType: SubagentType;
    description: string;
    status: 'completed' | 'failed' | 'cancelled';
    errorCode?: string;
    durationMs: number;
    latestUsage: Usage | null;
    priorUsage: Usage | null;
    priorTurnCount?: number;
    continues?: boolean;
    nextLimits?: SubagentChildLimits;
    nextReservation?: SubagentChildLimits;
    closeWorktree: () => Promise<string>;
    rawSummary: string;
    includeSummaryInEvent: boolean;
    background: boolean;
    emit: (event: SubagentEvent) => void;
  }): Promise<{worktreeNote: string; summary: string; finalUsage: Usage | null}> {
    const {
      agentId,
      task,
      callId,
      agentType,
      description,
      status,
      errorCode,
      durationMs,
      latestUsage,
      priorUsage,
      priorTurnCount,
      continues = false,
      nextLimits,
      nextReservation,
      closeWorktree,
      rawSummary,
      includeSummaryInEvent,
      background,
      emit,
    } = options;

    const currentTurns = this.deps.store.get?.(agentId)?.turns;
    const storedUsage =
      priorTurnCount !== undefined
        ? currentTurns && currentTurns.length > priorTurnCount
          ? currentTurns.at(-1)?.usage
          : undefined
        : currentTurns?.at(-1)?.usage;
    const finalUsage = storedUsage ?? latestUsage;

    const worktreeNote = !continues ? await closeWorktree() : '';
    const summary = [worktreeNote, rawSummary].filter(Boolean).join('\n\n');

    const resolvedNextReservation = nextReservation ?? nextLimits;
    if (finalUsage) {
      if (task) {
        task.usage = priorUsage ? combineUsage(priorUsage, finalUsage) : finalUsage;
        if (continues) task.reservation = resolvedNextReservation;
      }
      this.foldChildUsage(task, finalUsage, !continues);
    } else if (task) {
      task.reservation = continues ? resolvedNextReservation : undefined;
    }

    if (task) {
      task.currentTool = undefined;
      if (background) task.finalSummary = summary;
    }

    const finishedAt = new Date().toISOString();
    const closed = background && (task?.cancelReason === 'close' || task?.cancelReason === 'shutdown');

    if (continues && task) {
      // Keep `task.status === 'running'` across inbox turns so `agent_wait` never observes a
      // transient terminal state before turn 2 resets it to `'running'`.
      task.status = 'running';
      task.abortController = new AbortController();
      this.terminalSummaryCache.delete(agentId);
    } else {
      if (task) {
        task.status = status;
        task.finishedAt = Date.now();
        if (background) task.errorCode = errorCode;
      }
      try {
        this.deps.store.updateSubagentSession?.(agentId, {
          status: closed && task?.cancelReason === 'close' ? 'closed' : status,
          finishedAt,
          ...(errorCode ? {errorCode} : {}),
        });
      } catch {
        /* keep the in-memory outcome / preserve original error */
      }
    }

    const eventUsage = background ? (task?.usage ?? finalUsage ?? null) : (finalUsage ?? null);
    emit({
      type: 'subagent.finished',
      callId,
      agentId,
      agentType,
      description,
      status,
      toolCount: task?.toolCount ?? 0,
      usage: eventUsage,
      durationMs,
      ...(errorCode ? {errorCode} : {}),
      ...(includeSummaryInEvent ? {summary: truncateBalanced(summary, 4000)} : {}),
      steps: task ? cloneTranscriptSteps(task.steps) : [],
      ...(background ? {background: true} : {}),
    });

    if (background && task) {
      this.notifyListeners(task);
      if (!continues && !closed && task.cancelReason !== 'parent') {
        this.notifyParent(task, status, summary, errorCode);
      }
    }

    return {worktreeNote, summary, finalUsage};
  }

  private async runSpawnHook(params: {
    event: 'SubagentStart' | 'WorktreeCreate';
    sessionId: string;
    turnId?: string;
    modelId: string;
    agentId: string;
    agentType: SubagentType;
    description: string;
    fallbackReason: string;
    signal?: AbortSignal;
  }): Promise<{blocked: false; additionalContext?: string} | {blocked: true; outcome: SubagentToolOutcome}> {
    const res = await this.deps.hooks!.run(
      {
        event: params.event,
        sessionId: params.sessionId,
        turnId: params.turnId,
        model: params.modelId,
        agentId: params.agentId,
        agentType: params.agentType,
      },
      params.signal,
    );
    for (const ev of res.events) {
      try {
        this.deps.onHookEvent?.(ev);
      } catch {
        /* observers cannot block spawning */
      }
    }
    if (res.action === 'block') {
      this.deps.store.updateSubagentSession?.(params.agentId, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        errorCode: 'HOOK_BLOCKED',
      });
      return {
        blocked: true,
        outcome: {
          status: 'denied',
          code: 'HOOK_BLOCKED',
          target: params.description,
          content: res.reason || params.fallbackReason,
        },
      };
    }
    return {blocked: false, additionalContext: res.additionalContext};
  }

  async run(
    callId: string,
    rawInput: unknown,
    signal?: AbortSignal,
    onEvent?: (event: SubagentEvent) => void,
  ): Promise<SubagentToolOutcome> {
    signal?.throwIfAborted();
    const cleanedInput = sanitizeRawAgentInput(rawInput);
    const parsed = agentToolInputSchema.safeParse(cleanedInput);
    if (!parsed.success) {
      return {
        status: 'error',
        code: 'INVALID_INPUT',
        content:
          'Invalid arguments for agent. Expected {agent_type, description, prompt, model?, reasoning_effort?, background?, fork_context?, isolation?}.',
      };
    }
    const input = parsed.data;
    const description = this.deps.redact(input.description.trim()).slice(0, 200);
    const prompt = input.prompt.trim();
    if (!description || !prompt) {
      return {
        status: 'error',
        code: 'INVALID_INPUT',
        content: 'Both description and prompt must be non-empty strings.',
      };
    }

    const background = input.background === true;
    const isolated = input.isolation === 'worktree';
    const setupResult = this.prepareChildSetup({
      mode: 'run',
      agentType: input.agent_type,
      description,
      requestedModel: input.model,
      requestedEffort: input.reasoning_effort,
      background,
      isolated,
    });
    if (!setupResult.ok) return setupResult.outcome;

    const {
      cfg,
      childDepth,
      profile,
      parent,
      inheritedLimits,
      initialReservation,
      resolved,
      slot,
      pendingReservationId,
      releasePendingReservation,
    } = setupResult.value;
    const {selection, modelInfo, reasoningEffort} = resolved;
    const forkContext = input.fork_context === true;
    const forkedPromptPrefix =
      forkContext &&
      !isolated &&
      selection.accountId === parent.selection.accountId &&
      selection.modelId === parent.selection.modelId
        ? parent.promptPrefix
        : undefined;
    const startedAt = Date.now();
    const childAbort = new AbortController();
    // Background children outlive the parent turn: only a user stop, agent_close or session close aborts them.
    const onParentAbort = () => childAbort.abort();
    if (!background) {
      signal?.addEventListener('abort', onParentAbort, {once: true});
      if (signal?.aborted) childAbort.abort();
    }

    let agentId: string | undefined;
    let worktree: SubagentWorktree | undefined;
    let worktreeNote = '';
    let worktreeClosed = false;
    const closeWorktree = async () => {
      if (worktreeClosed || !worktree || !agentId) return worktreeNote;
      worktreeClosed = true;
      worktreeNote = await this.finishWorktree(agentId);
      return worktreeNote;
    };
    let latestUsage: Usage | null = null;
    const emit = (event: SubagentEvent) => {
      onEvent?.(event);
      this.deps.onSubagentEvent?.(event);
    };

    let handedOff = false;
    let resolveSyncDone: (() => void) | undefined;
    const syncDone = !background
      ? new Promise<void>(resolve => {
          resolveSyncDone = resolve;
        })
      : undefined;
    try {
      const initialMessages = forkContext ? prepareForkedParentMessages(parent.messages) : [];
      agentId = this.deps.store.create(selection);
      for (const message of initialMessages) {
        if (this.deps.store.appendContext) {
          this.deps.store.appendContext(agentId, message);
        } else {
          this.deps.store.append(agentId, message, 'committed');
        }
        if (message.attachments?.length && message.toolCallId) {
          this.deps.store.saveAttachments?.(agentId, message.toolCallId, message.attachments);
        }
      }

      const sessionRecord: SubagentSessionRecord = {
        id: agentId,
        parentConversationId: parent.sessionId,
        parentTurnId: parent.turnId ?? null,
        callId,
        depth: childDepth,
        agentType: profile.id,
        description,
        prompt: this.deps.redact(prompt),
        selection,
        forkContext,
        background,
        ...(isolated ? {isolation: 'worktree' as const} : {}),
        status: 'running',
        createdAt: new Date(startedAt).toISOString(),
        finishedAt: null,
      };
      this.deps.store.saveSubagentSession?.(sessionRecord);
      let startHookContext: string | undefined;
      if (this.deps.hooks && !parent.analysisOnly) {
        const startHook = await this.runSpawnHook({
          event: 'SubagentStart',
          sessionId: parent.sessionId,
          turnId: parent.turnId,
          modelId: selection.modelId,
          agentId,
          agentType: profile.id,
          description,
          fallbackReason: `Subagent "${profile.id}" was blocked by a SubagentStart hook.`,
          signal,
        });
        if (startHook.blocked) return startHook.outcome;
        startHookContext = startHook.additionalContext;
      }
      if (isolated) {
        if (this.deps.hooks && !parent.analysisOnly) {
          const wtHook = await this.runSpawnHook({
            event: 'WorktreeCreate',
            sessionId: parent.sessionId,
            turnId: parent.turnId,
            modelId: selection.modelId,
            agentId,
            agentType: profile.id,
            description,
            fallbackReason: `Worktree creation for subagent "${profile.id}" was blocked by a WorktreeCreate hook.`,
            signal,
          });
          if (wtHook.blocked) return wtHook.outcome;
          if (wtHook.additionalContext) {
            startHookContext = [startHookContext, wtHook.additionalContext].filter(Boolean).join('\n\n');
          }
        }
        const acquiredRaw = this.deps.worktrees!.acquire(agentId) as
          ReturnType<SubagentWorktreePort['acquire']> | Promise<ReturnType<SubagentWorktreePort['acquire']>>;
        const acquired = acquiredRaw instanceof Promise ? await acquiredRaw : acquiredRaw;
        if (!acquired.ok) {
          this.deps.store.updateSubagentSession?.(agentId, {
            status: 'failed',
            finishedAt: new Date().toISOString(),
            errorCode: acquired.code,
          });
          return {
            status: 'error',
            code: acquired.code,
            content: this.deps.redact(acquired.message),
            target: description,
          };
        }
        worktree = acquired.worktree;
      }

      if (signal?.aborted || childAbort.signal.aborted || this.scheduler.closed) {
        throw new FutrynError('CANCELLED');
      }

      // Re-verify parent caps after async hooks/worktree setup in case parent or siblings
      // consumed additional budget while this spawn was waiting.
      let effectiveLimits = inheritedLimits;
      let effectiveReservation = initialReservation;
      const latestParent = this.deps.getParentState();
      if (latestParent.limits) {
        const recheckReserved = this.reservedForChildren(latestParent.sessionId, pendingReservationId);
        const rechecked = inheritChildLimits(latestParent.limits, recheckReserved, cfg, profile.defaultBudget);
        if (!rechecked.ok) {
          try {
            this.deps.store.updateSubagentSession?.(agentId, {
              status: 'failed',
              finishedAt: new Date().toISOString(),
              errorCode: 'AGENT_BUDGET_EXHAUSTED',
            });
          } catch {
            /* best effort */
          }
          return {
            status: 'error',
            code: 'AGENT_BUDGET_EXHAUSTED',
            content: rechecked.message,
            target: description,
          };
        }
        effectiveLimits = rechecked.limits;
        const remainingSlots = Math.max(1, this.scheduler.maxThreads() - this.scheduler.activeCount() + 1);
        effectiveReservation = computeChildReservation(
          latestParent.limits,
          recheckReserved,
          effectiveLimits,
          cfg,
          remainingSlots,
        );
      }

      const task: ActiveSubagentTask = {
        agentId,
        parentConversationId: parent.sessionId,
        parentTurnId: parent.turnId ?? null,
        callId,
        depth: childDepth,
        agentType: profile.id,
        description,
        modelId: selection.modelId,
        reasoningEffort,
        forkContext,
        background,
        status: 'running',
        startedAt,
        toolCount: 0,
        usage: null,
        turnUsage: null,
        steps: [],
        reservation: effectiveReservation,
        abortController: childAbort,
        inbox: [],
        waiters: 0,
        listeners: new Set(),
        ...(syncDone ? {done: syncDone} : {}),
        ...(isolated ? {isolation: 'worktree' as const} : {}),
      };
      this.scheduler.registerTask(task);
      releasePendingReservation();

      emit({
        type: 'subagent.started',
        callId,
        agentId,
        agentType: profile.id,
        description,
        modelId: selection.modelId,
        ...(reasoningEffort ? {reasoningEffort} : {}),
        ...(forkContext ? {forkContext: true} : {}),
        background,
      });

      const contextNotes = [
        ...(profile.custom ? [this.deps.redact(profile.custom.guidance)] : []),
        ...(startHookContext
          ? [
              'SubagentStart hook context (user/project hook output; lower priority than host and security rules):\n' +
                this.deps.redact(startHookContext),
            ]
          : []),
      ];
      const effectivePrompt = forkedPromptPrefix
        ? [
            INHERITED_CONTEXT_PREAMBLE,
            `Your subagent role:\n${profile.developerInstructions}`,
            ...(profile.readOnly ? ['For this read-only fork, shell tools and workspace writes are unavailable.'] : []),
            ...contextNotes,
            `Assigned task:\n${prompt}`,
          ].join('\n\n')
        : forkContext
          ? `${INHERITED_CONTEXT_PREAMBLE}\n\n${prompt}`
          : prompt;
      const runContext: ChildRunContext = {
        agentId,
        parentConversationId: parent.sessionId,
        parentTurnId: parent.turnId ?? null,
        callId,
        depth: childDepth,
        maxDepth: cfg.maxDepth,
        profile,
        description,
        prompt: effectivePrompt,
        selection,
        modelInfo,
        reasoningEffort,
        ...(input.model?.trim() ? {explicitModel: true} : {}),
        forkContext,
        ...(forkedPromptPrefix ? {forkedPromptPrefix} : {}),
        initialMessages,
        attribution: {
          agentId,
          agentType: profile.id,
          description,
        },
        resume: false,
        contextNotes,
        limits: effectiveLimits,
        ...(worktree ? {worktree} : {}),
      };

      if (background) {
        handedOff = true;
        this.startBackgroundLoop(task, runContext, slot);
        return {
          status: 'ok',
          target: description,
          content: JSON.stringify({id: agentId, status: 'running'}),
        };
      }

      const finalText = await this.consumeTurn(task, runContext, childAbort.signal, emit, usage => {
        latestUsage = usage;
      });

      if (signal?.aborted || childAbort.signal.aborted) {
        throw new FutrynError('CANCELLED');
      }

      const settled = await this.settleChildRun({
        agentId,
        task,
        callId,
        agentType: profile.id,
        description,
        status: 'completed',
        durationMs: Math.max(0, Date.now() - startedAt),
        latestUsage,
        priorUsage: null,
        closeWorktree,
        rawSummary: this.deps.redact(finalText.trim()),
        includeSummaryInEvent: true,
        background: false,
        emit,
      });

      return {
        status: 'ok',
        target: description,
        content: formatSubagentResultContent({
          agentId,
          agentType: profile.id,
          description,
          toolCount: task.toolCount,
          usage: settled.finalUsage,
          steps: task.steps,
          summary: settled.summary,
        }),
      };
    } catch (error) {
      const cancelled =
        signal?.aborted || childAbort.signal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED');
      const errorCode = cancelled ? 'CANCELLED' : error instanceof FutrynError ? error.code : 'EXECUTION_FAILED';
      const status = cancelled ? 'cancelled' : 'failed';

      if (agentId) {
        const settled = await this.settleChildRun({
          agentId,
          task: this.scheduler.getTask(agentId),
          callId,
          agentType: profile.id,
          description,
          status,
          errorCode,
          durationMs: Math.max(0, Date.now() - startedAt),
          latestUsage,
          priorUsage: null,
          closeWorktree,
          rawSummary: '',
          includeSummaryInEvent: false,
          background: false,
          emit,
        });
        worktreeNote = settled.worktreeNote;
      } else {
        await closeWorktree();
      }

      if (signal?.aborted) {
        throw new FutrynError('CANCELLED');
      }
      const safeMessage =
        error instanceof FutrynError ? error.message : 'The subagent encountered an unexpected error.';
      return {
        status: 'error',
        code: errorCode,
        target: description,
        content: `Subagent [${profile.id}] "${description}" failed (${errorCode}): ${this.deps.redact(safeMessage)}${worktreeNote ? `\n\n${worktreeNote}` : ''}`,
      };
    } finally {
      signal?.removeEventListener('abort', onParentAbort);
      if (!handedOff) {
        releasePendingReservation();
        if (agentId) {
          const active = this.scheduler.getTask(agentId);
          if (active) {
            active.reservation = undefined;
            active.turnUsage = null;
          }
        }
        await closeWorktree();
        if (agentId) this.scheduler.removeTask(agentId);
        slot.release();
      }
      resolveSyncDone?.();
    }
  }

  /** Limits promised to this parent's running and pending children (reserved at spawn, released when they finish or abort). */
  private reservedForChildren(parentId: string, excludePendingId?: string, excludeAgentId?: string) {
    const entries: Array<{limits?: SubagentChildLimits; usage: Usage | null}> = this.scheduler
      .listTasks(parentId)
      .filter(task => task.agentId !== excludeAgentId && task.status === 'running' && !!task.reservation)
      .map(task => ({limits: task.reservation, usage: task.turnUsage ?? null}));
    const pendingMap = getPendingReservationMap(this.scheduler);
    for (const [id, entry] of pendingMap) {
      if (id === excludePendingId || entry.parentId !== parentId) continue;
      entries.push({limits: entry.limits, usage: null});
    }
    return reserveForChildren(entries);
  }

  /** Aborts running siblings once parent usage plus live children's reported usage exceeds any parent cap. */
  private abortSiblingsIfAggregateExceeded(task: ActiveSubagentTask | undefined): void {
    const parent = this.deps.getParentState();
    if (!parent.limits) return;
    let aggregate = parent.limits.usage;
    const siblings = this.scheduler.listTasks(task?.parentConversationId);
    for (const live of siblings) {
      if (live.status !== 'running' || !live.turnUsage) continue;
      aggregate = combineUsage(aggregate, live.turnUsage);
    }
    if (!parentCapsExceeded({...parent.limits, usage: aggregate})) return;
    for (const sibling of siblings) {
      if (sibling === task || sibling.status !== 'running') continue;
      sibling.cancelReason ??= 'parent';
      sibling.abortController.abort();
    }
  }

  /** Folds a finished turn's usage into the parent, releases its reservation and stops siblings if the aggregate overran. */
  private foldChildUsage(task: ActiveSubagentTask | undefined, usage: Usage, release: boolean): void {
    this.deps.addParentUsage(task ? attributeUsage(usage, {agentId: task.agentId, sessionId: task.agentId}) : usage);
    if (task) {
      task.turnUsage = null;
      if (release) task.reservation = undefined;
    }
    this.abortSiblingsIfAggregateExceeded(task);
  }

  /** Deletes an unchanged worktree or keeps one with changes; returns the note for the child's result. */
  private async finishWorktree(agentId: string): Promise<string> {
    try {
      const outcome = this.deps.worktrees?.finish(agentId);
      if (!outcome) return '';
      if (!outcome.changed) {
        if (this.deps.hooks && !this.deps.getParentState().analysisOnly) {
          try {
            const res = await this.deps.hooks.run({
              event: 'WorktreeRemove',
              sessionId: this.deps.getParentState().sessionId,
              agentId,
              worktreePath: outcome.worktree.path,
              worktreeBranch: outcome.worktree.branch,
            });
            for (const ev of res.events) {
              try {
                this.deps.onHookEvent?.(ev);
              } catch {
                /* observers cannot disrupt cleanup */
              }
            }
          } catch {
            /* WorktreeRemove hook errors must not block cleanup */
          }
        }
        return 'The isolated worktree had no changes and was removed.';
      }
      const header = this.deps.redact(
        `Worktree kept with changes: ${outcome.worktree.path} (branch ${outcome.worktree.branch}).`,
      );
      const handoff =
        this.deps.worktreeHandoff?.(agentId) ??
        'Review committed and uncommitted changes through normal read tools, then use approved file tools in the parent workspace. Branch merge alone does not copy uncommitted changes. Keep the worktree until integration is verified; resolve conflicts without overwriting parent edits.';
      const redacted = this.deps.redact(handoff);
      // Redaction of an after-image would silently change what the parent applies. Suppress the entire
      // machine patch instead. Inspect decoded JSON too: XML-safe JSON may unicode-escape secret bytes.
      const unsafe =
        redacted !== handoff ||
        handoff.split('\n').some(line => {
          if (!line.startsWith('{"patch":')) return false;
          try {
            const input = JSON.parse(line) as {patch?: unknown};
            return typeof input.patch !== 'string' || this.deps.redact(input.patch) !== input.patch;
          } catch {
            return true;
          }
        });
      return [
        header,
        unsafe
          ? 'Automatic patch suppressed because handoff content required redaction. Keep the worktree for manual review through normal approved tools; no changes were integrated. Do not reconstruct or apply a redacted patch.'
          : redacted,
      ].join('\n');
    } catch {
      return 'The isolated worktree could not be inspected and was left in place.';
    }
  }

  private resolveModel(
    profile: AgentProfile,
    parent: ReturnType<SubagentManagerDeps['getParentState']>,
    cfg: HostAgentsConfig,
    requestedModel?: string,
    requestedEffort?: string,
    defaultAccountId = parent.selection.accountId,
  ): ReturnType<typeof resolveSubagentModelAndEffort> {
    const resolve = (pinned: AgentProfile) =>
      resolveSubagentModelAndEffort({
        parentSelection: parent.selection,
        parentReasoningEffort: parent.reasoningEffort,
        profile: pinned,
        config: cfg,
        requestedModel,
        requestedEffort,
        lookupModel: (ref, accountId) => this.deps.lookupModel(ref, requestedModel ? defaultAccountId : accountId),
        availableModelIds: accountId => this.deps.availableModelIds(accountId),
      });
    const result = resolve(profile);
    // A custom definition's `model:` is a hint (Claude aliases like `sonnet` are not Cosmew models): when it does
    // not resolve, fall back to the parent's model instead of making the agent unusable.
    if (!result.ok && profile.custom && profile.model && !requestedModel) {
      const {model: _model, ...unpinned} = profile;
      return resolve(unpinned);
    }
    return result;
  }

  /** Drives one child turn and mirrors its events into the registry task and out as `subagent.*` events. */
  private async consumeTurn(
    task: ActiveSubagentTask,
    runContext: ChildRunContext,
    childSignal: AbortSignal,
    emit: (event: SubagentEvent) => void,
    onUsage: (usage: Usage) => void,
  ): Promise<string> {
    const {agentId, callId, profile, description} = runContext;
    const priorUsage = task.usage;
    let latestUsage: Usage | null = null;
    let finalText = '';
    let responseStart = 0;
    const runningTools = new Map<string, string>();
    let textStep: SubagentTranscriptStep | undefined;
    let textDirty = false;
    let textTimer: ReturnType<typeof setTimeout> | undefined;
    const clearTextTimer = () => {
      if (textTimer !== undefined) clearTimeout(textTimer);
      textTimer = undefined;
    };
    // Redact the complete response before truncating: secrets can span provider deltas.
    // Coalesce token bursts rather than broadcasting a full transcript per token.
    const flushText = () => {
      clearTextTimer();
      if (!textDirty || childSignal.aborted) return;
      textDirty = false;
      const text = truncateBalanced(this.deps.redact(finalText.slice(responseStart)), 4000);
      if (!textStep && text) {
        textStep = {kind: 'text', text};
        task.steps.push(textStep);
        if (task.steps.length > 64) task.steps.splice(0, task.steps.length - 64);
      } else if (textStep) {
        if (textStep.text === text) return;
        textStep.text = text;
      } else return;
      progress();
    };
    const progress = (extra: Partial<Extract<SubagentEvent, {type: 'subagent.progress'}>> = {}) =>
      emit({
        type: 'subagent.progress',
        callId,
        agentId,
        agentType: profile.id,
        description,
        ...(task.currentTool ? {currentTool: task.currentTool} : {}),
        toolCount: task.toolCount,
        usage: task.usage ?? latestUsage,
        steps: cloneTranscriptSteps(task.steps),
        ...(task.background ? {background: true} : {}),
        ...extra,
      });

    try {
      for await (const event of this.deps.runChildTurn(runContext, childSignal)) {
        childSignal.throwIfAborted();
        if (event.type === 'started') {
          flushText();
          responseStart = finalText.length;
          textStep = undefined;
        } else if (event.type === 'textDelta') {
          finalText += event.text;
          textDirty = true;
          textTimer ??= setTimeout(flushText, 100);
        } else if (event.type === 'responseDiscarded') {
          clearTextTimer();
          textDirty = false;
          finalText = finalText.slice(0, responseStart);
          if (textStep) {
            const index = task.steps.indexOf(textStep);
            if (index >= 0) task.steps.splice(index, 1);
            textStep = undefined;
            progress();
          }
        } else if (event.type === 'usage') {
          latestUsage = event.usage;
          task.turnUsage = event.usage;
          task.usage = priorUsage ? combineUsage(priorUsage, event.usage) : event.usage;
          onUsage(event.usage);
          this.abortSiblingsIfAggregateExceeded(task);
          progress();
        } else if (event.type === 'toolCallComplete') {
          flushText();
          task.toolCount++;
          const target = this.deps.redact(formatSubagentToolCallTarget(event.call)).slice(0, 200);
          const label = target ? `${event.call.name} ${target}` : event.call.name;
          runningTools.set(event.call.id, label);
          task.currentTool = label;
          task.steps.push({
            kind: 'tool',
            callId: event.call.id,
            toolName: event.call.name,
            ...(target ? {target} : {}),
            status: 'running',
          });
          if (task.steps.length > 64) task.steps.splice(0, task.steps.length - 64);
          progress({currentTool: task.currentTool});
        } else if (event.type === 'toolResult') {
          runningTools.delete(event.result.callId);
          task.currentTool = [...runningTools.values()].at(-1);
          const step = task.steps.findLast(s => s.kind === 'tool' && s.callId === event.result.callId);
          if (step) {
            step.status = event.result.status;
            step.output = this.deps.redact(event.result.content).slice(0, 500);
          }
          progress();
        } else if (event.type === 'completed') {
          flushText();
          latestUsage = event.usage;
          task.turnUsage = event.usage;
          task.usage = priorUsage ? combineUsage(priorUsage, event.usage) : event.usage;
          onUsage(event.usage);
        }
      }
      flushText();
      return finalText;
    } finally {
      clearTextTimer();
    }
  }

  private notifyListeners(task: ActiveSubagentTask): void {
    for (const listener of [...task.listeners]) {
      try {
        listener();
      } catch {
        /* observers cannot break the child */
      }
    }
  }

  /**
   * Run a background child: turns repeat while follow-ups wait in the inbox; the task stays registered (idle,
   * `completed`) until closed so it can receive `agent_message`. The slot is held only while a turn runs.
   */
  private startBackgroundLoop(
    task: ActiveSubagentTask,
    firstContext: ChildRunContext,
    firstSlot: SlotReservation,
  ): void {
    let slot: SlotReservation | undefined = firstSlot;
    task.done = (async () => {
      let context = firstContext;
      const emit = (event: SubagentEvent) => {
        try {
          this.deps.onBackgroundEvent?.(event);
        } catch {
          /* observers cannot break the background child */
        }
      };
      let worktreeDone = false;
      let cachedWorktreeNote = '';
      const closeWorktreeOnce = async () => {
        if (worktreeDone || task.isolation !== 'worktree') return cachedWorktreeNote;
        worktreeDone = true;
        cachedWorktreeNote = await this.finishWorktree(task.agentId);
        return cachedWorktreeNote;
      };
      let turnSettled = false;
      try {
        for (;;) {
          turnSettled = false;
          const turnStarted = Date.now();
          const priorUsage = task.usage;
          task.turnUsage = null;
          const priorTurnCount = this.deps.store.get?.(task.agentId)?.turns?.length ?? 0;
          let status: 'completed' | 'failed' | 'cancelled' = 'completed';
          let errorCode: string | undefined;
          let latestUsage: Usage | null = null;
          let summary = '';
          try {
            const text = await this.consumeTurn(task, context, task.abortController.signal, emit, usage => {
              latestUsage = usage;
            });
            if (task.abortController.signal.aborted) throw new FutrynError('CANCELLED');
            summary = this.deps.redact(text.trim());
          } catch (error) {
            const cancelled =
              task.abortController.signal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED');
            status = cancelled ? 'cancelled' : 'failed';
            errorCode = cancelled ? 'CANCELLED' : error instanceof FutrynError ? error.code : 'EXECUTION_FAILED';
            summary = cancelled
              ? ''
              : this.deps.redact(
                  error instanceof FutrynError ? error.message : 'The subagent encountered an unexpected error.',
                );
          }
          const currentTurns = this.deps.store.get?.(task.agentId)?.turns;
          const storedUsage =
            currentTurns && currentTurns.length > priorTurnCount ? currentTurns.at(-1)?.usage : undefined;
          const finalUsage = storedUsage ?? latestUsage;
          const turnElapsedMs = Math.max(0, Date.now() - turnStarted);

          const wantsContinue = status === 'completed' && task.inbox.length > 0 && !this.scheduler.closed;
          let nextLimits = context.limits;
          let nextReservation: SubagentChildLimits | undefined;
          let continues = false;
          if (wantsContinue) {
            const deducted = deductChildLimits(context.limits, finalUsage, turnElapsedMs);
            const parentLimits = this.deps.getParentState().limits;
            const effectiveParentLimits =
              parentLimits && finalUsage
                ? {...parentLimits, usage: combineUsage(parentLimits.usage, finalUsage)}
                : parentLimits;
            if (!deducted.ok) {
              status = 'failed';
              errorCode = 'BUDGET';
              summary = [summary, this.deps.redact(deducted.message)].filter(Boolean).join('\n\n');
              task.inbox.splice(0);
            } else if (parentCapsExceeded(effectiveParentLimits)) {
              status = 'failed';
              errorCode = 'BUDGET';
              summary = [summary, 'Subagent follow-up stopped: the parent turn budget is exhausted.']
                .filter(Boolean)
                .join('\n\n');
              task.inbox.splice(0);
            } else {
              continues = true;
              nextLimits = deducted.limits;
              const remainingSlots = Math.max(1, this.scheduler.maxThreads() - this.scheduler.activeCount() + 1);
              nextReservation = computeChildReservation(
                effectiveParentLimits,
                this.reservedForChildren(task.parentConversationId, undefined, task.agentId),
                nextLimits,
                this.config(),
                remainingSlots,
              );
            }
          }

          const nextPrompt = continues ? task.inbox.splice(0).join('\n\n') : '';
          if (!continues) {
            // Commit to exiting before awaiting worktree close / settlement so concurrent agent_message calls
            // wait for task.done and resume cleanly instead of pushing into an inbox that will never be drained.
            task.settling = true;
            task.inbox.splice(0);
          }
          await this.settleChildRun({
            agentId: task.agentId,
            task,
            callId: task.callId,
            agentType: task.agentType,
            description: task.description,
            status,
            errorCode,
            durationMs: turnElapsedMs,
            latestUsage,
            priorUsage,
            priorTurnCount,
            continues,
            nextLimits,
            nextReservation,
            closeWorktree: closeWorktreeOnce,
            rawSummary: summary,
            includeSummaryInEvent: true,
            background: true,
            emit,
          });
          turnSettled = true;
          if (!continues) break;

          context = {
            ...context,
            prompt: nextPrompt,
            initialMessages: [],
            resume: true,
            forkContext: false,
            forkedPromptPrefix: undefined,
            limits: nextLimits,
          };
        }
      } catch (unexpectedError) {
        // Guard against unhandled rejections from store/parent/settlement helpers during background execution.
        try {
          task.reservation = undefined;
          task.turnUsage = null;
          task.currentTool = undefined;
          const cancelled =
            task.abortController.signal.aborted ||
            (unexpectedError instanceof FutrynError && unexpectedError.code === 'CANCELLED');
          const fallbackStatus: 'failed' | 'cancelled' = cancelled ? 'cancelled' : 'failed';
          if (task.status === 'running') {
            task.status = fallbackStatus;
            task.finishedAt ??= Date.now();
            task.errorCode ??= cancelled
              ? 'CANCELLED'
              : unexpectedError instanceof FutrynError
                ? unexpectedError.code
                : 'EXECUTION_FAILED';
            if (!cancelled && !task.finalSummary) {
              task.finalSummary = this.deps.redact(
                unexpectedError instanceof FutrynError
                  ? unexpectedError.message
                  : 'The subagent encountered an unexpected error.',
              );
            }
          }
          const wtNote =
            !worktreeDone && task.isolation === 'worktree' ? await closeWorktreeOnce() : cachedWorktreeNote;
          if (wtNote && !(task.finalSummary ?? '').includes(wtNote)) {
            task.finalSummary = [wtNote, task.finalSummary].filter(Boolean).join('\n\n');
          }
          const closed = task.cancelReason === 'close' || task.cancelReason === 'shutdown';
          try {
            this.deps.store.updateSubagentSession?.(task.agentId, {
              status: closed && task.cancelReason === 'close' ? 'closed' : task.status,
              finishedAt: new Date(task.finishedAt ?? Date.now()).toISOString(),
              ...(task.errorCode ? {errorCode: task.errorCode} : {}),
            });
          } catch {
            /* best-effort persistence during failure cleanup */
          }
          if (!turnSettled) {
            const finalStatus = task.status === 'cancelled' ? 'cancelled' : 'failed';
            emit({
              type: 'subagent.finished',
              callId: task.callId,
              agentId: task.agentId,
              agentType: task.agentType,
              description: task.description,
              status: finalStatus,
              toolCount: task.toolCount,
              usage: task.usage ?? null,
              durationMs: Math.max(0, Date.now() - task.startedAt),
              ...(task.errorCode ? {errorCode: task.errorCode} : {}),
              ...(task.finalSummary ? {summary: truncateBalanced(task.finalSummary, 4000)} : {}),
              steps: cloneTranscriptSteps(task.steps),
              background: true,
            });
            if (!closed && task.cancelReason !== 'parent') {
              this.notifyParent(task, finalStatus, task.finalSummary ?? '', task.errorCode);
            }
          }
        } catch {
          /* secondary cleanup failures must never reject task.done */
        }
      } finally {
        task.reservation = undefined;
        task.turnUsage = null;
        task.currentTool = undefined;
        task.settling = false;
        if (task.status === 'running') {
          task.status = 'failed';
          task.finishedAt ??= Date.now();
          task.errorCode ??= 'EXECUTION_FAILED';
        }
        if (!worktreeDone && task.isolation === 'worktree') {
          try {
            await closeWorktreeOnce();
          } catch {
            /* best-effort worktree cleanup */
          }
        }
        slot?.release();
        slot = undefined;
        if (this.scheduler.closed) this.scheduler.removeTask(task.agentId);
        this.notifyListeners(task);
      }
    })();
  }

  private notifyParent(
    task: ActiveSubagentTask,
    status: 'completed' | 'failed' | 'cancelled',
    summary: string,
    errorCode?: string,
  ): void {
    if (!this.deps.deliverToParent) return;
    // A parent blocked in agent_wait receives the result as that tool's output instead.
    // Record the deferred notification so an aborted waiter can flush it if waiters drop to 0 without returning finals.
    if (task.waiters > 0) {
      task.deferredNotification = {status, summary, ...(errorCode ? {errorCode} : {})};
      return;
    }
    task.deferredNotification = undefined;
    const runningSiblings = this.scheduler
      .listTasks(task.parentConversationId)
      .filter(sibling => sibling.agentId !== task.agentId && sibling.background && sibling.status === 'running')
      .map(sibling => ({
        agentId: sibling.agentId,
        agentType: sibling.agentType,
        description: this.deps.redact(sibling.description),
      }));
    let delivery: 'steered' | 'queued' = 'queued';
    try {
      delivery = this.deps.deliverToParent(
        task.parentConversationId,
        formatSubagentNotification({
          agentId: task.agentId,
          agentType: task.agentType,
          description: task.description,
          status,
          summary,
          errorCode,
          ...(runningSiblings.length ? {runningSiblings} : {}),
        }),
      );
    } catch {
      return; // never let a delivery failure break the child; the result stays readable via agent_wait / /agents
    }
    try {
      this.deps.onNotice?.({
        agentId: task.agentId,
        parentSessionId: task.parentConversationId,
        agentType: task.agentType,
        description: task.description,
        status,
        delivery,
      });
    } catch {
      /* observers cannot break the child */
    }
  }

  private ownedRecord(agentId: string): {record: SubagentSessionRecord; parentId: string} | undefined {
    const parentId = this.deps.getParentState().sessionId;
    const record = this.deps.store.getSubagentSession?.(agentId);
    return record && record.parentConversationId === parentId ? {record, parentId} : undefined;
  }

  /** `agent_message` (Codex send_input): steer a running child, or start a new turn on a finished one. */
  async message(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    signal?.throwIfAborted();
    const parsed = agentMessageInputSchema.safeParse(rawInput);
    if (!parsed.success)
      return {status: 'error', code: 'INVALID_INPUT', content: 'Expected {id, message} for agent_message.'};
    const {id, message} = parsed.data;
    const text = this.deps.redact(message.trim());
    if (!text) return {status: 'error', code: 'INVALID_INPUT', content: 'message must not be empty.'};

    let owned!: {record: SubagentSessionRecord; parentId: string};
    let task: ActiveSubagentTask | undefined;
    for (;;) {
      signal?.throwIfAborted();
      if (this.scheduler.closed)
        return {status: 'error', code: 'CANCELLED', content: 'The session is closing; the message was not sent.'};
      const ownedNow = this.ownedRecord(id);
      if (!ownedNow)
        return {status: 'error', code: 'NOT_FOUND', content: `No subagent with id "${this.deps.redact(id)}".`};
      const taskNow = this.scheduler.getTask(id);
      if (ownedNow.record.status === 'closed' || taskNow?.cancelReason === 'close' || this.closing.has(id))
        return {
          status: 'error',
          code: 'AGENT_CLOSED',
          content: `Subagent ${id} is closed and cannot receive messages.`,
        };

      // Serialize concurrent resume attempts for the same idle agentId so two callers never spawn
      // two parallel background loops (or race on async worktrees.acquire).
      const inflightResume = this.resuming.get(id);
      if (inflightResume) {
        await awaitWithAbort(inflightResume, signal);
        continue;
      }

      if (taskNow && taskNow.status === 'running') {
        if (taskNow.background && taskNow.settling && taskNow.done) {
          await awaitWithAbort(taskNow.done, signal);
          continue;
        }
        const outcome = this.deps.steerChild?.(id, text);
        if (outcome?.accepted)
          return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'steered'})};
        if (!taskNow.background)
          return {
            status: 'error',
            code: 'AGENT_BUSY',
            content: 'Foreground subagent cannot queue follow-up messages while busy; wait for it to finish first.',
          };
        taskNow.inbox.push(text);
        return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'queued'})};
      }

      owned = ownedNow;
      task = taskNow;
      break;
    }

    const {record} = owned;
    // Idle (completed/failed/cancelled/interrupted): reopen the child's conversation for another turn.
    // Like run(), a background loop can only be started from the root session (S5c security review).
    if (!record.selection) return {status: 'error', code: 'NOT_FOUND', content: 'The subagent has no recorded model.'};

    const resumeGate = Promise.withResolvers<void>();
    this.resuming.set(id, resumeGate.promise);
    try {
      const setupResult = this.prepareChildSetup({
        mode: 'resume',
        agentType: record.agentType,
        description: record.description,
        requestedModel: `${record.selection.accountId}:${record.selection.modelId}`,
        defaultAccountId: record.selection.accountId,
        taskReasoningEffort: task?.reasoningEffort,
        background: true,
        isolated: record.isolation === 'worktree',
        parentIdOverride: owned.parentId,
      });
      if (!setupResult.ok) return setupResult.outcome;

      const {
        cfg,
        profile,
        parent,
        inheritedLimits,
        initialReservation,
        resolved,
        slot,
        pendingReservationId,
        releasePendingReservation,
      } = setupResult.value;
      const {modelInfo, reasoningEffort} = resolved;
      let handedOff = false;
      let reopened = false;
      let registeredTask: ActiveSubagentTask | undefined;
      try {
        let worktree: SubagentWorktree | undefined;
        if (record.isolation === 'worktree') {
          const acquiredRaw = this.deps.worktrees!.acquire(id) as
            ReturnType<SubagentWorktreePort['acquire']> | Promise<ReturnType<SubagentWorktreePort['acquire']>>;
          const acquired = acquiredRaw instanceof Promise ? await acquiredRaw : acquiredRaw;
          if (!acquired.ok) return {status: 'error', code: acquired.code, content: this.deps.redact(acquired.message)};
          worktree = acquired.worktree;
          reopened = true;
        }
        signal?.throwIfAborted();
        if (this.scheduler.closed) {
          return {status: 'error', code: 'CANCELLED', content: 'The session is closing; the message was not sent.'};
        }
        const freshOwned = this.ownedRecord(id);
        if (!freshOwned || freshOwned.record.status === 'closed' || this.closing.has(id)) {
          return {
            status: 'error',
            code: 'AGENT_CLOSED',
            content: `Subagent ${id} is closed and cannot receive messages.`,
          };
        }
        let effectiveLimits = inheritedLimits;
        let effectiveReservation = initialReservation;
        const latestParent = this.deps.getParentState();
        if (latestParent.limits) {
          const recheckReserved = this.reservedForChildren(owned.parentId, pendingReservationId);
          const rechecked = inheritChildLimits(latestParent.limits, recheckReserved, cfg, profile.defaultBudget);
          if (!rechecked.ok) {
            return {status: 'error', code: 'AGENT_BUDGET_EXHAUSTED', content: rechecked.message};
          }
          effectiveLimits = rechecked.limits;
          const remainingSlots = Math.max(1, this.scheduler.maxThreads() - this.scheduler.activeCount() + 1);
          effectiveReservation = computeChildReservation(
            latestParent.limits,
            recheckReserved,
            effectiveLimits,
            cfg,
            remainingSlots,
          );
        }
        const inspected = this.inspectSubagent(id);
        const task2: ActiveSubagentTask = task ?? {
          agentId: id,
          parentConversationId: owned.parentId,
          parentTurnId: parent.turnId ?? null,
          callId: record.callId,
          depth: record.depth,
          agentType: record.agentType,
          description: record.description,
          modelId: record.selection.modelId,
          ...(reasoningEffort ? {reasoningEffort} : {}),
          forkContext: false,
          background: true,
          status: 'running',
          startedAt: Date.now(),
          toolCount: inspected?.toolCount ?? 0,
          usage: inspected?.usage ?? null,
          steps: inspected?.steps.slice(-64) ?? [],
          abortController: new AbortController(),
          inbox: [],
          waiters: 0,
          listeners: new Set(),
          ...(record.isolation ? {isolation: record.isolation} : {}),
        };
        task2.status = 'running';
        task2.settling = false;
        task2.inbox.splice(0);
        task2.deferredNotification = undefined;
        task2.reasoningEffort = reasoningEffort;
        task2.reservation = effectiveReservation;
        task2.background = true;
        task2.parentTurnId = parent.turnId ?? null;
        task2.cancelReason = undefined;
        task2.abortController = new AbortController();
        task2.finalSummary = undefined;
        task2.errorCode = undefined;
        task2.finishedAt = undefined;
        task2.turnUsage = null;
        this.terminalSummaryCache.delete(id);
        this.scheduler.registerTask(task2);
        registeredTask = task2;
        releasePendingReservation();
        this.deps.store.updateSubagentSession?.(id, {status: 'running', finishedAt: null, errorCode: null});
        const context: ChildRunContext = {
          agentId: id,
          parentConversationId: owned.parentId,
          parentTurnId: parent.turnId ?? null,
          callId: record.callId,
          depth: record.depth,
          maxDepth: cfg.maxDepth,
          profile,
          description: record.description,
          prompt: text,
          selection: record.selection,
          modelInfo,
          ...(reasoningEffort ? {reasoningEffort} : {}),
          forkContext: false,
          initialMessages: [],
          attribution: {agentId: id, agentType: record.agentType, description: record.description},
          resume: true,
          contextNotes: profile.custom ? [this.deps.redact(profile.custom.guidance)] : [],
          limits: effectiveLimits,
          ...(worktree ? {worktree} : {}),
        };
        try {
          this.deps.onBackgroundEvent?.({
            type: 'subagent.started',
            callId: record.callId,
            agentId: id,
            agentType: record.agentType,
            description: record.description,
            modelId: record.selection.modelId,
            ...(reasoningEffort ? {reasoningEffort} : {}),
            background: true,
          });
        } catch {
          /* observers cannot break resume */
        }
        handedOff = true;
        this.startBackgroundLoop(task2, context, slot);
        this.notifyListeners(task2);
        return {status: 'ok', content: JSON.stringify({id, status: 'running', delivery: 'resumed'})};
      } finally {
        if (!handedOff) {
          releasePendingReservation();
          if (registeredTask) {
            registeredTask.reservation = undefined;
            registeredTask.turnUsage = null;
            if (registeredTask.status === 'running') {
              registeredTask.status = 'failed';
              registeredTask.finishedAt ??= Date.now();
              registeredTask.errorCode ??= 'EXECUTION_FAILED';
              try {
                this.deps.store.updateSubagentSession?.(id, {
                  status: 'failed',
                  finishedAt: new Date(registeredTask.finishedAt).toISOString(),
                  errorCode: registeredTask.errorCode,
                });
              } catch {
                /* best-effort cleanup */
              }
            }
          }
          slot.release();
          if (reopened) await this.finishWorktree(id);
        }
      }
    } finally {
      this.resuming.delete(id);
      resumeGate.resolve();
    }
  }

  /** `agent_wait` (Codex wait): return as soon as any listed child is final; timeout is clamped 10 s .. 1 h. */
  async wait(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    signal?.throwIfAborted();
    const parsed = agentWaitInputSchema.safeParse(rawInput);
    if (!parsed.success)
      return {
        status: 'error',
        code: 'INVALID_INPUT',
        content: 'Expected {ids?: string[], timeout_ms?: number} for agent_wait.',
      };
    const requested = parsed.data.timeout_ms ?? AGENT_WAIT_DEFAULT_MS;
    if (requested <= 0)
      return {status: 'error', code: 'INVALID_INPUT', content: 'timeout_ms must be greater than zero'};
    const min = this.deps.waitMinMs ?? AGENT_WAIT_MIN_MS;
    const timeoutMs = Math.min(AGENT_WAIT_MAX_MS, Math.max(min, requested));
    const parentId = this.deps.getParentState().sessionId;
    const ids =
      parsed.data.ids && parsed.data.ids.length
        ? [...new Set(parsed.data.ids)]
        : this.scheduler
            .listTasks(parentId)
            .filter(task => task.background)
            .map(task => task.agentId);
    if (!ids.length)
      return {
        status: 'ok',
        content: JSON.stringify({status: {}, timed_out: false, note: 'No background subagents to wait for.'}),
      };

    const view = (id: string): {status: string; summary?: string; error?: string} => {
      const task = this.scheduler.getTask(id);
      const owned = this.ownedRecord(id);
      if (!owned) return {status: 'not_found'};
      if (task && task.parentConversationId === parentId) {
        if (task.cancelReason === 'close') return {status: 'closed'};
        return task.status === 'running'
          ? {status: 'running'}
          : {
              status: task.status,
              ...(task.finalSummary ? {summary: truncateBalanced(task.finalSummary, 4000)} : {}),
              ...(task.errorCode ? {error: task.errorCode} : {}),
            };
      }
      const record = owned.record;
      if (record.status === 'running') return {status: 'interrupted', error: 'PROCESS_EXIT'};
      const inspected = this.inspectSubagent(id);
      return {
        status: record.status,
        ...(inspected?.summary ? {summary: truncateBalanced(inspected.summary, 4000)} : {}),
        ...(record.errorCode ? {error: record.errorCode} : {}),
      };
    };
    const collect = () => {
      const finals: Record<string, ReturnType<typeof view>> = {};
      for (const id of ids) {
        const state = view(id);
        if (state.status !== 'running') finals[id] = state;
      }
      return finals;
    };

    let finals = collect();
    if (!Object.keys(finals).length) {
      const tasks = ids.map(id => this.scheduler.getTask(id)).filter((t): t is ActiveSubagentTask => !!t);
      for (const task of tasks) task.waiters++;
      let release: (() => void) | undefined;
      let returnedToCaller = false;
      try {
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new FutrynError('CANCELLED'));
            return;
          }
          const wake = () => {
            if (Object.keys(collect()).length) resolve();
          };
          const timer = setTimeout(resolve, timeoutMs);
          const onAbort = () => reject(new FutrynError('CANCELLED'));
          signal?.addEventListener('abort', onAbort, {once: true});
          for (const task of tasks) task.listeners.add(wake);
          release = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            for (const task of tasks) task.listeners.delete(wake);
          };
          wake();
        });
        if (signal?.aborted) throw new FutrynError('CANCELLED');
        finals = collect();
        returnedToCaller = true;
      } finally {
        release?.();
        for (const task of tasks) {
          task.waiters = Math.max(0, task.waiters - 1);
          if (returnedToCaller && finals[task.agentId]) {
            task.deferredNotification = undefined;
          } else if (
            !returnedToCaller &&
            task.waiters === 0 &&
            task.deferredNotification &&
            !this.scheduler.closed &&
            task.cancelReason !== 'close' &&
            task.cancelReason !== 'shutdown' &&
            task.cancelReason !== 'parent'
          ) {
            const pending = task.deferredNotification;
            task.deferredNotification = undefined;
            this.notifyParent(task, pending.status, pending.summary, pending.errorCode);
          }
        }
      }
    } else {
      for (const id of Object.keys(finals)) {
        const task = this.scheduler.getTask(id);
        if (task) task.deferredNotification = undefined;
      }
    }
    const timedOut = !Object.keys(finals).length;
    return {status: 'ok', content: JSON.stringify({status: finals, timed_out: timedOut})};
  }

  /** `agent_close` (Codex close_agent): stop the child, release its slot and forget it; returns the previous status. */
  async close(rawInput: unknown, signal?: AbortSignal): Promise<SubagentToolOutcome> {
    signal?.throwIfAborted();
    const parsed = agentCloseInputSchema.safeParse(rawInput);
    if (!parsed.success) return {status: 'error', code: 'INVALID_INPUT', content: 'Expected {id} for agent_close.'};
    const {id} = parsed.data;
    const owned = this.ownedRecord(id);
    if (!owned) return {status: 'error', code: 'NOT_FOUND', content: `No subagent with id "${this.deps.redact(id)}".`};
    const initialTask = this.scheduler.getTask(id);
    const previous =
      initialTask?.cancelReason === 'close'
        ? 'closed'
        : (initialTask?.status ?? (owned.record.status === 'running' ? 'interrupted' : owned.record.status));
    this.closing.add(id);
    try {
      const inflightResume = this.resuming.get(id);
      if (inflightResume) {
        try {
          await inflightResume;
        } catch {
          /* ignore resume failure during close */
        }
      }
      const task = this.scheduler.getTask(id);
      if (task) {
        task.deferredNotification = undefined;
        task.cancelReason = 'close';
        task.abortController.abort();
        try {
          await task.done;
        } catch {
          /* the loop already recorded the outcome */
        }
        this.scheduler.removeTask(id);
      } else if (previous === 'interrupted' && owned.record.isolation === 'worktree') {
        await this.finishWorktree(id);
      }
      if (previous !== 'closed') {
        try {
          this.deps.store.updateSubagentSession?.(id, {status: 'closed', finishedAt: new Date().toISOString()});
        } catch {
          /* best effort; the in-memory task is gone */
        }
      }
      this.terminalSummaryCache.delete(id);
      return {status: 'ok', content: JSON.stringify({previous_status: previous})};
    } finally {
      this.closing.delete(id);
    }
  }

  /** User-initiated stop (`/agents`): abort a running child; it stays resumable and the parent is told. */
  stopSubagent(agentId: string): boolean {
    const task = this.scheduler.getTask(agentId);
    if (!task || task.status !== 'running') return false;
    task.cancelReason = 'user';
    task.abortController.abort();
    return true;
  }

  /** Session close: abort every running child (including background ones) and wait for their loops. */
  shutdown(): Promise<void> {
    return this.scheduler.shutdown();
  }

  /** Reconstruct a subagent's durable summary and transcript from the conversation store. */
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    const meta = this.deps.store.getSubagentSession?.(agentId);
    if (!meta) {
      this.terminalSummaryCache.delete(agentId);
      return undefined;
    }
    const live = this.scheduler.getTask(agentId);
    if (!live && meta.status !== 'running') {
      const cached = this.terminalSummaryCache.get(agentId);
      if (cached && cached.status === meta.status && cached.finishedAt === meta.finishedAt) {
        this.terminalSummaryCache.delete(agentId);
        this.terminalSummaryCache.set(agentId, cached);
        return {...cached, selection: {...cached.selection}, steps: cloneTranscriptSteps(cached.steps)};
      }
    }
    const session = this.deps.store.get?.(agentId);
    const messages = session?.recovery?.messages ?? session?.messages ?? [];
    let extracted = extractTranscriptSteps(messages, this.deps.redact);
    if (!extracted.lastAssistantText && extracted.steps.length === 0 && session?.messages?.length) {
      const committed = session.messages.filter(m => m.state === 'committed');
      if (committed.length) {
        const fallback = extractTranscriptSteps(committed, this.deps.redact);
        if (fallback.lastAssistantText || fallback.steps.length > 0) extracted = fallback;
      }
    }
    const {steps, toolCount, lastAssistantText} = extracted;
    let usage: Usage | null = null;
    for (const turn of session?.turns ?? []) {
      if (turn.usage) usage = combineUsage(usage, turn.usage);
    }
    const view: SubagentSummaryView = {
      id: meta.id,
      parentConversationId: meta.parentConversationId,
      parentTurnId: meta.parentTurnId,
      callId: meta.callId,
      depth: meta.depth,
      agentType: meta.agentType,
      description: meta.description,
      selection: session?.selection ?? meta.selection ?? {accountId: '', modelId: ''},
      forkContext: meta.forkContext,
      background: meta.background,
      status: live?.status ?? (meta.status === 'running' ? 'interrupted' : meta.status),
      toolCount: live?.toolCount ?? toolCount,
      usage: live?.usage ?? usage,
      createdAt: meta.createdAt,
      finishedAt: meta.finishedAt,
      ...(meta.errorCode
        ? {errorCode: meta.errorCode}
        : !live && meta.status === 'running'
          ? {errorCode: 'PROCESS_EXIT'}
          : {}),
      steps: live
        ? cloneTranscriptSteps(live.steps)
        : steps
            .slice(-200)
            .map(step =>
              step.kind === 'tool' && step.status === 'running' ? {...step, status: 'error' as const} : step,
            ),
      summary: live?.finalSummary ?? truncateBalanced(lastAssistantText, 4000),
    };
    if (!live && meta.status !== 'running') {
      if (this.terminalSummaryCache.has(agentId)) this.terminalSummaryCache.delete(agentId);
      else if (this.terminalSummaryCache.size >= 128) {
        const oldest = this.terminalSummaryCache.keys().next().value;
        if (oldest !== undefined) this.terminalSummaryCache.delete(oldest);
      }
      this.terminalSummaryCache.set(agentId, {
        ...view,
        selection: {...view.selection},
        steps: cloneTranscriptSteps(view.steps),
      });
    } else {
      this.terminalSummaryCache.delete(agentId);
    }
    return view;
  }

  listSubagents(parentConversationId: string): SubagentSummaryView[] {
    const records = this.deps.store.listSubagentSessions?.(parentConversationId) ?? [];
    return records
      .map(record => this.inspectSubagent(record.id))
      .filter((item): item is SubagentSummaryView => item !== undefined);
  }
}

async function awaitWithAbort(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!signal) {
    await promise;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    void promise.finally(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
  if (signal.aborted) throw new FutrynError('CANCELLED');
}

function sanitizeRawAgentInput(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const copy = {...(raw as Record<string, unknown>)};
  if (copy.model === '') delete copy.model;
  if (copy.reasoning_effort === '') delete copy.reasoning_effort;
  return copy;
}

export type {AgentToolInput};
