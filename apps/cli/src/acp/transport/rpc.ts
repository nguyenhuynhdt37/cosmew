import {once} from 'node:events';
import type {Readable, Writable} from 'node:stream';
import {redactJsonValue} from '../../shared/redact-json';
import {MAX_LINE_BYTES, RpcError, type RpcId} from './errors';
import {isBlankBuffer, parseRpcFrame, readLines} from './line-reader';
import {dispatchRpcMessage, InflightTracker, type RpcDispatchHost, type RpcRequestHandler} from './rpc-dispatch';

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
  async run(handle: RpcRequestHandler, signal?: AbortSignal): Promise<void> {
    const active = new Set<Promise<void>>();
    const inflight = new InflightTracker();
    const disconnect = () => {
      this.lifecycle.abort();
      this.input.destroy();
    };
    const host: RpcDispatchHost = {
      signal: this.signal,
      redact: this.redact,
      write: message => this.write(message),
      sendError: (id, error) => this.error(id, error),
      disconnect,
      resolvePending: (id, value) => this.pending.get(id)?.(value),
    };
    signal?.addEventListener('abort', disconnect, {once: true});
    this.output.on('error', disconnect);
    if (signal?.aborted) disconnect();
    try {
      for await (const line of readLines(this.input)) {
        if (line !== undefined && isBlankBuffer(line)) continue;
        const parsed = parseRpcFrame(line, this.decoder, this.redact);
        if (!parsed.ok) {
          this.error(parsed.id, parsed.error);
          continue;
        }
        dispatchRpcMessage(host, inflight, active, handle, parsed.message);
      }
    } catch (error) {
      if (!this.signal.aborted) throw error;
    } finally {
      this.lifecycle.abort();
      inflight.abortAll();
      for (const settle of this.pending.values()) settle();
      await Promise.allSettled(active);
      this.output.off('error', disconnect);
      signal?.removeEventListener('abort', disconnect);
    }
  }

  private error(id: RpcId, error: RpcError): void {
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
