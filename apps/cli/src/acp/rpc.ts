import {once} from 'node:events';
import type {Readable, Writable} from 'node:stream';
import {redactJsonValue} from '../bootstrap/headless';

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_ACTIVE_REQUESTS = 64;
type Id = string | number | null;
type ObjectValue = Record<string, unknown>;
export const object = (value: unknown): ObjectValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : undefined;

const requestKey = (id: string | number) => (typeof id === 'number' ? `n:${id}` : `s:${id}`);

function isBlankBuffer(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i]!;
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0d && byte !== 0x0a) return false;
  }
  return true;
}

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export const invalidParams = (message = 'Invalid params') => new RpcError(-32602, message);

export class AcpConnection {
  private readonly lifecycle = new AbortController();
  readonly signal = this.lifecycle.signal;
  private readonly decoder = new TextDecoder('utf-8', {fatal: true});
  private readonly pending = new Map<string, (value?: unknown) => void>();

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly redact: (text: string) => string,
  ) {}

  notify(method: string, params: object): void {
    this.write({method, params: redactJsonValue(params, this.redact)});
  }

  request(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    if (signal.aborted || this.signal.aborted) return Promise.resolve(undefined);
    const id = 'cosmew-' + crypto.randomUUID();
    return new Promise(resolve => {
      const settle = (value?: unknown) => {
        this.pending.delete(id);
        signal.removeEventListener('abort', cancel);
        resolve(value);
      };
      const cancel = () => {
        settle();
        this.notify('$/cancel_request', {requestId: id});
      };
      this.pending.set(id, settle);
      signal.addEventListener('abort', cancel, {once: true});
      if (!this.write({id, method, params: redactJsonValue(params, this.redact)})) settle();
    });
  }

  async drain(signal?: AbortSignal): Promise<void> {
    const waitSignal = signal ? AbortSignal.any([this.signal, signal]) : this.signal;
    if (this.output.writableNeedDrain) await once(this.output, 'drain', {signal: waitSignal});
  }

  /** After-response callbacks publish notifications only once the client knows the session ID. */
  async run(
    handle: (
      method: string,
      params: unknown,
      afterReply: (callback: () => void, onReplyFailed?: () => void) => void,
      requestSignal: AbortSignal,
    ) => unknown,
    signal?: AbortSignal,
  ): Promise<void> {
    const active = new Set<Promise<void>>();
    const inflight = new Map<string, Set<AbortController>>();
    const disconnect = () => {
      this.lifecycle.abort();
      this.input.destroy();
    };
    signal?.addEventListener('abort', disconnect, {once: true});
    this.output.on('error', disconnect);
    if (signal?.aborted) disconnect();
    try {
      for await (const line of readLines(this.input)) {
        if (line !== undefined && isBlankBuffer(line)) continue;
        const message = this.parse(line);
        if (!message) continue;
        if (!Object.hasOwn(message, 'method')) {
          if (typeof message.id === 'string' && Object.hasOwn(message, 'result') !== Object.hasOwn(message, 'error'))
            this.pending.get(message.id)?.(message.error === undefined ? message.result : undefined);
          continue;
        }
        const id = message.id as Id | undefined;
        if (id === undefined) {
          if (message.method === '$/cancel_request') {
            const cancelParams = object(message.params);
            const rawTarget =
              cancelParams && Object.hasOwn(cancelParams, 'requestId') ? cancelParams.requestId : cancelParams?.id;
            if (typeof rawTarget === 'string' || (typeof rawTarget === 'number' && Number.isSafeInteger(rawTarget))) {
              const controllers = inflight.get(requestKey(rawTarget));
              if (controllers) {
                for (const controller of controllers) controller.abort();
              }
            }
          } else if (message.method === 'session/cancel') {
            handle('session/cancel', message.params, () => {}, this.signal);
          }
          continue;
        }
        if (active.size >= MAX_ACTIVE_REQUESTS) {
          this.error(id, new RpcError(-32603, 'Too many concurrent ACP requests'));
          continue;
        }
        const controller = new AbortController();
        const requestSignal = AbortSignal.any([this.signal, controller.signal]);
        const key = typeof id === 'string' || typeof id === 'number' ? requestKey(id) : undefined;
        if (key !== undefined) {
          let set = inflight.get(key);
          if (!set) {
            set = new Set();
            inflight.set(key, set);
          }
          set.add(controller);
        }
        const callbacks: (() => void)[] = [];
        const failCallbacks: (() => void)[] = [];
        const runFailCallbacks = () => {
          for (const callback of failCallbacks) {
            try {
              callback();
            } catch {
              // Best-effort cleanup when the response was not sent.
            }
          }
        };
        const request = Promise.resolve()
          .then(() =>
            handle(
              message.method as string,
              message.params,
              (callback, onReplyFailed) => {
                callbacks.push(callback);
                if (onReplyFailed) failCallbacks.push(onReplyFailed);
              },
              requestSignal,
            ),
          )
          .then(result => {
            // Provider verification can register credentials after this request was read.
            if (typeof id === 'string' && this.redact(id) !== id) {
              runFailCallbacks();
              this.error(null, new RpcError(-32600, 'Invalid JSON-RPC request ID'));
              return;
            }
            if (!this.write({id, result: redactJsonValue(result ?? {}, this.redact)})) {
              runFailCallbacks();
              this.error(id, new RpcError(-32603, 'ACP response exceeds the transport limit'));
              return;
            }
            for (const callback of callbacks) {
              try {
                callback();
              } catch {
                // A failure after the response cannot be reported as a second response.
                disconnect();
                break;
              }
            }
          })
          .catch(error => {
            runFailCallbacks();
            this.error(id, error instanceof RpcError ? error : new RpcError(-32603, 'Internal ACP error'));
          })
          .finally(() => {
            if (key !== undefined) {
              const set = inflight.get(key);
              if (set) {
                set.delete(controller);
                if (set.size === 0) inflight.delete(key);
              }
            }
            active.delete(request);
          });
        active.add(request);
      }
    } catch (error) {
      if (!this.signal.aborted) throw error;
    } finally {
      this.lifecycle.abort();
      for (const set of inflight.values()) {
        for (const controller of set) controller.abort();
      }
      inflight.clear();
      for (const settle of this.pending.values()) settle();
      await Promise.allSettled(active);
      this.output.off('error', disconnect);
      signal?.removeEventListener('abort', disconnect);
    }
  }

  private parse(line: Buffer | undefined): ObjectValue | undefined {
    let value: unknown;
    try {
      if (!line) throw new Error();
      value = JSON.parse(this.decoder.decode(line));
    } catch {
      this.error(null, new RpcError(-32700, 'Malformed or oversized JSON-RPC message'));
      return;
    }
    const message = object(value);
    const id = message?.id;
    const validId =
      id === null ||
      (typeof id === 'number' && Number.isSafeInteger(id)) ||
      (typeof id === 'string' && id.length <= 1024 && this.redact(id) === id);
    if (
      !message ||
      message.jsonrpc !== '2.0' ||
      (Object.hasOwn(message, 'id') && !validId) ||
      (Object.hasOwn(message, 'method') && typeof message.method !== 'string') ||
      (!Object.hasOwn(message, 'method') &&
        !(validId && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))))
    ) {
      this.error(validId ? (id as Id) : null, new RpcError(-32600, 'Invalid JSON-RPC request'));
      return;
    }
    return message;
  }

  private error(id: Id, error: RpcError): void {
    const safeId = typeof id === 'string' && this.redact(id) !== id ? null : id;
    this.write({id: safeId, error: {code: error.code, message: this.redact(error.message)}});
  }

  private write(message: object): boolean {
    if (this.signal.aborted) return false;
    const line = JSON.stringify({jsonrpc: '2.0', ...message}) + '\n';
    const size = Buffer.byteLength(line) - 1;
    if (size > MAX_LINE_BYTES) return false;
    // Drain as the peer reads. Shut down if a stalled peer lets the queue grow without bound.
    if (this.output.writableLength > MAX_LINE_BYTES) {
      this.lifecycle.abort();
      this.input.destroy();
      return false;
    }
    this.output.write(line);
    return true;
  }
}

/** Count bytes before decoding. Discard an oversized frame up to its newline, then resume. */
async function* readLines(input: Readable): AsyncGenerator<Buffer | undefined> {
  let frame = Buffer.alloc(4096);
  let bytes = 0;
  for await (const chunk of input) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < data.length) {
      const newline = data.indexOf(10, start);
      const end = newline === -1 ? data.length : newline;
      const size = bytes + end - start;
      if (size <= MAX_LINE_BYTES) {
        if (size > frame.length) {
          const grown = Buffer.allocUnsafe(Math.min(MAX_LINE_BYTES, Math.max(size, frame.length * 2)));
          frame.copy(grown, 0, 0, bytes);
          frame = grown;
        }
        data.copy(frame, bytes, start, end);
      }
      bytes = Math.min(size, MAX_LINE_BYTES + 1);
      if (newline === -1) break;
      yield bytes > MAX_LINE_BYTES ? undefined : frame.subarray(0, bytes);
      bytes = 0;
      start = end + 1;
    }
  }
  if (bytes) yield bytes > MAX_LINE_BYTES ? undefined : frame.subarray(0, bytes);
}
