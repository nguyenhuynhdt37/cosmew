import {chmodSync, lstatSync, mkdirSync, unlinkSync} from 'node:fs';
import {createConnection, createServer, type Socket} from 'node:net';
import {dirname, isAbsolute, relative} from 'node:path';
import {TextDecoder} from 'node:util';
import {readOptimizationFlags} from '@cosmew/contracts';
import type {
  BackendExitedEvent,
  RemoteBackendMessage,
  RemoteClientMessage,
  RemoteClientTransport,
  RemoteHostTransport,
} from './protocol';

const MAX_FRAME_BYTES = 32 * 1024 * 1024;

export class IpcFrameTooLargeError extends Error {
  constructor() {
    super('Backend IPC message exceeds the frame size limit.');
  }
}

export function ensurePrivateRunDirectory(directory: string): void {
  mkdirSync(directory, {recursive: true, mode: 0o700});
  checkPrivateRunDirectory(directory);
}

function checkPrivateRunDirectory(directory: string): void {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) {
    throw new Error('Backend run directory must be owned by the current user and have mode 0700.');
  }
}

function socketAddress(path: string): string {
  // sun_path includes a terminating NUL. Bun may otherwise truncate an overlong path.
  const maxBytes = process.platform === 'darwin' || process.platform.endsWith('bsd') ? 103 : 107;
  const paths = [path, relative(process.cwd(), path)];
  if (process.platform === 'darwin' && /^\/private\/(tmp|var)\//.test(path)) paths.push(path.slice('/private'.length));
  const address = paths.find(candidate => Buffer.byteLength(candidate) <= maxBytes);
  if (!isAbsolute(path) || path.includes('\0') || !address) {
    throw new Error('Backend Unix socket requires a short absolute path. Use a shorter COSMEW_HOME or --standalone.');
  }
  return address;
}

export function frameSocket<Incoming, Outgoing>(socket: Socket, maxFrameBytes = MAX_FRAME_BYTES) {
  const runtime = readOptimizationFlags().runtime;
  const listeners = new Set<(message: Incoming) => void>();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let pending = Buffer.alloc(0);
  let length = 0;

  socket.on('data', (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length && !socket.destroyed) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      let raw: unknown;
      try {
        const fragment = chunk.subarray(start, end);
        const total = length + fragment.length;
        if (total > maxFrameBytes) throw new Error('IPC frame exceeds size limit.');
        let frame = fragment;
        if (length || newline < 0) {
          if (total > pending.length) {
            const grown = Buffer.allocUnsafe(Math.min(maxFrameBytes, Math.max(total, 4096, pending.length * 2)));
            pending.copy(grown, 0, 0, length);
            pending = grown;
          }
          fragment.copy(pending, length);
          length = total;
          frame = pending.subarray(0, length);
        }
        if (newline < 0) break;
        raw = JSON.parse(decoder.decode(frame));
        if (!raw || typeof raw !== 'object' || !('type' in raw) || typeof raw.type !== 'string') {
          throw new Error('Invalid IPC message.');
        }
        if (pending.length > 65536) pending = Buffer.alloc(0);
        length = 0;
      } catch {
        socket.destroy();
        return;
      }
      for (const listener of [...listeners]) {
        try {
          listener(raw as Incoming);
        } catch {
          /* Isolate observer errors from the socket lifecycle. */
        }
      }
      start = end + 1;
    }
  });
  socket.once('close', () => {
    pending = Buffer.alloc(0);
    listeners.clear();
  });
  return {
    send(message: Outgoing): void {
      if (socket.destroyed) throw new Error('Backend socket is closed.');
      const frame = JSON.stringify(message) + '\n';
      const bytes = Buffer.byteLength(frame);
      if (runtime && bytes - 1 > maxFrameBytes) throw new IpcFrameTooLargeError();
      if (bytes - 1 > maxFrameBytes || socket.writableLength + bytes > 2 * (maxFrameBytes + 1)) {
        socket.destroy();
        throw new Error('Backend socket write exceeds frame or queue limit.');
      }
      socket.write(frame);
    },
    onMessage(listener: (message: Incoming) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close(): void {
      socket.destroy();
    },
  };
}

/** The launcher probes and reclaims a stale endpoint before starting a replacement. */
export async function createUnixSocketServer(
  socketPath: string,
  options: {onConnection(transport: RemoteHostTransport): void; maxFrameBytes?: number},
): Promise<{close(): Promise<void>}> {
  const address = socketAddress(socketPath);
  ensurePrivateRunDirectory(dirname(socketPath));
  if (lstatSync(socketPath, {throwIfNoEntry: false})) {
    throw Object.assign(new Error('Backend socket path already exists.'), {code: 'EADDRINUSE'});
  }
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    const framed = frameSocket<RemoteClientMessage, RemoteBackendMessage>(socket, options.maxFrameBytes);
    try {
      options.onConnection({
        ...framed,
        onDisconnect(listener) {
          socket.once('close', listener);
          return () => socket.off('close', listener);
        },
      });
    } catch {
      socket.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({path: address}, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const bound = lstatSync(socketPath);
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= new Promise<void>((resolve, reject) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => {
        try {
          const current = lstatSync(socketPath, {throwIfNoEntry: false});
          if (current?.isSocket() && current.ino === bound.ino && current.dev === bound.dev) unlinkSync(socketPath);
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
    return closing;
  };
  try {
    if (!bound.isSocket() || bound.uid !== process.getuid?.()) throw new Error('Invalid backend socket ownership.');
    chmodSync(socketPath, 0o600);
  } catch (error) {
    await close();
    throw error;
  }
  return {close};
}

export async function connectUnixSocketClient(
  socketPath: string,
  options: {timeoutMs?: number; maxFrameBytes?: number} = {},
): Promise<RemoteClientTransport> {
  const address = socketAddress(socketPath);
  checkPrivateRunDirectory(dirname(socketPath));
  const stat = lstatSync(socketPath);
  if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) {
    if (stat.isSocket() && stat.uid === process.getuid?.() && (stat.mode & 0o777) === 0o700) {
      throw Object.assign(new Error('Backend socket is being secured.'), {code: 'EAGAIN'});
    }
    throw new Error('Backend endpoint must be a Unix socket owned by the current user with mode 0600.');
  }

  const socket = createConnection({path: address});
  const framed = frameSocket<RemoteBackendMessage, RemoteClientMessage>(socket, options.maxFrameBytes);
  const exitListeners = new Set<(event: BackendExitedEvent) => void>();
  let socketError: Error | undefined;
  let exited: BackendExitedEvent | undefined;
  socket.on('error', error => {
    socketError = error;
  });
  socket.once('close', () => {
    exited = {exitCode: null, signalCode: null, reason: socketError?.message ?? 'Backend socket closed.'};
    for (const listener of exitListeners) listener(exited);
    exitListeners.clear();
  });

  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      socket.off('connect', connected);
      socket.off('close', closed);
    };
    const connected = () => {
      finish();
      resolve();
    };
    const closed = () => {
      finish();
      reject(socketError ?? new Error('Backend socket closed before connecting.'));
    };
    const timer = setTimeout(() => {
      finish();
      socket.destroy();
      reject(new Error('Connecting to the backend Unix socket timed out.'));
    }, options.timeoutMs ?? 1_000);
    socket.once('connect', connected);
    socket.once('close', closed);
  });

  return {
    ...framed,
    onExit(listener) {
      if (exited) listener(exited);
      else exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
  };
}
