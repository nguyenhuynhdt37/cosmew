import {
  desktopNotificationSchema,
  emptyImageModelStatus,
  emptyVoiceStatus,
  emptyWebSearchStatus,
  type AppearanceConfig,
  type BackgroundTask,
  type GoalView,
  type ModelInfo,
  type ScheduledJobView,
  type SessionInterventionStats,
  type SubagentSummaryView,
} from '@cosmew/contracts';
import type {CosmewClient} from '../../client';
import {parseSlashCommand} from '../../commands/parser';
import type {EditorMode, ReactiveAgentEvent} from '../../domains/types/client-types';
import type {RemoteBackendMessage, RemoteEventChannel, RemoteStateSnapshot} from '../protocol';
import {decodeWireValue} from '../wire-codec';
import type {SubscriptionChannel} from './types';

const emptySessionInterventions = (): SessionInterventionStats => ({rejected: 0, cancelled: 0, reverted: 0});

/** Quản lý cache snapshot trạng thái từ xa, theo dõi phiên bản, listener snapshot và các kênh sự kiện. */
export class RemoteSnapshotCache {
  snapshot!: RemoteStateSnapshot;
  private publishedReactiveEvent!: ReactiveAgentEvent;
  private revision = 0;
  private readonly frozenSnapshots = new WeakSet<object>();
  private readonly channelListeners = new Map<SubscriptionChannel, Set<(...args: any[]) => void>>();
  private readonly snapshotListeners = new Set<(fields: ReadonlySet<keyof RemoteStateSnapshot>) => void>();

  constructor(private readonly immutableSnapshotReads = false) {}

  init(revision: number, snapshot: RemoteStateSnapshot): void {
    this.revision = revision;
    this.snapshot = {
      ...snapshot,
      imageModelStatus: snapshot.imageModelStatus ?? emptyImageModelStatus(),
      webSearchStatus: snapshot.webSearchStatus ?? emptyWebSearchStatus(),
      voiceStatus: snapshot.voiceStatus ?? emptyVoiceStatus(),
      sessionInterventions: snapshot.sessionInterventions ?? emptySessionInterventions(),
    };
    this.publishedReactiveEvent = snapshot.currentReactiveEvent;
  }

  snapshotRevision(): number {
    return this.revision;
  }

  snapshotValue<T>(value: T): T {
    if (!value || typeof value !== 'object') return value;
    if (!this.immutableSnapshotReads) return structuredClone(value);
    const freeze = (part: unknown): void => {
      if (!part || typeof part !== 'object' || this.frozenSnapshots.has(part)) return;
      this.frozenSnapshots.add(part);
      for (const child of Object.values(part)) freeze(child);
      Object.freeze(part);
    };
    freeze(value);
    return value;
  }

  readField<K extends keyof RemoteStateSnapshot>(key: K): RemoteStateSnapshot[K] {
    return this.snapshotValue(this.snapshot[key]);
  }

  onSnapshotChanged(listener: (fields: ReadonlySet<keyof RemoteStateSnapshot>) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  subscribeChannel(channel: SubscriptionChannel, listener: (...args: any[]) => void): () => void {
    let listeners = this.channelListeners.get(channel);
    if (!listeners) {
      listeners = new Set();
      this.channelListeners.set(channel, listeners);
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  clearSnapshotListeners(): void {
    this.snapshotListeners.clear();
  }

  clearAllListeners(): void {
    this.channelListeners.clear();
    this.snapshotListeners.clear();
  }

  isForegroundActive(): boolean {
    const phase = this.snapshot.statusDefault?.phase;
    return Boolean(
      this.snapshot.isSending || (phase !== undefined && phase !== 'idle' && phase !== 'done' && phase !== 'error'),
    );
  }

  updateBackgroundCurrentTask(next: BackgroundTask | undefined): BackgroundTask | undefined {
    if (!Bun.deepEquals(this.snapshot.backgroundCurrentTask, next, true)) {
      this.snapshot.backgroundCurrentTask = next;
      this.notifySnapshotListeners(new Set(['backgroundCurrentTask']));
    }
    return next ? this.snapshotValue(next) : undefined;
  }

  applySnapshotMessage(message: Extract<RemoteBackendMessage, {type: 'snapshot'}>): void {
    if (message.revision <= this.revision) return;
    this.revision = message.revision;
    const next = decodeWireValue(message.state) as Partial<RemoteStateSnapshot>;
    const changed = new Set<keyof RemoteStateSnapshot>();
    const update = <K extends keyof RemoteStateSnapshot>(key: K) => {
      const rawValue = next[key] as RemoteStateSnapshot[K];
      const value =
        key === 'sessionInterventions' && rawValue === undefined
          ? (emptySessionInterventions() as RemoteStateSnapshot[K])
          : rawValue;
      if (Bun.deepEquals(this.snapshot[key], value, true)) return;
      this.snapshot[key] = value;
      changed.add(key);
    };
    for (const key of Object.keys(next) as (keyof RemoteStateSnapshot)[]) update(key);
    // Sự kiện cập nhật pha trực tiếp trước khi snapshot phát ra cho các observer trạng thái.
    if (next.currentReactiveEvent && !Bun.deepEquals(this.publishedReactiveEvent, next.currentReactiveEvent, true)) {
      this.publishedReactiveEvent = next.currentReactiveEvent;
      changed.add('currentReactiveEvent');
    }
    if (
      !Object.hasOwn(next, 'backgroundCurrentTask') &&
      this.snapshot.backgroundCurrentTask !== undefined &&
      !this.isForegroundActive()
    ) {
      this.snapshot.backgroundCurrentTask = undefined;
      changed.add('backgroundCurrentTask');
    }
    if (changed.size === 0) return;
    this.notifySnapshotListeners(changed);
  }

  handleEventMessage(message: Extract<RemoteBackendMessage, {type: 'event'}>): void {
    if ('event' in message) {
      if (message.event?.type !== 'notification') return;
      const parsed = desktopNotificationSchema.safeParse(message.event.notification);
      if (parsed.success) this.emitChannel('desktop.notification', [parsed.data, true]);
    } else {
      this.dispatchEvent(message.channel, decodeWireValue(message.payload));
    }
  }

  private notifySnapshotListeners(changed: ReadonlySet<keyof RemoteStateSnapshot>): void {
    for (const listener of this.snapshotListeners) {
      try {
        listener(changed);
      } catch {
        /* Observer phía UI không được làm gián đoạn việc gửi nhận IPC. */
      }
    }
  }

  private emitChannel(channel: SubscriptionChannel, args?: [payload: unknown, clone?: boolean]): void {
    const listeners = this.channelListeners.get(channel);
    if (!listeners?.size) return;
    for (const listener of [...listeners]) {
      try {
        if (args) listener(args[1] ? structuredClone(args[0]) : args[0]);
        else listener();
      } catch {
        // Cô lập lỗi của observer.
      }
    }
  }

  private dispatchEvent(channel: RemoteEventChannel, payload: unknown): void {
    if (channel === 'reactive') {
      const event = payload as ReactiveAgentEvent;
      if (this.snapshot) {
        this.snapshot.currentReactiveEvent = event;
        if (this.snapshot.statusDefault.phase !== event.kind)
          this.snapshot.statusDefault = {...this.snapshot.statusDefault, phase: event.kind};
        if (this.snapshot.statusProject.phase !== event.kind)
          this.snapshot.statusProject = {...this.snapshot.statusProject, phase: event.kind};
      }
      this.emitChannel(channel, [event]);
      return;
    }
    if (channel === 'editor.mode') {
      if (this.snapshot) this.snapshot.editorMode = payload as EditorMode;
      this.emitChannel(channel);
      return;
    }
    if (channel === 'background.task') {
      const event = payload as {type?: string; task?: BackgroundTask};
      if (
        event?.type === 'task.finished' &&
        this.snapshot?.backgroundCurrentTask &&
        event.task?.id === this.snapshot.backgroundCurrentTask.id
      ) {
        this.snapshot.backgroundCurrentTask = undefined;
        this.notifySnapshotListeners(new Set(['backgroundCurrentTask']));
      }
    }
    this.emitChannel(channel, [payload, channel === 'goal']);
  }

  // ---- Getter snapshot tuỳ chỉnh ----
  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    return this.snapshot.appearanceSources[key] ?? 'default';
  }

  getAppearance(projectScoped = true): AppearanceConfig {
    return this.snapshotValue(projectScoped ? this.snapshot.appearanceProject : this.snapshot.appearanceGlobal);
  }

  lessons(): ReturnType<CosmewClient['lessons']> {
    return this.snapshotValue(this.snapshot.lessons ?? []);
  }

  skillForCommand(input: string) {
    const name = /^\/([a-zA-Z0-9][a-zA-Z0-9_:-]{0,63})(?:\s|$)/.exec(input.trim())?.[1];
    return name ? this.snapshot.skills.skills.find(skill => skill.name === name) : undefined;
  }

  isSkillCommand(input: string): boolean {
    if (parseSlashCommand(input).definition) return false;
    const skill = this.skillForCommand(input);
    return !!skill && skill.visibility !== 'off';
  }

  scheduledJobs(sessionId?: string): ScheduledJobView[] {
    if (sessionId && sessionId !== this.snapshot.activeSession?.id) {
      return this.snapshot.scheduledJobs.filter(job => job.sessionId === sessionId);
    }
    return this.snapshotValue(this.snapshot.scheduledJobs);
  }

  goal(sessionId = this.snapshot.activeSession?.id): GoalView | null {
    const goal = this.snapshot.goal;
    return goal && goal.sessionId === sessionId ? this.snapshotValue(goal) : null;
  }

  isMcpPromptCommand(raw: string): boolean {
    const match = /^\/(mcp__[A-Za-z0-9_-]{1,32}__[A-Za-z0-9_-]{1,64})(?:\s+([\s\S]*))?$/.exec(raw.trim());
    if (!match) return false;
    return this.snapshot.mcpPrompts.some(prompt => prompt.qualifiedName === match[1]);
  }

  subagents(sessionId?: string): SubagentSummaryView[] {
    if (sessionId && sessionId !== this.snapshot.activeSession?.id) return [];
    return this.snapshotValue(this.snapshot.subagents);
  }

  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    const found = this.snapshot.subagents.find(item => item.id === agentId);
    return found ? this.snapshotValue(found) : undefined;
  }

  backgroundTasks(sessionId?: string): BackgroundTask[] {
    if (sessionId && sessionId !== this.snapshot.activeSession?.id) return [];
    return this.snapshotValue(this.snapshot.backgroundTasks);
  }

  status(projectScoped = false): ReturnType<CosmewClient['status']> {
    return this.snapshotValue(projectScoped ? this.snapshot.statusProject : this.snapshot.statusDefault);
  }

  recentModels(): ReturnType<CosmewClient['recentModels']> {
    return this.snapshotValue(this.snapshot.recentModels ?? []);
  }

  cachedModels(accountId?: string): ModelInfo[] {
    const list = accountId ? (this.snapshot.cachedModelsByAccount[accountId] ?? []) : this.snapshot.defaultCachedModels;
    return this.snapshotValue(list);
  }

  context(draft = ''): ReturnType<CosmewClient['context']> {
    const base = this.snapshotValue(this.snapshot.context);
    const trimmed = draft.trim();
    if (!trimmed || /^[\/!]/.test(trimmed)) return base;
    const extraTokens = Math.ceil(Buffer.byteLength(trimmed, 'utf8') / 4) + 16;
    const estimateTokens = base.estimateTokens + extraTokens;
    return {
      ...base,
      estimateTokens,
      estimatedPercent: base.limitTokens ? Math.round((estimateTokens / base.limitTokens) * 1000) / 10 : null,
      measuredCurrentHistory: false,
      messages: base.messages + 1,
    };
  }
}
