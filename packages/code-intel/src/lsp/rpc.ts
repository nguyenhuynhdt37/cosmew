import {FutrynError, type ServiceProcess} from '@cosmew/contracts';

/**
 * JSON-RPC 2.0 trên khung giao thức nền LSP (header `Content-Length`), ADR 0043. Có giới hạn:
 * khối header quá 8 KiB hoặc phần thân quá 64 MiB sẽ đóng kết nối; mọi yêu cầu đều có
 * hạn chót và tôn trọng AbortSignal (gửi `$/cancelRequest`).
 */
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_BODY_BYTES = 64 * 1024 * 1024;
export const LSP_REQUEST_TIMEOUT_MS = 10_000;

type Pending = {resolve(value: unknown): void; reject(error: unknown): void; timer: ReturnType<typeof setTimeout>};

export class JsonRpcConnection {
  private buffer = Buffer.alloc(0);
  private offset = 0;
  private end = 0;
  private frame?: {bodyStart: number; bodyEnd: number};
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly notificationHandlers = new Map<string, (params: unknown) => void>();
  private readonly requestHandlers = new Map<string, (params: unknown) => unknown>();
  private closedReason: string | null = null;
  private readonly closeListeners = new Set<(reason: string) => void>();

  constructor(private readonly process: ServiceProcess) {
    process.onData(chunk => this.receive(chunk));
    process.onExit(code => this.close(`exited (${code ?? 'signal'})`));
  }

  get closed(): boolean {
    return this.closedReason !== null;
  }

  onClose(listener: (reason: string) => void): void {
    this.closeListeners.add(listener);
  }

  onNotification(method: string, handler: (params: unknown) => void): void {
    this.notificationHandlers.set(method, handler);
  }

  onRequest(method: string, handler: (params: unknown) => unknown): void {
    this.requestHandlers.set(method, handler);
  }

  request<T>(method: string, params: unknown, options: {timeoutMs?: number; signal?: AbortSignal} = {}): Promise<T> {
    if (this.closedReason) return Promise.reject(new FutrynError('RUNTIME_UNAVAILABLE'));
    if (options.signal?.aborted) return Promise.reject(new FutrynError('CANCELLED'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
      };
      const onAbort = () => {
        finish();
        this.notify('$/cancelRequest', {id});
        reject(new FutrynError('CANCELLED'));
      };
      const timer = setTimeout(() => {
        finish();
        this.notify('$/cancelRequest', {id});
        reject(new FutrynError('TIMEOUT'));
      }, options.timeoutMs ?? LSP_REQUEST_TIMEOUT_MS);
      options.signal?.addEventListener('abort', onAbort, {once: true});
      this.pending.set(id, {
        resolve: value => {
          finish();
          resolve(value as T);
        },
        reject: error => {
          finish();
          reject(error);
        },
        timer,
      });
      try {
        this.send({jsonrpc: '2.0', id, method, params});
      } catch (error) {
        finish();
        reject(error);
      }
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closedReason) return;
    try {
      this.send({jsonrpc: '2.0', method, params});
    } catch {
      /* đứt ống dẫn: handler exit/close sẽ đóng dứt điểm kết nối */
    }
  }

  close(reason: string): void {
    if (this.closedReason) return;
    this.closedReason = reason;
    this.buffer = Buffer.alloc(0);
    this.frame = undefined;
    this.offset = this.end = 0;
    const inflight = [...this.pending.values()];
    this.pending.clear();
    for (const pending of inflight) {
      clearTimeout(pending.timer);
      pending.reject(new FutrynError('RUNTIME_UNAVAILABLE'));
    }
    for (const listener of this.closeListeners) listener(reason);
  }

  private send(message: unknown): void {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.process.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]));
  }

  private append(chunk: Uint8Array): void {
    if (this.end + chunk.length > this.buffer.length) {
      const remaining = this.end - this.offset;
      const required = remaining + chunk.length;
      if (required > this.buffer.length) {
        const grown = Buffer.allocUnsafe(
          Math.max(required, 4096, Math.min(MAX_HEADER_BYTES + 4 + MAX_BODY_BYTES, this.buffer.length * 2)),
        );
        this.buffer.copy(grown, 0, this.offset, this.end);
        this.buffer = grown;
      } else this.buffer.copyWithin(0, this.offset, this.end);
      this.offset = 0;
      this.end = remaining;
    }
    this.buffer.set(chunk, this.end);
    this.end += chunk.length;
  }

  private receive(chunk: Uint8Array): void {
    if (this.closedReason) return;
    this.append(chunk);
    while (!this.closedReason) {
      const bytes = this.buffer.subarray(this.offset, this.end);
      let frame = this.frame;
      if (!frame) {
        const end = bytes.indexOf('\r\n\r\n');
        if (end < 0) {
          if (bytes.length > MAX_HEADER_BYTES) this.fail('oversized header');
          return;
        }
        if (end > MAX_HEADER_BYTES) return this.fail('oversized header');
        const header = bytes.subarray(0, end).toString('ascii');
        const lengths = header.split('\r\n').filter(line => /^content-length:/i.test(line));
        const match = lengths.length === 1 ? /^content-length: *([0-9]+) *$/i.exec(lengths[0]!) : null;
        if (!match) return this.fail('missing content length');
        const length = Number(match[1]);
        if (!Number.isSafeInteger(length) || length > MAX_BODY_BYTES) return this.fail('oversized body');
        frame = {bodyStart: end + 4, bodyEnd: end + 4 + length};
        this.frame = frame;
      }
      if (bytes.length < frame.bodyEnd) return;
      const body = bytes.toString('utf8', frame.bodyStart, frame.bodyEnd);
      this.frame = undefined;
      this.offset += frame.bodyEnd;
      if (this.offset === this.end) {
        this.offset = this.end = 0;
        if (this.buffer.length > 65_536) this.buffer = Buffer.alloc(0);
      }
      let message: {id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown};
      try {
        message = JSON.parse(body);
      } catch {
        return this.fail('invalid json');
      }
      if (
        !message ||
        typeof message !== 'object' ||
        Array.isArray(message) ||
        (message as {jsonrpc?: string}).jsonrpc !== '2.0'
      )
        return this.fail('invalid message');
      try {
        this.dispatch(message);
      } catch {
        return this.fail('invalid message');
      }
    }
  }

  private dispatch(message: {
    id?: number | string;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: unknown;
  }) {
    if (message.method && message.id !== undefined) {
      // Yêu cầu từ server: trả lời các phương thức đã biết, từ chối phần còn lại (không thực thi gì).
      const handler = this.requestHandlers.get(message.method);
      let result: unknown = null;
      let error: unknown;
      try {
        if (handler) result = handler(message.params);
        else error = {code: -32601, message: 'Method not supported by Cosmew'};
      } catch {
        error = {code: -32603, message: 'Internal error'};
      }
      this.send(error ? {jsonrpc: '2.0', id: message.id, error} : {jsonrpc: '2.0', id: message.id, result});
      return;
    }
    if (message.method) {
      this.notificationHandlers.get(message.method)?.(message.params);
      return;
    }
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      if (message.error) pending.reject(new FutrynError('PROTOCOL'));
      else pending.resolve(message.result ?? null);
    }
  }

  private fail(reason: string): void {
    this.close(reason);
    this.process.kill();
  }
}
