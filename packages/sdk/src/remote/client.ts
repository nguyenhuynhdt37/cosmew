import {
  CosmewError,
  desktopNotificationSchema,
  type DesktopNotificationEvent,
  type Account,
  type AgentTypesReport,
  type AppearanceConfig,
  type Attachment,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type BackgroundTaskStopOptions,
  type BatchRunRequest,
  type BatchRunResult,
  type BatchTaskItemView,
  type CheckpointView,
  type CompactionOutcome,
  type HookRanEvent,
  type HooksSnapshot,
  type Integration,
  type InteractionEvent,
  type McpManagementAction,
  type McpManagementResult,
  type McpManagerSnapshot,
  type McpPromptResolution,
  type McpPromptView,
  type McpServersSnapshot,
  type MemoryInfo,
  type MemoryWrite,
  type Message,
  type ModelEvent,
  type ModelInfo,
  type PartialAppearanceConfig,
  type PendingQuestion,
  type PermissionMode,
  type PermissionPromptRequest,
  type PermissionPromptResolution,
  type PermissionResolutionScope,
  type PermissionRuleEffect,
  type PermissionRuleSet,
  type PermissionSettingsScope,
  type PermissionSettingsSnapshot,
  type PlanApprovalOutcome,
  type PlanApprovalResolution,
  type PlanProposal,
  type PlanState,
  type PluginManagementAction,
  type PluginManagementResult,
  type PluginSnapshot,
  type ProjectContextReport,
  type PromptHistoryEntry,
  type PromptHistoryScope,
  type Provider,
  type ProviderAuthChallenge,
  type ProviderAuthProgress,
  type QueuedInputEntry,
  type RetractQueuedOptions,
  type SandboxDependenciesReport,
  type SandboxSettingsPatch,
  type ScheduledJobEvent,
  type ScheduledJobSpec,
  type ScheduledJobView,
  type GoalEvent,
  type GoalStartSpec,
  type GoalView,
  type Selection,
  type SessionRecord,
  type SessionSummary,
  type SkillsReport,
  type SkillVisibility,
  type SteerOutcome,
  type SubagentNotice,
  type SubagentSummaryView,
  type ThemeManifest,
  type ToolResult,
  type TurnBudget,
  type Usage,
  type UserAnswers,
  type UserInputOutcome,
  type UserQuestion,
  type WorkspaceDiffFile,
  type WorkspaceDiffOptions,
  type WorkspaceDiffReport,
} from '@cosmew/contracts';
import {parseSlashCommand} from '../commands';
import type {AccountLimits} from '../limits';
import type {
  AccountVerification,
  VerifyAccountOptions,
  AgentMode,
  BackendCapabilitiesReport,
  ConnectAccountInput,
  CosmewClient,
  EditorMode,
  FetchCustomModelsInput,
  FutrynClient,
  ImageAttachmentInput,
  ImageAttachmentView,
  McpStatusReport,
  QuickConnectProviderInput,
  QuickConnectProviderResult,
  ReactiveAgentEvent,
  ReactiveAgentEventKind,
  UserPreferences,
} from '../client';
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
import {COSMEW_CLIENT_SURFACE, type CosmewClientMethodName} from './surface';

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
export class RemoteCosmewClient implements CosmewClient {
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

  private readonly reactiveListeners = new Set<(event: ReactiveAgentEvent) => void>();
  private readonly interactionListeners = new Set<(event: InteractionEvent) => void>();
  private readonly planListeners = new Set<(proposal: PlanProposal) => void>();
  private readonly subagentNoticeListeners = new Set<(notice: SubagentNotice) => void>();
  private readonly desktopNotificationListeners = new Set<(event: DesktopNotificationEvent) => void>();
  private readonly backgroundTaskListeners = new Set<(event: BackgroundTaskEvent) => void>();
  private readonly hookListeners = new Set<(event: HookRanEvent) => void>();
  private readonly scheduledJobListeners = new Set<(event: ScheduledJobEvent) => void>();
  private readonly goalListeners = new Set<(event: GoalEvent) => void>();
  private readonly editorModeListeners = new Set<() => void>();
  private readonly snapshotListeners = new Set<(fields: ReadonlySet<keyof RemoteStateSnapshot>) => void>();
  private readonly backendExitedListeners = new Set<(event: BackendExitedEvent) => void>();

  private readonly unsubscribeMessage: () => void;
  private readonly unsubscribeExit: () => void;

  private readonly frozenSnapshots = new WeakSet<object>();
  private snapshotValue<T>(value: T): T {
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
          finish(() => resolve(client));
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
    this.transport.send({
      type: 'set-ui-handlers',
      permission: typeof handlers.onPermissionPrompt === 'function',
      question: typeof handlers.onQuestionPrompt === 'function',
      plan: typeof handlers.onPlanApproval === 'function',
    });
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
          this.transport.send({type: 'shutdown'});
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

  private disposeLocal(): void {
    this.unsubscribeMessage();
    this.unsubscribeExit();
    const error = this.exitError();
    for (const pending of this.pendingCalls.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pendingCalls.clear();
    this.callbacks.clear();
    this.abortReverseCalls();
    this.reactiveListeners.clear();
    this.interactionListeners.clear();
    this.planListeners.clear();
    this.subagentNoticeListeners.clear();
    this.desktopNotificationListeners.clear();
    this.backgroundTaskListeners.clear();
    this.hookListeners.clear();
    this.scheduledJobListeners.clear();
    this.goalListeners.clear();
    this.editorModeListeners.clear();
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

    for (const [, stream] of this.activeStreams) {
      stream.cleanup();
      stream.ended = true;
      stream.error = error;
      while (stream.rejectWaiters.length) {
        stream.rejectWaiters.shift()!(error);
      }
      stream.waiters.length = 0;
    }
    this.activeStreams.clear();
    this.callbacks.clear();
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
          if (changed.size === 0) return;
          for (const listener of this.snapshotListeners) {
            try {
              listener(changed);
            } catch {
              /* UI observers cannot interrupt IPC delivery. */
            }
          }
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
          if (parsed.success) {
            for (const listener of [...this.desktopNotificationListeners]) {
              try {
                listener(structuredClone(parsed.data));
              } catch {
                // Isolate observer errors.
              }
            }
          }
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

  private dispatchEvent(channel: RemoteEventChannel, payload: unknown): void {
    switch (channel) {
      case 'reactive': {
        const event = payload as ReactiveAgentEvent;
        if (this.snapshot) {
          this.snapshot.currentReactiveEvent = event;
          if (this.snapshot.statusDefault.phase !== event.kind)
            this.snapshot.statusDefault = {...this.snapshot.statusDefault, phase: event.kind};
          if (this.snapshot.statusProject.phase !== event.kind)
            this.snapshot.statusProject = {...this.snapshot.statusProject, phase: event.kind};
        }
        for (const listener of this.reactiveListeners) {
          try {
            listener(event);
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'interaction': {
        const event = payload as InteractionEvent;
        for (const listener of this.interactionListeners) {
          try {
            listener(event);
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'plan.proposed': {
        const proposal = payload as PlanProposal;
        for (const listener of this.planListeners) {
          try {
            listener(proposal);
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'subagent.notice': {
        const notice = payload as SubagentNotice;
        for (const listener of this.subagentNoticeListeners) {
          try {
            listener(notice);
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'background.task': {
        const event = payload as BackgroundTaskEvent;
        for (const listener of this.backgroundTaskListeners) {
          try {
            listener(event);
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'hook.ran': {
        const event = payload as HookRanEvent;
        for (const listener of this.hookListeners) {
          try {
            listener(event);
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'scheduled.job': {
        const event = payload as ScheduledJobEvent;
        for (const listener of this.scheduledJobListeners) {
          try {
            listener(event);
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'goal': {
        const event = payload as GoalEvent;
        for (const listener of this.goalListeners) {
          try {
            listener(structuredClone(event));
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
      case 'editor.mode': {
        const mode = payload as EditorMode;
        if (this.snapshot) this.snapshot.editorMode = mode;
        for (const listener of this.editorModeListeners) {
          try {
            listener();
          } catch {
            // Isolate observer errors.
          }
        }
        return;
      }
    }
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
        this.transport.send({type: 'reverse-result', id: message.id, value: encodeWireValue(value)});
      }
    } catch (error) {
      if (!this.closed && !this.exited) {
        this.transport.send({type: 'reverse-error', id: message.id, error: serializeError(error)});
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
  // Snapshot-backed synchronous getters (65 methods)
  // ============================================================================

  imageAttachments(): ImageAttachmentView[] {
    return this.snapshot.imageAttachments.map(item => ({...item}));
  }
  initialPermissionMode(): PermissionMode {
    return this.snapshot.initialPermissionMode;
  }
  currentTurnId(): string | undefined {
    return this.snapshot.currentTurnId;
  }
  defaultTurnBudget(): {value: TurnBudget | undefined; source: 'default' | 'user'} {
    return {...this.snapshot.defaultTurnBudget};
  }
  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    return this.snapshot.appearanceSources[key] ?? 'default';
  }
  toolsEnabled(): boolean {
    return this.snapshot.toolsEnabled;
  }
  workspaceTrusted(): boolean {
    return this.snapshot.workspaceTrusted;
  }
  listToolGrants(): string[] {
    return [...this.snapshot.toolGrants];
  }
  memories(): MemoryInfo[] {
    return this.snapshotValue(this.snapshot.memories);
  }
  lessons(): ReturnType<FutrynClient['lessons']> {
    return this.snapshotValue(this.snapshot.lessons ?? []);
  }
  disableLesson(id: string): Promise<void> {
    return this.invokeRpc('disableLesson', [id]) as Promise<void>;
  }
  deleteLesson(id: string): Promise<void> {
    return this.invokeRpc('deleteLesson', [id]) as Promise<void>;
  }
  resetLesson(id: string): Promise<void> {
    return this.invokeRpc('resetLesson', [id]) as Promise<void>;
  }
  memoryDirectory(): string | null {
    return this.snapshot.memoryDirectory;
  }
  skills(): SkillsReport {
    return this.snapshotValue(this.snapshot.skills);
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
  projectContext(): ProjectContextReport | null {
    return this.snapshotValue(this.snapshot.projectContext);
  }
  workspace(): string {
    return this.snapshot.workspace;
  }
  mode(): AgentMode {
    return this.snapshot.mode;
  }
  permissionMode(): PermissionMode {
    return this.snapshot.permissionMode;
  }
  turnBudget(): TurnBudget | undefined {
    return this.snapshot.turnBudget ? {...this.snapshot.turnBudget} : undefined;
  }
  additionalInstructions(): string | undefined {
    return this.snapshot.additionalInstructions;
  }
  permissionSettings(): PermissionSettingsSnapshot {
    return this.snapshotValue(this.snapshot.permissionSettings);
  }
  isSending(): boolean {
    return this.snapshot.isSending;
  }
  plugins(): PluginSnapshot {
    return this.snapshotValue(this.snapshot.plugins);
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
  permissionRules(): PermissionRuleSet {
    return this.snapshotValue(this.snapshot.permissionRules);
  }
  mcpStatus(): McpStatusReport {
    return this.snapshotValue(this.snapshot.mcpStatus);
  }
  mcpPrompts(): McpPromptView[] {
    return this.snapshotValue(this.snapshot.mcpPrompts);
  }
  isMcpPromptCommand(raw: string): boolean {
    const match = /^\/(mcp__[A-Za-z0-9_-]{1,32}__[A-Za-z0-9_-]{1,64})(?:\s+([\s\S]*))?$/.exec(raw.trim());
    if (!match) return false;
    return this.snapshot.mcpPrompts.some(prompt => prompt.qualifiedName === match[1]);
  }
  hooks(): HooksSnapshot {
    return this.snapshotValue(this.snapshot.hooks);
  }
  mcpServers(): McpServersSnapshot {
    return this.snapshotValue(this.snapshot.mcpServers);
  }
  availableTools(): string[] {
    return [...this.snapshot.availableTools];
  }
  capabilities(): BackendCapabilitiesReport {
    return {...this.snapshot.capabilities};
  }
  plan(): PlanState | null {
    return this.snapshotValue(this.snapshot.plan);
  }
  subagents(sessionId?: string): SubagentSummaryView[] {
    if (sessionId && sessionId !== this.snapshot.activeSession?.id) {
      return [];
    }
    return this.snapshotValue(this.snapshot.subagents);
  }
  backgroundTasks(sessionId?: string): BackgroundTask[] {
    if (sessionId && sessionId !== this.snapshot.activeSession?.id) {
      return [];
    }
    return this.snapshotValue(this.snapshot.backgroundTasks);
  }
  backgroundCurrentTask(): BackgroundTask | undefined {
    if (this.closed) return undefined;
    const active =
      this.snapshot.isSending ||
      (this.snapshot.statusDefault?.phase !== undefined && this.snapshot.statusDefault.phase !== 'idle');
    if (!active) return undefined;
    void this.invokeRpc('backgroundCurrentTask', []).catch(() => undefined);
    return {
      id: 'foreground',
      kind: 'shell',
      description: 'foreground task',
      status: 'running',
      startedAt: new Date().toISOString(),
      outputTail: '',
    };
  }
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    const found = this.snapshot.subagents.find(item => item.id === agentId);
    return found ? this.snapshotValue(found) : undefined;
  }
  agentTypes(): AgentTypesReport {
    return this.snapshotValue(this.snapshot.agentTypes);
  }
  pendingPlanApproval(): PlanProposal | null {
    return this.snapshotValue(this.snapshot.pendingPlanApproval);
  }
  planProposal(): PlanProposal | null {
    return this.snapshotValue(this.snapshot.planProposal);
  }
  canEnterPlanMode(): boolean {
    this.unsupported('canEnterPlanMode');
  }
  canProposePlan(): boolean {
    return this.snapshot.canProposePlan;
  }
  userInputReady(): boolean {
    return this.snapshot.userInputReady;
  }
  listPendingQuestions(): PendingQuestion[] {
    return this.snapshotValue(this.snapshot.pendingQuestions);
  }
  currentReactiveEvent(): ReactiveAgentEvent {
    return {...this.snapshot.currentReactiveEvent};
  }
  status(projectScoped = false): ReturnType<FutrynClient['status']> {
    return this.snapshotValue(projectScoped ? this.snapshot.statusProject : this.snapshot.statusDefault);
  }
  listIntegrations(): Integration[] {
    return this.snapshotValue(this.snapshot.integrations);
  }
  listProviders(): Provider[] {
    return this.snapshotValue(this.snapshot.providers);
  }
  listProviderPresets(): Provider[] {
    return this.snapshotValue(this.snapshot.providerPresets);
  }
  listAccounts(): Account[] {
    return this.snapshotValue(this.snapshot.accounts);
  }
  recentModels(): Selection[] {
    return this.snapshotValue(this.snapshot.recentModels ?? []);
  }
  cachedModels(accountId?: string): ModelInfo[] {
    const list = accountId ? (this.snapshot.cachedModelsByAccount[accountId] ?? []) : this.snapshot.defaultCachedModels;
    return this.snapshotValue(list);
  }
  listSessions(): SessionSummary[] {
    return this.snapshotValue(this.snapshot.sessions);
  }
  activeSession(): {id: string; selection: Selection; messages: Message[]} | null {
    return this.snapshotValue(this.snapshot.activeSession);
  }
  checkpoints(): CheckpointView[] {
    return this.snapshotValue(this.snapshot.checkpoints);
  }
  queuedMessages(): readonly string[] {
    return [...this.snapshot.queuedMessages];
  }
  queuedInput(): readonly {steerId: string; content: string}[] {
    return this.snapshot.queuedInput.map(item => ({...item}));
  }
  usage(): ReturnType<FutrynClient['usage']> {
    return this.snapshotValue(this.snapshot.usage);
  }
  limits(): AccountLimits[] {
    return this.snapshotValue(this.snapshot.limits);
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
  verification(): ReturnType<FutrynClient['verification']> {
    return this.snapshotValue(this.snapshot.verification);
  }

  setVerificationMode(
    ..._arguments: Parameters<FutrynClient['setVerificationMode']>
  ): ReturnType<FutrynClient['setVerificationMode']> {
    this.unsupported('setVerificationMode');
  }

  checkVerificationFreshness(): ReturnType<FutrynClient['checkVerificationFreshness']> {
    return this.call('checkVerificationFreshness');
  }

  recheckVerification(
    ...args: Parameters<FutrynClient['recheckVerification']>
  ): ReturnType<FutrynClient['recheckVerification']> {
    return this.call('recheckVerification', ...args);
  }

  listVerificationBrowserServers(): ReturnType<FutrynClient['listVerificationBrowserServers']> {
    return this.call('listVerificationBrowserServers');
  }

  applyVerificationBrowserConfig(
    ...args: Parameters<FutrynClient['applyVerificationBrowserConfig']>
  ): ReturnType<FutrynClient['applyVerificationBrowserConfig']> {
    return this.call('applyVerificationBrowserConfig', ...args);
  }

  setVerificationOptions(
    ...args: Parameters<FutrynClient['setVerificationOptions']>
  ): ReturnType<FutrynClient['setVerificationOptions']> {
    return this.call('setVerificationOptions', ...args);
  }

  userPreferences(): UserPreferences {
    return this.snapshotValue(this.snapshot.userPreferences);
  }
  onboardingState(): ReturnType<FutrynClient['onboardingState']> {
    return this.snapshotValue(this.snapshot.onboardingState);
  }
  editorMode(): EditorMode {
    return this.snapshot.editorMode;
  }
  appearanceNotices(): readonly string[] {
    return [...this.snapshot.appearanceNotices];
  }
  getAppearance(projectScoped = true): AppearanceConfig {
    return this.snapshotValue(projectScoped ? this.snapshot.appearanceProject : this.snapshot.appearanceGlobal);
  }
  loadCustomThemes(): {themes: ThemeManifest[]; errors: {file: string; message: string}[]} {
    return this.snapshotValue(this.snapshot.customThemes);
  }
  listPermissions(): PermissionPromptRequest[] {
    return this.snapshotValue(this.snapshot.permissions);
  }
  listPendingPermissions(): PermissionPromptRequest[] {
    return this.snapshotValue(this.snapshot.pendingPermissions);
  }

  // ============================================================================
  // Subscriptions (8 methods)
  // ============================================================================

  observeScheduledJobs(listener: (event: ScheduledJobEvent) => void): () => void {
    this.scheduledJobListeners.add(listener);
    return () => this.scheduledJobListeners.delete(listener);
  }
  observeGoal(listener: (event: GoalEvent) => void): () => void {
    this.goalListeners.add(listener);
    return () => this.goalListeners.delete(listener);
  }
  onHookRan(listener: (event: HookRanEvent) => void): () => void {
    this.hookListeners.add(listener);
    return () => this.hookListeners.delete(listener);
  }
  onDesktopNotification(listener: (event: DesktopNotificationEvent) => void): () => void {
    this.desktopNotificationListeners.add(listener);
    return () => this.desktopNotificationListeners.delete(listener);
  }
  onBackgroundTaskEvent(listener: (event: BackgroundTaskEvent) => void): () => void {
    this.backgroundTaskListeners.add(listener);
    return () => this.backgroundTaskListeners.delete(listener);
  }
  onSubagentNotice(listener: (notice: SubagentNotice) => void): () => void {
    this.subagentNoticeListeners.add(listener);
    return () => this.subagentNoticeListeners.delete(listener);
  }
  onPlanProposed(listener: (proposal: PlanProposal) => void): () => void {
    this.planListeners.add(listener);
    return () => this.planListeners.delete(listener);
  }
  onReactiveEvent(listener: (event: ReactiveAgentEvent) => void): () => void {
    this.reactiveListeners.add(listener);
    return () => this.reactiveListeners.delete(listener);
  }
  onInteractionEvent(listener: (event: InteractionEvent) => void): () => void {
    this.interactionListeners.add(listener);
    return () => this.interactionListeners.delete(listener);
  }
  subscribeEditorMode(listener: () => void): () => void {
    this.editorModeListeners.add(listener);
    return () => this.editorModeListeners.delete(listener);
  }

  // ============================================================================
  // Async RPC methods & reverse-RPC prompts (34 rpc + 4 reverse-rpc)
  // ============================================================================

  attachImage(input: ImageAttachmentInput): Promise<ImageAttachmentView> {
    return this.invokeRpc('attachImage', [input]) as Promise<ImageAttachmentView>;
  }
  openMemoryDirectory(): Promise<void> {
    return this.invokeRpc('openMemoryDirectory', []) as Promise<void>;
  }
  readMemory(name: string): Promise<ToolResult> {
    return this.invokeRpc('readMemory', [name]) as Promise<ToolResult>;
  }
  deleteMemory(name: string): Promise<ToolResult> {
    return this.invokeRpc('deleteMemory', [name]) as Promise<ToolResult>;
  }
  writeMemory(entry: MemoryWrite): Promise<ToolResult> {
    return this.invokeRpc('writeMemory', [entry]) as Promise<ToolResult>;
  }
  managePlugin(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult> {
    return this.invokeRpc('managePlugin', [action, signal]) as Promise<PluginManagementResult>;
  }
  reloadPlugins(signal?: AbortSignal): Promise<PluginSnapshot> {
    return this.invokeRpc('reloadPlugins', [signal]) as Promise<PluginSnapshot>;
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
      this.callbacks.set(cbId, (job: unknown, iteration: unknown) =>
        executor(job as ScheduledJobView, iteration as number, new AbortController().signal),
      );
      const id = `call-${++this.callSeq}`;
      this.transport.send({
        type: 'call',
        id,
        method: 'setScheduledTurnExecutor',
        args: [{__cosmewWire: 'callback', callbackId: cbId}],
      });
    } else {
      const id = `call-${++this.callSeq}`;
      this.transport.send({
        type: 'call',
        id,
        method: 'setScheduledTurnExecutor',
        args: [{__cosmewWire: 'undefined'}],
      });
    }
  }
  executeScheduledTurn(
    job: ScheduledJobView,
    iteration: number,
    signal: AbortSignal,
  ): Promise<{text?: string; costUSD?: number}> {
    return this.invokeRpc('executeScheduledTurn', [job, iteration, signal]) as Promise<{
      text?: string;
      costUSD?: number;
    }>;
  }
  setGoalTurnExecutor(executor?: Parameters<FutrynClient['setGoalTurnExecutor']>[0]): void {
    if (this.goalExecutorCallbackId) this.callbacks.delete(this.goalExecutorCallbackId);
    this.goalExecutorCallbackId = null;
    if (this.closed || this.exited) return;
    const id = `call-${++this.callSeq}`;
    if (!executor) {
      this.transport.send({type: 'call', id, method: 'setGoalTurnExecutor', args: []});
      return;
    }
    const callbackId = `goal-${++this.callbackSeq}`;
    this.goalExecutorCallbackId = callbackId;
    this.callbacks.set(callbackId, (prompt, context, signal) =>
      executor(prompt as string, context as {goal: GoalView; turn: number}, signal as AbortSignal),
    );
    this.transport.send({
      type: 'call',
      id,
      method: 'setGoalTurnExecutor',
      args: [{__cosmewWire: 'callback', callbackId}],
    });
  }
  executeGoalTurn(...args: Parameters<FutrynClient['executeGoalTurn']>): ReturnType<FutrynClient['executeGoalTurn']> {
    return this.invokeRpc('executeGoalTurn', args) as ReturnType<FutrynClient['executeGoalTurn']>;
  }
  waitForGoal(signal?: AbortSignal, sessionId?: string): Promise<GoalView | null> {
    return this.invokeRpc('waitForGoal', [signal, sessionId]) as Promise<GoalView | null>;
  }
  runBatch(
    request: BatchRunRequest,
    options?: {signal?: AbortSignal; onProgress?: (items: readonly BatchTaskItemView[]) => void},
  ): Promise<BatchRunResult> {
    return this.invokeRpc('runBatch', [request, options]) as Promise<BatchRunResult>;
  }
  askSideQuestion(question: string, signal?: AbortSignal): Promise<{text: string; usage?: Usage}> {
    return this.invokeRpc('askSideQuestion', [question, signal]) as Promise<{text: string; usage?: Usage}>;
  }
  sandboxDependencies(): Promise<SandboxDependenciesReport> {
    return this.invokeRpc('sandboxDependencies', []) as Promise<SandboxDependenciesReport>;
  }
  runShellCommand(
    command: string,
    options?: {signal?: AbortSignal; onOutput?: (chunk: import('@cosmew/contracts').CommandOutputChunk) => void},
  ): ReturnType<FutrynClient['runShellCommand']> {
    return this.invokeRpc('runShellCommand', [command, options]) as ReturnType<FutrynClient['runShellCommand']>;
  }
  mcpManager(): Promise<McpManagerSnapshot> {
    return this.invokeRpc('mcpManager', []) as Promise<McpManagerSnapshot>;
  }
  manageMcp(action: McpManagementAction, signal?: AbortSignal): Promise<McpManagementResult> {
    return this.invokeRpc('manageMcp', [action, signal]) as Promise<McpManagementResult>;
  }
  resolveMcpPrompt(raw: string, signal?: AbortSignal): Promise<McpPromptResolution> {
    return this.invokeRpc('resolveMcpPrompt', [raw, signal]) as Promise<McpPromptResolution>;
  }
  stopBackgroundTask(id: string, options?: BackgroundTaskStopOptions): Promise<boolean> {
    return this.invokeRpc('stopBackgroundTask', options ? [id, options] : [id]) as Promise<boolean>;
  }
  sendSubagentMessage(agentId: string, message: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.invokeRpc('sendSubagentMessage', [agentId, message, signal]) as Promise<ToolResult>;
  }
  proposePlan(plan: string, signal?: AbortSignal): Promise<PlanApprovalOutcome> {
    return this.invokeRpc('proposePlan', [plan, signal]) as Promise<PlanApprovalOutcome>;
  }
  askUser(questions: UserQuestion[], signal?: AbortSignal): Promise<UserInputOutcome> {
    return this.invokeRpc('askUser', [questions, signal]) as Promise<UserInputOutcome>;
  }
  beginProviderAuth(providerId: string, methodId?: string, signal?: AbortSignal): Promise<ProviderAuthChallenge> {
    return this.invokeRpc('beginProviderAuth', [providerId, methodId, signal]) as Promise<ProviderAuthChallenge>;
  }
  cancelProviderAuth(challengeId: string): Promise<void> {
    return this.invokeRpc('cancelProviderAuth', [challengeId]) as Promise<void>;
  }
  quickConnectProvider(input: QuickConnectProviderInput, signal?: AbortSignal): Promise<QuickConnectProviderResult> {
    return this.invokeRpc('quickConnectProvider', [input, signal]) as Promise<QuickConnectProviderResult>;
  }
  removeCustomProvider(id: string): Promise<void> {
    return this.invokeRpc('removeCustomProvider', [id]) as Promise<void>;
  }
  fetchCustomModels(input: FetchCustomModelsInput, signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.invokeRpc('fetchCustomModels', [input, signal]) as Promise<ModelInfo[]>;
  }
  connectAccount(input: ConnectAccountInput, signal?: AbortSignal): Promise<Account> {
    return this.invokeRpc('connectAccount', [input, signal]) as Promise<Account>;
  }
  verifyAccount(signal?: AbortSignal, options?: VerifyAccountOptions): Promise<AccountVerification> {
    return this.invokeRpc('verifyAccount', options ? [signal, options] : [signal]) as Promise<AccountVerification>;
  }
  diagnose(signal?: AbortSignal, generate = false): Promise<string> {
    return this.invokeRpc('diagnose', [signal, generate]) as Promise<string>;
  }
  logoutAccount(idOrAlias: string, remove = true): Promise<void> {
    return this.invokeRpc('logoutAccount', [idOrAlias, remove]) as Promise<void>;
  }
  discoverModels(options?: Parameters<FutrynClient['discoverModels']>[0]): ReturnType<FutrynClient['discoverModels']> {
    return this.invokeRpc('discoverModels', [options]) as ReturnType<FutrynClient['discoverModels']>;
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
    const pending = (
      this.invokeRpc('refreshModelMetadata', [{...options, accountId, modelId}]) as Promise<void>
    ).finally(() => {
      this.metadataRefreshes.set(key, null);
    });
    this.metadataRefreshes.set(key, pending);
    return pending;
  }
  createCommandFile(filename: string, content: string, signal?: AbortSignal): Promise<ToolResult> {
    return this.invokeRpc('createCommandFile', [filename, content, signal]) as Promise<ToolResult>;
  }
  renameCurrentSession(name?: string, signal?: AbortSignal): Promise<string> {
    return this.invokeRpc('renameCurrentSession', [name, signal]) as Promise<string>;
  }
  previewUndo(...args: Parameters<FutrynClient['previewUndo']>): ReturnType<FutrynClient['previewUndo']> {
    return this.invokeRpc('previewUndo', args) as ReturnType<FutrynClient['previewUndo']>;
  }

  undoLast(...args: Parameters<FutrynClient['undoLast']>): ReturnType<FutrynClient['undoLast']> {
    return this.invokeRpc('undoLast', args) as ReturnType<FutrynClient['undoLast']>;
  }

  redo(...args: Parameters<FutrynClient['redo']>): ReturnType<FutrynClient['redo']> {
    return this.invokeRpc('redo', args) as ReturnType<FutrynClient['redo']>;
  }

  rewind(...args: Parameters<FutrynClient['rewind']>): ReturnType<FutrynClient['rewind']> {
    return this.invokeRpc('rewind', args) as ReturnType<FutrynClient['rewind']>;
  }
  supersedeRequirement(id: string, byId: string): Promise<void> {
    return this.invokeRpc('supersedeRequirement', [id, byId]) as Promise<void>;
  }
  compact(instructions?: string, options?: {signal?: AbortSignal}): Promise<CompactionOutcome> {
    return this.invokeRpc('compact', [instructions, options]) as Promise<CompactionOutcome>;
  }
  refreshLimits(signal?: AbortSignal): Promise<void> {
    return this.invokeRpc('refreshLimits', [signal]) as Promise<void>;
  }
  switchAccount(...args: Parameters<FutrynClient['switchAccount']>): ReturnType<FutrynClient['switchAccount']> {
    return this.invokeRpc('switchAccount', args) as ReturnType<FutrynClient['switchAccount']>;
  }
  refreshWorkspaceDiff(options: WorkspaceDiffOptions = {}): Promise<WorkspaceDiffReport> {
    return this.invokeRpc('refreshWorkspaceDiff', [options]) as Promise<WorkspaceDiffReport>;
  }
  requestPermission(
    input: Parameters<FutrynClient['requestPermission']>[0],
    signal?: AbortSignal,
  ): Promise<PermissionResolutionScope> {
    return this.invokeRpc('requestPermission', [input, signal]) as Promise<PermissionResolutionScope>;
  }
  authorizeNetwork(host: string, port: number, signal?: AbortSignal): Promise<boolean> {
    return this.invokeRpc('authorizeNetwork', [host, port, signal]) as Promise<boolean>;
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

  // ============================================================================
  // Unsupported synchronous commands / backend queries (71 methods)
  // ============================================================================

  stagePromptAttachments(_attachments: readonly Attachment[] | undefined): void {
    this.unsupported('stagePromptAttachments');
  }
  clearPromptAttachments(): void {
    this.unsupported('clearPromptAttachments');
  }
  removeImageAttachment(_id: string): boolean {
    this.unsupported('removeImageAttachment');
  }
  setDefaultTurnBudget(_budget: TurnBudget | null): void {
    this.unsupported('setDefaultTurnBudget');
  }
  setToolsEnabled(_enabled: boolean): void {
    this.unsupported('setToolsEnabled');
  }
  trustWorkspace(): void {
    this.unsupported('trustWorkspace');
  }
  revokeToolGrants(): void {
    this.unsupported('revokeToolGrants');
  }
  saveSkillOverrides(_changes: Readonly<Record<string, SkillVisibility>>): void {
    this.unsupported('saveSkillOverrides');
  }
  setMode(_mode: AgentMode): AgentMode {
    this.unsupported('setMode');
  }
  setAdditionalInstructions(_text: string | undefined): void {
    this.unsupported('setAdditionalInstructions');
  }
  setTurnBudget(_budget: TurnBudget | null): TurnBudget | undefined {
    this.unsupported('setTurnBudget');
  }
  setPermissionMode(_mode: PermissionMode): PermissionMode {
    this.unsupported('setPermissionMode');
  }
  cyclePermissionMode(): PermissionMode {
    this.unsupported('cyclePermissionMode');
  }
  updateSandbox(_patch: SandboxSettingsPatch): PermissionSettingsSnapshot {
    this.unsupported('updateSandbox');
  }
  addAdditionalDirectory(_directory: string, _options?: {persist?: boolean}): string {
    this.unsupported('addAdditionalDirectory');
  }
  reloadSkills(): SkillsReport {
    this.unsupported('reloadSkills');
  }
  startScheduledJob(_spec: ScheduledJobSpec): ScheduledJobView {
    this.unsupported('startScheduledJob');
  }
  stopScheduledJob(_idOrAll?: string, _sessionId?: string, _reason?: string): ScheduledJobView[] {
    this.unsupported('stopScheduledJob');
  }
  startGoal(_spec: GoalStartSpec): GoalView {
    this.unsupported('startGoal');
  }
  pauseGoal(_reason?: string, _sessionId?: string): GoalView | null {
    this.unsupported('pauseGoal');
  }
  resumeGoal(_sessionId?: string): GoalView {
    this.unsupported('resumeGoal');
  }
  clearGoal(_sessionId?: string): boolean {
    this.unsupported('clearGoal');
  }
  exportSession(_format: 'markdown' | 'json'): string {
    this.unsupported('exportSession');
  }
  addPermissionRule(_effect: PermissionRuleEffect, _rule: string, _scope?: PermissionSettingsScope): PermissionRuleSet {
    this.unsupported('addPermissionRule');
  }
  removePermissionRule(
    _effect: PermissionRuleEffect,
    _rule: string,
    _scope?: PermissionSettingsScope,
  ): PermissionRuleSet {
    this.unsupported('removePermissionRule');
  }
  cycleMode(): AgentMode {
    this.unsupported('cycleMode');
  }
  invalidateMcpPermissions(): void {
    this.unsupported('invalidateMcpPermissions');
  }
  notifyMcpStatusChanged(): void {
    this.unsupported('notifyMcpStatusChanged');
  }
  emitReactiveEvent(_kind: ReactiveAgentEventKind, _detail?: string): ReactiveAgentEvent {
    this.unsupported('emitReactiveEvent');
  }
  stopSubagent(_agentId: string): boolean {
    this.unsupported('stopSubagent');
  }
  enterPlanMode(_options?: {reason?: string; title?: string}): {mode: 'plan'; path?: string} {
    this.unsupported('enterPlanMode');
  }
  savePlanDraft(_text: string, _options?: {title?: string; source?: 'agent' | 'user'}): PlanProposal {
    this.unsupported('savePlanDraft');
  }
  editPlanProposal(_text: string, _expected?: {id: string; expectedRevision: number}): PlanProposal {
    this.unsupported('editPlanProposal');
  }
  resolvePlanApproval(_resolution: PlanApprovalResolution): void {
    this.unsupported('resolvePlanApproval');
  }
  setUserInputAvailable(_available: boolean): void {
    this.unsupported('setUserInputAvailable');
  }
  answerQuestion(_questionId: string, _answers: UserAnswers): void {
    this.unsupported('answerQuestion');
  }
  dismissQuestion(_questionId: string): void {
    this.unsupported('dismissQuestion');
  }
  planUpdated(): void {
    this.unsupported('planUpdated');
  }
  providerAuthProgress(_challengeId: string): ProviderAuthProgress {
    this.unsupported('providerAuthProgress');
  }
  addProvider(_provider: Provider): Provider {
    this.unsupported('addProvider');
  }
  updateProvider(_previousId: string, _provider: Provider): Provider {
    this.unsupported('updateProvider');
  }
  validateCustomProvider(_provider: Provider): string | null {
    this.unsupported('validateCustomProvider');
  }
  removeProvider(_id: string): void {
    this.unsupported('removeProvider');
  }
  useAccount(_idOrAlias: string): Account {
    this.unsupported('useAccount');
  }
  renameAccount(_idOrAlias: string, _newAlias: string): Account {
    this.unsupported('renameAccount');
  }
  addManualModel(_modelId: string, _accountId?: string): ModelInfo {
    this.unsupported('addManualModel');
  }
  selectModel(
    _modelId: string,
    _options?: {accountId?: string; projectScoped?: boolean; scope?: 'session'},
  ): Selection {
    this.unsupported('selectModel');
  }
  getSession(_id: string): SessionRecord | undefined {
    this.unsupported('getSession');
  }
  createSession(_projectScoped?: boolean): {id: string; selection: Selection; messages: Message[]} {
    this.unsupported('createSession');
  }
  resumeSession(_id: string): {id: string; selection: Selection; messages: Message[]} {
    this.unsupported('resumeSession');
  }
  forkSession(_id?: string): {id: string; selection: Selection; messages: Message[]} {
    this.unsupported('forkSession');
  }
  deleteSession(_id: string): boolean {
    this.unsupported('deleteSession');
  }
  clearSessionView(): void {
    this.unsupported('clearSessionView');
  }
  submitWhileBusy(_content: string): ReturnType<FutrynClient['submitWhileBusy']> {
    this.unsupported('submitWhileBusy');
  }
  takeQueuedMessage(): string | undefined {
    this.unsupported('takeQueuedMessage');
  }
  releaseQueuedMessage(_sessionId?: string): void {
    this.unsupported('releaseQueuedMessage');
  }
  sendQueuedNow(): 'backgrounded' | 'interrupted' | 'idle' {
    this.unsupported('sendQueuedNow');
  }
  retractQueuedInput(): string {
    this.unsupported('retractQueuedInput');
  }
  retractQueuedEntries(_options?: RetractQueuedOptions): QueuedInputEntry[] {
    this.unsupported('retractQueuedEntries');
  }
  promptHistory(_input?: {scope: PromptHistoryScope; limit?: number}): PromptHistoryEntry[] {
    this.unsupported('promptHistory');
  }
  steerMessage(_content: string): SteerOutcome {
    this.unsupported('steerMessage');
  }
  setReasoningEffort(_value: string, _options?: {scope: 'session'}): void {
    this.unsupported('setReasoningEffort');
  }

  setFastMode(_enabled: boolean): void {
    this.unsupported('setFastMode');
  }
  updateUserPreferences(_patch: Partial<UserPreferences>): UserPreferences {
    this.unsupported('updateUserPreferences');
  }
  completeOnboardingStep(_id: string): void {
    this.unsupported('completeOnboardingStep');
  }
  setEditorMode(_mode: EditorMode): void {
    this.unsupported('setEditorMode');
  }
  updateAppearance(_patch: PartialAppearanceConfig, _scope?: 'global' | 'project'): AppearanceConfig {
    this.unsupported('updateAppearance');
  }
  saveCustomTheme(_manifest: ThemeManifest): ThemeManifest {
    this.unsupported('saveCustomTheme');
  }
  removeCustomTheme(_id: string): boolean {
    this.unsupported('removeCustomTheme');
  }
  listWorkspaceFiles(_query?: string): string[] {
    this.unsupported('listWorkspaceFiles');
  }
  getWorkspaceDiff(_options?: WorkspaceDiffOptions): WorkspaceDiffReport {
    this.unsupported('getWorkspaceDiff');
  }
  reviewEvidence(_files: readonly WorkspaceDiffFile[]): (WorkspaceDiffFile & {contentWithheld?: true})[] {
    this.unsupported('reviewEvidence');
  }
  enqueuePermissionRequest(_input: Parameters<FutrynClient['enqueuePermissionRequest']>[0]): PermissionPromptRequest {
    this.unsupported('enqueuePermissionRequest');
  }
  resolvePermission(
    _approvalId: string,
    _scopeHash: string,
    _decision: PermissionResolutionScope,
  ): PermissionPromptResolution {
    this.unsupported('resolvePermission');
  }
  approvePendingSettings(_path: string, _persist: boolean): void {
    this.unsupported('approvePendingSettings');
  }
  setPromptsAvailable(_available: boolean): void {
    this.unsupported('setPromptsAvailable');
  }
  setSettingsTrustPrompts(_enabled: boolean): void {
    this.unsupported('setSettingsTrustPrompts');
  }
  reviewSettingsTrust(): void {
    this.unsupported('reviewSettingsTrust');
  }
  dismissPermissionDialog(_approvalId: string): PermissionPromptResolution {
    this.unsupported('dismissPermissionDialog');
  }
}
