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
 * `CosmewClient` chạy ngoài tiến trình giao tiếp với backend Cosmew qua Bun IPC (ADR 0129 §2.2):
 * gọi RPC có phiên bản, luồng `sendMessage`, getter từ `RemoteStateSnapshot` đẩy xuống, đăng ký theo
 * thứ tự, và ném `UnsupportedRemoteError` (`UNSUPPORTED_REMOTE`) cho hàm đồng bộ không hỗ trợ.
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

  /** Kết nối tới backend host, xác minh phiên bản giao thức và nhận snapshot ban đầu. */
  static async connect(
    transport: RemoteClientTransport,
    options: RemoteCosmewClientOptions = {},
  ): Promise<RemoteCosmewClient> {
    const client = new RemoteCosmewClient(transport, options.immutableSnapshotReads);
    const {revision, snapshot} = await performHandshake(transport, options, () => client.disposeLocal());
    client.snapshotCache.init(revision, snapshot);
    return client satisfies CosmewClient;
  }

  /** Theo dõi phiên bản mới và các trường snapshot có giá trị thay đổi. */
  onSnapshotChanged(listener: (fields: ReadonlySet<keyof RemoteStateSnapshot>) => void): () => void {
    return this.snapshotCache.onSnapshotChanged(listener);
  }

  /** Số phiên bản snapshot tăng đơn điệu nhận từ backend. */
  snapshotRevision(): number {
    return this.snapshotCache.snapshotRevision();
  }

  /** Báo thay đổi tiêu điểm terminal lên host. */
  reportFocus(focused: boolean): void {
    if (this.closed || this.exited) return;
    try {
      this.transport.send({type: 'client-focus', focused});
    } catch {
      // Handler thoát backend chịu trách nhiệm dọn dẹp khi ngắt kết nối.
    }
  }

  /** Đăng ký các UI handler reverse-RPC cho prompt quyền/câu hỏi/kế hoạch từ backend. */
  setUiHandlers(handlers: RemoteUiHandlers): void {
    this.reverseRpc.setUiHandlers(handlers);
  }

  /** Đăng ký nhận thông báo `backend.exited` khi tiến trình con backend thoát hoặc gặp sự cố. */
  onBackendExited(listener: (event: BackendExitedEvent) => void): () => void {
    this.backendExitedListeners.add(listener);
    if (this.exited) {
      try {
        listener(this.exited);
      } catch {
        // Bỏ qua lỗi từ listener.
      }
    }
    return () => this.backendExitedListeners.delete(listener);
  }

  /** Đóng kết nối này nhưng giữ nguyên tác vụ backend do host quản lý. */
  detach(): void {
    if (this.closed) return;
    this.closed = true;
    this.handleBackendExit({exitCode: null, signalCode: null, reason: 'UI detached.'});
    this.disposeLocal();
    this.transport.close();
  }

  /** Xả sạch dữ liệu lưu trữ backend một cách an toàn và đóng kênh IPC. */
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
   * Lối gọi RPC bất đồng bộ an toàn kiểu cho mọi phương thức `FutrynClient` hỗ trợ RPC
   * (kể cả hàm sửa đổi đồng bộ và truy vấn backend ném `UNSUPPORTED_REMOTE` khi gọi đồng bộ).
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
        // Lỗi của observer không được làm gián đoạn việc lan truyền sự kiện thoát.
      }
    }
  }

  // ---- Hook điều phối surface nội bộ dùng cho các phương thức prototype đã cài ----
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

  // ---- Getter snapshot tuỳ chỉnh, RPC và bộ thực thi reverse-RPC ----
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

  // ---- Truyền phát (Streaming) ----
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
