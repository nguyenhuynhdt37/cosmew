import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {closeSync, mkdirSync, openSync} from 'node:fs';
import {join, win32} from 'node:path';
import {COSMEW_NPM_PACKAGE, DEFAULT_NPM_REGISTRY} from './check-cache';
import type {InstallMethod} from './detect';

export const PACKAGE_MANAGER_TIMEOUT_MS = 180_000;
const WIN32_UNSAFE_CMD_ARG_RE = /[\s\r\n\0&|<>^%!"'`;()]/;
const WIN32_CMD_SHIMS = new Set(['npm', 'pnpm', 'yarn']);

export type CommandRunner = (request: {
  command: string;
  args: string[];
  signal?: AbortSignal;
  timeoutMs: number;
}) => Promise<{exitCode: number; stdout: string; stderr: string}>;

/** Phân giải tên shim trình quản lý gói sang `.cmd` trên Windows để `spawn` có thể gọi. */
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
 * Tạo lệnh gọi `spawn(..., {shell: false})` an toàn trên cả POSIX và Windows.
 * Trên `win32`, gọi trực tiếp `.cmd`/`.bat` với `{shell: false}` sẽ lỗi `EINVAL` (CVE-2024-27980),
 * nên shim batch chỉ được khởi chạy qua `ComSpec` (`/d /s /c`) sau khi kiểm tra tham số nghiêm ngặt.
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

// Script là cố định. Trình quản lý gói và argv được truyền qua biến môi trường.
const WINDOWS_UPDATE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$ownerPid = [int] $env:COSMEW_UPDATE_PID',
  'while (Get-Process -Id $ownerPid -ErrorAction SilentlyContinue) {',
  '  Wait-Process -Id $ownerPid -ErrorAction SilentlyContinue',
  '  Start-Sleep -Milliseconds 100',
  '}',
  // Tiến trình backend trên Windows dùng chung tệp thực thi với CLI. Chờ các tiến trình khác
  // của bản cài đặt này thoát mà không bị chặn bởi bản sao không liên quan.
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

export async function scheduleWindowsUpdate(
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
        /* Tiến trình đã kết thúc. */
      }
      finish(() => rejectPromise(new Error('Update cancelled.')));
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        /* Tiến trình đã kết thúc. */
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
