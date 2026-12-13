import {
  CosmewError,
  desktopNotificationSchema,
  type AppearanceConfig,
  type BackgroundTask,
  type GoalView,
  type ModelEvent,
  type ModelInfo,
  type PendingQuestion,
  type PermissionPromptRequest,
  type PermissionResolutionScope,
  type PlanApprovalResolution,
  type PlanProposal,
  type ScheduledJobView,
  type SubagentSummaryView,
  type UserAnswers,
} from '@cosmew/contracts';
import {parseSlashCommand} from '../commands';
import type {CosmewClient, EditorMode, FutrynClient, ReactiveAgentEvent} from '../client';
import {
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteBackendError,
  UnsupportedRemoteError,
  decodeWireValue,
  deserializeError,
  encodeWireValue,
  serializeError,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
  type RemoteEventChannel,
  type RemoteStateSnapshot,
  type WireValue,
} from './protocol';
import {COSMEW_CLIENT_SURFACE, type CosmewClientMethodName, type RemoteSurfaceEntry} from './surface';

export interface RemoteUiHandlers {
  /** Reverse-RPC handler for backend permission prompts; return a decision or `'dismiss'`. */
  onPermissionPrompt?: (
    request: PermissionPromptRequest,
  ) => Promise<PermissionResolutionScope | 'dismiss'> | PermissionResolutionScope | 'dismiss';
  /** Reverse-RPC handler for backend `askUser` prompts; return answers or `null` to dismiss. */
  onQuestionPrompt?: (request: PendingQuestion) => Promise<UserAnswers | null> | UserAnswers | null;
  /** Reverse-RPC handler for backend `proposePlan` prompts. */
  onPlanApproval?: (proposal: PlanProposal) => Promise<PlanApprovalResolution> | PlanApprovalResolution;
}

/** Local subscription controls. Only `signal` can cancel the backend turn. */
export interface RemoteStreamOptions {
  signal?: AbortSignal;
  detachSignal?: AbortSignal;
  cancelOnReturn?: boolean;
}

export interface RemoteCosmewClientOptions {
  restartWhenIdle?: boolean;
  handshakeTimeoutMs?: number;
  /** UI-only immutable reads reuse a decoded snapshot until the backend replaces it.
   * Default getters retain defensive-copy semantics for other SDK consumers. */
  immutableSnapshotReads?: boolean;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

interface StreamQueue {
  items: ModelEvent[];
  waiters: ((result: IteratorResult<ModelEvent>) => void)[];
  rejectWaiters: ((error: Error) => void)[];
  ended: boolean;
  error: Error | null;
  cleanup: () => void;
}

type SubscriptionChannel = RemoteEventChannel | 'desktop.notification';

const SUBSCRIPTION_CHANNELS: Partial<Record<CosmewClientMethodName, SubscriptionChannel>> = {
  onReactiveEvent: 'reactive',
  onInteractionEvent: 'interaction',
  onPlanProposed: 'plan.proposed',
  onSubagentNotice: 'subagent.notice',
  onBackgroundTaskEvent: 'background.task',
  onHookRan: 'hook.ran',
  observeScheduledJobs: 'scheduled.job',
  observeGoal: 'goal',
  subscribeEditorMode: 'editor.mode',
  onDesktopNotification: 'desktop.notification',
};

const SNAPSHOT_KEY_ALIASES: Partial<Record<CosmewClientMethodName, keyof RemoteStateSnapshot>> = {
  listToolGrants: 'toolGrants',
  listPermissions: 'permissions',
  listPendingPermissions: 'pendingPermissions',
  loadCustomThemes: 'customThemes',
  listPendingQuestions: 'pendingQuestions',
  listIntegrations: 'integrations',
  listProviders: 'providers',
  listProviderPresets: 'providerPresets',
  listAccounts: 'accounts',
  listSessions: 'sessions',
  listAllSessions: 'allSessions',
};

export interface RemoteCosmewClient extends Omit<CosmewClient, 'sendMessage'> {}

/**
 * Out-of-process `CosmewClient` talking to the Cosmew backend child process over Bun IPC
 * (ADR 0129 §2.2).
 *
 * - Async methods run as versioned RPC calls (`call` / `result` / `error`).
 * - `sendMessage` streams `ModelEvent`s with `AbortSignal` and `return()` cancellation.
 * - Synchronous getters read the latest backend-pushed `RemoteStateSnapshot`.
 * - Subscriptions forward backend events in arrival order.
 * - Unsupported synchronous mutations/queries throw `UnsupportedRemoteError` (`UNSUPPORTED_REMOTE`)
 *   naming `client.call('<method>', ...)` (or the dedicated async method).
 */
export class RemoteCosmewClient {
  private snapshot!: RemoteStateSnapshot;
  private publishedReactiveEvent!: ReactiveAgentEvent;
  private revision = 0;
  private callSeq = 0;
  private callbackSeq = 0;
  private exited: BackendExitedEvent | null = null;
  private closed = false;
  private shutdownWaiter: (() => void) | null = null;

  private readonly pendingCalls = new Map<string, PendingRpc>();
  private readonly metadataRefreshes = new Map<string, Promise<void> | null>();
  private readonly activeStreams = new Map<string, StreamQueue>();
  private readonly callbacks = new Map<string, (...args: unknown[]) => unknown>();
  private scheduledExecutorCallbackId: string | null = null;
  private goalExecutorCallbackId: string | null = null;
  private readonly reverseControllers = new Map<string, AbortController>();
  private uiHandlers: RemoteUiHandlers = {};

  private readonly channelListeners = new Map<SubscriptionChannel, Set<(...args: any[]) => void>>();
  private readonly snapshotListeners = new Set<(fields: ReadonlySet<keyof RemoteStateSnapshot>) => void>();
  private readonly backendExitedListeners = new Set<(event: BackendExitedEvent) => void>();

  private readonly unsubscribeMessage: () => void;
  private readonly unsubscribeExit: () => void;

  private readonly frozenSnapshots = new WeakSet<object>();
  private snapshotValue<T>(value: T): T {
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

  private constructor(
    private readonly transport: RemoteClientTransport,
    private readonly immutableSnapshotReads = false,
  ) {
    this.unsubscribeMessage = this.transport.onMessage(message => {
      this.handleBackendMessage(message);
    });
    this.unsubscribeExit = this.transport.onExit(event => {
      this.handleBackendExit(event);
    });
  }

  /** Connects to the backend host, verifies protocol version, and receives the initial snapshot. */
  static connect(
    transport: RemoteClientTransport,
    options: RemoteCosmewClientOptions = {},
  ): Promise<RemoteCosmewClient> {
    const client = new RemoteCosmewClient(transport, options.immutableSnapshotReads);
    const timeoutMs = options.handshakeTimeoutMs ?? 15_000;
    return new Promise<RemoteCosmewClient>((resolve, reject) => {
      let settled = false;
      let unsubExit = () => {};
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubMsg();
        unsubExit();
        fn();
      };
      const timer = setTimeout(() => {
        finish(() => {
          client.disposeLocal();
          reject(
            new RemoteBackendError('REMOTE_DISCONNECTED', `Backend IPC handshake timed out after ${timeoutMs}ms.`),
          );
        });
      }, timeoutMs);

      const unsubMsg = transport.onMessage(message => {
        if (message.type === 'hello-ack' || message.type === 'startup-error') {
          if (message.protocolVersion !== REMOTE_IPC_PROTOCOL_VERSION) {
            finish(() => {
              client.disposeLocal();
              reject(
                new RemoteBackendError(
                  'PROTOCOL_MISMATCH',
                  `IPC protocol version mismatch: expected ${REMOTE_IPC_PROTOCOL_VERSION}, got ${message.protocolVersion}.`,
                ),
              );
            });
            return;
          }
          if (message.type === 'startup-error') {
            finish(() => {
              client.disposeLocal();
              reject(deserializeError(message.error));
            });
            return;
          }
          client.revision = message.revision;
          client.snapshot = decodeWireValue(message.state) as RemoteStateSnapshot;
          client.publishedReactiveEvent = client.snapshot.currentReactiveEvent;
          finish(() => resolve(client satisfies CosmewClient));
        } else if (message.type === 'hello-error') {
          finish(() => {
            client.disposeLocal();
            reject(new RemoteBackendError('PROTOCOL_MISMATCH', message.message));
          });
        }
      });

      const detachExit = transport.onExit(event => {
        finish(() => {
          client.disposeLocal();
          reject(
            new RemoteBackendError(
              'BACKEND_EXITED',
              event.reason || 'Backend process exited before completing IPC handshake.',
              event.exitCode,
              event.signalCode,
            ),
          );
        });
      });
      if (settled) {
        detachExit();
        return;
      }
      unsubExit = detachExit;

      try {
        transport.send({
          type: 'hello',
          protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
          ...(options.restartWhenIdle ? {restartWhenIdle: true} : {}),
        });
      } catch (error) {
        finish(() => {
          client.disposeLocal();
          reject(
            error instanceof Error ? error : new RemoteBackendError('REMOTE_DISCONNECTED', 'Failed to send IPC hello.'),
          );
        });
      }
    });
  }

  /** Observe a new revision and the snapshot fields whose values changed. */
  onSnapshotChanged(listener: (fields: ReadonlySet<keyof RemoteStateSnapshot>) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  /** Monotonic snapshot revision received from the backend. */
  snapshotRevision(): number {
    return this.revision;
  }

  /** Report a terminal focus transition to the host. */
  reportFocus(focused: boolean): void {
    if (this.closed || this.exited) return;
    try {
      this.transport.send({type: 'client-focus', focused});
    } catch {
      // The backend exit handler owns disconnect cleanup.
    }
  }

  /** Registers reverse-RPC UI handlers for backend permission/question/plan prompts. */
  setUiHandlers(handlers: RemoteUiHandlers): void {
    this.uiHandlers = {...handlers};
    if (this.closed || this.exited) return;
    try {
      this.transport.send({
        type: 'set-ui-handlers',
        permission: typeof handlers.onPermissionPrompt === 'function',
        question: typeof handlers.onQuestionPrompt === 'function',
        plan: typeof handlers.onPlanApproval === 'function',
      });
    } catch {
      // Transport may already be closing during teardown.
    }
  }

  /** Subscribes to `backend.exited` notifications emitted when the backend child process exits or crashes. */
  onBackendExited(listener: (event: BackendExitedEvent) => void): () => void {
    this.backendExitedListeners.add(listener);
    if (this.exited) {
      try {
        listener(this.exited);
      } catch {
        // Ignore listener errors.
      }
    }
    return () => this.backendExitedListeners.delete(listener);
  }

  /** Close this connection while leaving backend work owned by the host. */
  detach(): void {
    if (this.closed) return;
    this.closed = true;
    this.handleBackendExit({exitCode: null, signalCode: null, reason: 'UI detached.'});
    this.disposeLocal();
    this.transport.close();
  }

  /** Gracefully flushes backend persistence and closes the IPC channel. */
  async shutdown(timeoutMs = 5_000): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (!this.exited) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          this.shutdownWaiter = null;
          resolve();
        }, timeoutMs);
        this.shutdownWaiter = () => {
          clearTimeout(timer);
          this.shutdownWaiter = null;
          resolve();
        };
        try {
          this.transport.send({type: 'shutdown', timeoutMs});
        } catch {
          clearTimeout(timer);
          this.shutdownWaiter = null;
          resolve();
        }
      });
    }
    this.disposeLocal();
    this.transport.close();
  }

  /**
   * Type-safe asynchronous RPC escape hatch for invoking any RPC-callable `FutrynClient` method
   * (including synchronous mutations and backend queries that throw `UNSUPPORTED_REMOTE` when called synchronously).
   */
  call<K extends CosmewClientMethodName>(
    method: K,
    ...args: Parameters<FutrynClient[K]>
  ): Promise<Awaited<ReturnType<FutrynClient[K]>>> {
    return this.invokeRpc(method, args) as Promise<Awaited<ReturnType<FutrynClient[K]>>>;
  }

  private rejectActiveStreams(error: Error): void {
    for (const stream of this.activeStreams.values()) {
      stream.cleanup();
      stream.ended = true;
      stream.error = error;
      while (stream.rejectWaiters.length) {
        stream.rejectWaiters.shift()!(error);
      }
      stream.waiters.length = 0;
    }
    this.activeStreams.clear();
  }

  private disposeLocal(): void {
    this.unsubscribeMessage();
    this.unsubscribeExit();
    const error = this.exitError();
    for (const pending of this.pendingCalls.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pendingCalls.clear();
    this.rejectActiveStreams(error);
    this.metadataRefreshes.clear();
    this.callbacks.clear();
    this.scheduledExecutorCallbackId = null;
    this.goalExecutorCallbackId = null;
    this.abortReverseCalls();
    this.channelListeners.clear();
    this.snapshotListeners.clear();
    this.backendExitedListeners.clear();
  }

  private abortReverseCalls(): void {
    for (const controller of this.reverseControllers.values()) controller.abort();
    this.reverseControllers.clear();
  }

  private exitError(): RemoteBackendError {
    const info = this.exited;
    return new RemoteBackendError(
      'BACKEND_EXITED',
      info
        ? `Cosmew backend exited (code=${info.exitCode ?? 'null'}, signal=${info.signalCode ?? 'null'}): ${info.reason}`
        : 'Cosmew backend connection is closed.',
      info?.exitCode ?? null,
      info?.signalCode ?? null,
    );
  }

  private handleBackendExit(event: BackendExitedEvent): void {
    if (this.exited) return;
    this.exited = event;
    const error = this.exitError();
    if (this.shutdownWaiter) this.shutdownWaiter();

    for (const [, pending] of this.pendingCalls) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pendingCalls.clear();

    this.rejectActiveStreams(error);
    this.metadataRefreshes.clear();
    this.callbacks.clear();
    this.scheduledExecutorCallbackId = null;
    this.goalExecutorCallbackId = null;
    this.abortReverseCalls();
    this.snapshotListeners.clear();

    for (const listener of this.backendExitedListeners) {
      try {
        listener(event);
      } catch {
        // Observer errors must not break exit propagation.
      }
    }
  }

  private handleBackendMessage(message: RemoteBackendMessage): void {
    switch (message.type) {
      case 'hello-ack':
      case 'hello-error':
      case 'startup-error':
        return;
      case 'shutdown-ack': {
        this.shutdownWaiter?.();
        return;
      }
      case 'snapshot': {
        if (message.revision > this.revision) {
          this.revision = message.revision;
          const next = decodeWireValue(message.state) as Partial<RemoteStateSnapshot>;
          const changed = new Set<keyof RemoteStateSnapshot>();
          const update = <K extends keyof RemoteStateSnapshot>(key: K) => {
            const value = next[key] as RemoteStateSnapshot[K];
            if (Bun.deepEquals(this.snapshot[key], value, true)) return;
            this.snapshot[key] = value;
            changed.add(key);
          };
          for (const key of Object.keys(next) as (keyof RemoteStateSnapshot)[]) update(key);
          // Events update the live phase before the snapshot publishes it to state observers.
          if (
            next.currentReactiveEvent &&
            !Bun.deepEquals(this.publishedReactiveEvent, next.currentReactiveEvent, true)
          ) {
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
        return;
      }
      case 'result': {
        const pending = this.pendingCalls.get(message.id);
        if (!pending) return;
        this.pendingCalls.delete(message.id);
        pending.cleanup();
        pending.resolve(decodeWireValue(message.value));
        return;
      }
      case 'error': {
        const pending = this.pendingCalls.get(message.id);
        if (!pending) return;
        this.pendingCalls.delete(message.id);
        pending.cleanup();
        pending.reject(deserializeError(message.error));
        return;
      }
      case 'stream-item': {
        const stream = this.activeStreams.get(message.id);
        if (!stream || stream.ended) return;
        const item = decodeWireValue(message.value) as ModelEvent;
        const waiter = stream.waiters.shift();
        if (waiter) {
          stream.rejectWaiters.shift();
          waiter({value: item, done: false});
        } else {
          stream.items.push(item);
        }
        return;
      }
      case 'stream-end': {
        const stream = this.activeStreams.get(message.id);
        if (!stream) return;
        this.activeStreams.delete(message.id);
        stream.cleanup();
        stream.ended = true;
        while (stream.waiters.length) {
          stream.rejectWaiters.shift();
          stream.waiters.shift()!({value: undefined as unknown as ModelEvent, done: true});
        }
        return;
      }
      case 'stream-error': {
        const stream = this.activeStreams.get(message.id);
        if (!stream) return;
        this.activeStreams.delete(message.id);
        stream.cleanup();
        stream.ended = true;
        const err = deserializeError(message.error);
        stream.error = err;
        while (stream.rejectWaiters.length) {
          stream.waiters.shift();
          stream.rejectWaiters.shift()!(err);
        }
        return;
      }
      case 'event': {
        if ('event' in message) {
          if (message.event?.type !== 'notification') return;
          const parsed = desktopNotificationSchema.safeParse(message.event.notification);
          if (parsed.success) this.emitChannel('desktop.notification', parsed.data, true);
        } else {
          this.dispatchEvent(message.channel, decodeWireValue(message.payload));
        }
        return;
      }
      case 'reverse-call': {
        void this.handleReverseCall(message);
        return;
      }
      case 'reverse-cancel':
        this.reverseControllers.get(message.id)?.abort();
        return;
    }
  }

  private isForegroundActive(): boolean {
    const phase = this.snapshot.statusDefault?.phase;
    return Boolean(
      this.snapshot.isSending || (phase !== undefined && phase !== 'idle' && phase !== 'done' && phase !== 'error'),
    );
  }

  private notifySnapshotListeners(changed: ReadonlySet<keyof RemoteStateSnapshot>): void {
    for (const listener of this.snapshotListeners) {
      try {
        listener(changed);
      } catch {
        /* UI observers cannot interrupt IPC delivery. */
      }
    }
  }

  private subscribeChannel(channel: SubscriptionChannel, listener: (...args: any[]) => void): () => void {
    let listeners = this.channelListeners.get(channel);
    if (!listeners) {
      listeners = new Set();
      this.channelListeners.set(channel, listeners);
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  private emitChannel(channel: SubscriptionChannel, payload?: unknown, clone = false): void {
    const listeners = this.channelListeners.get(channel);
    if (!listeners?.size) return;
    const hasPayload = arguments.length >= 2;
    for (const listener of [...listeners]) {
      try {
        if (hasPayload) listener(clone ? structuredClone(payload) : payload);
        else listener();
      } catch {
        // Isolate observer errors.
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
      this.emitChannel(channel, event);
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
    this.emitChannel(channel, payload, channel === 'goal');
  }

  private async handleReverseCall(message: Extract<RemoteBackendMessage, {type: 'reverse-call'}>): Promise<void> {
    try {
      const args = message.args.map(arg =>
        decodeWireValue(arg, {
          onSignal: () => {
            const controller = this.reverseControllers.get(message.id) ?? new AbortController();
            this.reverseControllers.set(message.id, controller);
            return controller.signal;
          },
        }),
      );
      let value: unknown;
      if (message.target === 'ui.permissionPrompt') {
        if (!this.uiHandlers.onPermissionPrompt) throw new CosmewError('UNSUPPORTED');
        value = await this.uiHandlers.onPermissionPrompt(args[0] as PermissionPromptRequest);
      } else if (message.target === 'ui.questionPrompt') {
        if (!this.uiHandlers.onQuestionPrompt) throw new CosmewError('UNSUPPORTED');
        value = await this.uiHandlers.onQuestionPrompt(args[0] as PendingQuestion);
      } else if (message.target === 'ui.planApproval') {
        if (!this.uiHandlers.onPlanApproval) throw new CosmewError('UNSUPPORTED');
        value = await this.uiHandlers.onPlanApproval(args[0] as PlanProposal);
      } else {
        const fn = this.callbacks.get(message.target);
        if (!fn) throw new CosmewError('NOT_FOUND');
        value = await fn(...args);
      }
      if (!this.closed && !this.exited) {
        try {
          this.transport.send({type: 'reverse-result', id: message.id, value: encodeWireValue(value)});
        } catch {
          // Transport may already be closing during teardown.
        }
      }
    } catch (error) {
      if (!this.closed && !this.exited) {
        try {
          this.transport.send({type: 'reverse-error', id: message.id, error: serializeError(error)});
        } catch {
          // Transport may already be closing during teardown.
        }
      }
    } finally {
      this.reverseControllers.delete(message.id);
    }
  }

  private invokeRpc(method: string, args: unknown[]): Promise<unknown> {
    if (this.closed || this.exited) return Promise.reject(this.exitError());

    const id = `call-${++this.callSeq}`;
    const cleanups: (() => void)[] = [];
    const registeredCallbacks: string[] = [];
    let abortedBeforeSend = false;

    const wireArgs: WireValue[] = args.map(arg =>
      encodeWireValue(arg, {
        onSignal: signal => {
          if (signal.aborted) abortedBeforeSend = true;
          const onAbort = () => {
            if (!this.closed && !this.exited) {
              this.transport.send({type: 'cancel', id});
            }
          };
          signal.addEventListener('abort', onAbort, {once: true});
          cleanups.push(() => signal.removeEventListener('abort', onAbort));
          return id;
        },
        onCallback: fn => {
          const cbId = `cb-${++this.callbackSeq}`;
          this.callbacks.set(cbId, fn);
          registeredCallbacks.push(cbId);
          return cbId;
        },
      }),
    );

    const cleanup = () => {
      for (const fn of cleanups) fn();
      cleanups.length = 0;
      for (const cbId of registeredCallbacks) this.callbacks.delete(cbId);
      registeredCallbacks.length = 0;
    };

    return new Promise((resolve, reject) => {
      this.pendingCalls.set(id, {resolve, reject, cleanup});
      try {
        this.transport.send({type: 'call', id, method, args: wireArgs});
        if (abortedBeforeSend) {
          this.transport.send({type: 'cancel', id});
        }
      } catch (error) {
        this.pendingCalls.delete(id);
        cleanup();
        reject(error instanceof Error ? error : this.exitError());
      }
    });
  }

  private unsupported(method: CosmewClientMethodName): never {
    const entry = COSMEW_CLIENT_SURFACE[method];
    throw new UnsupportedRemoteError(method, entry.asyncAlternative ?? `client.call('${method}', ...args)`);
  }

  // ============================================================================
  // Custom snapshot getters, RPCs & reverse-RPC executors
  // (Remaining pure snapshot, rpc, subscription & unsupported-remote methods are
  // installed onto RemoteCosmewClient.prototype from COSMEW_CLIENT_SURFACE.)
  // ============================================================================

  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    return this.snapshot.appearanceSources[key] ?? 'default';
  }
  getAppearance(projectScoped = true): AppearanceConfig {
    return this.snapshotValue(projectScoped ? this.snapshot.appearanceProject : this.snapshot.appearanceGlobal);
  }
  lessons(): ReturnType<FutrynClient['lessons']> {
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
    if (sessionId && sessionId !== this.snapshot.activeSession?.id) {
      return [];
    }
    return this.snapshotValue(this.snapshot.subagents);
  }
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    const found = this.snapshot.subagents.find(item => item.id === agentId);
    return found ? this.snapshotValue(found) : undefined;
  }
  backgroundTasks(sessionId?: string): BackgroundTask[] {
    if (sessionId && sessionId !== this.snapshot.activeSession?.id) {
      return [];
    }
    return this.snapshotValue(this.snapshot.backgroundTasks);
  }
  async backgroundCurrentTaskAsync(): Promise<BackgroundTask | undefined> {
    if (this.closed || this.exited) return undefined;
    const task = (await this.invokeRpc('backgroundCurrentTask', [])) as BackgroundTask | undefined;
    if (this.closed || this.exited) return task ?? undefined;
    const next = task ?? undefined;
    if (!Bun.deepEquals(this.snapshot.backgroundCurrentTask, next, true)) {
      this.snapshot.backgroundCurrentTask = next;
      this.notifySnapshotListeners(new Set(['backgroundCurrentTask']));
    }
    return next ? this.snapshotValue(next) : undefined;
  }
  backgroundCurrentTask(): BackgroundTask | undefined {
    if (this.closed || this.exited) return undefined;
    if (!this.isForegroundActive()) return undefined;
    void this.backgroundCurrentTaskAsync().catch(() => undefined);
    return this.snapshotValue(this.snapshot.backgroundCurrentTask);
  }
  status(projectScoped = false): ReturnType<FutrynClient['status']> {
    return this.snapshotValue(projectScoped ? this.snapshot.statusProject : this.snapshot.statusDefault);
  }
  recentModels(): ReturnType<FutrynClient['recentModels']> {
    return this.snapshotValue(this.snapshot.recentModels ?? []);
  }
  cachedModels(accountId?: string): ModelInfo[] {
    const list = accountId ? (this.snapshot.cachedModelsByAccount[accountId] ?? []) : this.snapshot.defaultCachedModels;
    return this.snapshotValue(list);
  }
  context(draft = ''): ReturnType<FutrynClient['context']> {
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
  private sendExecutorRegistration(
    method: 'setScheduledTurnExecutor' | 'setGoalTurnExecutor',
    callbackId: string | null,
    args: WireValue[],
    clearField: (expectedId: string) => void,
  ): void {
    const id = `call-${++this.callSeq}`;
    if (callbackId) {
      this.pendingCalls.set(id, {
        resolve: () => {},
        reject: () => {
          this.callbacks.delete(callbackId);
          clearField(callbackId);
        },
        cleanup: () => {},
      });
    }
    try {
      this.transport.send({type: 'call', id, method, args});
    } catch {
      this.pendingCalls.delete(id);
      if (callbackId) {
        this.callbacks.delete(callbackId);
        clearField(callbackId);
      }
    }
  }
  setScheduledTurnExecutor(
    executor:
      | ((job: ScheduledJobView, iteration: number, signal: AbortSignal) => Promise<{text?: string; costUSD?: number}>)
      | undefined,
  ): void {
    if (this.scheduledExecutorCallbackId) {
      this.callbacks.delete(this.scheduledExecutorCallbackId);
      this.scheduledExecutorCallbackId = null;
    }
    if (this.closed || this.exited) return;
    if (executor) {
      const cbId = `sched-${++this.callbackSeq}`;
      this.scheduledExecutorCallbackId = cbId;
      this.callbacks.set(cbId, (job: unknown, iteration: unknown, signal: unknown) =>
        executor(
          job as ScheduledJobView,
          iteration as number,
          signal instanceof AbortSignal ? signal : new AbortController().signal,
        ),
      );
      this.sendExecutorRegistration(
        'setScheduledTurnExecutor',
        cbId,
        [{__cosmewWire: 'callback', callbackId: cbId}],
        expectedId => {
          if (this.scheduledExecutorCallbackId === expectedId) this.scheduledExecutorCallbackId = null;
        },
      );
    } else {
      this.sendExecutorRegistration('setScheduledTurnExecutor', null, [{__cosmewWire: 'undefined'}], () => {});
    }
  }
  setGoalTurnExecutor(executor?: Parameters<FutrynClient['setGoalTurnExecutor']>[0]): void {
    if (this.goalExecutorCallbackId) this.callbacks.delete(this.goalExecutorCallbackId);
    this.goalExecutorCallbackId = null;
    if (this.closed || this.exited) return;
    if (!executor) {
      this.sendExecutorRegistration('setGoalTurnExecutor', null, [], () => {});
      return;
    }
    const callbackId = `goal-${++this.callbackSeq}`;
    this.goalExecutorCallbackId = callbackId;
    this.callbacks.set(callbackId, (prompt, context, signal) =>
      executor(
        prompt as string,
        context as {goal: GoalView; turn: number},
        signal instanceof AbortSignal ? signal : new AbortController().signal,
      ),
    );
    this.sendExecutorRegistration(
      'setGoalTurnExecutor',
      callbackId,
      [{__cosmewWire: 'callback', callbackId}],
      expectedId => {
        if (this.goalExecutorCallbackId === expectedId) this.goalExecutorCallbackId = null;
      },
    );
  }
  refreshModelMetadata(
    options: NonNullable<Parameters<FutrynClient['refreshModelMetadata']>[0]> = {},
  ): ReturnType<FutrynClient['refreshModelMetadata']> {
    if (options.offline) return;
    const {statusDefault, cachedModelsByAccount, defaultCachedModels} = this.snapshot;
    const accountId = options.accountId ?? statusDefault.activeAccount?.id;
    const modelId = options.modelId ?? statusDefault.selection?.modelId;
    if (!accountId || !modelId) return;
    const model = (cachedModelsByAccount[accountId] ?? defaultCachedModels).find(model => model.id === modelId);
    if (!model || model.reasoningEfforts?.length || model.capabilities.reasoning === 'unsupported') return;

    const key = `${accountId}:${modelId}`;
    if (this.metadataRefreshes.has(key)) return this.metadataRefreshes.get(key) ?? undefined;
    const pending = (this.invokeRpc('refreshModelMetadata', [{...options, accountId, modelId}]) as Promise<void>).then(
      () => {
        if (this.metadataRefreshes.get(key) === pending) this.metadataRefreshes.set(key, null);
      },
      error => {
        if (this.metadataRefreshes.get(key) === pending) this.metadataRefreshes.delete(key);
        throw error;
      },
    );
    this.metadataRefreshes.set(key, pending);
    return pending;
  }

  // ============================================================================
  // Streaming method (1 method)
  // ============================================================================

  activeStreamId(): string | null {
    return this.snapshot.activeStreamId ?? null;
  }

  activeStreamPrompt(): string | null {
    return this.snapshot.activeStreamPrompt ?? null;
  }

  attachActiveStream(
    id = this.activeStreamId(),
    options: RemoteStreamOptions = {},
  ): AsyncGenerator<ModelEvent, void, void> {
    return this.readStream(id ? {type: 'stream-attach', id} : undefined, {
      ...options,
      cancelOnReturn: options.cancelOnReturn ?? false,
    });
  }

  sendMessage(
    content: string,
    options: NonNullable<Parameters<FutrynClient['sendMessage']>[1]> & RemoteStreamOptions = {},
  ): AsyncGenerator<ModelEvent, void, void> {
    const id =
      this.snapshot.activeStreamId === undefined ? `stream-${++this.callSeq}` : `stream-${crypto.randomUUID()}`;
    const {signal, detachSignal, cancelOnReturn, ...turnOptions} = options;
    return this.readStream(
      {
        type: 'stream-open',
        id,
        method: 'sendMessage',
        args: [
          encodeWireValue(content),
          encodeWireValue({...turnOptions, ...(signal ? {signal} : {})}, {onSignal: () => id}),
        ],
      },
      {signal, detachSignal, cancelOnReturn},
    );
  }

  private async *readStream(
    request: ({id: string} & RemoteClientMessage) | undefined,
    {signal, detachSignal, cancelOnReturn = true}: RemoteStreamOptions,
  ): AsyncGenerator<ModelEvent, void, void> {
    if (!request || detachSignal?.aborted) return;
    if (this.closed || this.exited) throw this.exitError();
    if (signal?.aborted) {
      if (request.type === 'stream-attach') this.transport.send({type: 'cancel', id: request.id});
      throw new CosmewError('CANCELLED');
    }
    const {id} = request;
    if (this.activeStreams.has(id)) throw new CosmewError('POLICY');

    let released = false;
    const release = (type: 'cancel' | 'stream-detach') => {
      if (released || this.closed || this.exited) return;
      released = true;
      try {
        this.transport.send({type, id});
      } catch {
        // The transport may be closing concurrently.
      }
    };
    const onAbort = () => release('cancel');
    const onDetach = () => {
      release('stream-detach');
      queue.items.length = 0;
      this.handleBackendMessage({type: 'stream-end', id});
    };
    const queue: StreamQueue = {
      items: [],
      waiters: [],
      rejectWaiters: [],
      ended: false,
      error: null,
      cleanup: () => {
        signal?.removeEventListener('abort', onAbort);
        detachSignal?.removeEventListener('abort', onDetach);
      },
    };
    this.activeStreams.set(id, queue);
    signal?.addEventListener('abort', onAbort, {once: true});
    detachSignal?.addEventListener('abort', onDetach, {once: true});

    try {
      this.transport.send(request);
      while (!detachSignal?.aborted) {
        if (queue.items.length > 0) {
          yield queue.items.shift()!;
          continue;
        }
        if (queue.error) throw queue.error;
        if (queue.ended) return;

        const next = await new Promise<IteratorResult<ModelEvent>>((resolve, reject) => {
          queue.waiters.push(resolve);
          queue.rejectWaiters.push(reject);
        });
        if (next.done || detachSignal?.aborted) return;
        yield next.value;
      }
    } finally {
      if (!queue.ended) release(cancelOnReturn ? 'cancel' : 'stream-detach');
      queue.cleanup();
      if (this.activeStreams.get(id) === queue) this.activeStreams.delete(id);
    }
  }

  private static createSurfaceMethod(
    method: CosmewClientMethodName,
    entry: RemoteSurfaceEntry,
  ): (...args: any[]) => unknown {
    switch (entry.category) {
      case 'unsupported-remote':
        return function (this: RemoteCosmewClient) {
          this.unsupported(method);
        };
      case 'rpc':
      case 'reverse-rpc':
        if (!entry.rpcCallable) {
          throw new Error(`Reverse-RPC method ${method} requires a custom implementation on RemoteCosmewClient.`);
        }
        return function (this: RemoteCosmewClient, ...args: unknown[]) {
          return this.invokeRpc(method, args);
        };
      case 'subscription': {
        const channel = SUBSCRIPTION_CHANNELS[method];
        if (!channel) throw new Error(`Missing RemoteEventChannel mapping for subscription method: ${method}`);
        return function (this: RemoteCosmewClient, listener: (...args: any[]) => void) {
          return this.subscribeChannel(channel, listener);
        };
      }
      case 'snapshot': {
        const snapshotKey = SNAPSHOT_KEY_ALIASES[method] ?? (method as keyof RemoteStateSnapshot);
        return function (this: RemoteCosmewClient) {
          return this.snapshotValue(this.snapshot[snapshotKey]);
        };
      }
      case 'stream':
        throw new Error(`Stream method ${method} requires a custom implementation on RemoteCosmewClient.`);
    }
  }

  static {
    const proto = RemoteCosmewClient.prototype as unknown as Record<string, unknown>;
    for (const [method, entry] of Object.entries(COSMEW_CLIENT_SURFACE) as [
      CosmewClientMethodName,
      RemoteSurfaceEntry,
    ][]) {
      if (Object.hasOwn(proto, method)) continue;
      const fn = RemoteCosmewClient.createSurfaceMethod(method, entry);
      Object.defineProperty(fn, 'name', {value: method, configurable: true});
      Object.defineProperty(proto, method, {value: fn, writable: true, configurable: true});
    }
  }
}
