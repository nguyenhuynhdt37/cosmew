import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {PLUGIN_ID_PATTERN} from '@cosmew/contracts';
import {
  GITHUB_SEGMENT_PATTERN,
  failPluginError,
  type ParsedMarketplaceSourceSpec,
  type ParsedPluginInstallSpec,
} from '../types';
import {isBareGitRepoDirectory, validateGitRef, validateRelativeSubpath, validateRemoteGitUrl} from './url-guard';

const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const NPM_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const NON_HTTPS_GIT_PREFIXES = ['git@', 'ssh://', 'git://', 'http://', 'file://'] as const;

interface SpecParseContext {
  explicitRef?: string;
  explicitSubpath?: string;
  allowLocalGitPaths?: boolean;
}

function expandTildePath(rawPath: string, cwd: string): string {
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/')) return resolve(homedir(), rawPath.slice(2));
  return isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath);
}

function looksLikeExplicitLocalPath(raw: string): boolean {
  return (
    raw === '.' ||
    raw === '..' ||
    raw === '~' ||
    ['./', '../', '/', '~/'].some(prefix => raw.startsWith(prefix)) ||
    (process.platform === 'win32' && /^[a-zA-Z]:[\\/]/.test(raw))
  );
}

const hasNonHttpsGitPrefix = (raw: string): boolean => NON_HTTPS_GIT_PREFIXES.some(p => raw.startsWith(p));

function splitHashRef(raw: string): {base: string; ref?: string} {
  const hashIdx = raw.indexOf('#');
  return hashIdx === -1 ? {base: raw} : {base: raw.slice(0, hashIdx), ref: raw.slice(hashIdx + 1) || undefined};
}

function parseGithubRepoUrl(owner: string, repo: string): string {
  const cleanRepo = repo.replace(/\.git$/i, '');
  if (
    !GITHUB_SEGMENT_PATTERN.test(owner) ||
    !GITHUB_SEGMENT_PATTERN.test(cleanRepo) ||
    owner === '..' ||
    cleanRepo === '..'
  ) {
    failPluginError('INVALID_INPUT', `Invalid GitHub repository "${owner}/${repo}".`);
  }
  return `https://github.com/${owner}/${cleanRepo}.git`;
}

function parseGithubTreeUrl(url: URL): {repoUrl: string; ref?: string; subpath?: string} | undefined {
  if (url.hostname.toLowerCase() !== 'github.com') return undefined;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 4 || segments[2] !== 'tree') return undefined;
  const repoUrl = parseGithubRepoUrl(segments[0]!, segments[1]!);
  const ref = validateGitRef(decodeURIComponent(segments[3]!));
  const subpath = validateRelativeSubpath(
    segments
      .slice(4)
      .map(s => decodeURIComponent(s))
      .join('/') || undefined,
  );
  return {repoUrl, ...(ref ? {ref} : {}), ...(subpath ? {subpath} : {})};
}

export function parseNpmPackageSpec(rawBody: string): {packageName: string; version?: string} {
  const body = rawBody.trim();
  if (!body || /[\u0000-\u001f\u007f\s]/.test(body) || body.includes('..')) {
    failPluginError('INVALID_INPUT', `Invalid npm package spec "npm:${rawBody}".`);
  }
  let pkgRaw = body;
  let verRaw: string | undefined;
  let searchFrom = 0;
  if (body.startsWith('@')) {
    const slashIdx = body.indexOf('/');
    if (slashIdx <= 1) failPluginError('INVALID_INPUT', `Invalid scoped npm package spec "npm:${rawBody}".`);
    searchFrom = slashIdx + 1;
  }
  const atIdx = body.indexOf('@', searchFrom);
  if (atIdx > 0) [pkgRaw, verRaw] = [body.slice(0, atIdx), body.slice(atIdx + 1)];
  if (!pkgRaw || pkgRaw.length > 214 || !NPM_PACKAGE_NAME_PATTERN.test(pkgRaw) || pkgRaw.includes('..')) {
    failPluginError('INVALID_INPUT', `Invalid npm package name "${pkgRaw}".`);
  }
  if (verRaw === undefined) return {packageName: pkgRaw};
  if (!verRaw || !NPM_VERSION_PATTERN.test(verRaw) || verRaw.includes('..')) {
    failPluginError('INVALID_INPUT', `Invalid npm version "${verRaw}" for package "${pkgRaw}".`);
  }
  return {packageName: pkgRaw, version: verRaw};
}

function isLocalGitCandidate(resolvedPath: string, ctx: SpecParseContext): boolean {
  return Boolean(
    ctx.allowLocalGitPaths &&
    (isBareGitRepoDirectory(resolvedPath) || (ctx.explicitRef && existsSync(join(resolvedPath, '.git')))),
  );
}

function parseLocalInstallSpec(resolvedPath: string, ctx: SpecParseContext): ParsedPluginInstallSpec {
  const sub = ctx.explicitSubpath ? {subpath: ctx.explicitSubpath} : {};
  if (isLocalGitCandidate(resolvedPath, ctx)) {
    return {kind: 'git', url: resolvedPath, ...(ctx.explicitRef ? {ref: ctx.explicitRef} : {}), ...sub};
  }
  return {kind: 'local', path: resolvedPath, ...sub};
}

function parseNpmInstallSpec(rawBody: string): ParsedPluginInstallSpec {
  const npm = parseNpmPackageSpec(rawBody);
  return {kind: 'npm', packageName: npm.packageName, ...(npm.version ? {version: npm.version} : {})};
}

function parseAtSelectorSpec(trimmed: string, ctx: SpecParseContext): ParsedPluginInstallSpec {
  const atIndex = trimmed.indexOf('@');
  const pluginName = trimmed.slice(0, atIndex).trim();
  const rawTarget = trimmed.slice(atIndex + 1).trim();
  if (!PLUGIN_ID_PATTERN.test(pluginName) || !rawTarget) {
    failPluginError(
      'INVALID_INPUT',
      `Invalid marketplace selector "${trimmed}". Expected "<plugin>@<marketplace-or-repo>".`,
    );
  }
  const {base, ref: fragmentRef} = splitHashRef(rawTarget);
  const effectiveRef = ctx.explicitRef ?? validateGitRef(fragmentRef);
  return {
    kind: 'at-selector',
    pluginName,
    target: base,
    ...(effectiveRef ? {ref: effectiveRef} : {}),
    ...(ctx.explicitSubpath ? {subpath: ctx.explicitSubpath} : {}),
  };
}

function parseGithubSegments(
  body: string,
  mode: 'prefix' | 'bare-multi' | 'bare-pair',
  ctx: SpecParseContext,
): {url: string; rest: string[]; ref?: string} | undefined {
  const {base, ref: fragmentRef} = splitHashRef(body);
  const segments = base.split('/').filter(Boolean);
  if (segments.length < 2 || (mode === 'bare-pair' && segments.length !== 2)) return undefined;
  if (mode !== 'prefix' && (!GITHUB_SEGMENT_PATTERN.test(segments[0]!) || !GITHUB_SEGMENT_PATTERN.test(segments[1]!))) {
    return undefined;
  }
  const url = parseGithubRepoUrl(segments[0]!, segments[1]!);
  const ref = ctx.explicitRef ?? validateGitRef(fragmentRef);
  return {url, rest: segments.slice(2), ...(ref ? {ref} : {})};
}

function parseGithubInstallSpec(
  body: string,
  rawForError: string | undefined,
  ctx: SpecParseContext,
): ParsedPluginInstallSpec | undefined {
  const parsed = parseGithubSegments(body, rawForError ? 'prefix' : 'bare-multi', ctx);
  if (!parsed) {
    if (rawForError) {
      failPluginError(
        'INVALID_INPUT',
        `Invalid GitHub shorthand "${rawForError}". Expected "github:owner/repo[/subpath][#ref]".`,
      );
    }
    return undefined;
  }
  const subpath = ctx.explicitSubpath ?? validateRelativeSubpath(parsed.rest.join('/') || undefined);
  return {kind: 'git', url: parsed.url, ...(subpath ? {subpath} : {}), ...(parsed.ref ? {ref: parsed.ref} : {})};
}

function parseHttpsInstallSpec(trimmed: string, ctx: SpecParseContext): ParsedPluginInstallSpec {
  const {base, ref: fragmentRef} = splitHashRef(trimmed);
  const validated = validateRemoteGitUrl(base, {allowLocalGitPaths: ctx.allowLocalGitPaths});
  const tree = parseGithubTreeUrl(new URL(validated));
  const url = tree ? tree.repoUrl : validated;
  const effectiveRef = ctx.explicitRef ?? tree?.ref ?? validateGitRef(fragmentRef);
  const subpath = ctx.explicitSubpath ?? tree?.subpath;
  return {kind: 'git', url, ...(subpath ? {subpath} : {}), ...(effectiveRef ? {ref: effectiveRef} : {})};
}

/**
 * Phân tích cú pháp cài đặt plugin thống nhất cho đường dẫn cục bộ, `npm:<pkg>[@version]`,
 * `plugin@marketplace` / `plugin@owner/repo`, dạng rút gọn GitHub (`owner/repo`, `github:owner/repo/subpath#ref`),
 * và URL Git HTTPS.
 */
export function parsePluginInstallSpec(
  rawSpec: string,
  options?: {ref?: string; subpath?: string; cwd?: string; allowLocalGitPaths?: boolean},
): ParsedPluginInstallSpec {
  const trimmed = rawSpec.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    failPluginError('INVALID_INPUT', 'Plugin install target cannot be empty.');
  }
  const cwd = options?.cwd ?? process.cwd();
  const ctx: SpecParseContext = {
    explicitRef: validateGitRef(options?.ref),
    explicitSubpath: validateRelativeSubpath(options?.subpath),
    allowLocalGitPaths: options?.allowLocalGitPaths,
  };

  if (looksLikeExplicitLocalPath(trimmed)) return parseLocalInstallSpec(expandTildePath(trimmed, cwd), ctx);
  if (trimmed.startsWith('npm:')) return parseNpmInstallSpec(trimmed.slice('npm:'.length));
  if (hasNonHttpsGitPrefix(trimmed)) {
    return {
      kind: 'git',
      url: validateRemoteGitUrl(trimmed, {allowLocalGitPaths: ctx.allowLocalGitPaths}),
      ...(ctx.explicitRef ? {ref: ctx.explicitRef} : {}),
      ...(ctx.explicitSubpath ? {subpath: ctx.explicitSubpath} : {}),
    };
  }
  if (trimmed.includes('@') && !trimmed.includes('://')) return parseAtSelectorSpec(trimmed, ctx);
  if (trimmed.startsWith('github:')) return parseGithubInstallSpec(trimmed.slice('github:'.length), trimmed, ctx)!;
  if (trimmed.startsWith('https://')) return parseHttpsInstallSpec(trimmed, ctx);

  const candidateLocal = resolve(cwd, trimmed);
  if (existsSync(candidateLocal)) return parseLocalInstallSpec(candidateLocal, ctx);
  return (
    parseGithubInstallSpec(trimmed, undefined, ctx) ?? {
      kind: 'local',
      path: candidateLocal,
      ...(ctx.explicitSubpath ? {subpath: ctx.explicitSubpath} : {}),
    }
  );
}

function parseLocalMarketplaceSpec(resolvedPath: string, ctx: SpecParseContext): ParsedMarketplaceSourceSpec {
  return isLocalGitCandidate(resolvedPath, ctx)
    ? {kind: 'git', url: resolvedPath, ...(ctx.explicitRef ? {ref: ctx.explicitRef} : {})}
    : {kind: 'local', path: resolvedPath};
}

/** Phân tích nguồn marketplace (`./dir`, `/repo.git`, `owner/repo`, `github:owner/repo#ref` hoặc `https://...`). */
export function parseMarketplaceSourceSpec(
  rawSource: string,
  options?: {ref?: string; cwd?: string; allowLocalGitPaths?: boolean},
): ParsedMarketplaceSourceSpec {
  const trimmed = rawSource.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    failPluginError('INVALID_INPUT', 'Marketplace source cannot be empty.');
  }
  const cwd = options?.cwd ?? process.cwd();
  const ctx: SpecParseContext = {
    explicitRef: validateGitRef(options?.ref),
    allowLocalGitPaths: options?.allowLocalGitPaths,
  };

  if (looksLikeExplicitLocalPath(trimmed)) return parseLocalMarketplaceSpec(expandTildePath(trimmed, cwd), ctx);
  if (hasNonHttpsGitPrefix(trimmed) || trimmed.startsWith('https://')) {
    const {base, ref: fragmentRef} = splitHashRef(trimmed);
    const url = validateRemoteGitUrl(base, {allowLocalGitPaths: ctx.allowLocalGitPaths});
    const effectiveRef = ctx.explicitRef ?? validateGitRef(fragmentRef);
    return {kind: 'git', url, ...(effectiveRef ? {ref: effectiveRef} : {})};
  }
  if (trimmed.startsWith('github:')) {
    const parsed = parseGithubSegments(trimmed.slice('github:'.length), 'prefix', ctx);
    if (!parsed) {
      failPluginError('INVALID_INPUT', `Invalid GitHub marketplace "${trimmed}". Expected "github:owner/repo[#ref]".`);
    }
    return {kind: 'git', url: parsed.url, ...(parsed.ref ? {ref: parsed.ref} : {})};
  }

  const candidateLocal = resolve(cwd, trimmed);
  if (existsSync(candidateLocal)) return parseLocalMarketplaceSpec(candidateLocal, ctx);
  const bareGithub = parseGithubSegments(trimmed, 'bare-pair', ctx);
  if (bareGithub) return {kind: 'git', url: bareGithub.url, ...(bareGithub.ref ? {ref: bareGithub.ref} : {})};
  failPluginError('NOT_FOUND', `Marketplace source not found or invalid: "${trimmed}".`);
}
