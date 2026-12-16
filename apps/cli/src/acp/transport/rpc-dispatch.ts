import {redactJsonValue} from '../../shared/redact-json';
import {MAX_ACTIVE_REQUESTS, object, requestKey, RpcError, type ObjectValue, type RpcId} from './errors';

export type RpcAfterReply = (callback: () => void, onReplyFailed?: () => void) => void;

export type RpcRequestHandler = (
  method: string,
  params: unknown,
  afterReply: RpcAfterReply,
  requestSignal: AbortSignal,
) => unknown;

export interface RpcDispatchHost {
  readonly signal: AbortSignal;
  redact(text: string): string;
  write(message: object): boolean;
  sendError(id: RpcId, error: RpcError): void;
  disconnect(): void;
  resolvePending(id: string, value: unknown): void;
}

export class InflightTracker {
  private readonly entries = new Map<string, Set<AbortController>>();

  add(key: string, controller: AbortController): void {
    let set = this.entries.get(key);
    if (!set) {
      set = new Set();
      this.entries.set(key, set);
    }
    set.add(controller);
  }

  remove(key: string, controller: AbortController): void {
    const set = this.entries.get(key);
    if (!set) return;
    set.delete(controller);
    if (set.size === 0) this.entries.delete(key);
  }

  abortKey(key: string): void {
    const controllers = this.entries.get(key);
    if (!controllers) return;
    for (const controller of controllers) controller.abort();
  }

  abortAll(): void {
    for (const set of this.entries.values()) {
      for (const controller of set) controller.abort();
    }
    this.entries.clear();
  }
}

function runFailCallbacks(callbacks: readonly (() => void)[]): void {
  for (const callback of callbacks) {
    try {
      callback();
    } catch {
      // Dọn dẹp hết mức có thể khi phản hồi chưa được gửi.
    }
  }
}

function runAfterReplyCallbacks(callbacks: readonly (() => void)[], disconnect: () => void): void {
  for (const callback of callbacks) {
    try {
      callback();
    } catch {
      // Lỗi xảy ra sau khi đã phản hồi không thể báo lại như một phản hồi thứ hai.
      disconnect();
      break;
    }
  }
}

function handleNotification(
  message: ObjectValue,
  inflight: InflightTracker,
  handle: RpcRequestHandler,
  signal: AbortSignal,
): void {
  if (message.method === '$/cancel_request') {
    const cancelParams = object(message.params);
    const rawTarget =
      cancelParams && Object.hasOwn(cancelParams, 'requestId') ? cancelParams.requestId : cancelParams?.id;
    if (typeof rawTarget === 'string' || (typeof rawTarget === 'number' && Number.isSafeInteger(rawTarget))) {
      inflight.abortKey(requestKey(rawTarget));
    }
    return;
  }
  if (message.method === 'session/cancel') {
    handle('session/cancel', message.params, () => {}, signal);
  }
}

function startRpcRequest(
  host: RpcDispatchHost,
  inflight: InflightTracker,
  active: Set<Promise<void>>,
  handle: RpcRequestHandler,
  id: RpcId,
  method: string,
  params: unknown,
): void {
  const controller = new AbortController();
  const requestSignal = AbortSignal.any([host.signal, controller.signal]);
  const key = typeof id === 'string' || typeof id === 'number' ? requestKey(id) : undefined;
  if (key !== undefined) inflight.add(key, controller);

  const callbacks: (() => void)[] = [];
  const failCallbacks: (() => void)[] = [];
  const afterReply: RpcAfterReply = (callback, onReplyFailed) => {
    callbacks.push(callback);
    if (onReplyFailed) failCallbacks.push(onReplyFailed);
  };

  const request = Promise.resolve()
    .then(() => handle(method, params, afterReply, requestSignal))
    .then(result => {
      // Quá trình xác minh provider có thể đăng ký thông tin xác thực sau khi yêu cầu này được đọc.
      if (typeof id === 'string' && host.redact(id) !== id) {
        runFailCallbacks(failCallbacks);
        host.sendError(null, new RpcError(-32600, 'Invalid JSON-RPC request ID'));
        return;
      }
      if (!host.write({id, result: redactJsonValue(result ?? {}, host.redact)})) {
        runFailCallbacks(failCallbacks);
        host.sendError(id, new RpcError(-32603, 'ACP response exceeds the transport limit'));
        return;
      }
      runAfterReplyCallbacks(callbacks, host.disconnect);
    })
    .catch(error => {
      runFailCallbacks(failCallbacks);
      host.sendError(id, error instanceof RpcError ? error : new RpcError(-32603, 'Internal ACP error'));
    })
    .finally(() => {
      if (key !== undefined) inflight.remove(key, controller);
      active.delete(request);
    });
  active.add(request);
}

export function dispatchRpcMessage(
  host: RpcDispatchHost,
  inflight: InflightTracker,
  active: Set<Promise<void>>,
  handle: RpcRequestHandler,
  message: ObjectValue,
): void {
  if (!Object.hasOwn(message, 'method')) {
    if (typeof message.id === 'string' && Object.hasOwn(message, 'result') !== Object.hasOwn(message, 'error')) {
      host.resolvePending(message.id, message.error === undefined ? message.result : undefined);
    }
    return;
  }
  const id = message.id as RpcId | undefined;
  if (id === undefined) {
    handleNotification(message, inflight, handle, host.signal);
    return;
  }
  if (active.size >= MAX_ACTIVE_REQUESTS) {
    host.sendError(id, new RpcError(-32603, 'Too many concurrent ACP requests'));
    return;
  }
  startRpcRequest(host, inflight, active, handle, id, message.method as string, message.params);
}
