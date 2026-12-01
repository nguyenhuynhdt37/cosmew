import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {Agent, request, type IncomingHttpHeaders} from 'node:http';
import {connect, type Socket} from 'node:net';
import {promisify, isDeepStrictEqual} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import type {HttpAssertion, RunningVerificationTask} from '@cosmew/contracts';

const inspect = promisify(execFile);
const RESPONSE_LIMIT = 64 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const LSOF = ['/usr/sbin/lsof', '/usr/bin/lsof'].find(existsSync);
export const canInspectLocalListeners = !!LSOF && ['darwin', 'linux'].includes(process.platform);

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

type Endpoint = {host: '127.0.0.1' | '::1'; port: number};
const socketName = ({host, port}: Endpoint) => (host === '::1' ? `[::1]:${port}` : `127.0.0.1:${port}`);

async function ownedSocket(
  task: RunningVerificationTask,
  endpoint: Endpoint,
  signal: AbortSignal,
  clientPort?: number,
): Promise<number | undefined> {
  if (!LSOF || process.platform === 'win32') return;
  try {
    const established = clientPort !== undefined;
    const {stdout} = await inspect(
      LSOF,
      [
        '-nP',
        '-a',
        '-g',
        String(task.processId),
        `-iTCP:${endpoint.port}`,
        established ? '-sTCP:ESTABLISHED' : '-sTCP:LISTEN',
        '-Fpgtn',
      ],
      {timeout: 750, signal, maxBuffer: 64 * 1024, env: {LC_ALL: 'C', PATH: '/usr/bin:/bin'}},
    );
    const local = socketName(endpoint);
    let pid = 0;
    let group = 0;
    let family = '';
    for (const line of stdout.split('\n')) {
      const field = line[0];
      const value = line.slice(1);
      if (field === 'p') {
        pid = Number(value);
        group = 0;
      } else if (field === 'g') group = Number(value);
      else if (field === 't') family = value;
      else if (field === 'n' && pid > 0 && group === task.processId) {
        const ipv4Mapped = value.replace(/\[::ffff:(?:127\.0\.0\.1|7f00:1)\]/gi, '127.0.0.1');
        if (
          established
            ? ipv4Mapped === `${local}->${socketName({...endpoint, port: clientPort})}`
            : value === local ||
              (value === `*:${endpoint.port}` && (endpoint.host === '::1' || family === 'IPv4' || family === 'IPv6'))
        )
          return pid;
      }
    }
  } catch {
    signal.throwIfAborted();
    // lsof exits 1 for a target with no matching socket. Inspection errors also fail closed.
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
function observeResponse(
  socket: Socket,
  url: URL,
  method: string,
  body: string | undefined,
  signal: AbortSignal,
): Promise<Response> {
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
          Host: url.host,
          Connection: 'close',
          ...(body === undefined
            ? {}
            : {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)}),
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

export async function observeLocalHttp(
  url: URL,
  method: string,
  body: string | undefined,
  getTask: () => RunningVerificationTask | undefined,
  permitted: () => boolean,
  signal: AbortSignal,
): Promise<{response: Response; processId: number}> {
  if (!canInspectLocalListeners) throw new Error('Port ownership inspection is unavailable on this host.');
  const task = getTask();
  if (!task) throw new Error('The background task is no longer owned and running.');
  const stillOwned = () => {
    const current = getTask();
    return permitted() && current?.processId === task.processId && current.startedAt === task.startedAt;
  };
  const port = Number(url.port || 80);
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
      if (!(await ownedSocket(task, endpoint, signal)) || !stillOwned()) continue;
      const socket = await openSocket(endpoint, signal).catch(() => undefined);
      if (!socket) continue;
      try {
        // The listen-to-connect race can connect to a replacement listener. Verify the accepted
        // peer of this exact socket before sending any HTTP bytes, even when there is no run marker.
        let peer: number | undefined;
        for (let attempt = 0; attempt < 4 && socket.localPort && !socket.destroyed && stillOwned(); attempt++) {
          peer = await ownedSocket(task, endpoint, signal, socket.localPort);
          if (peer) break;
          await delay(25, undefined, {signal});
        }
        if (!peer || !stillOwned() || socket.destroyed) continue;
        // Send exactly once, including POST. Never redirect or retry a sent request.
        const response = await observeResponse(socket, url, method, body, signal);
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
