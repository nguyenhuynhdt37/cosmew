import {spawn, type ChildProcess} from 'node:child_process';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute} from 'node:path';
import {
  FutrynError,
  type CommandFilterOutcome,
  type CommandFilterRequest,
  type CommandRuntimeCapabilities,
  type RuntimeAvailability,
  type ServiceProcess,
} from '@cosmew/contracts';
import {WorkspaceDenied, WorkspaceRoot} from '@cosmew/workspace';
import {workspaceRetargeted, type NativeSandboxEnvironment} from '../sandbox/env-init';
import {
  EXEC_ENV,
  findExecutable,
  isPlatformAbsolute,
  READ_ONLY,
  shellArgvForPlatform,
  trustedFormatterPath,
} from '../sandbox/env-paths';
import type {ProcessSupervisor} from './process';
import {isWindowsConPtyAvailable} from './windows-conpty';

export function probeWindowsPty(): {available: boolean; bunTerminal: boolean} {
  try {
    const terminal = new Bun.Terminal({cols: 120, rows: 40, data() {}});
    terminal.close();
    return {available: true, bunTerminal: true};
  } catch {
    return {available: isWindowsConPtyAvailable(), bunTerminal: false};
  }
}

export function computeNativeCapabilities(
  os: NodeJS.Platform,
  path: string,
  probePty: () => boolean,
): CommandRuntimeCapabilities {
  const platform = process.platform;
  const shellPath = platform === os ? path : (process.env.PATH ?? '');
  return {
    modes: ['read-only', 'workspace-write', 'danger-full-access'],
    network: true,
    tty: platform === 'win32' ? probePty() : ['darwin', 'linux'].includes(platform),
    unsandboxed: true,
    shells:
      platform === 'win32'
        ? (['bash', 'sh'] as const).filter(shell => {
            const [file] = shellArgvForPlatform({command: '', shell}, 'win32', shellPath);
            return (
              !!file &&
              (isPlatformAbsolute(file, 'win32') ? existsSync(file) : !!findExecutable(file, shellPath, 'win32'))
            );
          })
        : ['bash', 'sh'],
    tools: [],
  };
}

export interface FilterServiceContext {
  readonly sandboxEnv: NativeSandboxEnvironment;
  readonly homeOverride: string | undefined;
  readonly additionalDirectories?: readonly string[] | (() => readonly string[]);
  readonly services: Set<ChildProcess>;
  readonly filters: ProcessSupervisor;
  isClosed(): boolean;
  availability(): RuntimeAvailability;
  sandboxedEnv(): Record<string, string>;
}

export async function runSandboxedFilter(
  ctx: FilterServiceContext,
  request: CommandFilterRequest,
  signal?: AbortSignal,
): Promise<CommandFilterOutcome> {
  if (
    ctx.isClosed() ||
    ctx.sandboxEnv.invalidWorkspaceReason ||
    workspaceRetargeted(ctx.sandboxEnv) ||
    request.cwd !== ctx.sandboxEnv.canonicalWorkspaceRoot ||
    !isAbsolute(request.argv[0]) ||
    (process.platform === 'win32' && !/\.exe$/i.test(request.argv[0]))
  )
    return {kind: 'unavailable'};
  const {sandbox} = request;
  let argv: string[];
  if (sandbox.mode === 'read-only' && !sandbox.unsandboxed) {
    if (!ctx.sandboxEnv.serviceSandbox || !ctx.availability().ok) return {kind: 'unavailable'};
    argv = ctx.sandboxEnv.serviceSandbox.wrap(
      request.argv,
      {
        ...READ_ONLY,
        denyRead: sandbox.denyRead,
        denyWrite: sandbox.denyWrite,
      },
      request.cwd,
      true,
    );
  } else if (sandbox.mode === 'danger-full-access' && sandbox.unsandboxed) {
    argv = request.argv;
  } else {
    return {kind: 'unavailable'};
  }
  let env = ctx.sandboxedEnv();
  const path = trustedFormatterPath(request.cwd, env.PATH ?? '');
  if (sandbox.unsandboxed) {
    const {COSMEW_SANDBOX: _marker, ...base} = EXEC_ENV;
    env = {...base, HOME: ctx.homeOverride ?? process.env.HOME ?? homedir()};
  }
  env.PATH = path;
  const outcome = await ctx.filters.run(
    {
      argv: [argv[0]!, ...argv.slice(1)],
      cwd: request.cwd,
      env,
      timeoutMs: 10000,
      maxOutputBytes: 2 * 1024 * 1024,
      filterInput: request.stdin,
    },
    signal,
  );
  signal?.throwIfAborted();
  if (outcome.kind === 'timeout' || outcome.kind === 'oversized') return {kind: outcome.kind};
  if (outcome.kind !== 'exited') return {kind: 'unavailable'};
  if (outcome.exitCode !== 0) return {kind: 'exited', exitCode: outcome.exitCode};
  return outcome.stdout ? {kind: 'ok', stdout: outcome.stdout} : {kind: 'unavailable'};
}

/**
 * Language server hoặc helper tương tự (ADR 0043) chạy trong cùng OS sandbox như lệnh, cố định
 * chỉ đọc và không mạng; các binary của repository chỉ được khởi chạy theo cách này. Từ chối
 * khi sandbox không khả dụng — không có fallback ngoài sandbox.
 */
export function spawnSandboxedService(
  ctx: FilterServiceContext,
  argv: string[],
  cwd: string,
  additionalDirectories: readonly string[] = [],
): ServiceProcess {
  if (!ctx.availability().ok || !argv.length) throw new FutrynError('UNSUPPORTED');
  const workspace = new WorkspaceRoot(ctx.sandboxEnv.canonicalWorkspaceRoot);
  const configuredAdditional =
    typeof ctx.additionalDirectories === 'function' ? ctx.additionalDirectories() : (ctx.additionalDirectories ?? []);
  let directory;
  try {
    directory = workspace.resolve(cwd, [...configuredAdditional, ...additionalDirectories]);
  } catch (error) {
    if (error instanceof WorkspaceDenied) throw new FutrynError('POLICY');
    throw error;
  }
  if (directory.kind !== 'directory' || workspaceRetargeted(ctx.sandboxEnv)) throw new FutrynError('POLICY');
  // Giữ tiến trình leader tin cậy cho đến khi nhóm bị diệt; PID của nó không thể bị tái dùng trước khi dọn dẹp.
  // Các tiến trình con tạo session mới vẫn chưa thể xác nhận chắc chắn trên macOS.
  const supervised = ['/bin/sh', '-c', `trap 'kill -KILL 0' EXIT; "$@"; exit "$?"`, 'futryn-service', ...argv];
  const serviceSandbox =
    directory.root !== ctx.sandboxEnv.canonicalWorkspaceRoot
      ? {...READ_ONLY, writableRoots: [directory.root]}
      : READ_ONLY;
  const wrapped = ctx.sandboxEnv.serviceSandbox!.wrap(supervised, serviceSandbox, directory.absolute);
  const child = spawn(wrapped[0]!, wrapped.slice(1), {
    cwd: directory.absolute,
    env: ctx.sandboxedEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  ctx.services.add(child);
  child.stdin!.on('error', () => {});
  child.stderr!.on('data', () => {});
  child.once('exit', () => ctx.services.delete(child));
  child.once('error', () => ctx.services.delete(child));
  const kill = () => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      /* đã kết thúc */
    }
    setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid!, 'SIGKILL');
      } catch {
        /* đã kết thúc */
      }
    }, 2000).unref?.();
  };
  return {
    pid: child.pid,
    write: data => {
      if (child.stdin!.writable) child.stdin!.write(data);
    },
    onData: listener => {
      child.stdout!.on('data', (chunk: Buffer) => listener(new Uint8Array(chunk)));
    },
    onExit: listener => {
      child.once('exit', code => listener(code));
      child.once('error', () => listener(null));
    },
    kill,
  };
}
