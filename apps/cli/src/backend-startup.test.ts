import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {CosmewError, emptySettings, providerSchema, type Account} from '@cosmew/contracts';
import {openPrivateDatabase} from '@cosmew/persistence';
import {REMOTE_IPC_PROTOCOL_VERSION} from '@cosmew/sdk';
import {spawnBackendProcess} from './backend-host';

test('the backend starts over schema 15 settings containing reserved verified models', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'cosmew-startup-models-'));
  try {
    const state = join(workspace, 'state');
    const verifiedModels = ['owner/model-b', 'owner/model-a'];
    const accounts = Array.from({length: 5}, (_, i): Account => ({
      id: crypto.randomUUID(),
      providerId: 'fixture',
      alias: `Account ${i}`,
      credential: {kind: 'none'},
      status: 'valid',
      validatedAt: null,
      verifiedModels,
    }));
    const provider = providerSchema.parse({
      id: 'fixture',
      name: 'Fixture',
      protocol: 'chat',
      baseURL: 'http://127.0.0.1:1234/v1',
      auth: 'none',
      catalog: 'openai',
      metadataVersion: 1,
    });
    {
      using db = openPrivateDatabase(state);
      db.exec('PRAGMA user_version=15');
      db.query('INSERT INTO settings (id,data) VALUES (1,?)').run(
        JSON.stringify({...emptySettings(), providers: [provider], accounts}),
      );
    }
    const backend = await spawnBackendProcess({workspace, env: {...process.env, COSMEW_HOME: state}});
    try {
      expect(backend.client.listAccounts()).toEqual(accounts);
    } finally {
      await backend.close();
    }
    using db = openPrivateDatabase(state);
    const row = db.query<{data: string}, []>('SELECT data FROM settings WHERE id=1').get();
    expect(JSON.parse(row!.data)).toMatchObject({chatgptHostID: expect.any(String), accounts});
  } finally {
    rmSync(workspace, {recursive: true, force: true});
  }
});

test('the backend preserves the Storage error when the state directory cannot be opened', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-startup-storage-'));
  try {
    const state = join(dir, 'state');
    writeFileSync(state, '');
    try {
      await spawnBackendProcess({workspace: dir, env: {...process.env, COSMEW_HOME: state}});
      throw new Error('Backend unexpectedly started');
    } catch (error) {
      expect(error).toBeInstanceOf(CosmewError);
      expect(error).toMatchObject({
        code: 'STORAGE',
        message:
          'Private settings, session store or OS credential store unavailable. Check permissions; no plaintext fallback is used.',
        retryable: false,
        retryAfterMs: null,
      });
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('exec --json still emits a single structured storage diagnostic', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-exec-storage-'));
  try {
    const state = join(dir, 'state');
    writeFileSync(state, '');
    const child = Bun.spawn(
      [process.execPath, resolve('apps/cli/src/index.ts'), 'exec', 'hello', '--cd', dir, '--json'],
      {env: {...process.env, COSMEW_HOME: state}, stdout: 'pipe', stderr: 'pipe'},
    );
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(status).toBe(1);
    expect(stdout).toBe('');
    expect(JSON.parse(stderr)).toMatchObject({code: 'STORAGE', retryable: false});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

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
    await expect(pending).rejects.toMatchObject({code: 'TRANSPORT', remoteCode: 'BACKEND_EXITED'});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('closing a backend that ignores shutdown kills and reaps the child', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-stuck-backend-'));
  try {
    const entry = join(dir, 'stuck-backend.ts');
    writeFileSync(
      entry,
      `process.on('message', message => {
        if (message.type === 'hello') process.send({
          type: 'hello-ack', protocolVersion: ${REMOTE_IPC_PROTOCOL_VERSION}, revision: 0, state: {},
        });
      });
      process.on('SIGTERM', () => {});
      setInterval(() => {}, 1000);`,
    );
    const backend = await spawnBackendProcess({workspace: dir, cliEntryPath: entry});
    try {
      await backend.close(100);
      expect(() => process.kill(backend.pid, 0)).toThrow(expect.objectContaining({code: 'ESRCH'}));
    } finally {
      backend.kill('SIGKILL');
      await backend.exited;
    }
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
