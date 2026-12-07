import {
  FutrynError,
  messageSchema,
  recoveredVerification,
  type CompactionOutcome,
  type ContextSnapshot,
  type RetractQueuedOptions,
  type QueuedInputEntry,
  type ConversationStore,
  type ForkedPromptPrefix,
  type HookOutcome,
  type HookSessionEndReason,
  type HookSessionStartSource,
  type Message,
  type Attachment,
  type ModelEvent,
  type ModelPort,
  type ProjectContextPort,
  type Selection,
  type SteerOutcome,
  type TokenOptimizationAudit,
  type ToolDescriptor,
  type ToolPort,
  type Usage,
} from '@cosmew/contracts';
import {auditTokenOptimization, compactModelVisibleHistory, contextSize, normalizeHistory} from '../context/builder';
import {continuationHistory, useContextSnapshot} from '../context/compaction';
import {deriveContinuationLedger} from '../context/continuation-ledger';
import {CacheTelemetry, type CacheRequestTelemetry} from './cache-telemetry';
import {compactConversation} from './compact';
import {estimateInitialContext} from './request-context';
import {TurnRun, markNonPreemptivePending} from './turn';
import {ReadVisibility} from '../context/read-visibility';
import {SAFETY_LIMITS} from './turn-types';
import type {ActiveTurn, ConversationOptions, ConversationState, TurnHost, TurnLimitsSnapshot} from './turn-types';

export {SAFETY_LIMITS, estimateTokens, type ConversationOptions, type TurnLimitsSnapshot} from './turn-types';

const DEFAULT_STEER_DEDUP_WINDOW_MS = 1000;

function liveToolOffer({name}: ToolDescriptor): boolean {
  // MCP, skill discovery, dynamic plan-mode transitions and interactive UI state retain live availability.
  return (
    name.startsWith('mcp__') ||
    name === 'tool_search' ||
    name === 'mcp_resource' ||
    name === 'skill' ||
    name === 'enter_plan_mode' ||
    name === 'write_plan' ||
    name === 'request_user_input' ||
    name === 'exit_plan_mode'
  );
}

/**
 * Conversation runtime (Codex `Session`). Tools run only through the injected ToolPort; no provider
 * SDK enters core. `send` runs one turn at a time (see `TurnRun`); while it runs, `steer` queues user
 * input into it. History, pending input, the task checkpoint and the context snapshot are durable in
 * the store and re-read after every turn.
 */
export class Conversation {
  readonly id: string;
  private readonly state: ConversationState = {messages: [], pendingInput: []};
  private running = false;
  private readonly cacheTracker = new CacheTelemetry();
  private readonly readVisibility = new ReadVisibility();
  private active?: ActiveTurn;
  private lastSteer?: {turnId: string; content: string; steerId: string; at: number};
  private sessionStartHooksClaimed = false;
  private readonly sessionStartSource: HookSessionStartSource;
  private sessionEnded = false;
  private builtinToolOffers?: ToolDescriptor[];
  private previewHistory?: {
    source: readonly Message[];
    length: number;
    snapshot?: ContextSnapshot;
    count: number;
    bytes: number;
    media: number;
  };
  private lastTokenAudit?: {
    source: readonly Message[];
    length: number;
    lastMessage: Message | undefined;
    audit: TokenOptimizationAudit;
  };

  constructor(
    private readonly selection: Selection,
    private readonly model: ModelPort,
    private readonly store: ConversationStore,
    existing?: {id: string; messages: Message[]},
    private readonly tools?: ToolPort,
    /** Called when the provider rejects the tool definitions themselves (ADR 0017). */
    private readonly onToolsRejected?: () => void,
    private readonly projectContext?: ProjectContextPort,
    private readonly options: ConversationOptions = {},
  ) {
    this.sessionStartSource = options.sessionStartSource ?? (existing ? 'resume' : 'startup');
    if (!existing) {
      this.id = store.create(selection);
      return;
    }
    this.id = existing.id;
    const recovery = store.recover?.(existing.id);
    const messages = recovery?.messages.length ? recovery.messages : existing.messages;
    this.state.messages = normalizeHistory(messages.map(m => messageSchema.parse(m)));
    this.state.task = recovery?.task;
    this.state.snapshot = recovery?.compaction;
    this.state.pendingInput = recovery?.pendingInput ?? [];
  }

  verification() {
    return recoveredVerification(this.store.recover?.(this.id));
  }

  history(): readonly Message[] {
    return this.state.messages.map(m => ({...m}));
  }

  /** Completed main requests for this live conversation, in request order. */
  cacheTelemetry(): readonly CacheRequestTelemetry[] {
    return this.cacheTracker.entries();
  }

  private resolvePreviewHistory(messages: Message[], snapshot?: ContextSnapshot): Message[] {
    const recovered = snapshot ? this.store.recover?.(this.id) : undefined;
    return recovered
      ? continuationHistory(
          messages,
          recovered,
          deriveContinuationLedger(recovered),
          this.options.contextLimit?.() ?? SAFETY_LIMITS.unknownContextTokens,
          snapshot,
        ).messages
      : useContextSnapshot(messages, snapshot);
  }

  previewContext(draft: Message | undefined, projectBytes: number) {
    if (this.active?.requestContext) {
      return {
        ...this.active.requestContext,
        prepared: true as const,
        ...(this.active.tokenOptimization ? {tokenOptimization: this.active.tokenOptimization} : {}),
      };
    }
    const {messages, snapshot} = this.state;
    let prefix = this.previewHistory;
    let resolvedHistory: Message[] | undefined;
    if (prefix?.source !== messages || prefix.length !== messages.length || prefix.snapshot !== snapshot) {
      resolvedHistory = this.resolvePreviewHistory(messages, snapshot);
      prefix = {
        source: messages,
        length: messages.length,
        snapshot,
        count: resolvedHistory.length,
        ...contextSize(resolvedHistory),
      };
      this.previewHistory = prefix;
    }
    const lastMessage = messages.at(-1);
    let tokenOptimization: TokenOptimizationAudit;
    if (
      this.lastTokenAudit &&
      this.lastTokenAudit.source === messages &&
      this.lastTokenAudit.length === messages.length &&
      this.lastTokenAudit.lastMessage === lastMessage
    ) {
      tokenOptimization = this.lastTokenAudit.audit;
    } else {
      const history = resolvedHistory ?? this.resolvePreviewHistory(messages, snapshot);
      const compacted = compactModelVisibleHistory(history);
      tokenOptimization = auditTokenOptimization(history, this.readVisibility.project(compacted, 0).messages);
      this.lastTokenAudit = {source: messages, length: messages.length, lastMessage, audit: tokenOptimization};
    }
    const queued = this.state.pendingInput.map(input => input.message);
    return {
      ...estimateInitialContext(
        [...queued, ...(draft ? [draft] : [])],
        {descriptors: () => this.requestToolDescriptors(false)},
        this.options,
        projectBytes,
        prefix,
        this.selection.modelId,
      ),
      tokenOptimization,
    };
  }

  private requestToolDescriptors(capture: boolean): ToolDescriptor[] {
    const live = this.tools?.descriptors() ?? [];
    // A disabled workspace or a tools-unsupported model must still get no tools.
    if (!live.length) return live;
    if (capture) this.builtinToolOffers ??= structuredClone(live.filter(tool => !liveToolOffer(tool)));
    return this.builtinToolOffers ? [...this.builtinToolOffers, ...live.filter(liveToolOffer)] : live;
  }

  /** Explicit host action on two durable requirements in the idle conversation. */
  supersedeRequirement(id: string, byId: string): void {
    if (this.running) throw new FutrynError('POLICY');
    if (!this.store.supersedeRequirement) throw new FutrynError('UNSUPPORTED');
    this.store.supersedeRequirement(this.id, id, byId);
  }

  /** Accepted instructions that no turn processed yet; the next `send` delivers them first. */
  queuedInput(): readonly {steerId: string; content: string}[] {
    return [...this.state.pendingInput, ...(this.active?.pending ?? [])].map(p => ({
      steerId: p.steerId,
      content: p.message.content,
    }));
  }

  /** Synchronous claim/retract boundary: no await between durable removal and runtime removal. */
  retractQueuedInput(): string {
    return this.retractQueuedEntries()
      .map(p => p.content)
      .join('\n');
  }
  retractQueuedEntries(options: RetractQueuedOptions & {claimedIds?: readonly string[]} = {}): QueuedInputEntry[] {
    if (!this.store.retractQueuedInput) throw new FutrynError('UNSUPPORTED');
    const items = this.store.retractQueuedInput(this.id, this.queuedInput(), options);
    const removed = new Set(items.map(p => p.steerId));
    this.state.pendingInput = this.state.pendingInput.filter(p => !removed.has(p.steerId));
    if (this.active) {
      const kept = this.active.pending.filter(p => !removed.has(p.steerId));
      this.active.pending.splice(0, this.active.pending.length, ...kept);
    }
    if (this.lastSteer && removed.has(this.lastSteer.steerId)) this.lastSteer = undefined;
    return items.map(p => ({id: p.steerId, type: p.content.startsWith('!') ? 'shell' : 'text', content: p.content}));
  }

  queueSteeringForNextTurn(): void {
    if (!this.store.moveQueuedInputToInbox) throw new FutrynError('UNSUPPORTED');
    this.store.moveQueuedInputToInbox(this.id, this.queuedInput());
    this.state.pendingInput = [];
    this.active?.pending.splice(0);
    this.lastSteer = undefined;
  }

  /** Identity of the turn that currently accepts steering, if any. */
  activeTurnId(): string | undefined {
    return this.active?.accepting ? this.active.id : undefined;
  }

  /** The request sampled by the active turn, including any model-only history projections. */
  promptPrefix(): ForkedPromptPrefix | undefined {
    return this.active?.promptPrefix?.();
  }

  /**
   * Snapshot of conversation history including completed rounds of the active turn, used when a
   * subagent is spawned with `fork_context: true` (Codex FullHistory, Wave 2 S5).
   */
  forkableHistory(): Message[] {
    return (this.active?.inTurnMessages?.() ?? this.state.messages).map(m => ({...m}));
  }

  /** Caps and usage of the running turn (undefined when idle); subagents inherit what remains (S5c). */
  turnLimits(): TurnLimitsSnapshot | undefined {
    return this.active?.limits?.();
  }

  /** Fold a subagent's usage into the active turn's receipt (or the latest stored turn when idle). */
  addSubagentUsage(usage: Usage): void {
    if (this.active?.addUsage) {
      this.active.addUsage(usage);
      return;
    }
    this.store.addUsage?.(this.id, usage);
  }

  /**
   * Codex `Session::steer_input`: queue user input against the active regular turn. The input is
   * journaled before acceptance is reported, and becomes model-visible before the next model request.
   * Steering never changes policy.
   */
  steer(content: string, expectedTurnId?: string, options?: {preempt?: boolean; dedupWindowMs?: number}): SteerOutcome {
    const turn = this.active;
    if (!turn?.accepting) return {accepted: false, reason: 'no_active_turn'};
    if (expectedTurnId !== undefined && expectedTurnId !== turn.id) return {accepted: false, reason: 'turn_mismatch'};
    if (!this.store.recordExecution) return {accepted: false, reason: 'not_steerable'};
    let message: Message;
    try {
      message = messageSchema.parse({role: 'user', content: content.trim()});
    } catch {
      return {accepted: false, reason: 'empty_input'};
    }
    const now = Date.now();
    const dedupWindowMs = options?.dedupWindowMs ?? DEFAULT_STEER_DEDUP_WINDOW_MS;
    if (
      dedupWindowMs > 0 &&
      this.lastSteer &&
      this.lastSteer.turnId === turn.id &&
      this.lastSteer.content === message.content &&
      now - this.lastSteer.at < dedupWindowMs
    ) {
      return {accepted: true, turnId: turn.id, steerId: this.lastSteer.steerId};
    }
    const steerId = crypto.randomUUID();
    this.store.recordExecution(this.id, turn.id, {type: 'user.steered', steerId, message});
    const entry = {steerId, message};
    const preempt = options?.preempt !== false;
    if (!preempt) markNonPreemptivePending(entry);
    turn.pending.push(entry);
    this.lastSteer = {turnId: turn.id, content: message.content, steerId, at: now};
    if (preempt) turn.wake?.(); // Codex watch_user_input: arriving input preempts the response being sampled.
    return {accepted: true, turnId: turn.id, steerId};
  }

  /** Run one turn for `content`. Only one turn runs at a time. */
  async *send(
    content: string,
    signal?: AbortSignal,
    maxOutputTokens?: number,
    maxEstimatedCostUSD?: number,
    reasoningEffort?: string,
    queuedInputId?: string,
    attachments?: Attachment[],
    fastMode?: boolean,
  ): AsyncIterable<ModelEvent> {
    if (this.running) throw new FutrynError('POLICY');
    let user: Message;
    try {
      user = messageSchema.parse({role: 'user', content, ...(attachments?.length ? {attachments} : {})});
    } catch {
      throw new FutrynError('INVALID_INPUT');
    }

    const turn = new TurnRun(this.host(), user, {
      signal,
      maxOutputTokens,
      maxEstimatedCostUSD,
      reasoningEffort,
      fastMode,
      queuedInputId,
    });
    this.running = true;
    try {
      yield* turn.run();
    } finally {
      this.running = false;
    }
  }

  /** Triggers `SessionEnd` lifecycle hooks once for this conversation (idempotent). */
  async endSession(reason: HookSessionEndReason = 'other', signal?: AbortSignal): Promise<HookOutcome> {
    if (this.sessionEnded || !this.options.hooks) return {action: 'continue', events: []};
    this.sessionEnded = true;
    return await this.options.hooks.run(
      {
        event: 'SessionEnd',
        sessionId: this.id,
        cwd: this.options.workspaceRoot,
        model: this.selection.modelId,
        reason,
        ...(this.options.subagent
          ? {agentId: this.options.subagent.agentId, agentType: this.options.subagent.agentType}
          : {}),
      },
      signal,
    );
  }

  /**
   * Manual `/compact` (ADR 0054). Only an idle conversation can be compacted: during a turn the
   * running loop owns the context (`POLICY`). Durable history is untouched; the checkpoint is durable.
   */
  async compact(instructions?: string, signal?: AbortSignal): Promise<CompactionOutcome> {
    if (this.running) throw new FutrynError('POLICY');
    this.running = true;
    try {
      const outcome = await compactConversation(this.host(), instructions, signal);
      if (outcome.compacted) {
        this.cacheTracker.markCompacted();
        this.lastTokenAudit = undefined;
      }
      return outcome;
    } finally {
      this.running = false;
    }
  }

  private host(): TurnHost {
    return {
      id: this.id,
      selection: this.selection,
      model: this.model,
      store: this.store,
      tools: this.tools,
      requestToolDescriptors: () => this.requestToolDescriptors(true),
      projectContext: this.projectContext,
      options: this.options,
      onToolsRejected: this.onToolsRejected,
      state: this.state,
      cacheTracker: this.cacheTracker,
      readVisibility: this.readVisibility,
      activate: turn => {
        this.active = turn;
      },
      release: turn => {
        if (this.active === turn) {
          if (turn.tokenOptimization) {
            this.lastTokenAudit = {
              source: this.state.messages,
              length: this.state.messages.length,
              lastMessage: this.state.messages.at(-1),
              audit: turn.tokenOptimization,
            };
          }
          this.active = undefined;
          this.lastSteer = undefined;
        }
      },
      refreshTokenAudit: turn => {
        if (turn.tokenOptimization) {
          this.lastTokenAudit = {
            source: this.state.messages,
            length: this.state.messages.length,
            lastMessage: this.state.messages.at(-1),
            audit: turn.tokenOptimization,
          };
        }
      },
      claimSessionStartHooks: () => {
        if (this.sessionStartHooksClaimed) return undefined;
        this.sessionStartHooksClaimed = true;
        return this.sessionStartSource;
      },
    };
  }
}
