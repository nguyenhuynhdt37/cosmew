import {createHash, randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, resolve, win32} from 'node:path';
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
import {
  detectInstallMethod,
  hostReleaseAssetName,
  isCanonicalPackageVersion,
  isNewerVersion,
  parseSemver,
  type InstallMethod,
} from './detect';

const DEFAULT_GITHUB_RELEASE_BASE = 'https://github.com/nguyenhuynhdt37/cosmew/releases/download';
const MAX_BINARY_BYTES = 256 * 1024 * 1024;
const MAX_SHA256SUMS_BYTES = 256 * 1024;
const MAX_REDIRECT_HOPS = 5;
const PACKAGE_MANAGER_TIMEOUT_MS = 180_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const SHA256_LINE_RE = /^([a-fA-F0-9]{64})\s+\*?(.+)$/;
const WIN32_UNSAFE_CMD_ARG_RE = /[\s\r\n\0&|<>^%!"'`;()]/;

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
  registry?: string,
): {command: string; args: string[]} {
  const spec = `${packageName}@${targetVersion}`;
  const normalizedRegistry = registry?.trim().replace(/\/+$/, '');
  const registryArgs =
    normalizedRegistry && normalizedRegistry !== DEFAULT_NPM_REGISTRY ? [`--registry=${normalizedRegistry}`] : [];
  switch (method) {
    case 'npm':
      return {
        command: resolvePackageManagerExecutable('npm', platform),
        args: ['install', '-g', ...registryArgs, spec],
      };
    case 'bun':
      return {command: 'bun', args: ['add', '-g', ...registryArgs, spec]};
    case 'pnpm':
      return {command: resolvePackageManagerExecutable('pnpm', platform), args: ['add', '-g', ...registryArgs, spec]};
    case 'yarn':
      return {
        command: resolvePackageManagerExecutable('yarn', platform),
        args: ['global', 'add', ...registryArgs, spec],
      };
    case 'homebrew':
      return {command: 'brew', args: ['upgrade', packageName]};
  }
}

/**
 * Build a `spawn(..., {shell: false})` invocation safe across POSIX and Windows.
 * On `win32`, directly spawning `.cmd`/`.bat` with `{shell: false}` fails with `EINVAL` (CVE-2024-27980),
 * so batch shims are launched via `ComSpec` (`/d /s /c`) only after strict argument validation.
 */
export function buildCommandSpawnInvocation(request: {
  command: string;
  args: readonly string[];
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
}): {command: string; args: string[]} {
  const platform = request.platform ?? process.platform;
  const baseCommand = request.command.replace(/\.cmd$/i, '');
  const resolvedCommand = resolvePackageManagerExecutable(baseCommand, platform);
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(resolvedCommand)) {
    for (const token of [resolvedCommand, ...request.args]) {
      if (!token || WIN32_UNSAFE_CMD_ARG_RE.test(token)) {
        throw new Error(`Refusing to spawn Windows batch command with unsafe argument: ${token}`);
      }
    }
    const comspec = (request.env ?? process.env).ComSpec?.trim() || 'cmd.exe';
    return {
      command: comspec,
      args: ['/d', '/s', '/c', resolvedCommand, ...request.args],
    };
  }
  return {command: resolvedCommand, args: [...request.args]};
}

// The script is fixed. The package manager and argv travel through environment variables.
const WINDOWS_UPDATE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$ownerPid = [int] $env:COSMEW_UPDATE_PID',
  'while (Get-Process -Id $ownerPid -ErrorAction SilentlyContinue) {',
  '  Wait-Process -Id $ownerPid -ErrorAction SilentlyContinue',
  '  Start-Sleep -Milliseconds 100',
  '}',
  // Windows backend processes use the same executable as the CLI. Wait for other
  // instances of this installation, without blocking on an unrelated copy.
  '$image = $env:COSMEW_UPDATE_IMAGE',
  '$name = [System.IO.Path]::GetFileNameWithoutExtension($image)',
  'while ($running = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $image })) {',
  '  $running | Wait-Process -ErrorAction SilentlyContinue',
  '  Start-Sleep -Milliseconds 100',
  '}',
  '$updateArgs = [string[]] (ConvertFrom-Json -InputObject $env:COSMEW_UPDATE_ARGS).argv',
  '& $env:COSMEW_UPDATE_COMMAND @updateArgs',
  'exit $LASTEXITCODE',
].join('\n');

async function scheduleWindowsUpdate(
  request: {command: string; args: string[]},
  stateDir: string,
  execPath: string,
  env: Record<string, string | undefined>,
  spawnImpl: typeof spawn = spawn,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const invocation = buildCommandSpawnInvocation({...request, platform: 'win32', env});
  if (request.args.some(arg => !arg || WIN32_UNSAFE_CMD_ARG_RE.test(arg))) {
    throw new Error('Refusing to schedule a Windows update with an unsafe argument.');
  }
  const powershell = win32.join(
    env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  mkdirSync(stateDir, {recursive: true, mode: 0o700});
  const logPath = join(stateDir, `update-${Date.now()}-${randomUUID()}.log`);
  const log = openSync(logPath, 'wx', 0o600);
  try {
    await new Promise<void>((resolveSpawn, rejectSpawn) => {
      const child = spawnImpl(
        powershell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_UPDATE_SCRIPT],
        {
          detached: true,
          windowsHide: true,
          shell: false,
          stdio: ['ignore', log, log],
          env: {
            ...env,
            COSMEW_UPDATE_PID: String(process.pid),
            COSMEW_UPDATE_IMAGE: execPath,
            COSMEW_UPDATE_COMMAND: invocation.command,
            COSMEW_UPDATE_ARGS: JSON.stringify({argv: invocation.args}),
          },
        },
      );
      child.once('error', rejectSpawn);
      child.once('spawn', () => {
        child.unref();
        resolveSpawn();
      });
    });
  } finally {
    closeSync(log);
  }
  return logPath;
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
    env?: Record<string, string | undefined>;
  },
  spawnImpl: typeof spawn = spawn,
): Promise<{exitCode: number; stdout: string; stderr: string}> {
  const invocation = buildCommandSpawnInvocation({
    command: request.command,
    args: request.args,
    platform: request.platform,
    env: request.env,
  });
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawnImpl(invocation.command, invocation.args, {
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

async function readBoundedBytes(response: Response, maxBytes: number, label = 'Downloaded binary'): Promise<Buffer> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`${label} exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error(`${label} exceeds maximum allowed size (${maxBytes} bytes).`);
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
      throw new Error(`${label} exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

async function fetchReleaseWithSafeRedirects(
  initialUrl: string,
  options: {fetcher: FetchLike; headers: Record<string, string>; signal: AbortSignal},
): Promise<Response> {
  let url = initialUrl;
  for (let hop = 0; ; hop++) {
    const currentUrl = new URL(url);
    const response = await options.fetcher(currentUrl.toString(), {
      method: 'GET',
      headers: options.headers,
      redirect: 'manual',
      signal: options.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) {
        throw new Error(`Release download redirect missing Location header (HTTP ${response.status}).`);
      }
      if (hop >= MAX_REDIRECT_HOPS) {
        throw new Error(`Too many redirects (more than ${MAX_REDIRECT_HOPS}) while downloading release.`);
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new Error(`Invalid redirect location while downloading release: ${location}`);
      }
      if (currentUrl.protocol === 'https:' && nextUrl.protocol !== 'https:') {
        throw new Error(`Refusing insecure redirect downgrade from https: to ${nextUrl.protocol}`);
      }
      if (!isAllowedRegistryUrl(nextUrl.toString())) {
        throw new Error(`Refusing disallowed redirect target while downloading release: ${nextUrl.toString()}`);
      }
      url = nextUrl.toString();
      continue;
    }
    return response;
  }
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

  const headers = {'user-agent': `cosmew/${CLI_VERSION}`};
  const sumsRes = await fetchReleaseWithSafeRedirects(`${baseUrl}/${encodeURIComponent(tag)}/SHA256SUMS.txt`, {
    fetcher,
    headers,
    signal: buildSignal(15_000),
  });
  if (!sumsRes.ok) {
    throw new Error(`Failed to fetch SHA256SUMS.txt for ${tag} (HTTP ${sumsRes.status}).`);
  }
  const sumsBytes = await readBoundedBytes(sumsRes, MAX_SHA256SUMS_BYTES, 'SHA256SUMS.txt');
  const sums = parseSha256Sums(sumsBytes.toString('utf8'));
  const expectedSha = sums.get(assetName);
  if (!expectedSha) {
    throw new Error(`SHA256SUMS.txt for ${tag} does not list ${assetName}.`);
  }

  const binRes = await fetchReleaseWithSafeRedirects(
    `${baseUrl}/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`,
    {
      fetcher,
      headers,
      signal: buildSignal(DOWNLOAD_TIMEOUT_MS),
    },
  );
  if (!binRes.ok) {
    throw new Error(`Failed to download ${assetName} for ${tag} (HTTP ${binRes.status}).`);
  }
  const bytes = await readBoundedBytes(binRes, MAX_BINARY_BYTES, 'Downloaded binary');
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
