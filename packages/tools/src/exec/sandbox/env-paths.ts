import {accessSync, constants as fsConstants, existsSync, realpathSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, isAbsolute, join, relative, sep, win32} from 'node:path';
import type {CommandRequest, CommandSandbox, SandboxDependenciesReport} from '@cosmew/contracts';
import {FutrynError} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS} from '@cosmew/security';

export const READ_ONLY: CommandSandbox = {mode: 'read-only', network: false};

/**
 * Codex `UNIFIED_EXEC_ENV` (unified_exec/process_manager.rs, pinned 75fc67e8). Apart from PATH,
 * nothing is inherited from Cosmew's own environment, so credentials in it never reach commands.
 */
export const EXEC_ENV = {
  NO_COLOR: '1',
  TERM: 'dumb',
  LANG: 'C.UTF-8',
  LC_CTYPE: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  COLORTERM: '',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  GH_PAGER: 'cat',
  CODEX_CI: '1',
  GIT_OPTIONAL_LOCKS: '0',
  COSMEW_SANDBOX: '1',
};

export interface NativeRuntimeOptions {
  /** Canonical discovered skill directories; outside-workspace resources are read-only. */
  skillDirectories?: readonly string[];
  /** User skill resources stay read-only even when home is the workspace. */
  readOnlySkillDirectories?: readonly string[];
  /** Resolve catalog-derived read exceptions only when building a command profile. */
  loadSkillDirectories?: () => Pick<NativeRuntimeOptions, 'skillDirectories' | 'readOnlySkillDirectories'>;
  workspaceRoot: string;
  stateDirectory?: string;
  platform?: NodeJS.Platform;
  hostPath?: string;
  home?: string;
  /**
   * Hide secret-named project files from commands (COSMEW_SANDBOX_HIDE_SECRETS=1). Off by default
   * like Codex: bun, node and vite read `.env` themselves and fail with EPERM when it is denied.
   */
  hideSecrets?: boolean;
}

export function pathContains(parent: string, child: string): boolean {
  if (parent === '/') return child.startsWith('/');
  return child === parent || child.startsWith(parent + '/');
}

export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

export function isPlatformAbsolute(dir: string, os: NodeJS.Platform): boolean {
  if (!dir) return false;
  if (os === 'win32') return /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith('\\\\');
  return isAbsolute(dir);
}

export function isStrictDescendant(root: string, dir: string): boolean {
  const rel = relative(root, dir);
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

/**
 * Pick the parent directory for the sandbox's private scratch dir. If `defaultTmp` resides inside
 * `$XDG_RUNTIME_DIR`, fall back to `/tmp` (when writable and outside `$XDG_RUNTIME_DIR`) so scratch
 * never forces Seatbelt/Bubblewrap to leave `$XDG_RUNTIME_DIR` unmasked (ADR 0189).
 */
export function selectScratchBaseDir(
  os: NodeJS.Platform,
  defaultTmp: string = tmpdir(),
  xdgRuntimeDir: string | undefined = process.env.XDG_RUNTIME_DIR,
): string {
  if (os === 'win32') return defaultTmp;
  const rawXdg = xdgRuntimeDir?.trim();
  if (!rawXdg || !isAbsolute(rawXdg) || /[\x00-\x1f\x7f]/.test(rawXdg)) return defaultTmp;
  const normalizedXdg = rawXdg.length > 1 ? rawXdg.replace(/\/+$/, '') : rawXdg;
  const canonicalXdg = realPath(normalizedXdg);
  const canonicalTmp = realPath(defaultTmp);
  const insideXdg = (dir: string) => {
    const resolved = realPath(dir);
    return (
      pathContains(normalizedXdg, dir) ||
      pathContains(normalizedXdg, resolved) ||
      pathContains(canonicalXdg, dir) ||
      pathContains(canonicalXdg, resolved)
    );
  };
  if (!insideXdg(defaultTmp) && !insideXdg(canonicalTmp)) return defaultTmp;
  try {
    if (!insideXdg('/tmp') && statSync('/tmp').isDirectory()) {
      accessSync('/tmp', fsConstants.W_OK | fsConstants.X_OK);
      return '/tmp';
    }
  } catch {
    /* fall back to defaultTmp if /tmp is unavailable or unwritable */
  }
  return defaultTmp;
}

export function validateCommandRequest(
  request: CommandRequest,
  limits: {readonly minLeaseMs: number; readonly maxLeaseMs: number},
): void {
  const shell = request.shell ?? 'bash';
  const validLease =
    Number.isInteger(request.timeoutMs) &&
    request.timeoutMs >= limits.minLeaseMs &&
    request.timeoutMs <= limits.maxLeaseMs;
  const validCommand = request.command.length <= MAX_COMMAND_CHARS && !request.command.includes('\u0000');
  const validOutput =
    Number.isInteger(request.maxOutputBytes) && request.maxOutputBytes >= 1 && request.maxOutputBytes <= 60_000;
  if (!validLease || !validCommand || !validOutput || !['bash', 'sh'].includes(shell))
    throw new FutrynError('INVALID_INPUT');
}

function findWindowsBash(path: string, env: Record<string, string | undefined>): string | undefined {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  const wslDirectories = new Set(
    ['System32', 'Sysnative', 'SysWOW64'].map(dir => win32.resolve(systemRoot, dir).toLowerCase()),
  );
  // The OS bash.exe is the WSL launcher. Its processes and paths are outside the Windows host runtime.
  const nativePath = path
    .split(';')
    .filter(dir => !wslDirectories.has(win32.resolve(dir).toLowerCase()))
    .join(';');
  return findExecutable('bash', nativePath, 'win32');
}

/** The shell never reads project startup files unless a login shell was requested. */
export function shellArgvForPlatform(
  request: Pick<CommandRequest, 'command' | 'shell' | 'login'>,
  os: NodeJS.Platform = process.platform,
  path: string = process.env.PATH ?? '',
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (os === 'win32') {
    if (request.shell === 'bash') {
      const bash = findWindowsBash(path, env);
      if (bash) return [bash, ...(request.login ? ['--login'] : ['--noprofile', '--norc']), '-c', request.command];
    }
    const pwsh = findExecutable('pwsh', path, 'win32') ?? findExecutable('powershell', path, 'win32');
    if (pwsh) return [pwsh, '-NoProfile', '-NonInteractive', '-Command', request.command];
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
    return [comspec, '/d', '/s', '/c', request.command];
  }
  if (request.shell === 'sh') return ['/bin/sh', ...(request.login ? ['-l'] : []), '-c', request.command];
  return ['/bin/bash', ...(request.login ? ['--login'] : ['--noprofile', '--norc']), '-c', request.command];
}

/** Absolute PATH entries only, excluding both lexical and canonical paths under the workspace. */
export function trustedFormatterPath(root: string, path: string): string {
  const inside = (candidate: string) => {
    const rel = relative(root, candidate);
    return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
  };
  return path
    .split(delimiter)
    .filter(dir => {
      if (!isAbsolute(dir) || inside(dir)) return false;
      try {
        return !inside(realpathSync.native(dir));
      } catch {
        return false;
      }
    })
    .join(delimiter);
}

export function findExecutable(
  name: string,
  path: string,
  os: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = candidate => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  },
): string | undefined {
  const sepChar = os === 'win32' ? ';' : ':';
  const hasExt = /\.(?:exe|cmd|bat|com)$/i.test(name);
  const variants = os === 'win32' && !hasExt ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  for (const dir of path.split(sepChar)) {
    if (!dir) continue;
    for (const variant of variants) {
      const candidate = os === 'win32' ? `${dir.replace(/[\\/]+$/, '')}\\${variant}` : join(dir, variant);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

export function resolveWindowsConPtyProgram(program: string, searchPath: string): string | undefined {
  if (!program) return undefined;
  const resolved = /^[A-Za-z]:[\\/]/.test(program) ? program : findExecutable(program, searchPath, 'win32');
  return resolved && /^[A-Za-z]:[\\/]/.test(resolved) ? resolved : undefined;
}

export function deduplicateWindowsEnv(env: Record<string, string>): Record<string, string> {
  const byUpper = new Map<string, [string, string]>();
  for (const [key, value] of Object.entries(env)) {
    if (!key || key.includes('=') || key.includes('\0') || typeof value !== 'string' || value.includes('\0')) continue;
    byUpper.set(key.toUpperCase(), [key, value]);
  }
  return Object.fromEntries(byUpper.values());
}

/** Reuses native backend discovery; it never starts a shell or claims the self-test passed. */
export async function sandboxDependencies(
  options: {
    platform?: NodeJS.Platform;
    path?: string;
    probe?: (name: SandboxDependenciesReport['items'][number]['name']) => boolean;
  } = {},
): Promise<SandboxDependenciesReport> {
  const platform = options.platform ?? process.platform;
  const names: SandboxDependenciesReport['items'][number]['name'][] =
    platform === 'darwin'
      ? ['seatbelt', 'ripgrep']
      : platform === 'linux'
        ? ['ripgrep', 'bwrap', 'socat']
        : platform === 'win32'
          ? ['ripgrep']
          : [];
  const probe =
    options.probe ??
    (name =>
      name === 'seatbelt'
        ? existsSync('/usr/bin/sandbox-exec')
        : !!findExecutable(name === 'ripgrep' ? 'rg' : name, options.path ?? process.env.PATH ?? '', platform));
  return {platform, items: names.map(name => ({name, ok: probe(name)}))};
}
