import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {mcpKeyringId, MCP_KEYRING_PREFIX} from '@cosmew/mcp';
import {mcpServerValueVaultKey} from '@cosmew/persistence';
import {
  EncryptedFileVault,
  VAULT_FILE_FILENAME,
  VAULT_KEY_FILENAME,
  openKeychainEntry,
  type KeyringEntryLike,
} from '@cosmew/security';
import {resolveVaultBackendMode} from '../../app/startup-services';
import type {Application} from '../../bootstrap/startup';
import {output, type CliOptions} from '../main-options';

const UUID_PATTERN = /^[0-9a-f-]{36}$/;

function collectMcpAuthMetadataKeys(directory: string): string[] {
  const authDir = join(directory, 'mcp-auth');
  if (!existsSync(authDir)) return [];
  const keys: string[] = [];
  for (const name of readdirSync(authDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(authDir, name), 'utf8')) as {key?: unknown};
      if (typeof parsed.key === 'string' && UUID_PATTERN.test(parsed.key)) keys.push(parsed.key);
    } catch {
      /* Bỏ qua tệp metadata không đọc được; thao tác đọc MCP thông thường sẽ báo lỗi hỏng dữ liệu. */
    }
  }
  return keys;
}

function collectMcpConfigSecretKeys(directory: string): string[] {
  const mcpPath = join(directory, 'mcp.json');
  if (!existsSync(mcpPath)) return [];
  const keys: string[] = [];
  try {
    const doc = JSON.parse(readFileSync(mcpPath, 'utf8')) as {
      mcpServers?: Record<string, unknown>;
      servers?: Record<string, unknown>;
    };
    const servers = doc.mcpServers ?? doc.servers ?? {};
    for (const [server, rawCfg] of Object.entries(servers)) {
      if (!rawCfg || typeof rawCfg !== 'object') continue;
      const cfg = rawCfg as {env?: Record<string, unknown>; headers?: Record<string, unknown>};
      for (const field of ['env', 'headers'] as const) {
        const record = cfg[field];
        if (!record || typeof record !== 'object') continue;
        for (const [entryKey, value] of Object.entries(record)) {
          if (typeof value !== 'string' || !value.startsWith(MCP_KEYRING_PREFIX)) continue;
          const id = mcpKeyringId(value);
          if (id) keys.push(mcpServerValueVaultKey(directory, server, field, entryKey, id));
        }
      }
    }
  } catch {
    /* Tệp mcp.json không hợp lệ sẽ được báo ở trạng thái MCP; quá trình di chuyển vẫn an toàn. */
  }
  return keys;
}

export function collectReferencedVaultKeys(app: Application): string[] {
  const accountKeys = app.settings
    .read()
    .accounts.flatMap(account => (account.credential.kind === 'keyring' ? [account.credential.key] : []));
  return [
    ...new Set([
      ...accountKeys,
      ...collectMcpAuthMetadataKeys(app.stateDirectory),
      ...collectMcpConfigSecretKeys(app.stateDirectory),
    ]),
  ];
}

export interface MigrateVaultSummary {
  backend: string;
  dryRun: boolean;
  deleteLegacy: boolean;
  keyFilePresent: boolean;
  vaultFilePresent: boolean;
  masterKeyStatus: 'file-ready' | 'fresh' | 'needs-keychain-upgrade' | 'keychain-mode';
  referencedKeys: number;
  alreadyInVault?: number;
  migrated?: number;
  pending?: number;
  missing?: number;
  failed?: number;
  abortedOnKeychainError?: boolean;
  deletedLegacyEntries?: number;
  note: string;
}

function needsKeychainUpgradeSummary(mode: string, deleteLegacy: boolean, referencedKeys: number): MigrateVaultSummary {
  return {
    backend: mode,
    dryRun: true,
    deleteLegacy,
    keyFilePresent: false,
    vaultFilePresent: true,
    masterKeyStatus: 'needs-keychain-upgrade',
    referencedKeys,
    pending: referencedKeys,
    note: 'vault.v1.enc exists without vault.key. Run `cosmew auth migrate-vault` (without --dry-run) to upgrade vault.key from Keychain once and migrate legacy secrets.',
  };
}

function migrationNote(dryRun: boolean, abortedOnKeychainError?: boolean): string {
  if (dryRun) return 'Dry run completed without reading Apple Keychain entries.';
  if (abortedOnKeychainError) {
    return 'Migration paused because Keychain access was denied or locked. Already-saved secrets remain intact in vault.v1.enc.';
  }
  return 'Vault migration completed. Normal launches read only vault.key + vault.v1.enc with zero Keychain prompts.';
}

export async function runMigrateVault(
  app: Application,
  options: {
    dryRun?: boolean;
    deleteLegacy?: boolean;
    openLegacy?: (key: string) => Promise<KeyringEntryLike> | KeyringEntryLike;
  } = {},
): Promise<MigrateVaultSummary> {
  const mode = resolveVaultBackendMode(process.env, process.platform);
  const dryRun = options.dryRun === true;
  const deleteLegacy = options.deleteLegacy === true;
  const vaultPath = join(app.stateDirectory, VAULT_FILE_FILENAME);
  const keyPath = join(app.stateDirectory, VAULT_KEY_FILENAME);
  const keys = collectReferencedVaultKeys(app);

  // Tuyệt đối không đụng vào Apple Keychain trong lúc --dry-run khi vault.key chưa nâng cấp từ ADR 0198.
  if (dryRun && mode === 'file' && existsSync(vaultPath) && !existsSync(keyPath)) {
    return needsKeychainUpgradeSummary(mode, deleteLegacy, keys.length);
  }

  const vault = new EncryptedFileVault({
    path: vaultPath,
    keyFilePath: mode === 'file' ? keyPath : undefined,
    openLegacy: options.openLegacy ?? openKeychainEntry,
    migrateLegacyOnRead: false,
    deleteLegacyOnRemove: false,
  });

  const report = await vault.migrateLegacyKeys(keys, {dryRun, deleteLegacy});
  const keyNowPresent = existsSync(keyPath);
  const masterKeyStatus: MigrateVaultSummary['masterKeyStatus'] =
    mode !== 'file' ? 'keychain-mode' : keyNowPresent ? 'file-ready' : 'fresh';

  return {
    backend: mode,
    dryRun,
    deleteLegacy,
    keyFilePresent: keyNowPresent,
    vaultFilePresent: existsSync(vaultPath),
    masterKeyStatus,
    referencedKeys: keys.length,
    ...report,
    note: migrationNote(dryRun, report.abortedOnKeychainError),
  };
}

export async function handleMigrateVaultCommand(app: Application, options: CliOptions): Promise<void> {
  const summary = await runMigrateVault(app, {
    dryRun: Boolean(options['dry-run']),
    deleteLegacy: Boolean(options['delete-legacy']),
  });
  output(app, summary, Boolean(options.json));
}
