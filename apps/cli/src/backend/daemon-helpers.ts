import {dlopen, read} from 'bun:ffi';
import {closeSync, constants, existsSync, fstatSync, lstatSync, openSync, unlinkSync, type Stats} from 'node:fs';
import {createConnection} from 'node:net';
import {CosmewError} from '@cosmew/contracts';
import {RemoteBackendError} from '@cosmew/sdk';
import {readDaemonMetadata} from './shared';

export const RETRY_DELAY_MS = 30;
const SOCKET_PROBE_TIMEOUT_MS = 100;

function probeSocketAddress(socketPath: string): string {
  const maxBytes = process.platform === 'darwin' || process.platform.endsWith('bsd') ? 103 : 107;
  if (
    process.platform === 'darwin' &&
    Buffer.byteLength(socketPath) > maxBytes &&
    /^\/private\/(tmp|var)\//.test(socketPath)
  ) {
    return socketPath.slice('/private'.length);
  }
  return socketPath;
}

/**
 * Directly probe whether any listener accepts connections on `socketPath` (owned by the current user).
 * Used only while holding the launch flock to distinguish a live daemon in the brief listen->chmod
 * window from a dead stale socket left behind after a crash before `chmodSync(0o600)`.
 */
export function probeUnixSocket(
  socketPath: string,
  timeoutMs = SOCKET_PROBE_TIMEOUT_MS,
): Promise<'refused' | 'alive' | 'unknown'> {
  return new Promise(resolveProbe => {
    const socket = createConnection({path: probeSocketAddress(socketPath)});
    let settled = false;
    const finish = (result: 'refused' | 'alive' | 'unknown') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolveProbe(result);
    };
    const timer = setTimeout(() => finish('unknown'), timeoutMs);
    timer.unref?.();
    socket.once('connect', () => finish('alive'));
    socket.once('error', error => {
      const code = (error as NodeJS.ErrnoException)?.code;
      finish(code === 'ECONNREFUSED' || code === 'ENOENT' ? 'refused' : 'unknown');
    });
  });
}

export function reclaimStaleSocket(socketPath: string, metadataPath: string, before: Stats): boolean {
  const current = lstatSync(socketPath, {throwIfNoEntry: false});
  if (
    !current?.isSocket() ||
    current.uid !== process.getuid?.() ||
    current.dev !== before.dev ||
    current.ino !== before.ino
  ) {
    return false;
  }
  // A successful bind owns this inode until close. Reclaim only a dead endpoint
  // that still has the identity we probed. Remove its metadata before exposing the name.
  const metadata = readDaemonMetadata(metadataPath);
  if (metadata?.dev === before.dev && metadata.ino === before.ino) {
    try {
      unlinkSync(metadataPath);
    } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
    }
  }
  try {
    unlinkSync(socketPath);
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
  }
  return true;
}

/** Keep the lock inode across exits. The kernel releases it even if a launcher is killed. */
export async function lockLaunch(path: string, deadline: number, signal?: AbortSignal): Promise<() => void> {
  const mac = process.platform === 'darwin';
  const library = mac
    ? '/usr/lib/libSystem.B.dylib'
    : [
        `/lib/${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-linux-gnu/libc.so.6`,
        '/lib64/libc.so.6',
        '/lib/libc.so.6',
      ].find(candidate => existsSync(candidate));
  if (!library) {
    throw new RemoteBackendError(
      'REMOTE_DISCONNECTED',
      'Local daemon locking is unavailable. Launch with --standalone.',
    );
  }
  const native = dlopen(library, {
    flock: {args: ['i32', 'i32'], returns: 'i32'},
    ...(mac ? {__error: {args: [], returns: 'ptr'} as const} : {__errno_location: {args: [], returns: 'ptr'} as const}),
  });
  let fd: number | undefined;
  const release = () => {
    if (fd !== undefined) closeSync(fd);
    native.close();
  };
  try {
    const closeOnExec = mac ? 0x1000000 : 0x80000;
    fd = openSync(
      path,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | closeOnExec,
      0o600,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600)
      throw new CosmewError('STORAGE');
    while (native.symbols.flock(fd, 2 | 4) !== 0) {
      const symbols = native.symbols;
      const error = read.i32(('__error' in symbols ? symbols.__error : symbols.__errno_location)()!);
      if (signal?.aborted) throw new CosmewError('CANCELLED');
      if (error !== (mac ? 35 : 11) && error !== 4) throw new CosmewError('STORAGE');
      if (Date.now() >= deadline)
        throw new RemoteBackendError('REMOTE_DISCONNECTED', 'Workspace backend startup timed out.');
      await Bun.sleep(RETRY_DELAY_MS);
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
