import {spawnSync} from 'node:child_process';
import {existsSync, lstatSync, renameSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {CosmewError} from '@cosmew/contracts';

const LEGACY_DIRECTORIES = ['.futryn', '.hannes'] as const;
export const LEGACY_STATE_DIRECTORIES: readonly string[] = LEGACY_DIRECTORIES;
const notices = new Set<string>();

function note(text: string): void {
  notices.add(text);
}

export function takeStateMigrationNotices(): string[] {
  const pending = [...notices];
  notices.clear();
  return pending;
}

/** Tiến trình Cosmew khác đang giữ cơ sở dữ liệu phải thoát trước khi di chuyển thư mục. */
function databaseIsOpen(path: string): boolean {
  if (process.platform === 'win32' || !existsSync(path)) return false;
  const probe = spawnSync('lsof', ['-t', '--', path], {encoding: 'utf8'});
  if (probe.error || probe.status !== 0) return false;
  return probe.stdout.split(/\s+/).some(pid => pid && pid !== String(process.pid));
}

function safeLstat(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Trả về `parent/.cosmew`, tự động chuyển một thư mục cũ sang khi thư mục chuẩn chưa tồn tại.
 * Không bao giờ gộp hai cơ sở dữ liệu, không đi theo symlink và không đọc thư mục cũ còn sót khi `.cosmew` đã có.
 */
export function adoptLegacyStateDirectory(parent: string): string {
  const target = join(parent, '.cosmew');
  const targetStat = safeLstat(target);
  if (targetStat) {
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      note('Ignored .cosmew because it is a symbolic link or not a regular directory.');
      return target;
    }
    for (const name of LEGACY_DIRECTORIES) {
      if (safeLstat(join(parent, name)))
        note(`Left ${name} in place because .cosmew already exists. It is not read or merged.`);
    }
    return target;
  }
  for (const name of LEGACY_DIRECTORIES) {
    const legacy = join(parent, name);
    const legacyStat = safeLstat(legacy);
    if (!legacyStat) continue;
    if (legacyStat.isSymbolicLink() || !legacyStat.isDirectory()) {
      note(`Ignored ${name} because it is a symbolic link or not a regular directory.`);
      continue;
    }
    if (databaseIsOpen(join(legacy, 'provider-auth.sqlite'))) {
      const error = new CosmewError('STORAGE');
      error.message = `Close other Cosmew processes before moving ${name} to .cosmew.`;
      throw error;
    }
    try {
      // Đổi tên trên cùng hệ thống tệp giúp giữ nguyên tệp thông tin xác thực và inode. Không sao chép, không gộp.
      renameSync(legacy, target);
    } catch {
      const error = new CosmewError('STORAGE');
      error.message = `Could not move ${name} to .cosmew. Close other Cosmew processes and retry.`;
      throw error;
    }
    note(`Moved ${name} to .cosmew.`);
    return target;
  }
  return target;
}

/** Dùng `COSMEW_HOME` nếu được thiết lập; nếu không thì `~/.cosmew` sau khi di chuyển một lần từ thư mục cũ. */
export function defaultStateDirectory(
  environment: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  if (environment.COSMEW_HOME !== undefined) return environment.COSMEW_HOME;
  return adoptLegacyStateDirectory(home);
}
