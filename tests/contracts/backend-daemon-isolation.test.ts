import {CONTRACT_VERSION} from '@cosmew/contracts';
import {REMOTE_IPC_PROTOCOL_VERSION} from '@cosmew/sdk';
import {afterEach, describe, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {join} from 'node:path';
import {version as CLI_VERSION} from '../../apps/cli/package.json';
import {connectOrSpawnDetachedBackend, daemonPaths, writeDaemonMetadata} from '../../apps/cli/src/backend/daemon';
import {daemonRuntimeFingerprint, readDaemonMetadata} from '../../apps/cli/src/backend/shared';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const posixTest = test.skipIf(process.platform === 'win32');

describe('Detached backend daemon runtime/version isolation', () => {
  test('daemonPaths isolates sockets by runtime fingerprint for both short and long state paths', () => {
    const root = realpathSync(mkdtempSync('/tmp/cosmew-daemon-iso-'));
    cleanups.push(() => rmSync(root, {recursive: true, force: true}));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, {recursive: true});

    const shortState = join(root, 'st');
    const longState = join(root, 'a'.repeat(95));

    for (const state of [shortState, longState]) {
      const compiledV055 = daemonPaths(
        state,
        workspace,
        '[]',
        ['compiled', REMOTE_IPC_PROTOCOL_VERSION, '1.115', '0.5.5'].join('\0'),
      );
      const compiledV056 = daemonPaths(
        state,
        workspace,
        '[]',
        ['compiled', REMOTE_IPC_PROTOCOL_VERSION, '1.117', '0.5.6'].join('\0'),
      );
      const compiledNewContract = daemonPaths(
        state,
        workspace,
        '[]',
        ['compiled', REMOTE_IPC_PROTOCOL_VERSION, '1.118', '0.5.6'].join('\0'),
      );
      const sourceCheckoutA = daemonPaths(
        state,
        workspace,
        '[]',
        ['source', '/repo-a/apps/cli/src/index.ts', REMOTE_IPC_PROTOCOL_VERSION, '1.117', '0.5.6'].join('\0'),
      );
      const sourceCheckoutB = daemonPaths(
        state,
        workspace,
        '[]',
        ['source', '/repo-b/apps/cli/src/index.ts', REMOTE_IPC_PROTOCOL_VERSION, '1.117', '0.5.6'].join('\0'),
      );

      const distinct = new Set([
        compiledV055.socketPath,
        compiledV056.socketPath,
        compiledNewContract.socketPath,
        sourceCheckoutA.socketPath,
        sourceCheckoutB.socketPath,
      ]);
      expect(distinct.size).toBe(5);
    }

    // Default fingerprint must never collide with the legacy hash (workspace + permissionFingerprint only).
    const legacyHash = createHash('sha256')
      .update(`${realpathSync.native(workspace)}\0[]`)
      .digest('hex')
      .slice(0, 16);
    const current = daemonPaths(shortState, workspace, '[]');
    expect(current.socketPath).not.toContain(`backend-${legacyHash}.sock`);
    expect(daemonRuntimeFingerprint()).toContain(CONTRACT_VERSION);
    expect(daemonRuntimeFingerprint()).toContain(CLI_VERSION);
  });

  posixTest('writeDaemonMetadata persists appVersion, contractVersion, and runtimeFingerprint', async () => {
    const root = realpathSync(mkdtempSync('/tmp/cosmew-daemon-meta-'));
    cleanups.push(() => rmSync(root, {recursive: true, force: true}));
    const socketPath = join(root, 'backend.sock');
    const server = createServer();
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(socketPath, () => resolveListen());
    });
    chmodSync(socketPath, 0o600);
    try {
      const cleanupMeta = writeDaemonMetadata(socketPath);
      const meta = readDaemonMetadata(socketPath.replace(/\.sock$/, '.json'));
      expect(meta?.pid).toBe(process.pid);
      expect(meta?.protocolVersion).toBe(REMOTE_IPC_PROTOCOL_VERSION);
      expect(meta?.appVersion).toBe(CLI_VERSION);
      expect(meta?.contractVersion).toBe(CONTRACT_VERSION);
      expect(meta?.runtimeFingerprint).toBe(daemonRuntimeFingerprint());
      cleanupMeta();

      // Legacy metadata without optional version fields remains readable, while malformed version fields fail closed.
      const metaPath = socketPath.replace(/\.sock$/, '.json');
      writeFileSync(metaPath, JSON.stringify({pid: process.pid, protocolVersion: 6, dev: 1, ino: 2}), {mode: 0o600});
      expect(readDaemonMetadata(metaPath)).toEqual({pid: process.pid, protocolVersion: 6, dev: 1, ino: 2});

      writeFileSync(
        metaPath,
        JSON.stringify({pid: process.pid, protocolVersion: 6, dev: 1, ino: 2, contractVersion: 123}),
        {mode: 0o600},
      );
      expect(() => readDaemonMetadata(metaPath)).toThrow();
    } finally {
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    }
  });

  posixTest(
    'connectOrSpawnDetachedBackend ignores a live legacy-hash daemon socket and boots a fresh daemon',
    async () => {
      const root = realpathSync(mkdtempSync('/tmp/cosmew-daemon-legacy-'));
      cleanups.push(() => rmSync(root, {recursive: true, force: true}));
      const state = join(root, 'state');
      const workspace = join(root, 'workspace');
      const home = join(root, 'home');
      mkdirSync(workspace, {recursive: true});
      mkdirSync(home, {recursive: true});

      const app = startup(state, {vault: memoryVault(), offline: true});
      try {
        app.createCosmewClient(workspace).trustWorkspace();
      } finally {
        await app.shutdownCommands();
        app.db.close();
      }

      // Bind a live Unix socket at the pre-fix legacy path (hash of workspace + permissionFingerprint only).
      const legacyHash = createHash('sha256')
        .update(`${realpathSync.native(workspace)}\0[]`)
        .digest('hex')
        .slice(0, 16);
      const runDir = join(state, 'run');
      mkdirSync(runDir, {recursive: true, mode: 0o700});
      chmodSync(runDir, 0o700);
      chmodSync(state, 0o700);
      const legacySocket = join(runDir, `backend-${legacyHash}.sock`);
      let legacyConnections = 0;
      const legacyServer = createServer(conn => {
        legacyConnections++;
        conn.destroy();
      });
      await new Promise<void>((resolveListen, rejectListen) => {
        legacyServer.once('error', rejectListen);
        legacyServer.listen(legacySocket, () => resolveListen());
      });
      chmodSync(legacySocket, 0o600);

      try {
        const handle = await connectOrSpawnDetachedBackend({
          workspace,
          stateDirectory: state,
          env: {
            ...process.env,
            HOME: home,
            TMPDIR: home,
            NODE_ENV: 'test',
            COSMEW_COMMAND_BACKEND: 'none',
            COSMEW_DISABLE_DESKTOP_NOTIFICATIONS: '1',
          },
          idleTimeoutMs: 300,
          handshakeTimeoutMs: 5_000,
        });
        try {
          expect(handle.reattached).toBe(false);
          expect(legacyConnections).toBe(0);
        } finally {
          handle.kill('SIGTERM');
          handle.detach();
          await handle.exited;
        }
      } finally {
        await new Promise<void>(resolveClose => legacyServer.close(() => resolveClose()));
      }
    },
    15_000,
  );
});
