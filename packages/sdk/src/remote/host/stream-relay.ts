import {CosmewError, sanitizeNotificationText, type ModelEvent} from '@cosmew/contracts';
import type {FutrynClient} from '../../client';
import type {ReactiveAgentEventKind} from '../../domains/types/client-types';
import {serializeError} from '../errors';
import type {RemoteBackendMessage, RemoteClientMessage} from '../protocol';
import {COSMEW_CLIENT_SURFACE, type CosmewClientMethodName} from '../surface';
import {decodeWireValue, encodeWireValue} from '../wire-codec';
import {attachmentLabels, transcriptView} from './snapshot-builder';
import type {ActiveStream, ClientConnection, CosmewIpcHostOptions, StreamItem} from './types';

type StreamDelta = Extract<ModelEvent, {type: 'textDelta' | 'reasoningDelta'}>;
const STREAM_DELTA_INTERVAL_MS = 50;
const MAX_BUFFER_EVENTS = 2_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;

function saveReplay(stream: ActiveStream, item: StreamItem): void {
  const bytes = Buffer.byteLength(JSON.stringify(item));
  stream.replay.set(item, bytes);
  stream.replayBytes += bytes;
  for (const [oldest, size] of stream.replay) {
    if (stream.replay.size <= MAX_BUFFER_EVENTS && stream.replayBytes <= MAX_BUFFER_BYTES) break;
    stream.replay.delete(oldest);
    stream.replayBytes -= size;
  }
}

function batchStreamDeltas(send: (event: ModelEvent) => void) {
  let pending: StreamDelta | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const event = pending;
    pending = undefined;
    if (event) send(event);
  };
  return {
    flush,
    push(event: ModelEvent) {
      if (
        (event.type !== 'textDelta' && event.type !== 'reasoningDelta') ||
        (event.type === 'textDelta' && event.source !== undefined)
      ) {
        flush();
        send(event);
        return;
      }
      if (pending && pending.type !== event.type) flush();
      if (pending) pending.text += event.text;
      else {
        pending = {type: event.type, text: event.text};
        timer = setTimeout(flush, STREAM_DELTA_INTERVAL_MS);
      }
    },
  };
}

export interface HostStreamRelayDeps {
  readonly client: FutrynClient;
  readonly options: CosmewIpcHostOptions;
  isClosed(): boolean;
  clients(): Iterable<ClientConnection>;
  send(connection: ClientConnection, message: RemoteBackendMessage): void;
  invokeReverse(connection: ClientConnection, target: string, args: unknown[]): Promise<unknown>;
  scheduleSnapshot(): void;
  pushSnapshotNow(refresh?: boolean): void;
}

/** Owns streaming turns, delta batching, detached replay buffers, and stream attach/cancel lifecycle. */
export class HostStreamRelay {
  private readonly activeStreams = new Map<string, ActiveStream>();
  private streamPhase?: {kind: 'streaming' | 'reasoning'; detail?: string};

  constructor(private readonly deps: HostStreamRelayDeps) {}

  activeCount(): number {
    return this.activeStreams.size;
  }

  firstActive(): [string, ActiveStream] | undefined {
    return this.activeStreams.entries().next().value;
  }

  flushAll(): void {
    for (const stream of this.activeStreams.values()) stream.flush();
  }

  /** Deduplicates repeated streaming/reasoning phase labels while a stream is active. */
  shouldSuppressDeltaPhase(kind: ReactiveAgentEventKind, detail?: string): boolean {
    const deltaPhase = (kind === 'streaming' || kind === 'reasoning') && detail !== 'state-changed';
    if (deltaPhase && this.activeStreams.size) {
      if (this.streamPhase?.kind === kind && this.streamPhase.detail === detail) return true;
      this.streamPhase = {kind, detail};
    } else {
      this.streamPhase = undefined;
    }
    return false;
  }

  attachClient(connection: ClientConnection, id: string): void {
    const stream = this.activeStreams.get(id);
    if (connection.attachedStreams.has(id)) return;
    if (!this.deps.options.detachOnDisconnect || !stream) {
      this.deps.send(connection, {type: 'stream-end', id});
      return;
    }
    stream.flush();
    for (const item of stream.replay.keys()) this.deps.send(connection, item);
    connection.attachedStreams.add(id);
  }

  detachClient(connection: ClientConnection, id: string): void {
    if (this.deps.options.detachOnDisconnect) connection.attachedStreams.delete(id);
  }

  cancelStream(id: string): void {
    const stream = this.activeStreams.get(id);
    if (!stream) return;
    stream.flush();
    stream.cancelled = true;
    stream.controller.abort();
    void stream.iterator?.return?.().catch(() => undefined);
  }

  private sendStream(
    message: Extract<RemoteBackendMessage, {type: 'stream-item' | 'stream-end' | 'stream-error'}>,
  ): void {
    for (const connection of this.deps.clients()) {
      if (!connection.attachedStreams.has(message.id)) continue;
      if (message.type !== 'stream-item') connection.attachedStreams.delete(message.id);
      this.deps.send(connection, message);
    }
  }

  async handleStreamOpen(
    connection: ClientConnection,
    message: Extract<RemoteClientMessage, {type: 'stream-open'}>,
  ): Promise<void> {
    const {id} = message;
    const entry = COSMEW_CLIENT_SURFACE[message.method as CosmewClientMethodName];
    if (!entry || entry.category !== 'stream') {
      this.deps.send(connection, {type: 'stream-error', id, error: serializeError(new CosmewError('UNSUPPORTED'))});
      return;
    }
    if (this.activeStreams.has(id)) return;
    if (this.deps.options.detachOnDisconnect && this.activeStreams.size) {
      this.deps.send(connection, {type: 'stream-error', id, error: serializeError(new CosmewError('POLICY'))});
      return;
    }

    const controller = new AbortController();
    const decodedArgs = message.args.map(arg =>
      decodeWireValue(arg, {
        onSignal: () => controller.signal,
        onCallback:
          callbackId =>
          (...cbArgs: unknown[]) =>
            this.deps.invokeReverse(connection, callbackId, cbArgs),
      }),
    );
    const [prompt, rawOptions] = decodedArgs;
    if (typeof prompt !== 'string') {
      this.deps.send(connection, {
        type: 'stream-error',
        id,
        error: serializeError(new CosmewError('INVALID_INPUT')),
      });
      return;
    }
    const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const active = this.beginStream(id, prompt, controller);
    connection.attachedStreams.add(id);
    try {
      for await (const _event of this.forwardStream(
        id,
        active,
        this.deps.client.sendMessage(prompt, {
          ...options,
          signal: controller.signal,
        }),
      )) {
        // The backend owns the iterator. Events are published by forwardStream.
      }
    } catch {
      // The error was already delivered to stream subscribers.
    }
  }

  async *streamBackgroundTurn(prompt: string, signal: AbortSignal): AsyncIterable<ModelEvent> {
    if (this.deps.isClosed() || signal.aborted) throw new CosmewError('CANCELLED');
    if (this.activeStreams.size) throw new CosmewError('POLICY');
    const id = `stream-${crypto.randomUUID()}`;
    const controller = new AbortController();
    const active = this.beginStream(id, prompt, controller);
    yield* this.forwardStream(
      id,
      active,
      this.deps.client.sendMessage(prompt, {
        signal: AbortSignal.any([signal, controller.signal]),
      }),
    );
  }

  private beginStream(id: string, prompt: string, controller: AbortController): ActiveStream {
    let seq = 0;
    const session = this.deps.options.detachOnDisconnect ? this.deps.client.activeSession() : null;
    const active: ActiveStream = {
      history: transcriptView(session),
      controller,
      cancelled: false,
      prompt: this.deps.options.detachOnDisconnect
        ? sanitizeNotificationText(this.deps.options.redactPrompt?.(prompt) ?? prompt, 512)
        : null,
      replay: new Map(),
      replayBytes: 0,
      ...batchStreamDeltas(event => {
        const value =
          event.type === 'toolResult' && event.result.attachments?.length
            ? {...event, result: {...event.result, attachments: attachmentLabels(event.result.attachments)}}
            : event;
        const item: StreamItem = {
          type: 'stream-item',
          id,
          seq: ++seq,
          value: value.type === 'textDelta' || value.type === 'reasoningDelta' ? value : encodeWireValue(value),
        };
        if (this.deps.options.detachOnDisconnect) saveReplay(active, item);
        this.sendStream(item);
      }),
    };
    this.activeStreams.set(id, active);
    if (this.deps.options.detachOnDisconnect) this.deps.scheduleSnapshot();
    return active;
  }

  private async *forwardStream(
    id: string,
    active: ActiveStream,
    iterable: AsyncIterable<ModelEvent>,
  ): AsyncIterable<ModelEvent> {
    let terminal: Extract<RemoteBackendMessage, {type: 'stream-end' | 'stream-error'}> = {type: 'stream-end', id};
    let exhausted = false;
    try {
      const iterator = iterable[Symbol.asyncIterator]();
      active.iterator = iterator;
      while (!active.cancelled && !this.deps.isClosed()) {
        const next = await iterator.next();
        if (next.done) {
          exhausted = true;
          break;
        }
        if (active.cancelled || this.deps.isClosed()) break;
        active.push(next.value);
        yield next.value;
      }
    } catch (error) {
      terminal = {type: 'stream-error', id, error: serializeError(error)};
      throw error;
    } finally {
      if (!exhausted && active.iterator) {
        active.controller.abort();
        await active.iterator.return?.().catch(() => undefined);
      }
      this.finishStream(id, active, terminal);
    }
  }

  private finishStream(
    id: string,
    stream: ActiveStream,
    message: Extract<RemoteBackendMessage, {type: 'stream-end' | 'stream-error'}>,
  ): void {
    if (this.deps.isClosed()) return;
    stream.flush();
    this.activeStreams.delete(id);
    if (!this.activeStreams.size) this.streamPhase = undefined;
    this.deps.pushSnapshotNow(true);
    this.sendStream(message);
  }

  endActiveStreamsBeforeClose(): void {
    for (const [id, stream] of this.activeStreams) {
      stream.flush();
      this.sendStream({type: 'stream-end', id});
    }
  }

  abortAndClearStreams(): Promise<IteratorResult<ModelEvent>>[] {
    const stops: Promise<IteratorResult<ModelEvent>>[] = [];
    for (const stream of this.activeStreams.values()) {
      stream.cancelled = true;
      stream.controller.abort();
      if (stream.iterator?.return) stops.push(stream.iterator.return());
    }
    this.activeStreams.clear();
    return stops;
  }
}
