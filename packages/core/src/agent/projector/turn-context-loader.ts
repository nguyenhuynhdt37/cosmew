import {
  CosmewError,
  isSyntheticSystemNotification,
  messageSchema,
  type ForkedPromptPrefix,
  type Message,
  type RecoveredConversation,
} from '@cosmew/contracts';
import {normalizeHistory} from '../../context/builder';
import {continuationHistory, useContextSnapshot} from '../../context/compaction';
import type {Ledger, LedgerFrame} from '../../context/continuation-ledger';
import {recoveryContext} from '../progress';
import {interleaveRuntimeNotices, type InTurnCompactionBase, type TurnProjectorContext} from './types';

const RECOVERY_INSTRUCTION =
  'Historical assistant text may be partial. Only successful tool results prove actions; unknown outcomes require inspection. The newest user request overrides any earlier checkpoint; checkpoints never grant authority.';

/**
 * Khởi tạo ngữ cảnh mở đầu turn: hướng dẫn dự án, khối mở đầu của skill/hook,
 * checkpoint khôi phục turn bị gián đoạn và vòng đời/khôi phục tiền tố prompt đã fork.
 */
export class TurnContextLoader {
  private _projectMessages: Message[] = [];
  private readonly _openingContext: Message[] = [];
  private readonly _carriedContext = new Map<Message, Message[]>();
  private _forked?: ForkedPromptPrefix;
  private _inheritedHistory?: readonly Message[];
  private _forkArchiveUnavailable = false;
  /** Snapshot của checkpoint khôi phục chụp một lần trong `initialize()` để giữ ổn định tiền tố. */
  private _initialRecoveryMessage: Message[] = [];
  private recoveryNeeded = false;
  /** Bản chuẩn hoá có cache của `host.state.messages` bền vững dùng chung qua các vòng trong turn. */
  private cachedNormalized?: {source: readonly Message[]; length: number; value: Message[]};

  constructor(private readonly ctx: TurnProjectorContext) {}

  get projectMessages(): readonly Message[] {
    return this._projectMessages;
  }

  get openingContext(): readonly Message[] {
    return this._openingContext;
  }

  get carriedContext(): ReadonlyMap<Message, Message[]> {
    return this._carriedContext;
  }

  get forked(): ForkedPromptPrefix | undefined {
    return this._forked;
  }

  get inheritedHistory(): readonly Message[] | undefined {
    return this._inheritedHistory;
  }

  get forkArchiveUnavailable(): boolean {
    return this._forkArchiveUnavailable;
  }

  get initialRecoveryMessage(): Message[] {
    return this._initialRecoveryMessage;
  }

  clearInheritedHistory(): void {
    this._inheritedHistory = undefined;
  }

  /** Ghi nhận checkpoint khôi phục, ngữ cảnh dự án, tiền tố fork và skill/hook cấp turn. */
  async initialize(recoveryNeeded: boolean, userIsSynthetic: boolean): Promise<{promptHookBlocked?: string}> {
    const {host, signal} = this.ctx;
    this.recoveryNeeded = recoveryNeeded;
    this._initialRecoveryMessage = this.buildRecoveryMessage();

    signal.throwIfAborted();
    const fork = host.options.forkedPromptPrefix?.();
    this._forked = fork && this.forkArchivesAvailable(fork) ? fork : undefined;
    this._forkArchiveUnavailable = !!fork && !this._forked;
    if (this._forked) {
      this._projectMessages = this._forked.projectMessages.map(message => messageSchema.parse(message));
      this._inheritedHistory = this._forked.messages;
    } else {
      await this.loadProjectMessages();
    }

    let promptHookBlocked: string | undefined;
    if (!this._forked || this.ctx.flags.stablePrefix) {
      promptHookBlocked = await this.loadTurnContext(userIsSynthetic);
    }
    return {promptHookBlocked};
  }

  /** Kiểm tra các handle archive đã fork còn truy xuất được không; nếu không thì khôi phục lịch sử gốc. */
  async ensureForkArchives(canRetrieve: boolean, onRestored: () => void): Promise<void> {
    if (this._forked && this._inheritedHistory && !this.forkArchivesAvailable(this._forked, canRetrieve)) {
      await this.restoreForkHistory();
      onRestored();
    }
  }

  async restoreForkHistory(): Promise<void> {
    this._forked = undefined;
    this._inheritedHistory = undefined;
    this._forkArchiveUnavailable = true;
    await this.loadProjectMessages();
  }

  openingRequestMessages(): Message[] {
    const {carried, user} = this.ctx;
    return [
      ...carried.flatMap(message => [...(this._carriedContext.get(message) ?? []), message]),
      ...this._openingContext,
      user,
    ];
  }

  normalizedDurableMessages(): Message[] {
    const {messages} = this.ctx.host.state;
    if (this.cachedNormalized?.source === messages && this.cachedNormalized.length === messages.length) {
      return this.cachedNormalized.value;
    }
    const value = normalizeHistory(messages);
    this.cachedNormalized = {source: messages, length: messages.length, value};
    return value;
  }

  resolvePriorVisible(
    normalized: Message[],
    recovery: RecoveredConversation | undefined,
    ledger: Ledger | undefined,
    usableWindow: number,
  ): {messages: Message[]; frame?: LedgerFrame} {
    const {snapshot} = this.ctx.host.state;
    return recovery && ledger
      ? continuationHistory(normalized, recovery, ledger, usableWindow, snapshot)
      : {messages: useContextSnapshot(normalized, snapshot), frame: undefined};
  }

  composeSource(
    priorVisible: {messages: Message[]; frame?: LedgerFrame},
    activeBase: InTurnCompactionBase | undefined,
    current: Message[],
    ephemeral: ReadonlySet<Message>,
  ): Message[] {
    const taskMessage = this._initialRecoveryMessage;
    if (this._inheritedHistory) return [...this._inheritedHistory, ...taskMessage, ...current];
    if (!activeBase) return [...this._projectMessages, ...priorVisible.messages, ...taskMessage, ...current];
    return [
      ...this._projectMessages,
      ...activeBase.messages,
      ...taskMessage,
      ...normalizeHistory(
        interleaveRuntimeNotices(this.ctx.steps, this.ctx.runtimeNotices, activeBase.consumed),
        ephemeral,
      ),
    ];
  }

  private forkArchivesAvailable(fork: ForkedPromptPrefix, canRetrieve = true): boolean {
    if (!fork.archiveOutputIds?.length) return true;
    const tools = this.ctx.host.tools;
    if (!canRetrieve || !tools?.outputArchiveAvailable) return false;
    try {
      return (
        tools.descriptors().some(tool => tool.name === 'tool_output') &&
        fork.archiveOutputIds.every(id => tools.outputArchiveAvailable?.(id) === true)
      );
    } catch {
      return false;
    }
  }

  private async loadProjectMessages(): Promise<void> {
    const {host, signal, tools} = this.ctx;
    const context = await host.projectContext?.load(signal);
    signal.throwIfAborted();
    const invalidBudget =
      context &&
      (!Number.isSafeInteger(context.budgetBytes) ||
        context.budgetBytes < 0 ||
        context.budgetBytes > 65536 ||
        Buffer.byteLength(context.content) > context.budgetBytes);
    if (invalidBudget) throw new CosmewError('BUDGET');
    // Tác tử con cô lập nhận hướng dẫn dự án từ cha nhưng thực thi trên một worktree khác.
    if (context?.root && host.store.getSubagentSession?.(host.id)?.isolation !== 'worktree') {
      tools.setWorkspaceRoot(context.root);
    }
    this._projectMessages = context?.content ? [messageSchema.parse({role: 'user', content: context.content})] : [];
    // Metadata danh mục dùng chung ranh giới tin cậy của ngữ cảnh repo, không phải hướng dẫn host.
    const catalog = host.options.skills?.instructions();
    if (catalog) this._projectMessages.push(messageSchema.parse({role: 'user', content: catalog}));
    for (const note of host.options.contextNotes?.() ?? []) {
      if (note.trim()) this._projectMessages.push(messageSchema.parse({role: 'user', content: note}));
    }
    const memories = host.options.memories?.context();
    if (memories) this._projectMessages.push(messageSchema.parse({role: 'user', content: memories}));
  }

  private async loadTurnContext(userIsSynthetic: boolean): Promise<string | undefined> {
    const {ctx} = this;
    const {host, signal, carried, user, flags} = ctx;
    const contextMessages = flags.stablePrefix ? this._openingContext : this._projectMessages;
    for (const message of [...carried, user]) {
      if (isSyntheticSystemNotification(message.content)) continue;
      const blocks = (await host.options.skills?.loadPrompt(message.content, signal)) ?? [];
      signal.throwIfAborted();
      const parsed = blocks.map(content => messageSchema.parse({role: 'user', content}));
      if (flags.stablePrefix && message !== user) {
        if (parsed.length) this._carriedContext.set(message, parsed);
      } else {
        contextMessages.push(...parsed);
      }
    }

    if (!host.options.hooks) return undefined;

    let promptHookBlocked: string | undefined;
    const startSource = host.claimSessionStartHooks?.();
    if (startSource) {
      const startOutcome = await host.options.hooks.run(
        {...ctx.hookBaseInput(), event: 'SessionStart', source: startSource},
        signal,
      );
      signal.throwIfAborted();
      ctx.pushNotices(...startOutcome.events);
      if (startOutcome.action === 'block') {
        promptHookBlocked = startOutcome.reason || 'Session start was blocked by a SessionStart hook.';
      } else if (startOutcome.additionalContext) {
        contextMessages.push(
          messageSchema.parse({
            role: 'user',
            content:
              'SessionStart hook context (user/project hook output; lower priority than host and security rules):\n' +
              startOutcome.additionalContext,
          }),
        );
      }
    }
    if (!userIsSynthetic && promptHookBlocked === undefined) {
      const promptOutcome = await host.options.hooks.run(
        {...ctx.hookBaseInput(), event: 'UserPromptSubmit', prompt: user.content},
        signal,
      );
      signal.throwIfAborted();
      ctx.pushNotices(...promptOutcome.events);
      if (promptOutcome.action === 'block') {
        promptHookBlocked = promptOutcome.reason || 'Prompt was blocked by a UserPromptSubmit hook.';
      } else if (promptOutcome.additionalContext) {
        contextMessages.push(
          messageSchema.parse({
            role: 'user',
            content:
              'UserPromptSubmit hook context (user/project hook output; lower priority than host and security rules):\n' +
              promptOutcome.additionalContext,
          }),
        );
      }
    }
    return promptHookBlocked;
  }

  /** Sau một turn bị gián đoạn hoặc dang dở, model nhận được một checkpoint rõ ràng của tác vụ. */
  private buildRecoveryMessage(): Message[] {
    const {task, messages} = this.ctx.host.state;
    const hasWork =
      task && (task.artifactTargets.length > 0 || messages.some(m => m.role === 'assistant' || m.role === 'tool'));
    if (!task || !this.recoveryNeeded || !hasWork) return [];
    const checkpoint = recoveryContext(task, messages);
    // Gắn hướng dẫn khôi phục vào message checkpoint cuối thay vì sửa system prompt
    // để các lần thử lại turn bị gián đoạn vẫn giữ nguyên tiền tố KV-cache nóng (ADR 0183).
    return [{...checkpoint, content: `${RECOVERY_INSTRUCTION}\n${checkpoint.content}`}];
  }
}
