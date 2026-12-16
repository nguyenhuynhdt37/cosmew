import {resolve} from 'node:path';
import {version as CLI_VERSION} from '../../package.json';
import {defaultStateDirectory} from '../shared/paths';
import {
  ALLOWED_CHANNEL,
  COSMEW_NPM_PACKAGE,
  DEFAULT_CHECK_TTL_MS,
  DEFAULT_NPM_REGISTRY,
  isAllowedRegistryUrl,
  MAX_PEEK_CACHE_AGE_MS,
  readUpdateCache,
  readUserUpdatePreferences,
  updateCachePath,
  writeUpdateCache,
  type CheckForUpdateOptions,
  type FetchLike,
  type UpdateCacheRecord,
  type UpdateCheckResult,
  type UserUpdatePreferences,
} from './check-cache';
import {detectInstallMethod, isNewerVersion, isProductionRuntime, parseSemver} from './detect';

export {
  COSMEW_NPM_PACKAGE,
  DEFAULT_CHECK_TTL_MS,
  DEFAULT_NPM_REGISTRY,
  isAllowedRegistryUrl,
  MAX_PEEK_CACHE_AGE_MS,
  readUpdateCache,
  readUserUpdatePreferences,
  updateCachePath,
  writeUpdateCache,
  type CheckForUpdateOptions,
  type FetchLike,
  type UpdateCacheRecord,
  type UpdateCheckResult,
  type UserUpdatePreferences,
};

const CHECK_TIMEOUT_MS = 2_500;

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
    /* Lỗi không nghiêm trọng: lỗi ghi cache không được làm gián đoạn việc kiểm tra cập nhật. */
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
 * Kiểm tra đồng bộ cache cập nhật cục bộ mà không gửi yêu cầu mạng nào.
 * Chỉ trả về kết quả ở bản build production (khi bật `autoCheck`) và chỉ
 * khi phiên bản mới hơn đã được ghi nhận sẵn trong cache.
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

/** Kiểm tra nền khi khởi động: chỉ chạy ở bản production trừ khi bị ép, tôn trọng `autoCheck` và không ném lỗi. */
export async function checkForUpdateQuietly(options: CheckForUpdateOptions = {}): Promise<UpdateCheckResult | null> {
  const {env, stateDir, eligible} = resolveAutoCheckEligibility(options);
  if (!options.force && !eligible) return null;
  try {
    return await checkForUpdate({...options, stateDirectory: stateDir, env});
  } catch {
    return null;
  }
}
