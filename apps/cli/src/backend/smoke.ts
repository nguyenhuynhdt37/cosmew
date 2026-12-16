import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resolveVaultBackendMode} from '../app/startup-services';
import {spawnBackendProcess} from './host-spawn';

function makeSmokeKeyringRecord(size: number): string {
  return JSON.stringify({
    v: 1,
    access: 'a'.repeat(size),
    refresh: 'r'.repeat(256),
    expires: 1_900_000_000_000,
    clientID: 'smoke-client',
  });
}

async function runKeyringSmoke(): Promise<void> {
  const {SecureVault, fileKeyEncryptedEntryOpener} = await import('@cosmew/security');
  const mode = resolveVaultBackendMode(process.env, process.platform);
  const tempDir = mode === 'file' ? mkdtempSync(join(tmpdir(), 'cosmew-vault-smoke-')) : undefined;
  const vault = new SecureVault(undefined, process.env, tempDir ? fileKeyEncryptedEntryOpener(tempDir) : undefined);
  const key = crypto.randomUUID();
  const initial = makeSmokeKeyringRecord(3200);
  const rotated = makeSmokeKeyringRecord(3800);
  const short = crypto.randomUUID();
  try {
    await vault.set(key, initial);
    if ((await vault.get({kind: 'keyring', key})) !== initial) throw new Error('Keyring initial roundtrip failed');
    await vault.set(key, rotated);
    if ((await vault.get({kind: 'keyring', key})) !== rotated) throw new Error('Keyring rotated roundtrip failed');
    await vault.set(key, short);
    if ((await vault.get({kind: 'keyring', key})) !== short) throw new Error('Keyring short overwrite failed');
    await vault.delete({kind: 'keyring', key});
    if ((await vault.get({kind: 'keyring', key})) !== undefined) throw new Error('Keyring delete failed');
  } finally {
    await vault.delete({kind: 'keyring', key}).catch(() => undefined);
    if (tempDir) rmSync(tempDir, {recursive: true, force: true});
  }
}

export async function runBackendSmoke(args: readonly string[]): Promise<void> {
  const handle = await spawnBackendProcess({workspace: process.cwd(), connectMcp: false});
  try {
    handle.client.listSessions();
  } finally {
    await handle.close();
  }
  if (args.includes('--keyring')) await runKeyringSmoke();
}
