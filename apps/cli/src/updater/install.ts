import type {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {version as CLI_VERSION} from '../../package.json';
import {defaultStateDirectory} from '../shared/paths';
import {checkForUpdate} from './check';
import {
  COSMEW_NPM_PACKAGE,
  DEFAULT_NPM_REGISTRY,
  isAllowedRegistryUrl,
  readUserUpdatePreferences,
  writeUpdateCache,
  type FetchLike,
} from './check-cache';
import {
  detectInstallMethod,
  isCanonicalPackageVersion,
  isNewerVersion,
  parseSemver,
  type InstallMethod,
} from './detect';
import {parseSha256Sums, replaceStandaloneBinary, retireIdleDetachedBackends} from './install-binary';
import {
  buildCommandSpawnInvocation,
  defaultRunCommand,
  PACKAGE_MANAGER_TIMEOUT_MS,
  packageManagerUpgradeCommand,
  resolvePackageManagerExecutable,
  scheduleWindowsUpdate,
  type CommandRunner,
} from './install-package-manager';

export {
  buildCommandSpawnInvocation,
  defaultRunCommand,
  packageManagerUpgradeCommand,
  parseSha256Sums,
  replaceStandaloneBinary,
  resolvePackageManagerExecutable,
  retireIdleDetachedBackends,
  type CommandRunner,
};

export interface RunSelfUpdateOptions {
  currentVersion?: string;
  targetVersion?: string;
  channel?: string;
  method?: InstallMethod | 'auto';
  force?: boolean;
  stateDirectory?: string;
  execPath?: string;
  wrapperPath?: string;
  modulePath?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  registry?: string;
  releaseBaseUrl?: string;
  env?: Record<string, string | undefined>;
  fetcher?: FetchLike;
  runner?: CommandRunner;
  spawnImpl?: typeof spawn;
  signal?: AbortSignal;
  retireBackends?: boolean;
}

export interface RunSelfUpdateResult {
  status: 'updated' | 'scheduled' | 'up-to-date' | 'manual' | 'failed';
  currentVersion: string;
  targetVersion?: string;
  installMethod: InstallMethod;
  message: string;
  command?: string;
  logPath?: string;
  retiredBackends?: number;
  restartRequired?: boolean;
}

export async function runSelfUpdate(options: RunSelfUpdateOptions = {}): Promise<RunSelfUpdateResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const stateDir = resolve(options.stateDirectory ?? defaultStateDirectory(env));
  const prefs = readUserUpdatePreferences(stateDir, env);
  const currentVersion = options.currentVersion ?? CLI_VERSION;
  const channel = options.channel?.trim() || prefs.channel;
  const registry = (options.registry?.trim() || prefs.registry || DEFAULT_NPM_REGISTRY).replace(/\/+$/, '');
  const detected = detectInstallMethod({
    execPath: options.execPath,
    wrapperPath: options.wrapperPath,
    modulePath: options.modulePath,
    platform: options.platform,
    env,
  });
  const method: InstallMethod = options.method && options.method !== 'auto' ? options.method : detected.method;

  const explicitTargetVersion = options.targetVersion?.trim();
  let targetVersion = explicitTargetVersion?.replace(/^v/, '');
  if (targetVersion && !parseSemver(targetVersion)) {
    return {
      status: 'failed',
      currentVersion,
      installMethod: method,
      message: `Invalid target version "${options.targetVersion}". Expected SemVer (for example, 0.3.0).`,
    };
  }
  if (explicitTargetVersion && method === 'homebrew') {
    return {
      status: 'failed',
      currentVersion,
      targetVersion,
      installMethod: method,
      message:
        'Homebrew upgrades always install the latest formula version and do not support --version. ' +
        'Run `cosmew update` without --version (or `brew upgrade cosmew`) to upgrade.',
    };
  }

  let checkedLatestVersion: string | undefined;
  if (!targetVersion) {
    try {
      const check = await checkForUpdate({
        currentVersion,
        stateDirectory: stateDir,
        channel,
        registry,
        force: true,
        env,
        fetcher: options.fetcher,
        signal: options.signal,
        installMethod: method,
      });
      targetVersion = check.latestVersion;
      checkedLatestVersion = check.latestVersion;
      if (!options.force && !check.updateAvailable) {
        return {
          status: 'up-to-date',
          currentVersion,
          targetVersion,
          installMethod: method,
          message: `Cosmew is already up to date (v${currentVersion}).`,
        };
      }
    } catch (error) {
      return {
        status: 'failed',
        currentVersion,
        installMethod: method,
        message: `Could not check for updates: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  } else if (!options.force && !isNewerVersion(targetVersion, currentVersion) && targetVersion === currentVersion) {
    return {
      status: 'up-to-date',
      currentVersion,
      targetVersion,
      installMethod: method,
      message: `Cosmew is already on v${currentVersion}. Pass --force to reinstall.`,
    };
  }

  if (method === 'source') {
    return {
      status: 'manual',
      currentVersion,
      targetVersion,
      installMethod: method,
      message:
        `Cosmew v${targetVersion} is available (current v${currentVersion}), but this checkout is running from source. ` +
        'Run `git pull && bun install` to update your source tree.',
    };
  }

  const runner: CommandRunner =
    options.runner ?? (req => defaultRunCommand({...req, platform, env}, options.spawnImpl));
  try {
    let commandDisplay: string | undefined;
    if (method === 'standalone') {
      await replaceStandaloneBinary({
        targetVersion,
        execPath: detected.execPath,
        platform: options.platform ?? process.platform,
        arch: options.arch ?? process.arch,
        releaseBaseUrl: options.releaseBaseUrl,
        fetcher: options.fetcher,
        signal: options.signal,
      });
    } else {
      if (method !== 'homebrew' && !isAllowedRegistryUrl(registry)) {
        return {
          status: 'failed',
          currentVersion,
          targetVersion,
          installMethod: method,
          message: `Unsupported update registry URL: ${registry}`,
        };
      }
      const cmd = packageManagerUpgradeCommand(
        method,
        targetVersion,
        COSMEW_NPM_PACKAGE,
        options.platform ?? process.platform,
        registry,
      );
      commandDisplay = [cmd.command, ...cmd.args].join(' ');
      if (platform === 'win32' && method !== 'homebrew') {
        if (!isCanonicalPackageVersion(targetVersion)) {
          throw new Error('Windows package manager updates require a valid SemVer version.');
        }
        const logPath = await scheduleWindowsUpdate(
          cmd,
          stateDir,
          detected.execPath,
          env,
          options.spawnImpl,
          options.signal,
        );
        return {
          status: 'scheduled',
          currentVersion,
          targetVersion,
          installMethod: method,
          command: commandDisplay,
          logPath,
          restartRequired: true,
          message: `Update to v${targetVersion} scheduled. Quit all Cosmew windows to finish. Log: ${logPath}`,
        };
      }
      const res = await runner({
        command: cmd.command,
        args: cmd.args,
        signal: options.signal,
        timeoutMs: PACKAGE_MANAGER_TIMEOUT_MS,
      });
      if (res.exitCode !== 0) {
        const detail = (res.stderr || res.stdout).trim().split(/\r?\n/).slice(-3).join(' ');
        return {
          status: 'failed',
          currentVersion,
          targetVersion,
          installMethod: method,
          command: commandDisplay,
          message: `Upgrade via ${method} failed (exit ${res.exitCode})${detail ? `: ${detail}` : ''}. Try running \`${commandDisplay}\` manually.`,
        };
      }
    }

    if (checkedLatestVersion) {
      try {
        writeUpdateCache(stateDir, {
          checkedAt: Date.now(),
          channel,
          latestVersion: checkedLatestVersion,
          registry,
        });
      } catch {
        /* Cache refresh is best-effort. */
      }
    }

    const retiredBackends = options.retireBackends === false ? 0 : await retireIdleDetachedBackends(stateDir);
    return {
      status: 'updated',
      currentVersion,
      targetVersion,
      installMethod: method,
      command: commandDisplay,
      retiredBackends,
      restartRequired: true,
      message: `Updated Cosmew from v${currentVersion} to v${targetVersion} via ${method}. Restart Cosmew to use the new version.`,
    };
  } catch (error) {
    return {
      status: 'failed',
      currentVersion,
      targetVersion,
      installMethod: method,
      message: `Update failed (${method}): ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Read the installed CLI version from disk when needed after an in-place package upgrade. */
export function readPackageVersion(packageJsonPath: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {version?: unknown};
    return typeof parsed.version === 'string' ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}
