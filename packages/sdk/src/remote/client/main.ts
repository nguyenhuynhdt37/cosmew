import type {
  AppearanceConfig,
  BackgroundTask,
  GoalView,
  ModelEvent,
  ModelInfo,
  ScheduledJobView,
  SubagentSummaryView,
} from '@cosmew/contracts';
import type {CosmewClient, FutrynClient} from '../../client';
import {RemoteBackendError} from '../errors';
import type {BackendExitedEvent, RemoteClientTransport, RemoteStateSnapshot} from '../protocol';
import type {CosmewClientMethodName} from '../surface';
import {encodeWireValue} from '../wire-codec';
import {RemoteReverseRpc} from './reverse-rpc';
import {RemoteRpcChannel, dispatchBackendMessage, installRemoteSurfaceMethods} from './rpc-channel';
import {RemoteSnapshotCache} from './snapshot-cache';
import {RemoteStreamManager, performHandshake} from './streams';
import type {RemoteCosmewClientOptions, RemoteStreamOptions, RemoteUiHandlers, SubscriptionChannel} from './types';

export type {RemoteCosmewClientOptions, RemoteStreamOptions, RemoteUiHandlers};

export interface RemoteCosmewClient extends Omit<CosmewClient, 'sendMessage'> {}

/**
 * Out-of-process `CosmewClient` talking to the Cosmew backend over Bun IPC (ADR 0129 §2.2):
 * versioned RPC calls, `sendMessage` streams, pushed `RemoteStateSnapshot` getters, ordered
 * subscriptions, and `UnsupportedRemoteError` (`UNSUPPORTED_REMOTE`) on unsupported sync methods.
 */
export class RemoteCosmewClient {
  private exited: BackendExitedEvent | null = null;
  private closed = false;
  private shutdownWaiter: (() => void) | null = null;
  private readonly backendExitedListeners = new Set<(event: BackendExitedEvent) => void>();

  private readonly snapshotCache: RemoteSnapshotCache;
  private readonly reverseRpc: RemoteReverseRpc;
  private readonly rpc: RemoteRpcChannel;
  private readonly streams: RemoteStreamManager;
  private readonly unsubscribeMessage: () => void;
  private readonly unsubscribeExit: () => void;

  private constructor(
    private readonly transport: RemoteClientTransport,
    immutableSnapshotReads = false,
  ) {
    this.snapshotCache = new RemoteSnapshotCache(immutableSnapshotReads);
    this.reverseRpc = new RemoteReverseRpc({
      isClosedOrExited: () => this.closed || Boolean(this.exited),
      send: message => this.transport.send(message),
      nextCallId: () => this.rpc.nextCallId(),
      registerPendingCall: (id, pending) => this.rpc.registerPendingCall(id, pending),
      deletePendingCall: id => this.rpc.deletePendingCall(id),
    });
    this.rpc = new RemoteRpcChannel({
      snapshotCache: this.snapshotCache,
      reverseRpc: this.reverseRpc,
      isClosedOrExited: () => this.closed || Boolean(this.exited),
      exitError: () => this.exitError(),
      send: message => this.transport.send(message),
    });
    this.streams = new RemoteStreamManager({
      isClosedOrExited: () => this.closed || Boolean(this.exited),
      exitError: () => this.exitError(),
      send: message => this.transport.send(message),
    });
    this.unsubscribeMessage = this.transport.onMessage(message => {
      dispatchBackendMessage(
        {
          snapshotCache: this.snapshotCache,
          rpc: this.rpc,
          streams: this.streams,
          reverseRpc: this.reverseRpc,
          onShutdownAck: () => this.shutdownWaiter?.(),
        },
        message,
      );
    });
    this.unsubscribeExit = this.transport.onExit(event => {
      this.handleBackendExit(event);
    });
  }

  /** Connects to the backend host, verifies protocol version, and receives the initial snapshot. */
  static async connect(
    transport: RemoteClientTransport,
    options: RemoteCosmewClientOptions = {},
  ): Promise<RemoteCosmewClient> {
    const client = new RemoteCosmewClient(transport, options.immutableSnapshotReads);
    const {revision, snapshot} = await performHandshake(transport, options, () => client.disposeLocal());
    client.snapshotCache.init(revision, snapshot);
    return client satisfies CosmewClient;
  }

  /** Observe a new revision and the snapshot fields whose values changed. */
  onSnapshotChanged(listener: (fields: ReadonlySet<keyof RemoteStateSnapshot>) => void): () => void {
    return this.snapshotCache.onSnapshotChanged(listener);
  }

  /** Monotonic snapshot revision received from the backend. */
  snapshotRevision(): number {
    return this.snapshotCache.snapshotRevision();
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
    this.reverseRpc.setUiHandlers(handlers);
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
    return this.rpc.invokeRpc(method, args) as Promise<Awaited<ReturnType<FutrynClient[K]>>>;
  }

  private disposeLocal(): void {
    this.unsubscribeMessage();
    this.unsubscribeExit();
    const error = this.exitError();
    this.rpc.rejectAll(error);
    this.streams.rejectAll(error);
    this.reverseRpc.resetAndAbort();
    this.snapshotCache.clearAllListeners();
    this.backendExitedListeners.clear();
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
    this.rpc.rejectAll(error);
    this.streams.rejectAll(error);
    this.reverseRpc.resetAndAbort();
    this.snapshotCache.clearSnapshotListeners();
    for (const listener of this.backendExitedListeners) {
      try {
        listener(event);
      } catch {
        // Observer errors must not break exit propagation.
      }
    }
  }

  // ---- Internal surface dispatch hooks used by installed prototype methods ----
  protected get callbacks(): Map<string, (...args: unknown[]) => unknown> {
    return this.reverseRpc.callbacks;
  }
  protected invokeSurfaceRpc(method: string, args: unknown[]): Promise<unknown> {
    return this.rpc.invokeRpc(method, args);
  }
  protected subscribeSurfaceChannel(channel: SubscriptionChannel, listener: (...args: any[]) => void): () => void {
    return this.snapshotCache.subscribeChannel(channel, listener);
  }
  protected readSurfaceSnapshotField<K extends keyof RemoteStateSnapshot>(key: K): RemoteStateSnapshot[K] {
    return this.snapshotCache.readField(key);
  }

  // ---- Custom snapshot getters, RPCs & reverse-RPC executors ----
  appearanceSource(key: keyof AppearanceConfig): 'default' | 'user' | 'workspace' {
    return this.snapshotCache.appearanceSource(key);
  }
  getAppearance(projectScoped = true): AppearanceConfig {
    return this.snapshotCache.getAppearance(projectScoped);
  }
  lessons(): ReturnType<FutrynClient['lessons']> {
    return this.snapshotCache.lessons();
  }
  skillForCommand(input: string) {
    return this.snapshotCache.skillForCommand(input);
  }
  isSkillCommand(input: string): boolean {
    return this.snapshotCache.isSkillCommand(input);
  }
  scheduledJobs(sessionId?: string): ScheduledJobView[] {
    return this.snapshotCache.scheduledJobs(sessionId);
  }
  goal(sessionId?: string): GoalView | null {
    return this.snapshotCache.goal(sessionId);
  }
  isMcpPromptCommand(raw: string): boolean {
    return this.snapshotCache.isMcpPromptCommand(raw);
  }
  subagents(sessionId?: string): SubagentSummaryView[] {
    return this.snapshotCache.subagents(sessionId);
  }
  inspectSubagent(agentId: string): SubagentSummaryView | undefined {
    return this.snapshotCache.inspectSubagent(agentId);
  }
  backgroundTasks(sessionId?: string): BackgroundTask[] {
    return this.snapshotCache.backgroundTasks(sessionId);
  }
  async backgroundCurrentTaskAsync(): Promise<BackgroundTask | undefined> {
    if (this.closed || this.exited) return undefined;
    const task = (await this.rpc.invokeRpc('backgroundCurrentTask', [])) as BackgroundTask | undefined;
    if (this.closed || this.exited) return task ?? undefined;
    return this.snapshotCache.updateBackgroundCurrentTask(task ?? undefined);
  }
  backgroundCurrentTask(): BackgroundTask | undefined {
    if (this.closed || this.exited) return undefined;
    if (!this.snapshotCache.isForegroundActive()) return undefined;
    void this.backgroundCurrentTaskAsync().catch(() => undefined);
    return this.snapshotCache.readField('backgroundCurrentTask');
  }
  status(projectScoped = false): ReturnType<FutrynClient['status']> {
    return this.snapshotCache.status(projectScoped);
  }
  recentModels(): ReturnType<FutrynClient['recentModels']> {
    return this.snapshotCache.recentModels();
  }
  cachedModels(accountId?: string): ModelInfo[] {
    return this.snapshotCache.cachedModels(accountId);
  }
  context(draft = ''): ReturnType<FutrynClient['context']> {
    return this.snapshotCache.context(draft);
  }
  setScheduledTurnExecutor(
    executor:
      | ((job: ScheduledJobView, iteration: number, signal: AbortSignal) => Promise<{text?: string; costUSD?: number}>)
      | undefined,
  ): void {
    this.reverseRpc.setScheduledTurnExecutor(executor);
  }
  setGoalTurnExecutor(executor?: Parameters<FutrynClient['setGoalTurnExecutor']>[0]): void {
    this.reverseRpc.setGoalTurnExecutor(executor);
  }
  refreshModelMetadata(
    options: NonNullable<Parameters<FutrynClient['refreshModelMetadata']>[0]> = {},
  ): ReturnType<FutrynClient['refreshModelMetadata']> {
    return this.rpc.refreshModelMetadata(options);
  }

  // ---- Streaming ----
  activeStreamId(): string | null {
    return this.snapshotCache.snapshot.activeStreamId ?? null;
  }
  activeStreamPrompt(): string | null {
    return this.snapshotCache.snapshot.activeStreamPrompt ?? null;
  }
  attachActiveStream(
    id = this.activeStreamId(),
    options: RemoteStreamOptions = {},
  ): AsyncGenerator<ModelEvent, void, void> {
    return this.streams.readStream(id ? {type: 'stream-attach', id} : undefined, {
      ...options,
      cancelOnReturn: options.cancelOnReturn ?? false,
    });
  }
  sendMessage(
    content: string,
    options: NonNullable<Parameters<FutrynClient['sendMessage']>[1]> & RemoteStreamOptions = {},
  ): AsyncGenerator<ModelEvent, void, void> {
    const id = this.rpc.nextStreamId();
    const {signal, detachSignal, cancelOnReturn, ...turnOptions} = options;
    return this.streams.readStream(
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

  static {
    installRemoteSurfaceMethods(RemoteCosmewClient.prototype as unknown as Record<string, unknown>);
  }
}
