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

test('the backend opt-in starts Bun CPU profiling and writes a profile on graceful exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-backend-prof-'));
  try {
    const {readdir, readFile} = await import('node:fs/promises');
    const backend = await spawnBackendProcess({
      workspace: dir,
      env: {...process.env, COSMEW_HOME: join(dir, 'state'), COSMEW_BACKEND_CPU_PROF: 'profiles'},
    });
    try {
      await backend.close();
      await backend.exited;
      const profiles = join(dir, 'profiles');
      const profile = (await readdir(profiles)).find(name => name.endsWith('.cpuprofile'));
      expect(profile).toBeDefined();
      expect(JSON.parse(await readFile(join(profiles, profile!), 'utf8')).nodes.length).toBeGreaterThan(0);
    } finally {
      backend.kill();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}, 15_000);
