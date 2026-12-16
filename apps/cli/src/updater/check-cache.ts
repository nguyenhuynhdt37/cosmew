import {randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {defaultStateDirectory} from '../shared/paths';
import {parseSemver, type InstallMethod} from './detect';

export const COSMEW_NPM_PACKAGE = 'cosmew';
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';
export const DEFAULT_CHECK_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_PEEK_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const ALLOWED_CHANNEL = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const CACHE_FILENAME = 'update-check.json';
const MAX_SETTINGS_BYTES = 256 * 1024;

export interface UserUpdatePreferences {
  autoCheck: boolean;
  channel: string;
  registry: string;
}

export interface UpdateCacheRecord {
  checkedAt: number;
  channel: string;
  latestVersion: string;
  registry: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  channel: string;
  checkedAt: number;
  fromCache: boolean;
  installMethod: InstallMethod;
  releaseUrl: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface CheckForUpdateOptions {
  currentVersion?: string;
  stateDirectory?: string;
  channel?: string;
  registry?: string;
  force?: boolean;
  ttlMs?: number;
  maxCacheAgeMs?: number;
  timeoutMs?: number;
  now?: () => number;
  env?: Record<string, string | undefined>;
  fetcher?: FetchLike;
  signal?: AbortSignal;
  installMethod?: InstallMethod;
  production?: boolean;
  execPath?: string;
  wrapperPath?: string;
  modulePath?: string;
}

export function isAllowedRegistryUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Chỉ đọc cấu hình cập nhật từ tệp `~/.cosmew/settings.json` của người dùng.
 * Tệp cài đặt trong repository không đáng tin cậy và không bao giờ dùng cho URL hay kênh cập nhật.
 */
export function readUserUpdatePreferences(
  stateDirectory = defaultStateDirectory(),
  env: Record<string, string | undefined> = process.env,
): UserUpdatePreferences {
  const defaults: UserUpdatePreferences = {
    autoCheck: true,
    channel: 'latest',
    registry: DEFAULT_NPM_REGISTRY,
  };

  const settingsPath = join(resolve(stateDirectory), 'settings.json');
  if (existsSync(settingsPath)) {
    try {
      const stat = lstatSync(settingsPath);
      if (stat.isFile() && stat.size <= MAX_SETTINGS_BYTES) {
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
          updates?: {autoCheck?: unknown; channel?: unknown; registry?: unknown};
        };
        const updates = parsed?.updates;
        if (updates && typeof updates === 'object') {
          if (typeof updates.autoCheck === 'boolean') defaults.autoCheck = updates.autoCheck;
          if (typeof updates.channel === 'string' && ALLOWED_CHANNEL.test(updates.channel.trim())) {
            defaults.channel = updates.channel.trim();
          }
          if (typeof updates.registry === 'string' && isAllowedRegistryUrl(updates.registry.trim())) {
            defaults.registry = updates.registry.trim().replace(/\/+$/, '');
          }
        }
      }
    } catch {
      /* Bỏ qua cài đặt người dùng không đọc được/hỏng và giữ giá trị mặc định an toàn. */
    }
  }

  if (env.COSMEW_NO_UPDATE_CHECK === '1' || env.COSMEW_NO_UPDATE_CHECK === 'true') {
    defaults.autoCheck = false;
  }
  if (env.CI === '1' || env.CI === 'true') {
    defaults.autoCheck = false;
  }
  if (env.COSMEW_UPDATE_CHANNEL && ALLOWED_CHANNEL.test(env.COSMEW_UPDATE_CHANNEL.trim())) {
    defaults.channel = env.COSMEW_UPDATE_CHANNEL.trim();
  }
  if (env.COSMEW_UPDATE_REGISTRY && isAllowedRegistryUrl(env.COSMEW_UPDATE_REGISTRY.trim())) {
    defaults.registry = env.COSMEW_UPDATE_REGISTRY.trim().replace(/\/+$/, '');
  }

  return defaults;
}

export function updateCachePath(stateDirectory = defaultStateDirectory()): string {
  return join(resolve(stateDirectory), CACHE_FILENAME);
}

export function readUpdateCache(stateDirectory = defaultStateDirectory()): UpdateCacheRecord | null {
  const path = updateCachePath(stateDirectory);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 8192) return null;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<UpdateCacheRecord>;
    if (
      typeof raw.checkedAt !== 'number' ||
      !Number.isFinite(raw.checkedAt) ||
      typeof raw.channel !== 'string' ||
      typeof raw.latestVersion !== 'string' ||
      !parseSemver(raw.latestVersion) ||
      typeof raw.registry !== 'string'
    ) {
      return null;
    }
    return {
      checkedAt: raw.checkedAt,
      channel: raw.channel,
      latestVersion: raw.latestVersion,
      registry: raw.registry,
    };
  } catch {
    return null;
  }
}

export function writeUpdateCache(stateDirectory: string, record: UpdateCacheRecord): void {
  const dir = resolve(stateDirectory);
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const target = updateCachePath(dir);
  const temp = `${target}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(record, null, 2) + '\n', {encoding: 'utf8', mode: 0o600, flag: 'wx'});
  try {
    renameSync(temp, target);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      /* Bỏ qua lỗi dọn dẹp. */
    }
    throw error;
  }
}
