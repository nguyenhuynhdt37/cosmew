import {redactJsonValue} from '../../shared/redact-json';
import {
  MAX_SSE_CLIENTS,
  SSE_BACKPRESSURE_LIMIT,
  SSE_RING_BUFFER_SIZE,
  type BroadcastOptions,
  type SseBufferedEvent,
  type SseClient,
} from './types';

export type SseEmitFn = (event: string, payload: unknown) => void;

export interface SseStreamStore {
  readonly encoder: TextEncoder;
  readonly clients: Set<SseClient>;
  readonly ringBuffer: SseBufferedEvent[];
  readonly redact: (value: string) => string;
  nextEventId: number;
}

export interface OpenSseStreamParams {
  readonly store: SseStreamStore;
  readonly req: Request;
  readonly securityHeaders: Readonly<Record<string, string>>;
  readonly isClosing: () => boolean;
  readonly jsonError: (status: number, message: string, extraHeaders?: Record<string, string>) => Response;
  readonly sendStatus: (emit: SseEmitFn) => void;
  readonly sendSnapshot: (emit: SseEmitFn) => void;
}

export function createSseStreamStore(redact: (value: string) => string): SseStreamStore {
  return {
    encoder: new TextEncoder(),
    clients: new Set<SseClient>(),
    ringBuffer: [],
    redact,
    nextEventId: 0,
  };
}

export function encodeSseFrame(store: SseStreamStore, id: number, event: string, payload: unknown): Uint8Array {
  const safePayload = redactJsonValue(payload, store.redact);
  return store.encoder.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(safePayload)}\n\n`);
}

export function sendFrameToClient(target: SseClient, frame: Uint8Array): void {
  if (target.closed) return;
  const before = target.controller.desiredSize;
  if (before !== null && before <= SSE_BACKPRESSURE_LIMIT) {
    target.close();
    return;
  }
  try {
    target.controller.enqueue(frame);
    const after = target.controller.desiredSize;
    if (after !== null && after <= SSE_BACKPRESSURE_LIMIT) {
      target.close();
    }
  } catch {
    target.close();
  }
}

export function broadcastSseEvent(
  store: SseStreamStore,
  event: string,
  payload: unknown,
  opts?: BroadcastOptions,
): void {
  const id = ++store.nextEventId;
  const frame = encodeSseFrame(store, id, event, payload);
  if (opts?.replayable !== false) {
    store.ringBuffer.push({id, event, frame});
    if (store.ringBuffer.length > SSE_RING_BUFFER_SIZE) store.ringBuffer.shift();
  }
  if (!store.clients.size) return;
  for (const target of [...store.clients]) sendFrameToClient(target, frame);
}

export function closeAllSseClients(store: SseStreamStore): void {
  for (const client of [...store.clients]) client.close();
  store.clients.clear();
}

function parseLastEventId(req: Request): number | undefined {
  const raw = req.headers.get('last-event-id')?.trim();
  return raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
}

function replayBufferedEvents(
  store: SseStreamStore,
  target: SseClient,
  lastEventId: number,
  emit: SseEmitFn,
  sendStatus: (emit: SseEmitFn) => void,
): void {
  for (const buffered of store.ringBuffer) {
    if (buffered.id > lastEventId) sendFrameToClient(target, buffered.frame);
  }
  sendStatus(emit);
}

export function createSseStreamResponse(params: OpenSseStreamParams): Response {
  const {store, req, securityHeaders, isClosing, jsonError, sendStatus, sendSnapshot} = params;
  if (isClosing()) return jsonError(503, 'Server is shutting down');
  if (store.clients.size >= MAX_SSE_CLIENTS) {
    return jsonError(429, 'Too many concurrent SSE connections');
  }

  const lastEventId = parseLastEventId(req);
  let entry: SseClient | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (isClosing() || req.signal.aborted) {
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
        return;
      }

      const closeClient = () => {
        if (!entry || entry.closed) return;
        entry.closed = true;
        store.clients.delete(entry);
        req.signal.removeEventListener('abort', closeClient);
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      };

      entry = {controller, close: closeClient, closed: false};
      store.clients.add(entry);
      req.signal.addEventListener('abort', closeClient, {once: true});

      const target = entry;
      const emit: SseEmitFn = (event, payload) => {
        sendFrameToClient(target, encodeSseFrame(store, ++store.nextEventId, event, payload));
      };

      if (lastEventId !== undefined) {
        replayBufferedEvents(store, target, lastEventId, emit, sendStatus);
      } else {
        sendSnapshot(emit);
      }
    },
    cancel() {
      entry?.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...securityHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
