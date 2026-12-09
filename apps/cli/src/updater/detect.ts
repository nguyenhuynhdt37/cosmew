import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';

export type InstallMethod = 'npm' | 'bun' | 'pnpm' | 'yarn' | 'homebrew' | 'standalone' | 'source';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: readonly string[];
}

export interface DetectInstallOptions {
  execPath?: string;
  wrapperPath?: string;
  modulePath?: string;
  platform?: NodeJS.Platform;
  realpath?: (path: string) => string;
  env?: Record<string, string | undefined>;
}

export interface ProductionRuntimeOptions extends DetectInstallOptions {
  detected?: DetectedInstall;
}

export interface DetectedInstall {
  method: InstallMethod;
  execPath: string;
  wrapperPath?: string;
  isCompiledBinary: boolean;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const PACKAGE_VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Require a canonical SemVer package version before scheduling a Windows installer. */
export function isCanonicalPackageVersion(version: string): boolean {
  return PACKAGE_VERSION_RE.test(version) && parseSemver(version)?.prerelease.every(id => !/^0\d+$/.test(id)) === true;
}

export function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : [];
  return {major, minor, patch, prerelease};
}

/** Standard SemVer 2.0 comparison (`-1` when `a < b`, `0` when equal, `1` when `a > b`). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const limit = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < limit; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const an = Number(ai);
      const bn = Number(bi);
      if (an === bn) continue;
      return an < bn ? -1 : 1;
    }
    if (aNum !== bNum) return aNum ? -1 : 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  if (!parseSemver(candidate) || !parseSemver(current)) return false;
  return compareSemver(candidate, current) > 0;
}

function safeRealpath(path: string, resolver: (p: string) => string): string {
  try {
    return resolver(path);
  } catch {
    return resolve(path);
  }
}

function normalizePosix(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

function classifyPackagePath(normalized: string): InstallMethod | undefined {
  if (
    normalized.includes('/.bun/install/global/') ||
    normalized.includes('/bun/install/global/') ||
    normalized.includes('/.bun/bin/')
  ) {
    return 'bun';
  }
  if (
    normalized.includes('/pnpm/global/') ||
    normalized.includes('/.local/share/pnpm/') ||
    normalized.includes('/library/pnpm/') ||
    normalized.includes('/pnpm-global/') ||
    normalized.includes('/.pnpm/')
  ) {
    return 'pnpm';
  }
  if (
    normalized.includes('/yarn/global/') ||
    normalized.includes('/.config/yarn/global/') ||
    normalized.includes('/.yarn/')
  ) {
    return 'yarn';
  }
  if (normalized.includes('/node_modules/cosmew/') || normalized.includes('/node_modules/cosmew-')) {
    return 'npm';
  }
  if (
    normalized.startsWith('/opt/homebrew/') ||
    normalized.includes('/homebrew/cellar/') ||
    normalized.includes('/usr/local/cellar/') ||
    normalized.includes('/linuxbrew/')
  ) {
    return 'homebrew';
  }
  return undefined;
}

function isCompiledBunfsPath(modulePath: string): boolean {
  return (
    modulePath.startsWith('/$bunfs/') ||
    modulePath.includes('/$bunfs/') ||
    /^[A-Za-z]:[\\/]~BUN(?:[\\/]|$)/i.test(modulePath) ||
    modulePath.includes('\\~BUN\\') ||
    modulePath.includes('/~BUN/')
  );
}

/** Detect how the current Cosmew binary/process was installed so self-update uses the matching channel. */
export function detectInstallMethod(options: DetectInstallOptions = {}): DetectedInstall {
  const env = options.env ?? process.env;
  const resolver = options.realpath ?? realpathSync;
  const rawExec = options.execPath ?? process.execPath;
  const execPath = safeRealpath(rawExec, resolver);
  const rawWrapper = options.wrapperPath !== undefined ? options.wrapperPath : env.COSMEW_WRAPPER_PATH;
  const wrapperPath = rawWrapper ? safeRealpath(rawWrapper, resolver) : undefined;
  const modulePath = options.modulePath ?? import.meta.path;
  const isCompiledBinary = isCompiledBunfsPath(modulePath);

  const wrapperCandidates = [wrapperPath, rawWrapper].filter((v): v is string => Boolean(v));
  for (const candidate of wrapperCandidates) {
    const detected = classifyPackagePath(normalizePosix(candidate));
    if (detected) {
      return {method: detected, execPath, wrapperPath, isCompiledBinary};
    }
  }

  if (!isCompiledBinary) {
    const resolvedModule = safeRealpath(modulePath, resolver);
    for (const candidate of [resolvedModule, modulePath]) {
      const detected = classifyPackagePath(normalizePosix(candidate));
      if (detected) {
        return {method: detected, execPath, wrapperPath, isCompiledBinary};
      }
    }
    if (wrapperPath) {
      return {method: 'npm', execPath, wrapperPath, isCompiledBinary};
    }
    return {method: 'source', execPath, wrapperPath, isCompiledBinary};
  }

  const execCandidates = [execPath, rawExec].filter((v): v is string => Boolean(v));
  for (const candidate of execCandidates) {
    const detected = classifyPackagePath(normalizePosix(candidate));
    if (detected) {
      return {method: detected, execPath, wrapperPath, isCompiledBinary};
    }
  }

  if (wrapperPath) {
    return {method: 'npm', execPath, wrapperPath, isCompiledBinary};
  }

  return {method: 'standalone', execPath, wrapperPath, isCompiledBinary};
}

/**
 * Return true when Cosmew is running as a shipped production build
 * (compiled binary or npm wrapper), excluding source checkouts and test/dev runs.
 */
export function isProductionRuntime(options: ProductionRuntimeOptions = {}): boolean {
  const env = options.env ?? process.env;
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const bunEnv = env.BUN_ENV?.trim().toLowerCase();
  if (nodeEnv === 'test' || nodeEnv === 'development' || bunEnv === 'test') {
    return false;
  }
  if (env.COSMEW_FORCE_UPDATE_CHECK === '1' || env.COSMEW_FORCE_UPDATE_CHECK === 'true') {
    return true;
  }
  const detected =
    options.detected ??
    detectInstallMethod({
      execPath: options.execPath,
      wrapperPath: options.wrapperPath,
      modulePath: options.modulePath,
      platform: options.platform,
      realpath: options.realpath,
      env,
    });
  return detected.isCompiledBinary || Boolean(detected.wrapperPath);
}

export function hostReleaseAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  if (platform === 'darwin' && arch === 'arm64') return 'cosmew-darwin-arm64';
  if (platform === 'darwin' && arch === 'x64') return 'cosmew-darwin-x64';
  if (platform === 'linux' && arch === 'x64') return 'cosmew-linux-x64';
  if (platform === 'linux' && arch === 'arm64') return 'cosmew-linux-arm64';
  if (platform === 'win32' && arch === 'x64') return 'cosmew-windows-x64.exe';
  return undefined;
}
