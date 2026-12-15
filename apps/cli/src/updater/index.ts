export {
  compareSemver,
  detectInstallMethod,
  hostReleaseAssetName,
  isNewerVersion,
  isProductionRuntime,
  parseSemver,
  type DetectedInstall,
  type DetectInstallOptions,
  type InstallMethod,
  type ParsedSemver,
  type ProductionRuntimeOptions,
} from './detect';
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
  type UpdateCacheRecord,
  type UpdateCheckResult,
  type UserUpdatePreferences,
} from './check-cache';
export {
  buildReleaseUrl,
  checkForUpdate,
  checkForUpdateQuietly,
  fetchRegistryDistTagVersion,
  peekCachedUpdate,
} from './check';
export {
  buildCommandSpawnInvocation,
  defaultRunCommand,
  packageManagerUpgradeCommand,
  resolvePackageManagerExecutable,
  type CommandRunner,
} from './install-package-manager';
export {parseSha256Sums, replaceStandaloneBinary, retireIdleDetachedBackends} from './install-binary';
export {runSelfUpdate, type RunSelfUpdateOptions, type RunSelfUpdateResult} from './install';
export {UPDATE_HELP, updateCli} from './cli';
