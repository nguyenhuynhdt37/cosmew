import {Database, constants} from 'bun:sqlite';
import {lstatSync, statSync} from 'node:fs';
import {chmod, copyFile, link, lstat, mkdir, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, dirname, join, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

function vacuum(source: Database, destination: string) {
  try {
    // The normal read-only connection sees committed frames still in the WAL.
    source.run('PRAGMA busy_timeout = 3000');
    source.run('VACUUM INTO ?', [destination]);
  } finally {
    source.close();
  }
}

function backupDatabase(source: string, destination: string) {
  // Some SQLite builds cannot open a checkpointed WAL database read-only after
  // the last connection removes its sidecars. Others recreate them. Use immutable
  // mode only for a stable file without sidecars, since it skips WAL and locks.
  const checkpointedFile = () => {
    const {dev, ino, size, mtimeNs, ctimeNs} = statSync(source, {bigint: true});
    if (['-wal', '-shm', '-journal'].some(suffix => lstatSync(source + suffix, {throwIfNoEntry: false}))) return null;
    return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
  };
  const before = checkpointedFile();
  if (before === null) {
    vacuum(new Database(source, {readonly: true}), destination);
    return;
  }
  const uri = pathToFileURL(source);
  uri.searchParams.set('immutable', '1');
  vacuum(new Database(uri.href, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI), destination);
  if (checkpointedFile() !== before) throw new Error('Source database changed during preparation. Retry the copy.');
}

export async function prepareCosmewHome(from: string, to: string): Promise<string> {
  const destination = resolve(to);
  const sourceDirectory = await realpath(from);
  const physicalDestination = join(await realpath(dirname(destination)), basename(destination));
  if (physicalDestination === sourceDirectory || physicalDestination.startsWith(sourceDirectory + sep))
    throw new Error('--to must be outside the source home.');
  const existing = await lstat(destination).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing) {
    if (!existing.isDirectory() || (await readdir(destination)).length)
      throw new Error('--to must be a new or empty directory.');
  } else await mkdir(destination, {mode: 0o700});
  await chmod(destination, 0o700);

  // Exclusive staging also prevents two preparations from publishing to the same empty directory.
  const staging = join(destination, '.prepare');
  await mkdir(staging, {mode: 0o700});
  const published: string[] = [];
  try {
    const database = 'provider-auth.sqlite';
    const databasePath = join(staging, database);
    backupDatabase(join(sourceDirectory, database), databasePath);
    await chmod(databasePath, 0o600);
    const files = [database, 'settings.json'];
    await writeFile(join(staging, 'settings.json'), '{}\n', {mode: 0o600});
    const configPath = join(staging, 'config.toml');
    try {
      await copyFile(join(sourceDirectory, 'config.toml'), configPath);
      await chmod(configPath, 0o600);
      files.push('config.toml');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    for (const file of files) {
      const path = join(destination, file);
      await link(join(staging, file), path);
      published.push(path);
    }
    return destination;
  } catch (error) {
    await Promise.all(published.map(file => rm(file, {force: true})));
    throw error;
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
}

if (import.meta.main) {
  try {
    const usage = 'Usage: bun scripts/bench/prepare-cosmew-home.ts [--from <home>] --to <new dir>';
    const {values} = parseArgs({options: {from: {type: 'string'}, to: {type: 'string'}, help: {type: 'boolean'}}});
    if (values.help) console.log(usage);
    else {
      if (!values.to) throw new Error(usage);
      const from = values.from ?? process.env.COSMEW_HOME ?? join(homedir(), '.cosmew');
      console.log(await prepareCosmewHome(from, values.to));
      console.error('The copy holds credential references. Delete it after the benchmark.');
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
