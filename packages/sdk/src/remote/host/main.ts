import type {InteractionEvent, PlanProposal} from '@cosmew/contracts';
import type {CosmewClient} from '../../client';
import type {ReactiveAgentEvent} from '../../domains/types/client-types';
import {backgroundTurnStreams} from '../background-turn-stream';
import {serializeError} from '../errors';
import type {RemoteBackendMessage, RemoteEventChannel, RemoteHostTransport} from '../protocol';
import {IpcFrameTooLargeError} from '../unix-socket';
import {encodeWireValue} from '../wire-codec';
import {routeClientMessage} from './message-router';
import {HostReverseRpc} from './reverse-rpc';
import {HostSnapshotPublisher} from './snapshot-builder';
import {HostStreamRelay} from './stream-relay';
import type {ClientConnection, CosmewIpcHostOptions} from './types';

export type {CosmewIpcHostOptions};

/**
 * Phục vụ một `CosmewClient` thực qua kênh IPC hai chiều (`RemoteHostTransport`).
 * Mọi quyết định quyền, ghi lưu trữ bền vững và thực thi tool đều nằm trong tiến trình này.
 */
export class CosmewIpcHost {
  private closed = false;
  private eventSeq = 0;
  private connectionSeq = 0;
  private subscribed = false;
  private readonly unsubscribers: (() => void)[] = [];
  private readonly clients = new Map<ClientConnection, () => void>();
  private readonly activeCalls = new Map<string, AbortController[]>();
  private readonly snapshots: HostSnapshotPublisher;
  private readonly reverseRpc: HostReverseRpc;
  private readonly streamRelay: HostStreamRelay;

  constructor(
    private readonly client: CosmewClient,
    transport?: RemoteHostTransport,
    private readonly options: CosmewIpcHostOptions = {},
  ) {
    this.snapshots = new HostSnapshotPublisher({
      client,
      options,
      isClosed: () => this.closed,
      hasUi: () => this.hasUi(),
      clients: () => this.clients.keys(),
      activeStreamCount: () => this.streamRelay.activeCount(),
      firstActiveStream: () => this.streamRelay.firstActive(),
      send: (connection, message) => this.send(connection, message),
    });
    this.reverseRpc = new HostReverseRpc({
      client,
      options,
      isClosed: () => this.closed,
      hasClient: connection => this.clients.has(connection),
      flushStreams: () => this.streamRelay.flushAll(),
      send: (connection, message) => this.send(connection, message),
      scheduleSnapshot: () => this.snapshots.scheduleSnapshot(),
    });
    this.streamRelay = new HostStreamRelay({
      client,
      options,
      isClosed: () => this.closed,
      clients: () => this.clients.keys(),
      send: (connection, message) => this.send(connection, message),
      invokeReverse: (connection, target, args) => this.reverseRpc.invoke(connection, target, args),
      scheduleSnapshot: () => this.snapshots.scheduleSnapshot(),
      pushSnapshotNow: refresh => this.snapshots.pushSnapshotNow(refresh),
    });

    if (options.detachOnDisconnect) {
      this.attachClientSubscriptions();
      backgroundTurnStreams.set(client, (prompt, signal) => this.streamRelay.streamBackgroundTurn(prompt, signal));
      this.unsubscribers.push(() => backgroundTurnStreams.delete(client));
    }
    if (transport) this.attachTransport(transport);
    this.unsubscribers.push(
      this.client.onDesktopNotification(notification => {
        if (this.closed) return;
        const focused = [...this.clients.keys()].some(client => client.handshakeDone && client.focused);
        if (this.hasUi()) {
          this.streamRelay.flushAll();
          this.broadcast({
            type: 'event',
            seq: ++this.eventSeq,
            event: {type: 'notification', notification},
          });
        }
        if (!focused) this.options.onBackgroundNotification?.(notification);
      }),
    );
  }

  attachTransport(transport: RemoteHostTransport): () => void {
    if (this.closed) {
      transport.close?.();
      return () => {};
    }
    const connection: ClientConnection = {
      id: ++this.connectionSeq,
      transport,
      handshakeDone: false,
      uiHandlers: {permission: false, question: false, plan: false},
      attachedStreams: new Set(),
    };
    let unsubscribeDisconnect: (() => void) | undefined;
    const unsubscribeMessage = transport.onMessage(message => {
      void routeClientMessage(
        {
          client: this.client,
          options: this.options,
          snapshots: this.snapshots,
          reverseRpc: this.reverseRpc,
          streamRelay: this.streamRelay,
          activeCalls: this.activeCalls,
          isClosed: () => this.closed,
          clientCount: () => this.clients.size,
          isBusy: () => this.busy(),
          attachClientSubscriptions: () => this.attachClientSubscriptions(),
          send: (conn, msg) => this.send(conn, msg),
          dispose: timeoutMs => this.dispose(timeoutMs),
        },
        connection,
        message,
      ).catch(() => {
        disconnect();
        transport.close?.();
      });
    });
    const disconnect = () => {
      if (!this.clients.delete(connection)) return;
      if (!this.hasUi()) this.snapshots.invalidateMetadata();
      unsubscribeMessage();
      unsubscribeDisconnect?.();
      if (!this.options.detachOnDisconnect) {
        void this.dispose();
        return;
      }
      const prefix = `${connection.id}:`;
      for (const [key, controllers] of this.activeCalls) {
        if (!key.startsWith(prefix)) continue;
        this.activeCalls.delete(key);
        for (const controller of controllers) controller.abort();
      }
      this.reverseRpc.cancelForConnection(connection);
      this.options.onClientsChanged?.(this.clients.size);
    };
    this.clients.set(connection, disconnect);
    unsubscribeDisconnect = transport.onDisconnect?.(disconnect);
    this.options.onClientsChanged?.(this.clients.size);
    return disconnect;
  }

  private hasUi(): boolean {
    return [...this.clients.keys()].some(client => client.handshakeDone);
  }

  private busy(): boolean {
    return this.streamRelay.activeCount() > 0 || this.activeCalls.size > 0 || this.options.isBusy?.() === true;
  }

  private send(connection: ClientConnection, message: RemoteBackendMessage): void {
    if (this.closed || !this.clients.has(connection)) return;
    try {
      connection.transport.send(message);
    } catch (error) {
      if (error instanceof IpcFrameTooLargeError) {
        if (message.type === 'hello-ack' || message.type === 'result') throw error;
        if (message.type === 'stream-item') {
          connection.attachedStreams.delete(message.id);
          this.send(connection, {type: 'stream-error', id: message.id, error: serializeError(error)});
          return;
        }
        connection.transport.close?.();
      }
      this.clients.get(connection)?.();
    }
  }

  private broadcast(message: RemoteBackendMessage): void {
    for (const connection of this.clients.keys()) {
      if (connection.handshakeDone) this.send(connection, message);
    }
  }

  private emitEvent(channel: RemoteEventChannel, payload: unknown): void {
    if (!this.hasUi() || this.closed) return;
    this.streamRelay.flushAll();
    this.broadcast({
      type: 'event',
      seq: ++this.eventSeq,
      channel,
      payload: encodeWireValue(payload),
    });
  }

  private handleReactiveEvent(event: ReactiveAgentEvent): void {
    const {kind, detail} = event;
    if (
      (detail === 'state-changed' && !this.streamRelay.activeCount()) ||
      kind === 'memory.extracted' ||
      kind === 'lesson.learned'
    )
      this.snapshots.invalidateMetadata();
    if (this.streamRelay.shouldSuppressDeltaPhase(kind, detail)) return;
    const deltaPhase = (kind === 'streaming' || kind === 'reasoning') && detail !== 'state-changed';
    this.emitEvent('reactive', event);
    if (!deltaPhase) this.snapshots.scheduleSnapshot();
  }

  private handleInteractionEvent(event: InteractionEvent): void {
    this.emitEvent('interaction', event);
    this.snapshots.scheduleSnapshot();
    // Các UI đã tách sẽ xử lý trực tiếp mục chờ trên snapshot của backend.
    // Vòng đời socket của chúng không sở hữu yêu cầu duyệt hay câu hỏi nào.
    if (this.options.detachOnDisconnect) return;
    for (const connection of this.clients.keys()) {
      if (event.type === 'permission.requested' && connection.uiHandlers.permission) {
        void this.reverseRpc.dispatchPermission(connection, event.request);
        break;
      }
      if (event.type === 'question.asked' && connection.uiHandlers.question) {
        void this.reverseRpc.dispatchQuestion(connection, event.request);
        break;
      }
    }
  }

  private handlePlanProposed(proposal: PlanProposal): void {
    this.emitEvent('plan.proposed', proposal);
    this.snapshots.scheduleSnapshot();
    if (this.options.detachOnDisconnect) return;
    const connection = [...this.clients.keys()].find(client => client.uiHandlers.plan);
    if (connection) void this.reverseRpc.dispatchPlan(connection, proposal);
  }

  private attachClientSubscriptions(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    const forward =
      (channel: RemoteEventChannel, snapshot = true, mapPayload?: () => unknown) =>
      (payload: unknown) => {
        this.emitEvent(channel, mapPayload ? mapPayload() : payload);
        if (snapshot) this.snapshots.scheduleSnapshot();
      };
    const bindings: [keyof CosmewClient, (payload: never) => void][] = [
      ['onReactiveEvent', event => this.handleReactiveEvent(event)],
      ['onInteractionEvent', event => this.handleInteractionEvent(event)],
      ['onPlanProposed', proposal => this.handlePlanProposed(proposal)],
      ['onSubagentNotice', forward('subagent.notice')],
      ['onBackgroundTaskEvent', forward('background.task')],
      ['onHookRan', forward('hook.ran', false)],
      ['observeScheduledJobs', forward('scheduled.job')],
      ['observeGoal', forward('goal')],
      ['subscribeEditorMode', forward('editor.mode', true, () => this.client.editorMode())],
    ];
    for (const [method, listener] of bindings) {
      const subscribe = this.client[method] as ((cb: (payload: never) => void) => () => void) | undefined;
      if (typeof subscribe === 'function') this.unsubscribers.push(subscribe.call(this.client, listener));
    }
  }

  async dispose(timeoutMs?: number): Promise<void> {
    if (this.closed) return;
    this.streamRelay.endActiveStreamsBeforeClose();
    this.closed = true;
    for (const disconnect of this.clients.values()) disconnect();
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
        // Huỷ đăng ký ở mức tốt nhất có thể.
      }
    }
    this.unsubscribers.length = 0;
    for (const controllers of this.activeCalls.values()) {
      for (const controller of controllers) controller.abort();
    }
    this.activeCalls.clear();
    const stops = this.streamRelay.abortAndClearStreams();
    this.reverseRpc.cancelAll();
    const settled = Promise.allSettled(stops);
    if (this.options.detachOnDisconnect && stops.length) {
      await new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 350);
        void settled.then(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
    try {
      if (this.client.goal?.()?.status === 'active') this.client.pauseGoal('Paused on backend shutdown.');
    } finally {
      await this.options.onShutdown?.(timeoutMs === undefined ? undefined : {timeoutMs});
    }
  }
}
