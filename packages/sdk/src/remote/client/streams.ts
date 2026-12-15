import {CosmewError, type ModelEvent} from '@cosmew/contracts';
import {RemoteBackendError, deserializeError} from '../errors';
import {
  REMOTE_IPC_PROTOCOL_VERSION,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
  type RemoteStateSnapshot,
} from '../protocol';
import {decodeWireValue} from '../wire-codec';
import type {RemoteCosmewClientOptions, RemoteStreamOptions, StreamQueue} from './types';

export interface RemoteStreamManagerDeps {
  isClosedOrExited(): boolean;
  exitError(): RemoteBackendError;
  send(message: RemoteClientMessage): void;
}

/** Runs the versioned IPC `hello` handshake and resolves with the initial snapshot revision + state. */
export function performHandshake(
  transport: RemoteClientTransport,
  options: RemoteCosmewClientOptions,
  onFailure: () => void,
): Promise<{revision: number; snapshot: RemoteStateSnapshot}> {
  const timeoutMs = options.handshakeTimeoutMs ?? 15_000;
  return new Promise((resolve, reject) => {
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
        onFailure();
        reject(new RemoteBackendError('REMOTE_DISCONNECTED', `Backend IPC handshake timed out after ${timeoutMs}ms.`));
      });
    }, timeoutMs);

    const unsubMsg = transport.onMessage(message => {
      if (message.type === 'hello-ack' || message.type === 'startup-error') {
        if (message.protocolVersion !== REMOTE_IPC_PROTOCOL_VERSION) {
          finish(() => {
            onFailure();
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
            onFailure();
            reject(deserializeError(message.error));
          });
          return;
        }
        const snapshot = decodeWireValue(message.state) as RemoteStateSnapshot;
        finish(() => resolve({revision: message.revision, snapshot}));
      } else if (message.type === 'hello-error') {
        finish(() => {
          onFailure();
          reject(new RemoteBackendError('PROTOCOL_MISMATCH', message.message));
        });
      }
    });

    const detachExit = transport.onExit(event => {
      finish(() => {
        onFailure();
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
        onFailure();
        reject(
          error instanceof Error ? error : new RemoteBackendError('REMOTE_DISCONNECTED', 'Failed to send IPC hello.'),
        );
      });
    }
  });
}

/** Owns remote `ModelEvent` stream queues, cancellation/detachment, and stream wire message dispatch. */
export class RemoteStreamManager {
  private readonly activeStreams = new Map<string, StreamQueue>();

  constructor(private readonly deps: RemoteStreamManagerDeps) {}

  rejectAll(error: Error): void {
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

  handleStreamItem(message: Extract<RemoteBackendMessage, {type: 'stream-item'}>): void {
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
  }

  handleStreamEnd(message: Extract<RemoteBackendMessage, {type: 'stream-end'}>): void {
    const stream = this.activeStreams.get(message.id);
    if (!stream) return;
    this.activeStreams.delete(message.id);
    stream.cleanup();
    stream.ended = true;
    while (stream.waiters.length) {
      stream.rejectWaiters.shift();
      stream.waiters.shift()!({value: undefined as unknown as ModelEvent, done: true});
    }
  }

  handleStreamError(message: Extract<RemoteBackendMessage, {type: 'stream-error'}>): void {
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
  }

  async *readStream(
    request: ({id: string} & RemoteClientMessage) | undefined,
    {signal, detachSignal, cancelOnReturn = true}: RemoteStreamOptions,
  ): AsyncGenerator<ModelEvent, void, void> {
    if (!request || detachSignal?.aborted) return;
    if (this.deps.isClosedOrExited()) throw this.deps.exitError();
    if (signal?.aborted) {
      if (request.type === 'stream-attach') this.deps.send({type: 'cancel', id: request.id});
      throw new CosmewError('CANCELLED');
    }
    const {id} = request;
    if (this.activeStreams.has(id)) throw new CosmewError('POLICY');

    let released = false;
    const release = (type: 'cancel' | 'stream-detach') => {
      if (released || this.deps.isClosedOrExited()) return;
      released = true;
      try {
        this.deps.send({type, id});
      } catch {
        // The transport may be closing concurrently.
      }
    };
    const onAbort = () => release('cancel');
    const onDetach = () => {
      release('stream-detach');
      queue.items.length = 0;
      this.handleStreamEnd({type: 'stream-end', id});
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
      this.deps.send(request);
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
}
