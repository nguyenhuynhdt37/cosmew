import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnBackendProcess} from './backend-host';

test('cancelling before the first backend snapshot terminates the child and rejects the handshake', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-startup-cancel-'));
  try {
    const entry = join(dir, 'pending-backend.ts');
    // A real Bun IPC child which never acknowledges hello, modelling startup still in progress.
    writeFileSync(entry, "process.on('message', () => {}); setInterval(() => {}, 1000);\n");
    const controller = new AbortController();
    const pending = spawnBackendProcess({
      workspace: dir,
      cliEntryPath: entry,
      signal: controller.signal,
      handshakeTimeoutMs: 10_000,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({remoteCode: 'BACKEND_EXITED'});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
