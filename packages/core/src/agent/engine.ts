import {
  FutrynError,
  messageSchema,
  type Attachment,
  type CompactionOutcome,
  type ConversationStore,
  type ForkedPromptPrefix,
  type HookOutcome,
  type HookSessionEndReason,
  type HookSessionStartSource,
  type Message,
  type ModelEvent,
  type ModelPort,
  type ProjectContextPort,
  type QueuedInputEntry,
  type RetractQueuedOptions,
  type Selection,
  type SteerOutcome,
  type ToolDescriptor,
  type ToolPort,
  type Usage,
} from '@cosmew/contracts';
import {normalizeHistory} from '../context/builder';
import {ReadVisibility} from '../context/read-visibility';
import {CacheTelemetry, type CacheRequestTelemetry} from './cache-telemetry';
import {compactConversation} from './compact';
import {ContextPreviewCache, isLiveToolOffer} from './context-preview';
import {SessionProjections} from './projector/session-projections';
import {TurnRun, markNonPreemptivePending} from './turn';
import type {
  ActiveTurn,
  ConversationOptions,
  ConversationState,
  PromptPrefixSnapshot,
  SideQuestionContext,
  TurnHost,
  TurnLimitsSnapshot,
} from './turn-types';

export {
  SAFETY_LIMITS,
  estimateTokens,
  type CompactionModelTarget,
  type ConversationOptions,
  type PromptPrefixSnapshot,
  type SideQuestionContext,
  type TurnLimitsSnapshot,
} from './turn-types';

const DEFAULT_STEER_DEDUP_WINDOW_MS = 1000;

/**
 * Runtime hội thoại (Codex `Session`). Tool chỉ chạy qua ToolPort được tiêm vào; không đưa provider
 * SDK vào core. `send` chạy từng turn một (xem `TurnRun`); khi đang chạy, `steer` xếp hàng input người
 * dùng vào turn đó. Lịch sử, input chờ, checkpoint tác vụ và snapshot ngữ cảnh được lưu bền vững
 * trong store và đọc lại sau mỗi turn.
 */
export class Conversation {
  readonly id: string;
  private readonly state: ConversationState = {messages: [], pendingInput: []};
  private running = false;
  private readonly cacheTracker = new CacheTelemetry();
  private readonly readVisibility = new ReadVisibility();
  private readonly sessionProjections = new SessionProjections();
  private readonly previewCache = new ContextPreviewCache();
  private active?: ActiveTurn;
  private lastSteer?: {turnId: string; content: string; steerId: string; at: number};
  private sessionStartHooksClaimed = false;
  private readonly sessionStartSource: HookSessionStartSource;
  private sessionEnded = false;
  private builtinToolOffers?: ToolDescriptor[];
  private lastPromptPrefix?: PromptPrefixSnapshot & {turnId?: string};

  constructor(
    private readonly selection: Selection,
    private readonly model: ModelPort,
    private readonly store: ConversationStore,
    existing?: {id: string; messages: Message[]},
    private readonly tools?: ToolPort,
    /** Gọi khi chính provider từ chối các định nghĩa tool (ADR 0017). */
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

  history(): readonly Message[] {
    return this.state.messages.map(m => ({...m}));
  }

  /** Các request chính đã hoàn tất cho cuộc hội thoại trực tiếp này, theo thứ tự gửi. */
  cacheTelemetry(): readonly CacheRequestTelemetry[] {
    return this.cacheTracker.entries();
  }

  previewContext(draft: Message | undefined, projectBytes: number) {
    return this.previewCache.preview({
      active: this.active,
      state: this.state,
      store: this.store,
      sessionId: this.id,
      readVisibility: this.readVisibility,
      draft,
      projectBytes,
      descriptors: () => this.requestToolDescriptors(false),
      options: this.options,
      modelId: this.selection.modelId,
    });
  }

  private requestToolDescriptors(capture: boolean): ToolDescriptor[] {
    const live = this.tools?.descriptors() ?? [];
    // Workspace đã tắt hoặc model không hỗ trợ tool vẫn không được cấp tool.
    if (!live.length) return live;
    if (capture) this.builtinToolOffers ??= structuredClone(live.filter(tool => !isLiveToolOffer(tool)));
    return this.builtinToolOffers ? [...this.builtinToolOffers, ...live.filter(isLiveToolOffer)] : live;
  }

  /** Hành động tường minh của host lên hai yêu cầu bền vững trong cuộc hội thoại đang rảnh. */
  supersedeRequirement(id: string, byId: string): void {
    if (this.running) throw new FutrynError('POLICY');
    if (!this.store.supersedeRequirement) throw new FutrynError('UNSUPPORTED');
    this.store.supersedeRequirement(this.id, id, byId);
    this.sessionProjections.clearLedgerNotices();
    this.lastPromptPrefix = undefined;
  }

  /** Các chỉ dẫn đã nhận chưa turn nào xử lý; lần `send` kế tiếp sẽ chuyển chúng trước. */
  queuedInput(): readonly {steerId: string; content: string}[] {
    return [...this.state.pendingInput, ...(this.active?.pending ?? [])].map(p => ({
      steerId: p.steerId,
      content: p.message.content,
    }));
  }

  /** Ranh giới nhận/rút đồng bộ: không await giữa bước xóa bền vững và bước xóa trên runtime. */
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

  /** Định danh của turn hiện đang nhận điều hướng, nếu có. */
  activeTurnId(): string | undefined {
    return this.active?.accepting ? this.active.id : undefined;
  }

  /** Request đang được turn hoạt động lấy mẫu, gồm cả các phép chiếu lịch sử chỉ dành cho model. */
  promptPrefix(): ForkedPromptPrefix | undefined {
    return this.active?.promptPrefix?.();
  }

  /** Snapshot prefix gần nhất (khi turn đang chạy hoặc đã hoàn tất) để `/btw` tái sử dụng KV-cache. */
  sideQuestionPrefix(): (PromptPrefixSnapshot & {cacheWarm: boolean}) | undefined {
    const activeSnapshot = this.active?.promptPrefixSnapshot?.();
    if (activeSnapshot) return {...activeSnapshot, cacheWarm: true};
    if (!this.lastPromptPrefix) return undefined;
    const {turnId: _turnId, ...snapshot} = this.lastPromptPrefix;
    const cacheState = this.cacheTracker.cacheState(snapshot.selection, snapshot.prefix.cacheKey);
    return {...structuredClone(snapshot), cacheWarm: cacheState === 'confirmed'};
  }

  /** Ngữ cảnh đầy đủ cho `/btw`, gồm lịch sử trong turn hiện tại và prefix KV-cache nếu còn hợp lệ. */
  sideQuestionContext(): SideQuestionContext {
    const prefix = this.sideQuestionPrefix();
    return {
      messages: this.forkableHistory(),
      ...(prefix ? {prefix} : {}),
    };
  }

  /**
   * Snapshot lịch sử hội thoại gồm cả các vòng đã xong của turn hiện tại, dùng khi spawn
   * subagent với `fork_context: true` (Codex FullHistory, Wave 2 S5).
   */
  forkableHistory(): Message[] {
    return (this.active?.inTurnMessages?.() ?? this.state.messages).map(m => ({...m}));
  }

  /** Giới hạn và mức dùng của turn đang chạy (undefined khi rảnh); subagent kế thừa phần còn lại (S5c). */
  turnLimits(): TurnLimitsSnapshot | undefined {
    return this.active?.limits?.();
  }

  /** Gộp mức dùng của subagent vào biên nhận turn đang chạy (hoặc turn lưu gần nhất khi rảnh). */
  addSubagentUsage(usage: Usage): void {
    if (this.active?.addUsage) {
      this.active.addUsage(usage);
      return;
    }
    this.store.addUsage?.(this.id, usage);
  }

  /**
   * Tương ứng Codex `Session::steer_input`: xếp hàng input người dùng vào turn thường đang chạy.
   * Input được ghi journal trước khi báo chấp nhận và hiển thị cho model trước request kế tiếp.
   * Điều hướng không bao giờ thay đổi policy.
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
    if (preempt) turn.wake?.(); // Codex watch_user_input: input mới tới chen ngang phản hồi đang lấy mẫu.
    return {accepted: true, turnId: turn.id, steerId};
  }

  /** Chạy một turn cho `content`. Mỗi thời điểm chỉ chạy một turn. */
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
    let completedTurnId: string | undefined;
    try {
      for await (const event of turn.run()) {
        if (event.type === 'context.compacted') this.lastPromptPrefix = undefined;
        if (event.type === 'completed' && event.endTurn !== false) completedTurnId = turn.receipt.requestId;
        yield event;
      }
    } finally {
      this.running = false;
      if (completedTurnId && this.lastPromptPrefix?.turnId === completedTurnId) {
        const tail = this.state.messages.at(-1);
        if (tail && tail.role === 'assistant' && !tail.toolCalls?.length) {
          this.lastPromptPrefix = {
            ...this.lastPromptPrefix,
            prefix: {
              ...this.lastPromptPrefix.prefix,
              messages: [...this.lastPromptPrefix.prefix.messages, structuredClone(tail)],
            },
          };
        }
      } else if (!completedTurnId) {
        this.lastPromptPrefix = undefined;
      }
    }
  }

  /** Kích hoạt lifecycle hook `SessionEnd` một lần cho cuộc hội thoại này (lũy đẳng). */
  async endSession(reason: HookSessionEndReason = 'other', signal?: AbortSignal): Promise<HookOutcome> {
    if (this.sessionEnded || !this.options.hooks) return {action: 'continue', events: []};
    this.sessionEnded = true;
    this.lastPromptPrefix = undefined;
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
   * Chạy `/compact` thủ công (ADR 0054). Chỉ hội thoại rảnh mới compact được: trong turn, vòng lặp
   * đang chạy sở hữu ngữ cảnh (`POLICY`). Lịch sử bền vững giữ nguyên; checkpoint được lưu bền vững.
   */
  async compact(instructions?: string, signal?: AbortSignal): Promise<CompactionOutcome> {
    if (this.running) throw new FutrynError('POLICY');
    this.running = true;
    try {
      const outcome = await compactConversation(this.host(), instructions, signal);
      if (outcome.compacted) {
        this.sessionProjections.clear();
        this.cacheTracker.markCompacted();
        this.previewCache.invalidateAudit();
        this.lastPromptPrefix = undefined;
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
      sessionProjections: this.sessionProjections,
      activate: turn => {
        this.active = turn;
      },
      release: turn => {
        if (this.active === turn) {
          this.previewCache.recordTurnAudit(this.state.messages, turn.tokenOptimization);
          this.active = undefined;
          this.lastSteer = undefined;
        }
      },
      refreshTokenAudit: turn => {
        this.previewCache.recordTurnAudit(this.state.messages, turn.tokenOptimization);
      },
      recordPromptPrefix: snapshot => {
        this.lastPromptPrefix = {...snapshot, turnId: this.active?.id};
      },
      claimSessionStartHooks: () => {
        if (this.sessionStartHooksClaimed) return undefined;
        this.sessionStartHooksClaimed = true;
        return this.sessionStartSource;
      },
    };
  }
}
