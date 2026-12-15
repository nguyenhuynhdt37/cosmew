import {readFileSync} from 'node:fs';
import {COSMEW_NPM_PACKAGE, isAllowedRegistryUrl} from './check-cache';
import {isCanonicalPackageVersion, type InstallMethod} from './detect';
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
import {
  buildUpdateContext,
  failUpdateResult,
  refreshUpdateCacheBestEffort,
  resolveTargetVersion,
  type RunSelfUpdateOptions,
  type RunSelfUpdateResult,
  type UpdateContext,
} from './install-plan';

export {
  buildCommandSpawnInvocation,
  defaultRunCommand,
  packageManagerUpgradeCommand,
  parseSha256Sums,
  replaceStandaloneBinary,
  resolvePackageManagerExecutable,
  retireIdleDetachedBackends,
  type CommandRunner,
  type RunSelfUpdateOptions,
  type RunSelfUpdateResult,
};

async function runStandaloneUpdate(
  ctx: UpdateContext,
  targetVersion: string,
  options: RunSelfUpdateOptions,
): Promise<void> {
  await replaceStandaloneBinary({
    targetVersion,
    execPath: ctx.detected.execPath,
    platform: ctx.platform,
    arch: options.arch ?? process.arch,
    releaseBaseUrl: options.releaseBaseUrl,
    fetcher: options.fetcher,
    signal: options.signal,
  });
}

async function runPackageManagerUpdate(
  ctx: UpdateContext,
  targetVersion: string,
  options: RunSelfUpdateOptions,
): Promise<{commandDisplay?: string; result?: RunSelfUpdateResult}> {
  if (ctx.method !== 'homebrew' && !isAllowedRegistryUrl(ctx.registry)) {
    return {result: failUpdateResult(ctx, `Unsupported update registry URL: ${ctx.registry}`, targetVersion)};
  }
  const cmd = packageManagerUpgradeCommand(
    ctx.method as Exclude<InstallMethod, 'standalone' | 'source'>,
    targetVersion,
    COSMEW_NPM_PACKAGE,
    ctx.platform,
    ctx.registry,
  );
  const commandDisplay = [cmd.command, ...cmd.args].join(' ');
  if (ctx.platform === 'win32' && ctx.method !== 'homebrew') {
    if (!isCanonicalPackageVersion(targetVersion)) {
      throw new Error('Windows package manager updates require a valid SemVer version.');
    }
    const logPath = await scheduleWindowsUpdate(
      cmd,
      ctx.stateDir,
      ctx.detected.execPath,
      ctx.env,
      options.spawnImpl,
      options.signal,
    );
    return {
      commandDisplay,
      result: {
        status: 'scheduled',
        currentVersion: ctx.currentVersion,
        targetVersion,
        installMethod: ctx.method,
        command: commandDisplay,
        logPath,
        restartRequired: true,
        message: `Update to v${targetVersion} scheduled. Quit all Cosmew windows to finish. Log: ${logPath}`,
      },
    };
  }
  const runner: CommandRunner =
    options.runner ?? (req => defaultRunCommand({...req, platform: ctx.platform, env: ctx.env}, options.spawnImpl));
  const res = await runner({
    command: cmd.command,
    args: cmd.args,
    signal: options.signal,
    timeoutMs: PACKAGE_MANAGER_TIMEOUT_MS,
  });
  if (res.exitCode !== 0) {
    const detail = (res.stderr || res.stdout).trim().split(/\r?\n/).slice(-3).join(' ');
    const message = `Upgrade via ${ctx.method} failed (exit ${res.exitCode})${detail ? `: ${detail}` : ''}. Try running \`${commandDisplay}\` manually.`;
    return {commandDisplay, result: failUpdateResult(ctx, message, targetVersion, commandDisplay)};
  }
  return {commandDisplay};
}

export async function runSelfUpdate(options: RunSelfUpdateOptions = {}): Promise<RunSelfUpdateResult> {
  const ctx = buildUpdateContext(options);
  const resolved = await resolveTargetVersion(ctx, options);
  if ('done' in resolved) return resolved.done;
  const {targetVersion, checkedLatestVersion} = resolved;
  if (ctx.method === 'source') {
    return {
      status: 'manual',
      currentVersion: ctx.currentVersion,
      targetVersion,
      installMethod: ctx.method,
      message:
        `Cosmew v${targetVersion} is available (current v${ctx.currentVersion}), but this checkout is running from source. ` +
        'Run `git pull && bun install` to update your source tree.',
    };
  }
  try {
    let commandDisplay: string | undefined;
    if (ctx.method === 'standalone') {
      await runStandaloneUpdate(ctx, targetVersion, options);
    } else {
      const outcome = await runPackageManagerUpdate(ctx, targetVersion, options);
      if (outcome.result) return outcome.result;
      commandDisplay = outcome.commandDisplay;
    }
    refreshUpdateCacheBestEffort(ctx, checkedLatestVersion);
    const retiredBackends = options.retireBackends === false ? 0 : await retireIdleDetachedBackends(ctx.stateDir);
    return {
      status: 'updated',
      currentVersion: ctx.currentVersion,
      targetVersion,
      installMethod: ctx.method,
      command: commandDisplay,
      retiredBackends,
      restartRequired: true,
      message: `Updated Cosmew from v${ctx.currentVersion} to v${targetVersion} via ${ctx.method}. Restart Cosmew to use the new version.`,
    };
  } catch (error) {
    return failUpdateResult(
      ctx,
      `Update failed (${ctx.method}): ${error instanceof Error ? error.message : String(error)}`,
      targetVersion,
    );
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
