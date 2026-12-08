import {randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {version as CLI_VERSION} from '../../package.json';
import {defaultStateDirectory} from '../bootstrap/paths';
import {detectInstallMethod, isNewerVersion, isProductionRuntime, parseSemver, type InstallMethod} from './detect';

export const COSMEW_NPM_PACKAGE = 'cosmew';
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';
export const DEFAULT_CHECK_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_PEEK_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 2_500;
const CACHE_FILENAME = 'update-check.json';
const MAX_SETTINGS_BYTES = 256 * 1024;
const ALLOWED_CHANNEL = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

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
 * Read update preferences strictly from user-owned `~/.cosmew/settings.json`.
 * Repository settings files are untrusted and are never consulted for updater URLs or channels.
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
      /* Ignore unreadable/corrupt user settings and keep safe defaults. */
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
      /* Ignore cleanup failure. */
    }
    throw error;
  }
}

export async function fetchRegistryDistTagVersion(options: {
  packageName?: string;
  channel?: string;
  registry?: string;
  timeoutMs?: number;
  fetcher?: FetchLike;
  signal?: AbortSignal;
}): Promise<string> {
  const packageName = options.packageName ?? COSMEW_NPM_PACKAGE;
  const channel = options.channel ?? 'latest';
  if (!ALLOWED_CHANNEL.test(channel)) {
    throw new Error(`Invalid update channel "${channel}".`);
  }
  const registry = (options.registry ?? DEFAULT_NPM_REGISTRY).replace(/\/+$/, '');
  if (!isAllowedRegistryUrl(registry)) {
    throw new Error(`Unsupported update registry URL: ${registry}`);
  }
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const encodedPkg = packageName.startsWith('@') ? packageName.replace('/', '%2F') : encodeURIComponent(packageName);
  const url = `${registry}/${encodedPkg}/${encodeURIComponent(channel)}`;

  const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
  if (options.signal) signals.push(options.signal);
  const signal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals);

  const response = await fetcher(url, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'user-agent': `cosmew/${CLI_VERSION}`,
    },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Registry check failed (HTTP ${response.status}) for ${packageName}@${channel}`);
  }
  const data = (await response.json()) as {version?: unknown};
  if (typeof data?.version !== 'string' || !parseSemver(data.version)) {
    throw new Error(`Invalid version returned by registry for ${packageName}@${channel}`);
  }
  return data.version.trim();
}

export function buildReleaseUrl(version: string): string {
  return `https://github.com/nguyenhuynhdt37/cosmew/releases/tag/v${version.replace(/^v/, '')}`;
}

export async function checkForUpdate(options: CheckForUpdateOptions = {}): Promise<UpdateCheckResult> {
  const env = options.env ?? process.env;
  const stateDir = resolve(options.stateDirectory ?? defaultStateDirectory(env));
  const prefs = readUserUpdatePreferences(stateDir, env);
  const currentVersion = options.currentVersion ?? CLI_VERSION;
  const channel = options.channel?.trim() || prefs.channel;
  const registry = (options.registry?.trim() || prefs.registry).replace(/\/+$/, '');
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_CHECK_TTL_MS;
  const installMethod =
    options.installMethod ??
    detectInstallMethod({
      env,
      execPath: options.execPath,
      wrapperPath: options.wrapperPath,
      modulePath: options.modulePath,
    }).method;

  if (!options.force) {
    const cached = readUpdateCache(stateDir);
    if (
      cached &&
      cached.channel === channel &&
      cached.registry === registry &&
      now() - cached.checkedAt >= 0 &&
      now() - cached.checkedAt < ttlMs
    ) {
      return {
        currentVersion,
        latestVersion: cached.latestVersion,
        updateAvailable: isNewerVersion(cached.latestVersion, currentVersion),
        channel,
        checkedAt: cached.checkedAt,
        fromCache: true,
        installMethod,
        releaseUrl: buildReleaseUrl(cached.latestVersion),
      };
    }
  }

  const latestVersion = await fetchRegistryDistTagVersion({
    packageName: COSMEW_NPM_PACKAGE,
    channel,
    registry,
    timeoutMs: options.timeoutMs,
    fetcher: options.fetcher,
    signal: options.signal,
  });
  const checkedAt = now();
  try {
    writeUpdateCache(stateDir, {checkedAt, channel, latestVersion, registry});
  } catch {
    /* Non-fatal: cache write errors must never break an update check. */
  }

  return {
    currentVersion,
    latestVersion,
    updateAvailable: isNewerVersion(latestVersion, currentVersion),
    channel,
    checkedAt,
    fromCache: false,
    installMethod,
    releaseUrl: buildReleaseUrl(latestVersion),
  };
}

function resolveAutoCheckEligibility(options: CheckForUpdateOptions): {
  env: Record<string, string | undefined>;
  stateDir: string;
  prefs: UserUpdatePreferences;
  eligible: boolean;
} {
  const env = options.env ?? process.env;
  const stateDir = resolve(options.stateDirectory ?? defaultStateDirectory(env));
  const prefs = readUserUpdatePreferences(stateDir, env);
  const isProd =
    options.production ??
    isProductionRuntime({
      env,
      execPath: options.execPath,
      wrapperPath: options.wrapperPath,
      modulePath: options.modulePath,
    });
  return {env, stateDir, prefs, eligible: prefs.autoCheck && isProd};
}

/**
 * Synchronously inspect the local update cache without making any network requests.
 * Returns a result only in production builds (when `autoCheck` is enabled) and only
 * when a newer version is already recorded in cache.
 */
export function peekCachedUpdate(options: CheckForUpdateOptions = {}): UpdateCheckResult | null {
  try {
    const {env, stateDir, prefs, eligible} = resolveAutoCheckEligibility(options);
    if (!options.force && !eligible) return null;
    const currentVersion = options.currentVersion ?? CLI_VERSION;
    const channel = options.channel?.trim() || prefs.channel;
    const registry = (options.registry?.trim() || prefs.registry).replace(/\/+$/, '');
    const cached = readUpdateCache(stateDir);
    if (!cached || cached.channel !== channel || cached.registry !== registry) return null;
    const now = options.now ?? Date.now;
    const ageMs = now() - cached.checkedAt;
    const maxAgeMs = options.maxCacheAgeMs ?? MAX_PEEK_CACHE_AGE_MS;
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= maxAgeMs) return null;
    if (!isNewerVersion(cached.latestVersion, currentVersion)) return null;
    const installMethod =
      options.installMethod ??
      detectInstallMethod({
        env,
        execPath: options.execPath,
        wrapperPath: options.wrapperPath,
        modulePath: options.modulePath,
      }).method;
    return {
      currentVersion,
      latestVersion: cached.latestVersion,
      updateAvailable: true,
      channel,
      checkedAt: cached.checkedAt,
      fromCache: true,
      installMethod,
      releaseUrl: buildReleaseUrl(cached.latestVersion),
    };
  } catch {
    return null;
  }
}

/** Background startup check: production-only unless forced, respects `autoCheck`, and never throws. */
export async function checkForUpdateQuietly(options: CheckForUpdateOptions = {}): Promise<UpdateCheckResult | null> {
  const {env, stateDir, eligible} = resolveAutoCheckEligibility(options);
  if (!options.force && !eligible) return null;
  try {
    return await checkForUpdate({...options, stateDirectory: stateDir, env});
  } catch {
    return null;
  }
}
