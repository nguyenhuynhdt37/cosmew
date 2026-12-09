import {expect, test} from 'bun:test';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

test('non-TTY explicit resume wins over continue without making a provider request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-continue-'));
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace);
  const home = join(dir, 'state');
  const app = startup(home, {vault: memoryVault()});
  let session: {id: string};
  try {
    app.registry.add({
      id: 'offline',
      name: 'Offline',
      baseURL: 'https://example.invalid/v1',
      protocol: 'chat',
      auth: 'none',
      catalog: 'manual',
      models: ['fixture-model'],
      metadataVersion: 1,
    });
    const account = await app.accounts.add('offline', 'personal', {kind: 'none'});
    await app.catalog(account).manual('fixture-model');
    const client = app.createFutrynClient(workspace);
    client.selectModel('fixture-model');
    session = client.createSession();
  } finally {
    await app.shutdownCommands();
    app.db.close();
  }
  try {
    for (const args of [
      ['tui', '-c'],
      ['tui', '--resume', session.id, '-c'],
    ]) {
      const child = Bun.spawn(
        [
          process.execPath,
          '--config=/dev/null',
          '--no-env-file',
          resolve(import.meta.dir, '../../apps/cli/src/index.ts'),
          ...args,
        ],
        {
          cwd: workspace,
          env: {...process.env, COSMEW_HOME: home},
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(code, `${args.join(' ')}: ${stderr}`).toBe(0);
      expect(stdout).toContain('Initial command skipped');
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}, 20_000);
