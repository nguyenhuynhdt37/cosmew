import {createHash, randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {connectUnixSocketClient, type RemoteClientMessage} from '@cosmew/sdk';
import {version as CLI_VERSION} from '../../package.json';
import {defaultStateDirectory} from '../bootstrap/paths';
import {
  checkForUpdate,
  COSMEW_NPM_PACKAGE,
  DEFAULT_NPM_REGISTRY,
  isAllowedRegistryUrl,
  readUserUpdatePreferences,
  writeUpdateCache,
  type FetchLike,
} from './check';
import {detectInstallMethod, hostReleaseAssetName, isNewerVersion, parseSemver, type InstallMethod} from './detect';

const DEFAULT_GITHUB_RELEASE_BASE = 'https://github.com/nguyenhuynhdt37/cosmew/releases/download';
const MAX_BINARY_BYTES = 256 * 1024 * 1024;
const PACKAGE_MANAGER_TIMEOUT_MS = 180_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const SHA256_LINE_RE = /^([a-fA-F0-9]{64})\s+\*?(.+)$/;

export type CommandRunner = (request: {
  command: string;
  args: string[];
  signal?: AbortSignal;
  timeoutMs: number;
}) => Promise<{exitCode: number; stdout: string; stderr: string}>;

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
  signal?: AbortSignal;
  retireBackends?: boolean;
}

export interface RunSelfUpdateResult {
  status: 'updated' | 'up-to-date' | 'manual' | 'failed';
  currentVersion: string;
  targetVersion?: string;
  installMethod: InstallMethod;
  message: string;
  command?: string;
  retiredBackends?: number;
  restartRequired?: boolean;
}

const WIN32_CMD_SHIMS = new Set(['npm', 'pnpm', 'yarn']);

/** Resolve package manager shim names to `.cmd` on Windows so `spawn` can invoke them. */
export function resolvePackageManagerExecutable(command: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32' && WIN32_CMD_SHIMS.has(command)) return `${command}.cmd`;
  return command;
}

export function packageManagerUpgradeCommand(
  method: Exclude<InstallMethod, 'standalone' | 'source'>,
  targetVersion: string,
  packageName = COSMEW_NPM_PACKAGE,
  platform: NodeJS.Platform = process.platform,
): {command: string; args: string[]} {
  const spec = `${packageName}@${targetVersion}`;
  switch (method) {
    case 'npm':
      return {command: resolvePackageManagerExecutable('npm', platform), args: ['install', '-g', spec]};
    case 'bun':
      return {command: 'bun', args: ['add', '-g', spec]};
    case 'pnpm':
      return {command: resolvePackageManagerExecutable('pnpm', platform), args: ['add', '-g', spec]};
    case 'yarn':
      return {command: resolvePackageManagerExecutable('yarn', platform), args: ['global', 'add', spec]};
    case 'homebrew':
      return {command: 'brew', args: ['upgrade', packageName]};
  }
}

export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = SHA256_LINE_RE.exec(line);
    if (!match) continue;
    const hash = match[1]!.toLowerCase();
    const filename = match[2]!.trim().replace(/^\.\//, '');
    if (filename) out.set(filename, hash);
  }
  return out;
}

export async function defaultRunCommand(
  request: {
    command: string;
    args: string[];
    signal?: AbortSignal;
    timeoutMs: number;
    platform?: NodeJS.Platform;
  },
  spawnImpl: typeof spawn = spawn,
): Promise<{exitCode: number; stdout: string; stderr: string}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const baseCommand = request.command.replace(/\.cmd$/i, '');
    const command = resolvePackageManagerExecutable(baseCommand, request.platform);
    const child = spawnImpl(command, request.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        /* Process already ended. */
      }
      finish(() => rejectPromise(new Error('Update cancelled.')));
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        /* Process already ended. */
      }
      finish(() => rejectPromise(new Error(`Command timed out after ${Math.round(request.timeoutMs / 1000)}s.`)));
    }, request.timeoutMs);
    timer.unref?.();

    if (request.signal) {
      if (request.signal.aborted) {
        onAbort();
        return;
      }
      request.signal.addEventListener('abort', onAbort, {once: true});
    }

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      stdout = (stdout + chunk).slice(-8192);
    });
    child.stderr?.on('data', chunk => {
      stderr = (stderr + chunk).slice(-8192);
    });

    child.once('error', error => {
      finish(() => rejectPromise(error));
    });
    child.once('close', code => {
      finish(() => resolvePromise({exitCode: code ?? 1, stdout, stderr}));
    });
  });
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Buffer> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Downloaded binary exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error(`Downloaded binary exceeds maximum allowed size.`);
    return bytes;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`Downloaded binary exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Replace an executable atomically with SHA-256 verification.
 * On Windows, renames the running executable to `.old` first to avoid `EPERM` lock failures.
 */
export async function replaceStandaloneBinary(options: {
  targetVersion: string;
  execPath: string;
  platform: NodeJS.Platform;
  arch: string;
  releaseBaseUrl?: string;
  fetcher?: FetchLike;
  signal?: AbortSignal;
}): Promise<{assetName: string; sha256: string}> {
  const assetName = hostReleaseAssetName(options.platform, options.arch);
  if (!assetName) {
    throw new Error(`Unsupported platform for standalone binary update: ${options.platform}-${options.arch}`);
  }
  const baseUrl = (options.releaseBaseUrl ?? DEFAULT_GITHUB_RELEASE_BASE).replace(/\/+$/, '');
  if (!isAllowedRegistryUrl(baseUrl)) {
    throw new Error(`Unsupported release download base URL: ${baseUrl}`);
  }

  const tag = `v${options.targetVersion.replace(/^v/, '')}`;
  const fetcher = options.fetcher ?? fetch;
  const buildSignal = (timeoutMs: number) =>
    options.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal]) : AbortSignal.timeout(timeoutMs);

  const sumsRes = await fetcher(`${baseUrl}/${encodeURIComponent(tag)}/SHA256SUMS.txt`, {
    method: 'GET',
    headers: {'user-agent': `cosmew/${CLI_VERSION}`},
    signal: buildSignal(15_000),
  });
  if (!sumsRes.ok) {
    throw new Error(`Failed to fetch SHA256SUMS.txt for ${tag} (HTTP ${sumsRes.status}).`);
  }
  const sums = parseSha256Sums(await sumsRes.text());
  const expectedSha = sums.get(assetName);
  if (!expectedSha) {
    throw new Error(`SHA256SUMS.txt for ${tag} does not list ${assetName}.`);
  }

  const binRes = await fetcher(`${baseUrl}/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`, {
    method: 'GET',
    headers: {'user-agent': `cosmew/${CLI_VERSION}`},
    signal: buildSignal(DOWNLOAD_TIMEOUT_MS),
  });
  if (!binRes.ok) {
    throw new Error(`Failed to download ${assetName} for ${tag} (HTTP ${binRes.status}).`);
  }
  const bytes = await readBoundedBytes(binRes, MAX_BINARY_BYTES);
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  if (actualSha !== expectedSha) {
    throw new Error(
      `SHA-256 verification failed for ${assetName}: expected ${expectedSha.slice(0, 12)}…, got ${actualSha.slice(0, 12)}….`,
    );
  }

  const targetPath = resolve(options.execPath);
  const targetDir = dirname(targetPath);
  const tempPath = join(targetDir, `.cosmew-update-${randomUUID()}.tmp`);
  writeFileSync(tempPath, bytes, {mode: options.platform === 'win32' ? 0o600 : 0o755, flag: 'wx'});
  try {
    if (options.platform !== 'win32') chmodSync(tempPath, 0o755);
    if (options.platform === 'win32' && existsSync(targetPath)) {
      const backupPath = `${targetPath}.old`;
      try {
        if (existsSync(backupPath)) unlinkSync(backupPath);
      } catch {
        /* Best-effort cleanup of stale .old executable. */
      }
      renameSync(targetPath, backupPath);
      try {
        renameSync(tempPath, targetPath);
      } catch (swapError) {
        try {
          renameSync(backupPath, targetPath);
        } catch {
          /* Preserve swapError below. */
        }
        throw swapError;
      }
    } else {
      renameSync(tempPath, targetPath);
    }
  } catch (error) {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      /* Ignore cleanup failure. */
    }
    throw error;
  }

  return {assetName, sha256: actualSha};
}

/**
 * Politely ask idle detached workspace backends (ADR 0151) to retire after an upgrade
 * so subsequent launches never hit `PROTOCOL_MISMATCH` against stale daemons.
 */
export async function retireIdleDetachedBackends(stateDirectory: string): Promise<number> {
  if (process.platform === 'win32') return 0;
  const runDirs = [join(resolve(stateDirectory), 'run')];
  if (typeof process.getuid === 'function') {
    runDirs.push(resolve('/tmp', `cosmew-run-${process.getuid()}`));
  }
  let retired = 0;
  for (const dir of runDirs) {
    if (!existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith('.sock')) continue;
      const socketPath = join(dir, name);
      try {
        if (!lstatSync(socketPath).isSocket()) continue;
        const transport = await connectUnixSocketClient(socketPath, {timeoutMs: 250});
        try {
          const outcome = await new Promise<'retired' | 'busy'>(resolveOutcome => {
            let done = false;
            const finish = (value: 'retired' | 'busy') => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              unsubMsg();
              unsubExit();
              resolveOutcome(value);
            };
            const unsubMsg = transport.onMessage(msg => {
              if (msg.type === 'hello-error') finish('busy');
            });
            const unsubExit = transport.onExit(() => finish('retired'));
            const timer = setTimeout(() => finish('busy'), 150);
            timer.unref?.();
            const hello: RemoteClientMessage = {type: 'hello', protocolVersion: 0, restartWhenIdle: true};
            transport.send(hello);
          });
          if (outcome === 'retired') retired++;
        } finally {
          transport.close();
        }
      } catch {
        /* Stale or active socket — ignore safely without interrupting running work. */
      }
    }
  }
  return retired;
}

export async function runSelfUpdate(options: RunSelfUpdateOptions = {}): Promise<RunSelfUpdateResult> {
  const env = options.env ?? process.env;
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

  const runner: CommandRunner = options.runner ?? (req => defaultRunCommand({...req, platform: options.platform}));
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
      const cmd = packageManagerUpgradeCommand(
        method,
        targetVersion,
        COSMEW_NPM_PACKAGE,
        options.platform ?? process.platform,
      );
      commandDisplay = [cmd.command, ...cmd.args].join(' ');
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
