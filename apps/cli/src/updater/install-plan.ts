import type {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {version as CLI_VERSION} from '../../package.json';
import {defaultStateDirectory} from '../shared/paths';
import {checkForUpdate} from './check';
import {DEFAULT_NPM_REGISTRY, readUserUpdatePreferences, writeUpdateCache, type FetchLike} from './check-cache';
import {detectInstallMethod, isNewerVersion, parseSemver, type DetectedInstall, type InstallMethod} from './detect';
import type {CommandRunner} from './install-package-manager';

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

export interface UpdateContext {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  stateDir: string;
  channel: string;
  registry: string;
  currentVersion: string;
  detected: DetectedInstall;
  method: InstallMethod;
}

export type TargetVersionResolution =
  {targetVersion: string; checkedLatestVersion?: string} | {done: RunSelfUpdateResult};

export function failUpdateResult(
  ctx: UpdateContext,
  message: string,
  targetVersion?: string,
  command?: string,
): RunSelfUpdateResult {
  return {
    status: 'failed',
    currentVersion: ctx.currentVersion,
    ...(targetVersion ? {targetVersion} : {}),
    installMethod: ctx.method,
    ...(command ? {command} : {}),
    message,
  };
}

export function buildUpdateContext(options: RunSelfUpdateOptions): UpdateContext {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const stateDir = resolve(options.stateDirectory ?? defaultStateDirectory(env));
  const prefs = readUserUpdatePreferences(stateDir, env);
  const detected = detectInstallMethod({
    execPath: options.execPath,
    wrapperPath: options.wrapperPath,
    modulePath: options.modulePath,
    platform: options.platform,
    env,
  });
  return {
    env,
    platform,
    stateDir,
    channel: options.channel?.trim() || prefs.channel,
    registry: (options.registry?.trim() || prefs.registry || DEFAULT_NPM_REGISTRY).replace(/\/+$/, ''),
    currentVersion: options.currentVersion ?? CLI_VERSION,
    detected,
    method: options.method && options.method !== 'auto' ? options.method : detected.method,
  };
}

export async function resolveTargetVersion(
  ctx: UpdateContext,
  options: RunSelfUpdateOptions,
): Promise<TargetVersionResolution> {
  const explicit = options.targetVersion?.trim();
  const targetVersion = explicit?.replace(/^v/, '');
  if (targetVersion && !parseSemver(targetVersion)) {
    return {
      done: failUpdateResult(
        ctx,
        `Invalid target version "${options.targetVersion}". Expected SemVer (for example, 0.3.0).`,
      ),
    };
  }
  if (explicit && ctx.method === 'homebrew') {
    return {
      done: failUpdateResult(
        ctx,
        'Homebrew upgrades always install the latest formula version and do not support --version. ' +
          'Run `cosmew update` without --version (or `brew upgrade cosmew`) to upgrade.',
        targetVersion,
      ),
    };
  }
  if (!targetVersion) return resolveLatestTargetVersion(ctx, options);
  if (!options.force && !isNewerVersion(targetVersion, ctx.currentVersion) && targetVersion === ctx.currentVersion) {
    return {
      done: {
        status: 'up-to-date',
        currentVersion: ctx.currentVersion,
        targetVersion,
        installMethod: ctx.method,
        message: `Cosmew is already on v${ctx.currentVersion}. Pass --force to reinstall.`,
      },
    };
  }
  return {targetVersion};
}

async function resolveLatestTargetVersion(
  ctx: UpdateContext,
  options: RunSelfUpdateOptions,
): Promise<TargetVersionResolution> {
  try {
    const check = await checkForUpdate({
      currentVersion: ctx.currentVersion,
      stateDirectory: ctx.stateDir,
      channel: ctx.channel,
      registry: ctx.registry,
      force: true,
      env: ctx.env,
      fetcher: options.fetcher,
      signal: options.signal,
      installMethod: ctx.method,
    });
    if (!options.force && !check.updateAvailable) {
      return {
        done: {
          status: 'up-to-date',
          currentVersion: ctx.currentVersion,
          targetVersion: check.latestVersion,
          installMethod: ctx.method,
          message: `Cosmew is already up to date (v${ctx.currentVersion}).`,
        },
      };
    }
    return {targetVersion: check.latestVersion, checkedLatestVersion: check.latestVersion};
  } catch (error) {
    return {
      done: failUpdateResult(
        ctx,
        `Could not check for updates: ${error instanceof Error ? error.message : String(error)}`,
      ),
    };
  }
}

export function refreshUpdateCacheBestEffort(ctx: UpdateContext, checkedLatestVersion?: string): void {
  if (!checkedLatestVersion) return;
  try {
    writeUpdateCache(ctx.stateDir, {
      checkedAt: Date.now(),
      channel: ctx.channel,
      latestVersion: checkedLatestVersion,
      registry: ctx.registry,
    });
  } catch {
    /* Làm mới cache theo cơ chế best-effort. */
  }
}
