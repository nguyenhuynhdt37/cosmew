import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareCosmewHome} from '../../scripts/bench/prepare-cosmew-home';

test('prepares a private allowlisted snapshot including committed WAL data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-cosmew-home-'));
  const from = join(root, 'source');
  const to = join(root, 'copy');
  await mkdir(from);
  const source = new Database(join(from, 'provider-auth.sqlite'));
  try {
    source.run('PRAGMA journal_mode = WAL');
    source.run('PRAGMA wal_autocheckpoint = 0');
    source.run('CREATE TABLE accounts (alias TEXT)');
    source.run('PRAGMA wal_checkpoint(TRUNCATE)');
    source.run("INSERT INTO accounts VALUES ('fixture')");
    await writeFile(join(from, 'mcp.json'), '{"mcpServers":{}}');
    await writeFile(join(from, 'settings.json'), '{"permissions":{"allow":["Bash"]}}');
    await writeFile(join(from, 'config.toml'), '[agents]\nmax_threads = 2\n');
    for (const dir of ['mcp-auth', 'projects', 'run', 'cache', 'themes', 'plugins']) await mkdir(join(from, dir));
    const files = ['provider-auth.sqlite', 'provider-auth.sqlite-wal', 'config.toml', 'settings.json', 'mcp.json'];
    const before = await Promise.all(files.map(file => readFile(join(from, file))));
    const entries = await readdir(from);

    expect(await prepareCosmewHome(from, to)).toBe(to);
    expect((await stat(to)).mode & 0o777).toBe(0o700);
    expect((await readdir(to)).sort()).toEqual(['config.toml', 'provider-auth.sqlite', 'settings.json']);
    expect(JSON.parse(await readFile(join(to, 'settings.json'), 'utf8'))).toEqual({});
    expect(await readFile(join(to, 'config.toml'))).toEqual(before[2]!);
    const copy = new Database(join(to, 'provider-auth.sqlite'), {readonly: true});
    try {
      expect(copy.query('SELECT alias FROM accounts').all()).toEqual([{alias: 'fixture'}]);
    } finally {
      copy.close();
    }
    expect(await readdir(from)).toEqual(entries);
    expect(await Promise.all(files.map(file => readFile(join(from, file))))).toEqual(before);
    await expect(prepareCosmewHome(from, to)).rejects.toThrow('new or empty directory');
  } finally {
    source.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('prepares a checkpointed WAL-mode home with no sidecars or config', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-checkpointed-home-'));
  const from = join(root, 'source');
  const to = join(root, 'existing-empty');
  const name = 'provider-auth.sqlite';
  try {
    await mkdir(from);
    await mkdir(to);
    const source = new Database(join(from, name));
    try {
      source.exec('PRAGMA journal_mode = WAL; CREATE TABLE fixture (id); INSERT INTO fixture VALUES (5);');
      source.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      source.close();
    }
    for (const suffix of ['-wal', '-shm']) await rm(join(from, name + suffix), {force: true});
    const before = await readFile(join(from, name));
    await prepareCosmewHome(from, to);
    const copy = new Database(join(to, name), {readonly: true});
    try {
      expect(copy.query('SELECT id FROM fixture').get()).toEqual({id: 5});
    } finally {
      copy.close();
    }
    expect(await readdir(from)).toEqual([name]);
    expect(await readFile(join(from, name))).toEqual(before);
    expect((await readdir(to)).sort()).toEqual([name, 'settings.json']);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
