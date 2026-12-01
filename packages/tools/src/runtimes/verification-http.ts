import {Agent, request, type IncomingHttpHeaders} from 'node:http';
import {connect, type Socket} from 'node:net';
import {isDeepStrictEqual} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import type {HttpAssertion, RunningVerificationTask} from '@cosmew/contracts';

import {canInspectLocalListeners, inspectProc, ownedSocket, type Endpoint} from './verification-http-inspect';

export {canInspectLocalListeners} from './verification-http-inspect';
const RESPONSE_LIMIT = 64 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
export function localProbeURL(raw: string): URL | undefined {
  // Check the input spelling as well as the canonical URL: WHATWG accepts alternative numeric IP encodings.
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?(?:[/?]|$)/i.test(raw) || /[\s\\]/.test(raw))
    return;
  try {
    const url = new URL(raw);
    if (
      LOOPBACK.has(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.port !== '0' &&
      url.href.length <= 2048
    )
      return url;
  } catch {
    // Invalid port or URL.
  }
}

function openSocket(endpoint: Endpoint, signal: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({...endpoint, signal});
    socket.once('error', reject);
    socket.once('connect', () => resolve(socket));
  });
}

type Response = {status: number; headers: IncomingHttpHeaders; body: string; truncated: boolean};
function skipSentPrefix(socket: Socket, prefix: string): void {
  const expected = prefix.charCodeAt(0);
  const originalWrite = socket.write.bind(socket);
  let pending = true;
  (socket as unknown as {write: (...args: unknown[]) => boolean}).write = (
    chunk: unknown,
    ...rest: unknown[]
  ): boolean => {
    if (pending) {
      if (typeof chunk === 'string' && chunk.length > 0 && chunk.charCodeAt(0) === expected) {
        pending = false;
        socket.write = originalWrite;
        const remainder = chunk.slice(1);
        if (!remainder.length) {
          const callback = rest.find((arg): arg is () => void => typeof arg === 'function');
          if (callback) queueMicrotask(callback);
          return true;
        }
        return (originalWrite as (...args: unknown[]) => boolean)(remainder, ...rest);
      }
      if (chunk instanceof Uint8Array && chunk.byteLength > 0 && chunk[0] === expected) {
        pending = false;
        socket.write = originalWrite;
        const remainder = chunk.subarray(1);
        if (!remainder.byteLength) {
          const callback = rest.find((arg): arg is () => void => typeof arg === 'function');
          if (callback) queueMicrotask(callback);
          return true;
        }
        return (originalWrite as (...args: unknown[]) => boolean)(remainder, ...rest);
      }
    }
    return (originalWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
  };
}

function observeResponse(
  socket: Socket,
  url: URL,
  method: string,
  body: string | undefined,
  signal: AbortSignal,
  sentPrefix?: string,
  headers?: Readonly<Record<string, string>>,
): Promise<Response> {
  if (sentPrefix) skipSentPrefix(socket, sentPrefix);
  // The agent may use only the connection whose accepted peer we already identified.
  const agent = new Agent();
  agent.createConnection = () => socket;
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        agent,
        method,
        signal,
        host: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        maxHeaderSize: 8192,
        headers: {
          ...(body === undefined ? {} : {'content-type': 'application/json'}),
          ...headers,
          host: url.host,
          connection: 'close',
          ...(body === undefined ? {} : {'content-length': Buffer.byteLength(body)}),
        },
      },
      response => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        const complete = (truncated: boolean) =>
          resolve({
            status: response.statusCode!,
            headers: response.headers,
            body: Buffer.concat(chunks, bytes).toString('utf8'),
            truncated,
          });
        response.on('error', reject);
        response.on('data', (chunk: Buffer) => {
          const room = RESPONSE_LIMIT - bytes;
          chunks.push(chunk.subarray(0, room));
          bytes += Math.min(room, chunk.length);
          if (chunk.length > room) {
            complete(true);
            response.destroy();
          }
        });
        response.on('end', () => complete(false));
      },
    );
    req.on('error', reject);
    req.end(body);
  }).finally(() => agent.destroy());
}

const httpRuntime = {platform: process.platform, canInspectLocalListeners, inspectProc, ownedSocket, openSocket};

async function soleOwnedListener(
  inspect: typeof inspectProc,
  rootPid: number,
  endpoint: Endpoint,
  signal: AbortSignal,
) {
  const {listeners, unavailable} = await inspect(rootPid, endpoint, signal);
  if (unavailable || listeners?.rows.length !== 1) return;
  const inode = listeners.rows[0]?.inode;
  if (!inode) return;
  const owner = listeners.owners.get(inode);
  if (owner)
    return {
      identity: {inode, rootStart: listeners.rootStart, pid: owner.pid, start: owner.start},
      establishedPorts: listeners.establishedPorts,
      synRecvPorts: listeners.synRecvPorts,
    };
}

export async function observeLocalHttp(
  url: URL,
  method: string,
  body: string | undefined,
  getTask: () => RunningVerificationTask | undefined,
  permitted: () => boolean,
  signal: AbortSignal,
  runtime = httpRuntime,
  headers?: Readonly<Record<string, string>>,
): Promise<{response: Response; processId: number}> {
  if (!runtime.canInspectLocalListeners()) throw new Error('Port ownership inspection is unavailable on this host.');
  const task = getTask();
  if (!task) throw new Error('The background task is no longer owned and running.');
  const stillOwned = () => {
    const current = getTask();
    return permitted() && current?.processId === task.processId && current.startedAt === task.startedAt;
  };
  const port = Number(url.port || 80);
  const linux = runtime.platform === 'linux';
  const endpoints: Endpoint[] =
    url.hostname === 'localhost'
      ? [
          {host: '127.0.0.1', port},
          {host: '::1', port},
        ]
      : [{host: url.hostname === '[::1]' ? '::1' : '127.0.0.1', port}];
  while (stillOwned()) {
    signal.throwIfAborted();
    for (const endpoint of endpoints) {
      const listener = linux
        ? await soleOwnedListener(runtime.inspectProc, task.processId, endpoint, signal)
        : undefined;
      if (linux ? !listener : !(await runtime.ownedSocket(task.processId, endpoint, signal))) continue;
      if (!stillOwned()) continue;
      const socket = await runtime.openSocket(endpoint, signal).catch(() => undefined);
      if (!socket) continue;
      try {
        // The listen-to-connect race can connect to a replacement listener. Verify the accepted
        // peer of this exact socket before sending the HTTP request, even with no run marker.
        let peer: number | undefined;
        let sentPrefix: string | undefined;
        const swallowPreRequestError = () => {};
        socket.on('error', swallowPreRequestError);
        const clientPort = socket.localPort;
        for (let attempt = 0; attempt < 4 && clientPort && !socket.destroyed && stillOwned(); attempt++) {
          peer = await runtime.ownedSocket(task.processId, endpoint, signal, clientPort);
          if (attempt === 0 && listener) {
            // TCP_DEFER_ACCEPT can keep the server peer in SYN_RECV until the first byte.
            // Recheck the listener's inode and process identities immediately before a possible wake byte.
            const current = await soleOwnedListener(runtime.inspectProc, task.processId, endpoint, signal);
            signal.throwIfAborted();
            if (
              !current ||
              !isDeepStrictEqual(current.identity, listener.identity) ||
              !stillOwned() ||
              socket.destroyed
            ) {
              peer = undefined;
              break;
            }
            if (
              !peer &&
              !current.establishedPorts.has(clientPort) &&
              current.synRecvPorts.has(clientPort) &&
              method[0]
            ) {
              sentPrefix = method[0];
              socket.write(sentPrefix);
            }
          }
          if (peer) break;
          await delay(25, undefined, {signal});
        }
        socket.off('error', swallowPreRequestError);
        if (!peer || !stillOwned() || socket.destroyed) {
          if (sentPrefix) throw new Error('The awakened HTTP socket could not be attested.');
          continue;
        }
        // Send exactly once. Never redirect or retry a sent request.
        const response = await observeResponse(socket, url, method, body, signal, sentPrefix, headers);
        if (!permitted()) throw new Error('HTTP verification permission changed.');
        return {response, processId: peer};
      } finally {
        socket.destroy();
      }
    }
    await delay(100, undefined, {signal});
  }
  throw new Error('The background task stopped before the endpoint could be observed.');
}

function jsonAt(body: string, pointer: string): unknown {
  try {
    let value: unknown = JSON.parse(body);
    for (const part of pointer.split('/').slice(1)) {
      const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  } catch {
    return undefined;
  }
}

export function assertHttp(response: Response, assertion: HttpAssertion): boolean {
  switch (assertion.kind) {
    case 'status':
      return response.status === assertion.equals;
    case 'header': {
      const header = response.headers[assertion.name.toLowerCase()];
      return Array.isArray(header) ? header.includes(assertion.equals) : header === assertion.equals;
    }
    case 'body_contains':
      return response.body.includes(assertion.text);
    case 'json_equals':
      return !response.truncated && isDeepStrictEqual(jsonAt(response.body, assertion.path), assertion.equals);
  }
}
