import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {isIP} from 'node:net';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {FutrynError, PLUGIN_ID_PATTERN} from '@cosmew/contracts';

const DEFAULT_CLONE_TIMEOUT_MS = 45_000;
const REDIRECT_PREFLIGHT_TIMEOUT_MS = 5_000;
const MAX_HTTPS_REDIRECT_HOPS = 3;
const NPM_METADATA_TIMEOUT_MS = 15_000;
const NPM_TARBALL_TIMEOUT_MS = 30_000;
const MAX_NPM_METADATA_BYTES = 4 * 1024 * 1024;
const MAX_NPM_TARBALL_BYTES = 32 * 1024 * 1024;
const MAX_GIT_OUTPUT_BYTES = 16 * 1024;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const GITHUB_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/;
const SAFE_GIT_REF_PATTERN = /^[A-Za-z0-9._/-]{1,128}$/;
const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const NPM_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org';

export type ParsedPluginInstallSpec =
  | {kind: 'local'; path: string; subpath?: string}
  | {kind: 'git'; url: string; subpath?: string; ref?: string}
  | {kind: 'npm'; packageName: string; version?: string}
  | {kind: 'at-selector'; pluginName: string; target: string; ref?: string; subpath?: string};

export type ParsedMarketplaceSourceSpec = {kind: 'local'; path: string} | {kind: 'git'; url: string; ref?: string};

export interface ClonedGitRepository {
  dir: string;
  commitSha: string;
  cleanup: () => void;
}

export interface DownloadedNpmPlugin {
  dir: string;
  packageName: string;
  version: string;
  integrity?: string;
  cleanup: () => void;
}

export interface RemoteGitOptions {
  ref?: string;
  sha?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  /** Test-only seam allowing local repository paths / bare repos without network. Disabled by default. */
  allowLocalGitPaths?: boolean;
}

function fail(code: FutrynError['code'], message: string): never {
  const err = new FutrynError(code);
  err.message = message;
  throw err;
}

function expandTildePath(rawPath: string, cwd: string): string {
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/')) return resolve(homedir(), rawPath.slice(2));
  return isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath);
}

/** Validates a Git ref string strictly against option/path injection. */
export function validateGitRef(rawRef: string | undefined): string | undefined {
  if (rawRef === undefined) return undefined;
  const trimmed = rawRef.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith('-') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.lock') ||
    !SAFE_GIT_REF_PATTERN.test(trimmed)
  ) {
    fail('INVALID_INPUT', `Invalid Git ref "${trimmed}".`);
  }
  return trimmed;
}

/** Validates and normalizes a relative plugin subpath (rejects `..`, null bytes, and absolute paths). */
export function validateRelativeSubpath(rawSubpath: string | undefined): string | undefined {
  if (rawSubpath === undefined) return undefined;
  const trimmed = rawSubpath.trim().replace(/\\/g, '/');
  if (!trimmed) return undefined;
  if (trimmed.includes('\0') || trimmed.startsWith('/') || /^([a-zA-Z]:)/.test(trimmed)) {
    fail('INVALID_INPUT', `Unsafe relative subpath "${trimmed}".`);
  }
  const parts: string[] = [];
  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') fail('INVALID_INPUT', `Path traversal in subpath "${trimmed}" is forbidden.`);
    parts.push(segment);
  }
  return parts.length ? parts.join('/') : '.';
}

function isPrivateOrBlockedIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if ([a, b, c, d].some(n => n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (isPrivateOrBlockedIpv4(mapped)) return true;
    const hexGroups = mapped.split(':');
    if (hexGroups.length === 2 && hexGroups.every(group => /^[0-9a-f]{1,4}$/i.test(group))) {
      const hi = Number.parseInt(hexGroups[0]!, 16);
      const lo = Number.parseInt(hexGroups[1]!, 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      if (isPrivateOrBlockedIpv4(dotted)) return true;
    } else if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
      return true;
    }
  }
  if (host.includes(':')) {
    const lower = host.toLowerCase();
    if (
      lower === '0:0:0:0:0:0:0:1' ||
      lower === '0:0:0:0:0:0:0:0' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb') ||
      lower.startsWith('ff')
    ) {
      return true;
    }
  }
  return isPrivateOrBlockedIpv4(host);
}

/**
 * Validates that a remote Git repository URL is strictly public HTTPS with no embedded credentials
 * (or an existing local repo path solely when `allowLocalGitPaths` is enabled for tests).
 */
export function validateRemoteGitUrl(rawUrl: string, options?: {allowLocalGitPaths?: boolean}): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    fail('INVALID_INPUT', 'Empty or malformed Git repository URL.');
  }
  if (trimmed.startsWith('-')) {
    fail('INVALID_INPUT', 'Git URL cannot start with "-".');
  }
  if (options?.allowLocalGitPaths) {
    if (trimmed.startsWith('file://')) {
      let parsedFile: URL;
      try {
        parsedFile = new URL(trimmed);
      } catch {
        fail('INVALID_INPUT', 'Invalid file:// URL.');
      }
      if (!existsSync(parsedFile.pathname)) {
        fail('NOT_FOUND', `Local Git repository not found: ${parsedFile.pathname}`);
      }
      return parsedFile.href;
    }
    if (
      (isAbsolute(trimmed) || trimmed.startsWith('./') || trimmed.startsWith('../')) &&
      existsSync(resolve(trimmed))
    ) {
      return resolve(trimmed);
    }
  }

  if (trimmed.startsWith('git@') || trimmed.startsWith('ssh://') || trimmed.startsWith('git://')) {
    fail('POLICY', 'Only HTTPS Git repositories are allowed (SSH and git:// URLs are disabled).');
  }
  if (trimmed.startsWith('file://')) {
    fail('POLICY', 'file:// Git URLs are blocked; pass a plain local directory path instead.');
  }
  if (trimmed.startsWith('http://')) {
    fail('POLICY', 'Insecure http:// Git URLs are blocked; use https://.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    fail('INVALID_INPUT', `Invalid Git repository URL: "${trimmed}".`);
  }
  if (parsed.protocol !== 'https:') {
    fail('POLICY', `Unsupported Git protocol "${parsed.protocol}"; only https:// is allowed.`);
  }
  if (parsed.username || parsed.password) {
    fail('POLICY', 'Embedded credentials in Git URLs are forbidden.');
  }
  if (isBlockedHostname(parsed.hostname)) {
    fail('POLICY', `Refused remote Git host "${parsed.hostname}": private, loopback, or metadata hosts are blocked.`);
  }
  parsed.hash = '';
  return parsed.href;
}

/** True when `dir` is a bare Git repository (`HEAD`, `objects/`, `refs/`, without a `.git/` subdir). */
export function isBareGitRepoDirectory(dir: string): boolean {
  try {
    return (
      existsSync(join(dir, 'HEAD')) &&
      existsSync(join(dir, 'objects')) &&
      existsSync(join(dir, 'refs')) &&
      !existsSync(join(dir, '.git'))
    );
  } catch {
    return false;
  }
}

function looksLikeExplicitLocalPath(raw: string): boolean {
  return (
    raw === '.' ||
    raw === '..' ||
    raw === '~' ||
    raw.startsWith('./') ||
    raw.startsWith('../') ||
    raw.startsWith('/') ||
    raw.startsWith('~/') ||
    (process.platform === 'win32' && /^[a-zA-Z]:[\\/]/.test(raw))
  );
}

function splitHashRef(raw: string): {base: string; ref?: string} {
  const hashIdx = raw.indexOf('#');
  if (hashIdx === -1) return {base: raw};
  return {
    base: raw.slice(0, hashIdx),
    ref: raw.slice(hashIdx + 1) || undefined,
  };
}

function parseGithubRepoUrl(owner: string, repo: string): string {
  const cleanRepo = repo.replace(/\.git$/i, '');
  if (
    !GITHUB_SEGMENT_PATTERN.test(owner) ||
    !GITHUB_SEGMENT_PATTERN.test(cleanRepo) ||
    owner === '..' ||
    cleanRepo === '..'
  ) {
    fail('INVALID_INPUT', `Invalid GitHub repository "${owner}/${repo}".`);
  }
  return `https://github.com/${owner}/${cleanRepo}.git`;
}

function parseGithubTreeUrl(url: URL): {repoUrl: string; ref?: string; subpath?: string} | undefined {
  if (url.hostname.toLowerCase() !== 'github.com') return undefined;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length >= 4 && segments[2] === 'tree') {
    const repoUrl = parseGithubRepoUrl(segments[0]!, segments[1]!);
    const ref = validateGitRef(decodeURIComponent(segments[3]!));
    const rawSub = segments
      .slice(4)
      .map(s => decodeURIComponent(s))
      .join('/');
    const subpath = validateRelativeSubpath(rawSub || undefined);
    return {repoUrl, ...(ref ? {ref} : {}), ...(subpath ? {subpath} : {})};
  }
  return undefined;
}

function parseNpmPackageSpec(rawBody: string): {packageName: string; version?: string} {
  const body = rawBody.trim();
  if (!body || /[\u0000-\u001f\u007f\s]/.test(body) || body.includes('..')) {
    fail('INVALID_INPUT', `Invalid npm package spec "npm:${rawBody}".`);
  }
  let pkgRaw = body;
  let verRaw: string | undefined;
  if (body.startsWith('@')) {
    const slashIdx = body.indexOf('/');
    if (slashIdx <= 1) {
      fail('INVALID_INPUT', `Invalid scoped npm package spec "npm:${rawBody}".`);
    }
    const atIdx = body.indexOf('@', slashIdx + 1);
    if (atIdx > 0) {
      pkgRaw = body.slice(0, atIdx);
      verRaw = body.slice(atIdx + 1);
    }
  } else {
    const atIdx = body.indexOf('@');
    if (atIdx > 0) {
      pkgRaw = body.slice(0, atIdx);
      verRaw = body.slice(atIdx + 1);
    }
  }
  if (!pkgRaw || pkgRaw.length > 214 || !NPM_PACKAGE_NAME_PATTERN.test(pkgRaw) || pkgRaw.includes('..')) {
    fail('INVALID_INPUT', `Invalid npm package name "${pkgRaw}".`);
  }
  if (verRaw !== undefined) {
    if (!verRaw || !NPM_VERSION_PATTERN.test(verRaw) || verRaw.includes('..')) {
      fail('INVALID_INPUT', `Invalid npm version "${verRaw}" for package "${pkgRaw}".`);
    }
    return {packageName: pkgRaw, version: verRaw};
  }
  return {packageName: pkgRaw};
}

/**
 * Parses a unified plugin install spec across local paths, `npm:<pkg>[@version]`,
 * `plugin@marketplace` / `plugin@owner/repo`, GitHub shorthands (`owner/repo`, `github:owner/repo/subpath#ref`),
 * and HTTPS Git URLs.
 */
export function parsePluginInstallSpec(
  rawSpec: string,
  options?: {ref?: string; subpath?: string; cwd?: string; allowLocalGitPaths?: boolean},
): ParsedPluginInstallSpec {
  const trimmed = rawSpec.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    fail('INVALID_INPUT', 'Plugin install target cannot be empty.');
  }
  const cwd = options?.cwd ?? process.cwd();
  const explicitRef = validateGitRef(options?.ref);
  const explicitSubpath = validateRelativeSubpath(options?.subpath);

  if (looksLikeExplicitLocalPath(trimmed)) {
    const resolved = expandTildePath(trimmed, cwd);
    if (
      options?.allowLocalGitPaths &&
      (isBareGitRepoDirectory(resolved) || (explicitRef && existsSync(join(resolved, '.git'))))
    ) {
      return {
        kind: 'git',
        url: resolved,
        ...(explicitRef ? {ref: explicitRef} : {}),
        ...(explicitSubpath ? {subpath: explicitSubpath} : {}),
      };
    }
    return {kind: 'local', path: resolved, ...(explicitSubpath ? {subpath: explicitSubpath} : {})};
  }

  if (trimmed.startsWith('npm:')) {
    const npm = parseNpmPackageSpec(trimmed.slice('npm:'.length));
    return {kind: 'npm', packageName: npm.packageName, ...(npm.version ? {version: npm.version} : {})};
  }

  if (
    trimmed.startsWith('git@') ||
    trimmed.startsWith('ssh://') ||
    trimmed.startsWith('git://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('file://')
  ) {
    return {
      kind: 'git',
      url: validateRemoteGitUrl(trimmed, {allowLocalGitPaths: options?.allowLocalGitPaths}),
      ...(explicitRef ? {ref: explicitRef} : {}),
      ...(explicitSubpath ? {subpath: explicitSubpath} : {}),
    };
  }

  if (trimmed.includes('@') && !trimmed.includes('://')) {
    const atIndex = trimmed.indexOf('@');
    const pluginName = trimmed.slice(0, atIndex).trim();
    const rawTarget = trimmed.slice(atIndex + 1).trim();
    if (!PLUGIN_ID_PATTERN.test(pluginName) || !rawTarget) {
      fail('INVALID_INPUT', `Invalid marketplace selector "${trimmed}". Expected "<plugin>@<marketplace-or-repo>".`);
    }
    const {base, ref: fragmentRef} = splitHashRef(rawTarget);
    const effectiveRef = explicitRef ?? validateGitRef(fragmentRef);
    return {
      kind: 'at-selector',
      pluginName,
      target: base,
      ...(effectiveRef ? {ref: effectiveRef} : {}),
      ...(explicitSubpath ? {subpath: explicitSubpath} : {}),
    };
  }

  if (trimmed.startsWith('github:')) {
    const body = trimmed.slice('github:'.length);
    const {base, ref: fragmentRef} = splitHashRef(body);
    const segments = base.split('/').filter(Boolean);
    if (segments.length < 2) {
      fail('INVALID_INPUT', `Invalid GitHub shorthand "${trimmed}". Expected "github:owner/repo[/subpath][#ref]".`);
    }
    const url = parseGithubRepoUrl(segments[0]!, segments[1]!);
    const restSubpath = validateRelativeSubpath(segments.slice(2).join('/') || undefined);
    const effectiveRef = explicitRef ?? validateGitRef(fragmentRef);
    const subpath = explicitSubpath ?? restSubpath;
    return {kind: 'git', url, ...(subpath ? {subpath} : {}), ...(effectiveRef ? {ref: effectiveRef} : {})};
  }

  if (trimmed.startsWith('https://')) {
    const {base, ref: fragmentRef} = splitHashRef(trimmed);
    const validated = validateRemoteGitUrl(base, {allowLocalGitPaths: options?.allowLocalGitPaths});
    const parsedUrl = new URL(validated);
    const tree = parseGithubTreeUrl(parsedUrl);
    if (tree) {
      const effectiveRef = explicitRef ?? tree.ref ?? validateGitRef(fragmentRef);
      const subpath = explicitSubpath ?? tree.subpath;
      return {
        kind: 'git',
        url: tree.repoUrl,
        ...(subpath ? {subpath} : {}),
        ...(effectiveRef ? {ref: effectiveRef} : {}),
      };
    }
    const effectiveRef = explicitRef ?? validateGitRef(fragmentRef);
    return {
      kind: 'git',
      url: validated,
      ...(explicitSubpath ? {subpath: explicitSubpath} : {}),
      ...(effectiveRef ? {ref: effectiveRef} : {}),
    };
  }

  const candidateLocal = resolve(cwd, trimmed);
  if (existsSync(candidateLocal)) {
    if (
      options?.allowLocalGitPaths &&
      (isBareGitRepoDirectory(candidateLocal) || (explicitRef && existsSync(join(candidateLocal, '.git'))))
    ) {
      return {
        kind: 'git',
        url: candidateLocal,
        ...(explicitRef ? {ref: explicitRef} : {}),
        ...(explicitSubpath ? {subpath: explicitSubpath} : {}),
      };
    }
    return {kind: 'local', path: candidateLocal, ...(explicitSubpath ? {subpath: explicitSubpath} : {})};
  }

  const {base, ref: fragmentRef} = splitHashRef(trimmed);
  const segments = base.split('/').filter(Boolean);
  if (segments.length >= 2 && GITHUB_SEGMENT_PATTERN.test(segments[0]!) && GITHUB_SEGMENT_PATTERN.test(segments[1]!)) {
    const url = parseGithubRepoUrl(segments[0]!, segments[1]!);
    const restSubpath = validateRelativeSubpath(segments.slice(2).join('/') || undefined);
    const effectiveRef = explicitRef ?? validateGitRef(fragmentRef);
    const subpath = explicitSubpath ?? restSubpath;
    return {kind: 'git', url, ...(subpath ? {subpath} : {}), ...(effectiveRef ? {ref: effectiveRef} : {})};
  }

  return {kind: 'local', path: candidateLocal, ...(explicitSubpath ? {subpath: explicitSubpath} : {})};
}

/** Parses a marketplace source (`./dir`, `/repo.git`, `owner/repo`, `github:owner/repo#ref`, or `https://...`). */
export function parseMarketplaceSourceSpec(
  rawSource: string,
  options?: {ref?: string; cwd?: string; allowLocalGitPaths?: boolean},
): ParsedMarketplaceSourceSpec {
  const trimmed = rawSource.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    fail('INVALID_INPUT', 'Marketplace source cannot be empty.');
  }
  const cwd = options?.cwd ?? process.cwd();
  const explicitRef = validateGitRef(options?.ref);

  if (looksLikeExplicitLocalPath(trimmed)) {
    const resolved = expandTildePath(trimmed, cwd);
    if (
      options?.allowLocalGitPaths &&
      (isBareGitRepoDirectory(resolved) || (explicitRef && existsSync(join(resolved, '.git'))))
    ) {
      return {kind: 'git', url: resolved, ...(explicitRef ? {ref: explicitRef} : {})};
    }
    return {kind: 'local', path: resolved};
  }

  if (
    trimmed.startsWith('git@') ||
    trimmed.startsWith('ssh://') ||
    trimmed.startsWith('git://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('https://')
  ) {
    const {base, ref: fragmentRef} = splitHashRef(trimmed);
    const validated = validateRemoteGitUrl(base, {allowLocalGitPaths: options?.allowLocalGitPaths});
    const effectiveRef = explicitRef ?? validateGitRef(fragmentRef);
    return {kind: 'git', url: validated, ...(effectiveRef ? {ref: effectiveRef} : {})};
  }

  if (trimmed.startsWith('github:')) {
    const {base, ref: fragmentRef} = splitHashRef(trimmed.slice('github:'.length));
    const segments = base.split('/').filter(Boolean);
    if (segments.length < 2) {
      fail('INVALID_INPUT', `Invalid GitHub marketplace "${trimmed}". Expected "github:owner/repo[#ref]".`);
    }
    const url = parseGithubRepoUrl(segments[0]!, segments[1]!);
    const effectiveRef = explicitRef ?? validateGitRef(fragmentRef);
    return {kind: 'git', url, ...(effectiveRef ? {ref: effectiveRef} : {})};
  }

  const candidateLocal = resolve(cwd, trimmed);
  if (existsSync(candidateLocal)) {
    if (
      options?.allowLocalGitPaths &&
      (isBareGitRepoDirectory(candidateLocal) || (explicitRef && existsSync(join(candidateLocal, '.git'))))
    ) {
      return {kind: 'git', url: candidateLocal, ...(explicitRef ? {ref: explicitRef} : {})};
    }
    return {kind: 'local', path: candidateLocal};
  }

  const {base, ref: fragmentRef} = splitHashRef(trimmed);
  const segments = base.split('/').filter(Boolean);
  if (segments.length === 2 && GITHUB_SEGMENT_PATTERN.test(segments[0]!) && GITHUB_SEGMENT_PATTERN.test(segments[1]!)) {
    const url = parseGithubRepoUrl(segments[0]!, segments[1]!);
    const effectiveRef = explicitRef ?? validateGitRef(fragmentRef);
    return {kind: 'git', url, ...(effectiveRef ? {ref: effectiveRef} : {})};
  }

  fail('NOT_FOUND', `Marketplace source not found or invalid: "${trimmed}".`);
}

function sanitizedGitEnv(tempHome: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue;
    if (key.startsWith('GIT_') || key === 'HOME' || key === 'XDG_CONFIG_HOME') continue;
    env[key] = value;
  }
  env.HOME = tempHome;
  env.XDG_CONFIG_HOME = tempHome;
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_ATTR_NOSYSTEM = '1';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_PAGER = 'cat';
  env.LC_ALL = 'C';
  return env;
}

async function runGitCommand(
  args: string[],
  options: {cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal},
): Promise<{exitCode: number | null; stdout: string; stderr: string; timedOut: boolean}> {
  return new Promise((resolveRun, rejectRun) => {
    const posix = process.platform !== 'win32';
    const child = spawn('git', args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: posix,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const killGroup = (sig: NodeJS.Signals) => {
      if (posix && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          /* fall back to direct child kill */
        }
      }
      try {
        child.kill(sig);
      } catch {
        /* already exited */
      }
    };

    const terminateTree = () => {
      killGroup('SIGTERM');
      if (forceKillTimer) return;
      forceKillTimer = setTimeout(() => {
        killGroup('SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 500);
      forceKillTimer.unref?.();
    };

    const appendBounded = (buf: string, chunk: Buffer) => {
      if (buf.length >= MAX_GIT_OUTPUT_BYTES) return buf;
      return (buf + chunk.toString('utf8')).slice(0, MAX_GIT_OUTPUT_BYTES);
    };

    child.stdout?.on('data', chunk => {
      stdout = appendBounded(stdout, chunk as Buffer);
    });
    child.stderr?.on('data', chunk => {
      stderr = appendBounded(stderr, chunk as Buffer);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      terminateTree();
    }, options.timeoutMs);

    const onAbort = () => terminateTree();
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, {once: true});

    const cleanupListeners = () => {
      clearTimeout(timer);
      clearTimeout(forceKillTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    child.on('error', err => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      rejectRun(err);
    });

    child.on('close', exitCode => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolveRun({exitCode, stdout, stderr, timedOut});
    });
  });
}

/** Reads an HTTP response body into a Buffer with a strict byte ceiling to prevent memory exhaustion. */
export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      fail('POLICY', `Remote response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }
  if (!response.body) {
    const arr = await response.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      fail('POLICY', `Remote response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    return Buffer.from(arr);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        fail('CANCELLED', 'Remote download aborted.');
      }
      const {done, value} = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        fail('POLICY', `Remote response exceeds maximum allowed size (${maxBytes} bytes).`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** Verifies via DNS that a public HTTPS host does not resolve to private, loopback, or metadata IP addresses. */
export async function assertPublicRemoteGitDns(validatedUrl: string, signal?: AbortSignal): Promise<void> {
  if (!validatedUrl.startsWith('https://')) return;
  const parsed = new URL(validatedUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(host)) {
    fail('POLICY', `Refused remote host "${host}": private, loopback, or metadata hosts are blocked.`);
  }
  if (isIP(host) !== 0) return;
  let resolved: {address: string; family: number}[];
  try {
    resolved = await lookup(host, {all: true, verbatim: true});
  } catch {
    fail('TRANSPORT', `DNS lookup failed for remote Git host "${host}".`);
  }
  signal?.throwIfAborted();
  if (!resolved.length || resolved.some(addr => isBlockedHostname(addr.address))) {
    fail('POLICY', `Refused remote Git host "${host}": resolved to a private, loopback, or non-public address.`);
  }
}

/**
 * Pre-flight HTTPS redirect resolver (max 3 hops, 5s timeout per hop).
 * Re-validates every redirect Location target with `validateRemoteGitUrl` + `assertPublicRemoteGitDns`
 * so renamed GitHub repositories still work while `git clone` keeps `http.followRedirects=false`.
 */
export async function resolveSafeHttpsRedirectUrl(
  rawUrl: string,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<string> {
  if (!rawUrl.startsWith('https://')) return rawUrl;
  let currentUrl = validateRemoteGitUrl(rawUrl);
  const effectiveFetch = fetcher ?? fetch;
  const isCustomFetcher = Boolean(fetcher && fetcher !== fetch);

  for (let hop = 0; hop <= MAX_HTTPS_REDIRECT_HOPS; hop++) {
    if (signal?.aborted) {
      fail('CANCELLED', 'HTTPS redirect pre-flight aborted.');
    }
    const hopSignal = AbortSignal.any([
      AbortSignal.timeout(REDIRECT_PREFLIGHT_TIMEOUT_MS),
      ...(signal ? [signal] : []),
    ]);
    let response: Response;
    try {
      response = await effectiveFetch(currentUrl, {
        method: 'HEAD',
        redirect: 'manual',
        signal: hopSignal,
        headers: {'User-Agent': 'cosmew-cli'},
      });
    } catch (error) {
      if (signal?.aborted) {
        fail('CANCELLED', 'HTTPS redirect pre-flight aborted.');
      }
      // If HEAD is unsupported, blocked, or fails at the transport layer, fall back to the verified URL
      // so git itself executes the clone and reports canonical errors.
      void error;
      return currentUrl;
    }

    void response.body?.cancel?.().catch(() => {});
    const isRedirect =
      response.status === 301 || response.status === 302 || response.status === 307 || response.status === 308;
    if (!isRedirect) {
      return currentUrl;
    }
    const location = response.headers.get('location')?.trim();
    if (!location) {
      return currentUrl;
    }
    if (hop >= MAX_HTTPS_REDIRECT_HOPS) {
      fail('POLICY', `Too many HTTPS redirects (maximum ${MAX_HTTPS_REDIRECT_HOPS} hops).`);
    }

    let resolvedNext: string;
    try {
      resolvedNext = new URL(location, currentUrl).href;
    } catch {
      fail('POLICY', 'Invalid redirect Location header from remote Git host.');
    }
    // Never pass allowLocalGitPaths here: HTTPS must never redirect to file:// or local paths.
    const validatedNext = validateRemoteGitUrl(resolvedNext);
    if (!isCustomFetcher) {
      await assertPublicRemoteGitDns(validatedNext, signal);
    }
    if (validatedNext === currentUrl) {
      return currentUrl;
    }
    currentUrl = validatedNext;
  }

  return currentUrl;
}

/**
 * Shallow-clones a public HTTPS Git repository (or local bare test repo when `allowLocalGitPaths` is set)
 * with hooks, fsmonitor, symlinks, LFS filters, and non-HTTPS protocols disabled, then removes `.git/`
 * before returning the directory so untrusted Git state never reaches plugin scanners.
 */
export async function cloneGitRepositoryHardened(
  rawUrl: string,
  options?: RemoteGitOptions,
): Promise<ClonedGitRepository> {
  let validatedUrl = validateRemoteGitUrl(rawUrl, {allowLocalGitPaths: options?.allowLocalGitPaths});
  const ref = validateGitRef(options?.ref);
  const rawSha = options?.sha?.trim().toLowerCase();
  if (rawSha && !GIT_SHA_PATTERN.test(rawSha)) {
    fail('INVALID_INPUT', `Invalid Git commit SHA "${options?.sha}".`);
  }
  const isCustomFetcher = Boolean(options?.fetcher && options.fetcher !== fetch);
  if (validatedUrl.startsWith('https://')) {
    if (!isCustomFetcher) {
      await assertPublicRemoteGitDns(validatedUrl, options?.signal);
    }
    if (!options?.allowLocalGitPaths) {
      validatedUrl = await resolveSafeHttpsRedirectUrl(validatedUrl, options?.signal, options?.fetcher);
    }
  }
  const timeoutMs = Math.max(2_000, Math.min(120_000, options?.timeoutMs ?? DEFAULT_CLONE_TIMEOUT_MS));

  const tempRoot = mkdtempSync(join(tmpdir(), 'cosmew-plugin-git-'));
  try {
    chmodSync(tempRoot, 0o700);
  } catch {
    /* platform best effort */
  }
  const cleanup = () => {
    try {
      rmSync(tempRoot, {recursive: true, force: true});
    } catch {
      /* best effort cleanup */
    }
  };

  try {
    const repoDir = join(tempRoot, 'repo');
    const env = sanitizedGitEnv(tempRoot);
    const hooksNull = process.platform === 'win32' ? 'NUL' : '/dev/null';
    const allowLocalProtocol = Boolean(options?.allowLocalGitPaths && !validatedUrl.startsWith('https://'));
    const protocolArgs = allowLocalProtocol
      ? ['-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always', '-c', 'protocol.https.allow=always']
      : ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'http.followRedirects=false'];
    const gitArgs = [
      '--literal-pathspecs',
      '-c',
      'core.fsmonitor=false',
      '-c',
      `core.hooksPath=${hooksNull}`,
      '-c',
      'core.symlinks=false',
      '-c',
      'filter.lfs.smudge=',
      '-c',
      'filter.lfs.process=',
      '-c',
      'filter.lfs.required=false',
      ...protocolArgs,
      'clone',
      '--depth',
      '1',
      '--single-branch',
      '--no-recurse-submodules',
      '--no-tags',
      ...(ref ? ['--branch', ref] : []),
      '--',
      validatedUrl,
      repoDir,
    ];

    const cloned = await runGitCommand(gitArgs, {cwd: tempRoot, env, timeoutMs, signal: options?.signal});
    if (options?.signal?.aborted) {
      fail('CANCELLED', 'Git clone aborted.');
    }
    if (cloned.timedOut) {
      fail('TRANSPORT', `Git clone timed out after ${timeoutMs}ms.`);
    }
    if (cloned.exitCode !== 0 || !existsSync(repoDir)) {
      const reason = cloned.stderr.trim() || cloned.stdout.trim() || `git clone failed (exit ${cloned.exitCode})`;
      fail('TRANSPORT', `Failed to clone Git repository: ${reason.slice(0, 400)}`);
    }

    const revResult = await runGitCommand(
      ['--literal-pathspecs', '-c', `core.hooksPath=${hooksNull}`, '-C', repoDir, 'rev-parse', 'HEAD'],
      {cwd: tempRoot, env, timeoutMs: 5_000, signal: options?.signal},
    );
    let commitSha = revResult.stdout.trim();
    if (revResult.exitCode !== 0 || !GIT_SHA_PATTERN.test(commitSha)) {
      fail('TRANSPORT', 'Cloned repository has no valid HEAD commit.');
    }

    if (rawSha && commitSha.toLowerCase() !== rawSha) {
      const hardeningFlags = [
        '--literal-pathspecs',
        '-c',
        'core.fsmonitor=false',
        '-c',
        `core.hooksPath=${hooksNull}`,
        '-c',
        'core.symlinks=false',
        '-c',
        'filter.lfs.smudge=',
        '-c',
        'filter.lfs.process=',
        '-c',
        'filter.lfs.required=false',
        ...protocolArgs,
      ];
      const fetchedSha = await runGitCommand(
        [...hardeningFlags, '-C', repoDir, 'fetch', '--depth', '1', '--no-tags', 'origin', rawSha],
        {cwd: tempRoot, env, timeoutMs, signal: options?.signal},
      );
      if (fetchedSha.exitCode === 0) {
        const checkedOut = await runGitCommand(
          [...hardeningFlags, '-C', repoDir, 'checkout', '--detach', '--force', rawSha],
          {cwd: tempRoot, env, timeoutMs: 10_000, signal: options?.signal},
        );
        if (checkedOut.exitCode === 0) {
          const pinnedRev = await runGitCommand(
            ['--literal-pathspecs', '-c', `core.hooksPath=${hooksNull}`, '-C', repoDir, 'rev-parse', 'HEAD'],
            {cwd: tempRoot, env, timeoutMs: 5_000, signal: options?.signal},
          );
          if (pinnedRev.exitCode === 0 && GIT_SHA_PATTERN.test(pinnedRev.stdout.trim())) {
            commitSha = pinnedRev.stdout.trim();
          }
        }
      }
      if (commitSha.toLowerCase() !== rawSha) {
        fail('TRANSPORT', `Failed to verify pinned commit SHA ${rawSha} (got ${commitSha}).`);
      }
    }

    rmSync(join(repoDir, '.git'), {recursive: true, force: true});
    return {
      dir: realpathSync(repoDir),
      commitSha,
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInsideCanonicalRoot(canonicalRoot: string, candidate: string): boolean {
  const rel = relative(canonicalRoot, candidate);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

async function runProcessBounded(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: Record<string, string>;
    timeoutMs: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
  },
): Promise<{exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean}> {
  const maxBytes = options.maxOutputBytes ?? MAX_GIT_OUTPUT_BYTES;
  return new Promise((resolveRun, rejectRun) => {
    const posix = process.platform !== 'win32';
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: posix,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let truncated = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const killGroup = (sig: NodeJS.Signals) => {
      if (posix && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          /* fall back to direct child kill */
        }
      }
      try {
        child.kill(sig);
      } catch {
        /* already exited */
      }
    };

    const terminateTree = () => {
      killGroup('SIGTERM');
      if (forceKillTimer) return;
      forceKillTimer = setTimeout(() => {
        killGroup('SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 500);
      forceKillTimer.unref?.();
    };

    const appendBounded = (buf: string, chunk: Buffer) => {
      if (buf.length >= maxBytes) {
        truncated = true;
        return buf;
      }
      const next = buf + chunk.toString('utf8');
      if (next.length > maxBytes) {
        truncated = true;
        return next.slice(0, maxBytes);
      }
      return next;
    };

    child.stdout?.on('data', chunk => {
      stdout = appendBounded(stdout, chunk as Buffer);
    });
    child.stderr?.on('data', chunk => {
      stderr = appendBounded(stderr, chunk as Buffer);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      terminateTree();
    }, options.timeoutMs);

    const onAbort = () => terminateTree();
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, {once: true});

    const cleanupListeners = () => {
      clearTimeout(timer);
      clearTimeout(forceKillTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    child.on('error', err => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      rejectRun(err);
    });

    child.on('close', exitCode => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolveRun({exitCode, stdout, stderr, timedOut, truncated});
    });
  });
}

function validateTarArchiveEntries(listing: string): void {
  const lines = listing.split(/\r?\n/).filter(line => line.length > 0);
  if (lines.length === 0) {
    fail('INVALID_INPUT', 'npm tarball archive is empty.');
  }
  if (lines.length > 5000) {
    fail('POLICY', 'npm tarball archive exceeds maximum allowed entry count (5000).');
  }
  for (const rawLine of lines) {
    const entry = rawLine.replace(/\\/g, '/');
    if (entry.includes('\0') || entry.startsWith('/') || /^[A-Za-z]:/.test(entry)) {
      fail('POLICY', `Refused unsafe absolute path inside npm tarball: "${entry.slice(0, 120)}".`);
    }
    const segments = entry.split('/');
    if (segments.some(seg => seg === '..')) {
      fail('POLICY', `Refused path traversal entry inside npm tarball: "${entry.slice(0, 120)}".`);
    }
  }
}

/**
 * Downloads an npm plugin package directly from `https://registry.npmjs.org` without invoking `npm`
 * or executing any lifecycle scripts, verifies SHA-512 integrity when present, checks archive paths
 * against traversal, and extracts safely into a private temporary directory.
 */
export async function downloadNpmPluginHardened(
  rawPackageName: string,
  rawVersion?: string,
  options?: {fetcher?: typeof fetch; signal?: AbortSignal},
): Promise<DownloadedNpmPlugin> {
  const specStr = rawVersion ? `${rawPackageName.trim()}@${rawVersion.trim()}` : rawPackageName.trim();
  const {packageName, version: requestedVersion} = parseNpmPackageSpec(specStr);
  const effectiveFetch = options?.fetcher ?? fetch;
  const isCustomFetcher = Boolean(options?.fetcher && options.fetcher !== fetch);

  const metadataUrl = `${NPM_REGISTRY_ORIGIN}/${encodeURIComponent(packageName)}`;
  validateRemoteGitUrl(metadataUrl);
  if (!isCustomFetcher) {
    await assertPublicRemoteGitDns(metadataUrl, options?.signal);
  }

  const metaSignal = AbortSignal.any([
    AbortSignal.timeout(NPM_METADATA_TIMEOUT_MS),
    ...(options?.signal ? [options.signal] : []),
  ]);

  let metaResponse: Response;
  try {
    metaResponse = await effectiveFetch(metadataUrl, {
      method: 'GET',
      redirect: 'error',
      signal: metaSignal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'cosmew-cli',
      },
    });
  } catch (error) {
    if (options?.signal?.aborted) fail('CANCELLED', 'npm package metadata download aborted.');
    const msg = error instanceof Error ? error.message : 'network error';
    fail('TRANSPORT', `Failed to fetch npm metadata for "${packageName}": ${msg.slice(0, 200)}`);
  }

  if (!metaResponse.ok) {
    void metaResponse.body?.cancel?.().catch(() => {});
    if (metaResponse.status === 404) {
      fail('NOT_FOUND', `npm package "${packageName}" not found on registry.npmjs.org.`);
    }
    fail('TRANSPORT', `npm registry returned HTTP ${metaResponse.status} for "${packageName}".`);
  }

  const metaBytes = await readBoundedResponseBytes(metaResponse, MAX_NPM_METADATA_BYTES, metaSignal);
  let metadata: unknown;
  try {
    metadata = JSON.parse(metaBytes.toString('utf8'));
  } catch {
    fail('TRANSPORT', `Invalid JSON metadata received from npm registry for "${packageName}".`);
  }
  if (!isPlainObject(metadata)) {
    fail('TRANSPORT', `Malformed npm registry metadata for "${packageName}".`);
  }

  const versions = isPlainObject(metadata.versions) ? metadata.versions : {};
  const distTags = isPlainObject(metadata['dist-tags']) ? metadata['dist-tags'] : {};

  let resolvedVersion: string | undefined;
  if (requestedVersion) {
    if (isPlainObject(versions[requestedVersion])) {
      resolvedVersion = requestedVersion;
    } else if (
      typeof distTags[requestedVersion] === 'string' &&
      isPlainObject(versions[distTags[requestedVersion] as string])
    ) {
      resolvedVersion = distTags[requestedVersion] as string;
    } else {
      fail('NOT_FOUND', `Version "${requestedVersion}" not found for npm package "${packageName}".`);
    }
  } else {
    const latest = typeof distTags.latest === 'string' ? distTags.latest.trim() : undefined;
    if (!latest || !isPlainObject(versions[latest])) {
      fail('NOT_FOUND', `No latest release found for npm package "${packageName}".`);
    }
    resolvedVersion = latest;
  }

  const versionMeta = versions[resolvedVersion];
  if (!isPlainObject(versionMeta) || !isPlainObject(versionMeta.dist)) {
    fail('TRANSPORT', `npm metadata for "${packageName}@${resolvedVersion}" is missing distribution info.`);
  }
  const dist = versionMeta.dist;
  const rawTarballUrl = typeof dist.tarball === 'string' ? dist.tarball.trim() : '';
  let parsedTarball: URL;
  try {
    parsedTarball = new URL(rawTarballUrl);
  } catch {
    fail('POLICY', `Invalid tarball URL in npm metadata for "${packageName}@${resolvedVersion}".`);
  }
  if (
    parsedTarball.protocol !== 'https:' ||
    parsedTarball.origin !== NPM_REGISTRY_ORIGIN ||
    parsedTarball.username ||
    parsedTarball.password
  ) {
    fail('POLICY', `Refused npm tarball URL outside ${NPM_REGISTRY_ORIGIN} for "${packageName}@${resolvedVersion}".`);
  }
  if (!isCustomFetcher) {
    await assertPublicRemoteGitDns(parsedTarball.href, options?.signal);
  }

  const tarballSignal = AbortSignal.any([
    AbortSignal.timeout(NPM_TARBALL_TIMEOUT_MS),
    ...(options?.signal ? [options.signal] : []),
  ]);

  let tarballResponse: Response;
  try {
    tarballResponse = await effectiveFetch(parsedTarball.href, {
      method: 'GET',
      redirect: 'error',
      signal: tarballSignal,
      headers: {'User-Agent': 'cosmew-cli'},
    });
  } catch (error) {
    if (options?.signal?.aborted) fail('CANCELLED', 'npm tarball download aborted.');
    const msg = error instanceof Error ? error.message : 'network error';
    fail('TRANSPORT', `Failed to download npm tarball for "${packageName}@${resolvedVersion}": ${msg.slice(0, 200)}`);
  }

  if (!tarballResponse.ok) {
    void tarballResponse.body?.cancel?.().catch(() => {});
    fail('TRANSPORT', `Failed to download npm tarball (HTTP ${tarballResponse.status}).`);
  }

  const tarballBuf = await readBoundedResponseBytes(tarballResponse, MAX_NPM_TARBALL_BYTES, tarballSignal);

  let verifiedIntegrity: string | undefined;
  const declaredIntegrity = typeof dist.integrity === 'string' ? dist.integrity.trim() : undefined;
  if (declaredIntegrity && declaredIntegrity.startsWith('sha512-')) {
    const computed = `sha512-${createHash('sha512').update(tarballBuf).digest('base64')}`;
    if (computed !== declaredIntegrity) {
      fail('POLICY', `SHA-512 integrity check failed for npm package "${packageName}@${resolvedVersion}".`);
    }
    verifiedIntegrity = declaredIntegrity;
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'cosmew-plugin-npm-'));
  try {
    chmodSync(tempRoot, 0o700);
  } catch {
    /* platform best effort */
  }
  const cleanup = () => {
    try {
      rmSync(tempRoot, {recursive: true, force: true});
    } catch {
      /* best effort cleanup */
    }
  };

  try {
    const tgzPath = join(tempRoot, 'package.tgz');
    const extractDir = join(tempRoot, 'extract');
    mkdirSync(extractDir, {recursive: true, mode: 0o700});
    writeFileSync(tgzPath, tarballBuf, {mode: 0o600});

    const tarEnv: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      HOME: tempRoot,
      LC_ALL: 'C',
    };

    // Inspect archive paths before extraction to reject absolute paths or `..` traversal.
    const listRes = await runProcessBounded('tar', ['-tzf', tgzPath], {
      cwd: tempRoot,
      env: tarEnv,
      timeoutMs: 15_000,
      maxOutputBytes: 2 * 1024 * 1024,
      signal: options?.signal,
    });
    if (options?.signal?.aborted) fail('CANCELLED', 'npm tarball extraction aborted.');
    if (listRes.timedOut || listRes.exitCode !== 0 || listRes.truncated) {
      const reason = listRes.stderr.trim() || 'failed to inspect tarball archive';
      fail('INVALID_INPUT', `Invalid npm tarball for "${packageName}@${resolvedVersion}": ${reason.slice(0, 200)}`);
    }
    validateTarArchiveEntries(listRes.stdout);

    const extractArgs =
      process.platform === 'win32'
        ? ['-xzf', tgzPath, '-C', extractDir]
        : ['-xzf', tgzPath, '-C', extractDir, '--no-same-owner'];
    const extractRes = await runProcessBounded('tar', extractArgs, {
      cwd: tempRoot,
      env: tarEnv,
      timeoutMs: 20_000,
      signal: options?.signal,
    });
    if (options?.signal?.aborted) fail('CANCELLED', 'npm tarball extraction aborted.');
    if (extractRes.timedOut || extractRes.exitCode !== 0) {
      const reason = extractRes.stderr.trim() || `tar exited with code ${extractRes.exitCode}`;
      fail(
        'TRANSPORT',
        `Failed to extract npm tarball for "${packageName}@${resolvedVersion}": ${reason.slice(0, 200)}`,
      );
    }

    try {
      rmSync(tgzPath, {force: true});
    } catch {
      /* best effort */
    }

    const canonicalExtract = realpathSync(extractDir);
    let packageDir = join(canonicalExtract, 'package');
    if (!existsSync(packageDir)) {
      const children = readdirSync(canonicalExtract, {withFileTypes: true}).filter(
        entry => !entry.name.startsWith('.') && entry.isDirectory(),
      );
      if (children.length === 1) {
        packageDir = join(canonicalExtract, children[0]!.name);
      } else {
        fail(
          'INVALID_INPUT',
          `Extracted npm package "${packageName}@${resolvedVersion}" is missing a package/ directory.`,
        );
      }
    }

    const pkgStat = lstatSync(packageDir);
    if (pkgStat.isSymbolicLink() || !pkgStat.isDirectory()) {
      fail('POLICY', `Extracted npm package root for "${packageName}@${resolvedVersion}" must be a real directory.`);
    }
    const canonicalPkg = realpathSync(packageDir);
    if (!isInsideCanonicalRoot(canonicalExtract, canonicalPkg)) {
      fail('POLICY', `Extracted npm package root escapes extraction boundary.`);
    }

    return {
      dir: canonicalPkg,
      packageName,
      version: resolvedVersion,
      ...(verifiedIntegrity ? {integrity: verifiedIntegrity} : {}),
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
