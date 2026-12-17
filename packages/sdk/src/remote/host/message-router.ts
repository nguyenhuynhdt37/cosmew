import {CosmewError} from '@cosmew/contracts';
import type {CosmewClient} from '../../client';
import {serializeError} from '../errors';
import {REMOTE_IPC_PROTOCOL_VERSION, type RemoteBackendMessage, type RemoteClientMessage} from '../protocol';
import {COSMEW_CLIENT_SURFACE, type CosmewClientMethodName} from '../surface';
import {IpcFrameTooLargeError} from '../unix-socket';
import {encodeWireValue} from '../wire-codec';
import type {HostReverseRpc} from './reverse-rpc';
import {wireSafeSessionResult, type HostSnapshotPublisher} from './snapshot-builder';
import type {HostStreamRelay} from './stream-relay';
import type {ClientConnection, CosmewIpcHostOptions} from './types';

export interface HostMessageRouterDeps {
  readonly client: CosmewClient;
  readonly options: CosmewIpcHostOptions;
  readonly snapshots: HostSnapshotPublisher;
  readonly reverseRpc: HostReverseRpc;
  readonly streamRelay: HostStreamRelay;
  readonly activeCalls: Map<string, AbortController[]>;
  isClosed(): boolean;
  clientCount(): number;
  isBusy(): boolean;
  attachClientSubscriptions(): void;
  send(connection: ClientConnection, message: RemoteBackendMessage): void;
  dispose(timeoutMs?: number): Promise<void>;
}

/** Định tuyến khung `RemoteClientMessage` đã kiểm tra tới các handler bắt tay, RPC, luồng và tắt. */
export async function routeClientMessage(
  deps: HostMessageRouterDeps,
  connection: ClientConnection,
  message: RemoteClientMessage,
): Promise<void> {
  if (deps.isClosed() || (!connection.handshakeDone && message.type !== 'hello')) return;
  switch (message.type) {
    case 'hello': {
      if (message.protocolVersion !== REMOTE_IPC_PROTOCOL_VERSION) {
        if (
          message.restartWhenIdle &&
          deps.clientCount() === 1 &&
          !deps.isBusy() &&
          deps.options.onIdleProtocolMismatch
        ) {
          deps.options.onIdleProtocolMismatch();
          return;
        }
        deps.send(connection, {
          type: 'hello-error',
          protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
          message: `IPC protocol version mismatch: expected ${REMOTE_IPC_PROTOCOL_VERSION}, received ${message.protocolVersion}.`,
        });
        return;
      }
      try {
        const snapshot = deps.snapshots.buildSnapshotObject(true);
        const state = encodeWireValue(snapshot);
        connection.lastState = structuredClone(snapshot);
        deps.attachClientSubscriptions();
        connection.handshakeDone = true;
        deps.send(connection, {
          type: 'hello-ack',
          protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
          revision: deps.snapshots.nextRevision(),
          state,
        });
      } catch (error) {
        deps.send(connection, {
          type: 'startup-error',
          protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
          error: serializeError(
            error instanceof CosmewError || error instanceof IpcFrameTooLargeError
              ? error
              : new CosmewError('INVALID_INPUT'),
          ),
        });
      }
      return;
    }
    case 'client-focus': {
      if (typeof message.focused === 'boolean') connection.focused = message.focused;
      return;
    }
    case 'set-ui-handlers': {
      connection.uiHandlers = {
        permission: Boolean(message.permission),
        question: Boolean(message.question),
        plan: Boolean(message.plan),
      };
      return;
    }
    case 'reverse-result':
      deps.reverseRpc.handleResult(connection, message);
      return;
    case 'reverse-error':
      deps.reverseRpc.handleError(connection, message);
      return;
    case 'stream-attach':
      deps.streamRelay.attachClient(connection, message.id);
      return;
    case 'stream-detach':
      deps.streamRelay.detachClient(connection, message.id);
      return;
    case 'cancel': {
      const callControllers = deps.activeCalls.get(`${connection.id}:${message.id}`);
      if (callControllers) {
        for (const controller of callControllers) controller.abort();
      }
      deps.streamRelay.cancelStream(message.id);
      return;
    }
    case 'call':
      await handleRpcCall(deps, connection, message);
      return;
    case 'stream-open':
      await deps.streamRelay.handleStreamOpen(connection, message);
      return;
    case 'shutdown': {
      if (!deps.options.detachOnDisconnect || (deps.clientCount() === 1 && !deps.isBusy())) {
        await deps.dispose(message.timeoutMs);
      }
      try {
        connection.transport.send({type: 'shutdown-ack'});
      } catch {
        // Bỏ qua nếu tiến trình cha đã đóng IPC.
      }
      return;
    }
  }
}

async function handleRpcCall(
  deps: HostMessageRouterDeps,
  connection: ClientConnection,
  message: Extract<RemoteClientMessage, {type: 'call'}>,
): Promise<void> {
  if (deps.reverseRpc.handleExecutorCall(connection, message)) return;

  const entry = COSMEW_CLIENT_SURFACE[message.method as CosmewClientMethodName];
  if (!entry || !entry.rpcCallable) {
    deps.send(connection, {type: 'error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
    return;
  }

  const fn = (deps.client as unknown as Record<string, unknown>)[message.method];
  if (typeof fn !== 'function') {
    deps.send(connection, {type: 'error', id: message.id, error: serializeError(new CosmewError('UNSUPPORTED'))});
    return;
  }

  const key = `${connection.id}:${message.id}`;
  const {args, controllers} = deps.reverseRpc.decodeCallArgs(connection, message.args);
  if (controllers.length) deps.activeCalls.set(key, controllers);
  try {
    const result = await (fn as (...callArgs: unknown[]) => unknown).apply(deps.client, args);
    if (entry.mutatesState || deps.snapshots.isDirty()) deps.snapshots.pushSnapshotNow(entry.mutatesState);
    const wireResult = wireSafeSessionResult(message.method, result);
    deps.send(connection, {type: 'result', id: message.id, value: encodeWireValue(wireResult)});
  } catch (error) {
    if (deps.snapshots.isDirty()) deps.snapshots.pushSnapshotNow();
    deps.send(connection, {type: 'error', id: message.id, error: serializeError(error)});
  } finally {
    deps.activeCalls.delete(key);
  }
}
