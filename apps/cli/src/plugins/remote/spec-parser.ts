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
    failPluginError('INVALID_INPUT', `Invalid GitHub repository "${owner}/${repo}".`);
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

export function parseNpmPackageSpec(rawBody: string): {packageName: string; version?: string} {
  const body = rawBody.trim();
  if (!body || /[\u0000-\u001f\u007f\s]/.test(body) || body.includes('..')) {
    failPluginError('INVALID_INPUT', `Invalid npm package spec "npm:${rawBody}".`);
  }
  let pkgRaw = body;
  let verRaw: string | undefined;
  if (body.startsWith('@')) {
    const slashIdx = body.indexOf('/');
    if (slashIdx <= 1) {
      failPluginError('INVALID_INPUT', `Invalid scoped npm package spec "npm:${rawBody}".`);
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
    failPluginError('INVALID_INPUT', `Invalid npm package name "${pkgRaw}".`);
  }
  if (verRaw !== undefined) {
    if (!verRaw || !NPM_VERSION_PATTERN.test(verRaw) || verRaw.includes('..')) {
      failPluginError('INVALID_INPUT', `Invalid npm version "${verRaw}" for package "${pkgRaw}".`);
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
    failPluginError('INVALID_INPUT', 'Plugin install target cannot be empty.');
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
      failPluginError(
        'INVALID_INPUT',
        `Invalid marketplace selector "${trimmed}". Expected "<plugin>@<marketplace-or-repo>".`,
      );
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
      failPluginError(
        'INVALID_INPUT',
        `Invalid GitHub shorthand "${trimmed}". Expected "github:owner/repo[/subpath][#ref]".`,
      );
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
    failPluginError('INVALID_INPUT', 'Marketplace source cannot be empty.');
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
      failPluginError('INVALID_INPUT', `Invalid GitHub marketplace "${trimmed}". Expected "github:owner/repo[#ref]".`);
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

  failPluginError('NOT_FOUND', `Marketplace source not found or invalid: "${trimmed}".`);
}
