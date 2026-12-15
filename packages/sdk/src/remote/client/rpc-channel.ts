import type {FutrynClient} from '../../client';
import {UnsupportedRemoteError, deserializeError, type RemoteBackendError} from '../errors';
import type {RemoteBackendMessage, RemoteClientMessage, RemoteStateSnapshot} from '../protocol';
import {COSMEW_CLIENT_SURFACE, type CosmewClientMethodName, type RemoteSurfaceEntry} from '../surface';
import {decodeWireValue, encodeWireValue, type WireValue} from '../wire-codec';
import type {RemoteReverseRpc} from './reverse-rpc';
import type {RemoteSnapshotCache} from './snapshot-cache';
import type {RemoteStreamManager} from './streams';
import {SNAPSHOT_KEY_ALIASES, SUBSCRIPTION_CHANNELS, type PendingRpc, type SubscriptionChannel} from './types';

export interface RemoteRpcChannelDeps {
  readonly snapshotCache: RemoteSnapshotCache;
  readonly reverseRpc: RemoteReverseRpc;
  isClosedOrExited(): boolean;
  exitError(): RemoteBackendError;
  send(message: RemoteClientMessage): void;
}

/** Owns outbound RPC correlation, AbortSignal cancellation forwarding, and metadata refresh deduplication. */
export class RemoteRpcChannel {
  private callSeq = 0;
  private readonly pendingCalls = new Map<string, PendingRpc>();
  private readonly metadataRefreshes = new Map<string, Promise<void> | null>();

  constructor(private readonly deps: RemoteRpcChannelDeps) {}

  nextCallId(): string {
    return `call-${++this.callSeq}`;
  }

  nextStreamId(): string {
    return this.deps.snapshotCache.snapshot.activeStreamId === undefined
      ? `stream-${++this.callSeq}`
      : `stream-${crypto.randomUUID()}`;
  }

  registerPendingCall(id: string, pending: PendingRpc): void {
    this.pendingCalls.set(id, pending);
  }

  deletePendingCall(id: string): void {
    this.pendingCalls.delete(id);
  }

  handleResult(message: Extract<RemoteBackendMessage, {type: 'result'}>): void {
    const pending = this.pendingCalls.get(message.id);
    if (!pending) return;
    this.pendingCalls.delete(message.id);
    pending.cleanup();
    pending.resolve(decodeWireValue(message.value));
  }

  handleError(message: Extract<RemoteBackendMessage, {type: 'error'}>): void {
    const pending = this.pendingCalls.get(message.id);
    if (!pending) return;
    this.pendingCalls.delete(message.id);
    pending.cleanup();
    pending.reject(deserializeError(message.error));
  }

  rejectAll(error: Error): void {
    for (const pending of this.pendingCalls.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pendingCalls.clear();
    this.metadataRefreshes.clear();
  }

  invokeRpc(method: string, args: unknown[]): Promise<unknown> {
    if (this.deps.isClosedOrExited()) return Promise.reject(this.deps.exitError());

    const id = this.nextCallId();
    const cleanups: (() => void)[] = [];
    const registeredCallbacks: string[] = [];
    let abortedBeforeSend = false;

    const wireArgs: WireValue[] = args.map(arg =>
      encodeWireValue(arg, {
        onSignal: signal => {
          if (signal.aborted) abortedBeforeSend = true;
          const onAbort = () => {
            if (!this.deps.isClosedOrExited()) {
              this.deps.send({type: 'cancel', id});
            }
          };
          signal.addEventListener('abort', onAbort, {once: true});
          cleanups.push(() => signal.removeEventListener('abort', onAbort));
          return id;
        },
        onCallback: fn => {
          const cbId = this.deps.reverseRpc.registerCallback(fn);
          registeredCallbacks.push(cbId);
          return cbId;
        },
      }),
    );

    const cleanup = () => {
      for (const fn of cleanups) fn();
      cleanups.length = 0;
      for (const cbId of registeredCallbacks) this.deps.reverseRpc.deleteCallback(cbId);
      registeredCallbacks.length = 0;
    };

    return new Promise((resolve, reject) => {
      this.pendingCalls.set(id, {resolve, reject, cleanup});
      try {
        this.deps.send({type: 'call', id, method, args: wireArgs});
        if (abortedBeforeSend) {
          this.deps.send({type: 'cancel', id});
        }
      } catch (error) {
        this.pendingCalls.delete(id);
        cleanup();
        reject(error instanceof Error ? error : this.deps.exitError());
      }
    });
  }

  refreshModelMetadata(
    options: NonNullable<Parameters<FutrynClient['refreshModelMetadata']>[0]> = {},
  ): ReturnType<FutrynClient['refreshModelMetadata']> {
    if (options.offline) return;
    const {statusDefault, cachedModelsByAccount, defaultCachedModels} = this.deps.snapshotCache.snapshot;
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
}

export interface SurfaceDispatchTarget {
  invokeSurfaceRpc(method: string, args: unknown[]): Promise<unknown>;
  subscribeSurfaceChannel(channel: SubscriptionChannel, listener: (...args: any[]) => void): () => void;
  readSurfaceSnapshotField<K extends keyof RemoteStateSnapshot>(key: K): RemoteStateSnapshot[K];
}

function createSurfaceMethod(method: CosmewClientMethodName, entry: RemoteSurfaceEntry): (...args: any[]) => unknown {
  switch (entry.category) {
    case 'unsupported-remote':
      return function () {
        throw new UnsupportedRemoteError(method, entry.asyncAlternative ?? `client.call('${method}', ...args)`);
      };
    case 'rpc':
    case 'reverse-rpc':
      if (!entry.rpcCallable) {
        throw new Error(`Reverse-RPC method ${method} requires a custom implementation on RemoteCosmewClient.`);
      }
      return function (this: SurfaceDispatchTarget, ...args: unknown[]) {
        return this.invokeSurfaceRpc(method, args);
      };
    case 'subscription': {
      const channel = SUBSCRIPTION_CHANNELS[method];
      if (!channel) throw new Error(`Missing RemoteEventChannel mapping for subscription method: ${method}`);
      return function (this: SurfaceDispatchTarget, listener: (...args: any[]) => void) {
        return this.subscribeSurfaceChannel(channel, listener);
      };
    }
    case 'snapshot': {
      const snapshotKey = SNAPSHOT_KEY_ALIASES[method] ?? (method as keyof RemoteStateSnapshot);
      return function (this: SurfaceDispatchTarget) {
        return this.readSurfaceSnapshotField(snapshotKey);
      };
    }
    case 'stream':
      throw new Error(`Stream method ${method} requires a custom implementation on RemoteCosmewClient.`);
  }
}

/** Installs generated prototype methods for every `COSMEW_CLIENT_SURFACE` member lacking a custom override. */
export function installRemoteSurfaceMethods(proto: Record<string, unknown>): void {
  for (const [method, entry] of Object.entries(COSMEW_CLIENT_SURFACE) as [
    CosmewClientMethodName,
    RemoteSurfaceEntry,
  ][]) {
    if (Object.hasOwn(proto, method)) continue;
    const fn = createSurfaceMethod(method, entry);
    Object.defineProperty(fn, 'name', {value: method, configurable: true});
    Object.defineProperty(proto, method, {value: fn, writable: true, configurable: true});
  }
}

export interface BackendMessageRouterDeps {
  readonly snapshotCache: RemoteSnapshotCache;
  readonly rpc: RemoteRpcChannel;
  readonly streams: RemoteStreamManager;
  readonly reverseRpc: RemoteReverseRpc;
  onShutdownAck(): void;
}

/** Dispatches incoming `RemoteBackendMessage` frames to the owning client subsystem. */
export function dispatchBackendMessage(deps: BackendMessageRouterDeps, message: RemoteBackendMessage): void {
  switch (message.type) {
    case 'hello-ack':
    case 'hello-error':
    case 'startup-error':
      return;
    case 'shutdown-ack':
      deps.onShutdownAck();
      return;
    case 'snapshot':
      deps.snapshotCache.applySnapshotMessage(message);
      return;
    case 'result':
      deps.rpc.handleResult(message);
      return;
    case 'error':
      deps.rpc.handleError(message);
      return;
    case 'stream-item':
      deps.streams.handleStreamItem(message);
      return;
    case 'stream-end':
      deps.streams.handleStreamEnd(message);
      return;
    case 'stream-error':
      deps.streams.handleStreamError(message);
      return;
    case 'event':
      deps.snapshotCache.handleEventMessage(message);
      return;
    case 'reverse-call':
      void deps.reverseRpc.handleReverseCall(message);
      return;
    case 'reverse-cancel':
      deps.reverseRpc.cancelReverseCall(message.id);
      return;
  }
}
