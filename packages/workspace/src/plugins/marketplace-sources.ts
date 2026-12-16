import {isPlainObject, sanitizeOneLine} from './scanner';
import {
  NPM_PACKAGE_NAME_PATTERN,
  NPM_VERSION_PATTERN,
  type MarketplacePluginOverlay,
  type MarketplacePluginSourceSpec,
} from './types';

export function normalizeMarketplaceSubpath(raw: string, pluginRootPrefix?: string): string | undefined {
  let trimmed = raw.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('/')) return undefined;
  if (pluginRootPrefix && !trimmed.startsWith('./') && !trimmed.startsWith('../')) {
    trimmed = `${pluginRootPrefix.replace(/\/+$/, '')}/${trimmed}`;
  }
  const parts: string[] = [];
  for (const seg of trimmed.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return undefined;
    parts.push(seg);
  }
  return parts.length ? parts.join('/') : '.';
}

function normalizeGithubRepoSpec(rawRepo: string): string | undefined {
  const cleaned = rawRepo.trim().replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) return undefined;
  if (cleaned.includes('..')) return undefined;
  return `https://github.com/${cleaned}.git`;
}

function normalizeMarketplaceGitUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) return undefined;
  if (trimmed.startsWith('https://')) return trimmed;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) return normalizeGithubRepoSpec(trimmed);
  return undefined;
}

function normalizeNpmPackageName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 214) return undefined;
  if (/[\x00-\x1f\x7f\s]/.test(trimmed) || trimmed.includes('..')) return undefined;
  if (!NPM_PACKAGE_NAME_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeNpmVersion(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed) || trimmed.includes('..')) return undefined;
  if (!NPM_VERSION_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function parseNpmSpecString(rawSpec: string): {packageName: string; version?: string} | undefined {
  const spec = rawSpec.trim();
  if (!spec) return undefined;
  let pkgRaw = spec;
  let verRaw: string | undefined;
  if (spec.startsWith('@')) {
    const slashIdx = spec.indexOf('/');
    const atIdx = slashIdx > 0 ? spec.indexOf('@', slashIdx + 1) : -1;
    if (atIdx > 0) {
      pkgRaw = spec.slice(0, atIdx);
      verRaw = spec.slice(atIdx + 1);
    }
  } else {
    const atIdx = spec.indexOf('@');
    if (atIdx > 0) {
      pkgRaw = spec.slice(0, atIdx);
      verRaw = spec.slice(atIdx + 1);
    }
  }
  const packageName = normalizeNpmPackageName(pkgRaw);
  if (!packageName) return undefined;
  if (verRaw !== undefined) {
    const version = normalizeNpmVersion(verRaw);
    if (!version) return undefined;
    return {packageName, version};
  }
  return {packageName};
}

function hasNonEmptyCapabilityField(raw: unknown): boolean {
  if (raw === true) return true;
  if (typeof raw === 'string') return raw.trim().length > 0;
  if (Array.isArray(raw)) return raw.length > 0;
  if (isPlainObject(raw)) return Object.keys(raw).length > 0;
  return false;
}

export function inferMarketplaceProvides(
  rawEntry: Record<string, unknown>,
  entryName: string,
  entryCategory: string | undefined,
  source: MarketplacePluginSourceSpec,
  overlay: MarketplacePluginOverlay | undefined,
): string[] | undefined {
  const provides = new Set<string>();
  if (Array.isArray(rawEntry.provides)) {
    for (const item of rawEntry.provides) {
      if (typeof item !== 'string') continue;
      const cleaned = sanitizeOneLine(item, 32).toLowerCase();
      if (cleaned) provides.add(cleaned);
      if (provides.size >= 12) break;
    }
  }
  if (overlay?.mcpServers || hasNonEmptyCapabilityField(rawEntry.mcpServers ?? rawEntry.mcp_servers)) {
    provides.add('mcp');
  }
  if (overlay?.hooks !== undefined || hasNonEmptyCapabilityField(rawEntry.hooks)) {
    provides.add('hooks');
  }
  if (overlay?.lspServers || hasNonEmptyCapabilityField(rawEntry.lspServers ?? rawEntry.lsp_servers)) {
    provides.add('lsp');
  }
  if (overlay?.skills || hasNonEmptyCapabilityField(rawEntry.skills)) {
    provides.add('skills');
  }
  if (hasNonEmptyCapabilityField(rawEntry.commands)) {
    provides.add('commands');
  }
  if (hasNonEmptyCapabilityField(rawEntry.agents)) {
    provides.add('agents');
  }
  const subpath =
    source.kind === 'local-subdir' || source.kind === 'git-subdir'
      ? source.subpath
      : source.kind === 'git-url'
        ? source.subpath
        : undefined;
  if (subpath) {
    const segments = subpath.split('/');
    if (segments.includes('external_plugins')) {
      provides.add('mcp');
    }
  }
  if (entryCategory?.toLowerCase() === 'lsp' || entryName.endsWith('-lsp')) {
    provides.add('lsp');
  }
  return provides.size > 0 ? [...provides] : undefined;
}

type ParsedMarketplaceSource = {source: MarketplacePluginSourceSpec; sourceSummary: string};

function parseStringMarketplaceSource(
  rawSource: string,
  entryName: string,
  pluginRootPrefix: string | undefined,
  diagnostics: string[],
): ParsedMarketplaceSource | undefined {
  const trimmed = rawSource.trim();
  if (trimmed.startsWith('https://')) {
    const safeUrl = normalizeMarketplaceGitUrl(trimmed);
    if (!safeUrl) {
      diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid git URL.`);
      return undefined;
    }
    return {source: {kind: 'git-url', url: safeUrl}, sourceSummary: safeUrl};
  }
  if (trimmed.startsWith('npm:')) {
    const npmSpec = parseNpmSpecString(trimmed.slice(4));
    if (!npmSpec) {
      diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid npm package spec.`);
      return undefined;
    }
    return {
      source: {
        kind: 'npm',
        packageName: npmSpec.packageName,
        ...(npmSpec.version ? {version: npmSpec.version} : {}),
      },
      sourceSummary: npmSpec.version ? `npm:${npmSpec.packageName}@${npmSpec.version}` : `npm:${npmSpec.packageName}`,
    };
  }
  const subpath = normalizeMarketplaceSubpath(trimmed, pluginRootPrefix);
  if (!subpath) {
    diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe relative path "${trimmed}".`);
    return undefined;
  }
  return {
    source: {kind: 'local-subdir', subpath},
    sourceSummary: `./${subpath === '.' ? '' : subpath}`,
  };
}

function parseLocalObjectSource(
  rawSource: Record<string, unknown>,
  entryName: string,
  pluginRootPrefix: string | undefined,
  diagnostics: string[],
): ParsedMarketplaceSource | undefined {
  const pathStr = typeof rawSource.path === 'string' ? rawSource.path : '';
  const subpath = normalizeMarketplaceSubpath(pathStr, pluginRootPrefix);
  if (!subpath) {
    diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe local path.`);
    return undefined;
  }
  return {
    source: {kind: 'local-subdir', subpath},
    sourceSummary: `./${subpath === '.' ? '' : subpath}`,
  };
}

function parseGitSubdirObjectSource(
  rawSource: Record<string, unknown>,
  entryName: string,
  refFields: {ref?: string; sha?: string},
  diagnostics: string[],
): ParsedMarketplaceSource | undefined {
  const pathStr = typeof rawSource.path === 'string' ? rawSource.path : '';
  const subpath = normalizeMarketplaceSubpath(pathStr);
  if (!subpath) {
    diagnostics.push(`Ignored marketplace entry "${entryName}" with unsafe git-subdir path.`);
    return undefined;
  }
  let url: string | undefined;
  if (typeof rawSource.url === 'string' && rawSource.url.trim()) {
    url = normalizeMarketplaceGitUrl(rawSource.url);
    if (!url) {
      diagnostics.push(`Ignored marketplace entry "${entryName}" with unsupported git-subdir url.`);
      return undefined;
    }
  }
  return {
    source: {kind: 'git-subdir', ...(url ? {url} : {}), subpath, ...refFields},
    sourceSummary: url ? `${url}#${subpath}` : `./${subpath}`,
  };
}

function parseGitUrlObjectSource(
  rawSource: Record<string, unknown>,
  isGithub: boolean,
  entryName: string,
  refFields: {ref?: string; sha?: string},
  diagnostics: string[],
): ParsedMarketplaceSource | undefined {
  const url = isGithub
    ? typeof rawSource.repo === 'string'
      ? normalizeGithubRepoSpec(rawSource.repo)
      : undefined
    : typeof rawSource.url === 'string'
      ? normalizeMarketplaceGitUrl(rawSource.url)
      : undefined;
  if (!url) {
    diagnostics.push(
      `Ignored marketplace entry "${entryName}" with ${isGithub ? 'invalid github repo' : 'invalid git URL'}.`,
    );
    return undefined;
  }
  const subpath = typeof rawSource.path === 'string' ? normalizeMarketplaceSubpath(rawSource.path) : undefined;
  if (typeof rawSource.path === 'string' && !subpath) {
    diagnostics.push(
      `Ignored marketplace entry "${entryName}" with ${isGithub ? 'unsafe github subpath' : 'unsafe subpath'}.`,
    );
    return undefined;
  }
  return {
    source: {kind: 'git-url', url, ...(subpath ? {subpath} : {}), ...refFields},
    sourceSummary: isGithub
      ? `${rawSource.repo}${subpath ? `/${subpath}` : ''}`
      : `${url}${subpath ? `#${subpath}` : ''}`,
  };
}

function parseNpmObjectSource(
  rawSource: Record<string, unknown>,
  entryName: string,
  diagnostics: string[],
): ParsedMarketplaceSource | undefined {
  const packageName = normalizeNpmPackageName(rawSource.package ?? rawSource.packageName);
  if (!packageName) {
    diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid npm package name.`);
    return undefined;
  }
  let version: string | undefined;
  if (rawSource.version !== undefined && rawSource.version !== '') {
    version = normalizeNpmVersion(rawSource.version);
    if (!version) {
      diagnostics.push(`Ignored marketplace entry "${entryName}" with invalid npm version.`);
      return undefined;
    }
  }
  return {
    source: {kind: 'npm', packageName, ...(version ? {version} : {})},
    sourceSummary: version ? `npm:${packageName}@${version}` : `npm:${packageName}`,
  };
}

function parseObjectMarketplaceSource(
  rawSource: Record<string, unknown>,
  entryName: string,
  pluginRootPrefix: string | undefined,
  diagnostics: string[],
): ParsedMarketplaceSource | undefined {
  const kind =
    typeof rawSource.source === 'string'
      ? rawSource.source.trim().toLowerCase()
      : typeof rawSource.type === 'string'
        ? rawSource.type.trim().toLowerCase()
        : '';
  const rawRef = typeof rawSource.ref === 'string' && rawSource.ref.trim() ? rawSource.ref.trim() : undefined;
  const rawSha =
    typeof rawSource.sha === 'string' && /^[0-9a-f]{40}$/i.test(rawSource.sha.trim())
      ? rawSource.sha.trim().toLowerCase()
      : undefined;
  const refFields = {...(rawRef ? {ref: rawRef} : {}), ...(rawSha ? {sha: rawSha} : {})};
  const isImplicitLocal =
    !kind &&
    typeof rawSource.path === 'string' &&
    !rawSource.url &&
    !rawSource.repo &&
    !rawSource.package &&
    !rawSource.packageName;
  if (kind === 'local' || isImplicitLocal) {
    return parseLocalObjectSource(rawSource, entryName, pluginRootPrefix, diagnostics);
  }
  switch (kind) {
    case 'git-subdir':
      return parseGitSubdirObjectSource(rawSource, entryName, refFields, diagnostics);
    case 'github':
    case 'url':
    case 'git':
      return parseGitUrlObjectSource(rawSource, kind === 'github', entryName, refFields, diagnostics);
    case 'npm':
      return parseNpmObjectSource(rawSource, entryName, diagnostics);
    default:
      diagnostics.push(`Ignored marketplace entry "${entryName}" with unsupported source kind "${kind}".`);
      return undefined;
  }
}

export function parseMarketplacePluginSource(
  rawSource: unknown,
  entryName: string,
  pluginRootPrefix: string | undefined,
  diagnostics: string[],
): ParsedMarketplaceSource | undefined {
  if (typeof rawSource === 'string') {
    return parseStringMarketplaceSource(rawSource, entryName, pluginRootPrefix, diagnostics);
  }
  if (!isPlainObject(rawSource)) {
    diagnostics.push(`Ignored marketplace entry "${entryName}" without a valid source.`);
    return undefined;
  }
  return parseObjectMarketplaceSource(rawSource, entryName, pluginRootPrefix, diagnostics);
}
