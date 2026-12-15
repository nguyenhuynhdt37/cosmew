import {randomUUID} from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {
  MAX_MARKETPLACE_MANIFEST_BYTES,
  parseMarketplaceManifestJson,
  type ParsedMarketplaceCatalog,
} from '@cosmew/workspace';
import {
  assertPublicRemoteGitDns,
  readBoundedResponseBytes,
  validateGitRef,
  validateRemoteGitUrl,
} from '../remote/url-guard';
import {GITHUB_SEGMENT_PATTERN, isPlainObject} from '../types';
import {OFFICIAL_CLAUDE_MARKETPLACE_REPO} from './curated-plugins';

const FAST_FETCH_TIMEOUT_MS = 10_000;
const OFFICIAL_MEMORY_TTL_MS = 10 * 60 * 1000;
const OFFICIAL_DISK_TTL_MS = 60 * 60 * 1000;
const OFFICIAL_CACHE_FILENAME = '.official-catalog-cache.json';

const FAST_MANIFEST_CANDIDATES: ReadonlyArray<{rel: string; format: 'cosmew' | 'claude' | 'codex'}> = [
  {rel: '.claude-plugin/marketplace.json', format: 'claude'},
  {rel: '.cosmew-plugin/marketplace.json', format: 'cosmew'},
  {rel: '.agents/plugins/marketplace.json', format: 'codex'},
  {rel: 'marketplace.json', format: 'cosmew'},
];

interface OfficialCatalogCacheEntry {
  fetchedAt: number;
  catalog: ParsedMarketplaceCatalog;
}

const officialCatalogMemoryCache = new Map<string, OfficialCatalogCacheEntry>();

function extractGithubOwnerRepo(repoOrUrl: string): {owner: string; repo: string} | undefined {
  const trimmed = repoOrUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return undefined;

  let body = trimmed;
  const hashIdx = body.indexOf('#');
  if (hashIdx !== -1) body = body.slice(0, hashIdx);

  if (body.startsWith('github:')) {
    body = body.slice('github:'.length);
  }

  if (body.startsWith('https://')) {
    let parsed: URL;
    try {
      parsed = new URL(body);
    } catch {
      return undefined;
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return undefined;
    if (parsed.username || parsed.password) return undefined;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length !== 2) return undefined;
    const owner = segments[0]!;
    const repo = segments[1]!.replace(/\.git$/i, '');
    if (!GITHUB_SEGMENT_PATTERN.test(owner) || !GITHUB_SEGMENT_PATTERN.test(repo) || owner === '..' || repo === '..') {
      return undefined;
    }
    return {owner, repo};
  }

  if (body.includes('://') || body.startsWith('/') || body.startsWith('./') || body.startsWith('../')) {
    return undefined;
  }

  const segments = body.split('/').filter(Boolean);
  if (segments.length !== 2) return undefined;
  const owner = segments[0]!;
  const repo = segments[1]!.replace(/\.git$/i, '');
  if (!GITHUB_SEGMENT_PATTERN.test(owner) || !GITHUB_SEGMENT_PATTERN.test(repo) || owner === '..' || repo === '..') {
    return undefined;
  }
  return {owner, repo};
}

/**
 * Fast HTTP marketplace manifest fetcher for public GitHub repositories.
 * Fetches `marketplace.json` directly from `raw.githubusercontent.com` without running `git clone`,
 * returning `undefined` on 404 or transport errors so callers can fall back to `cloneGitRepositoryHardened`.
 */
export async function fetchMarketplaceManifestFast(
  repoOrUrl: string,
  options?: {ref?: string; fetcher?: typeof fetch; signal?: AbortSignal},
): Promise<{catalog: ParsedMarketplaceCatalog; resolvedRef: string; sourceUrl: string} | undefined> {
  const gh = extractGithubOwnerRepo(repoOrUrl);
  if (!gh) return undefined;

  let validatedRef: string | undefined;
  try {
    validatedRef = validateGitRef(options?.ref);
  } catch {
    return undefined;
  }

  const rawHostBase = 'https://raw.githubusercontent.com/';
  validateRemoteGitUrl(rawHostBase);
  const effectiveFetch = options?.fetcher ?? fetch;
  const isCustomFetcher = Boolean(options?.fetcher && options.fetcher !== fetch);

  if (!isCustomFetcher) {
    try {
      await assertPublicRemoteGitDns(rawHostBase, options?.signal);
    } catch (error) {
      if (options?.signal?.aborted) {
        const err = new FutrynError('CANCELLED');
        err.message = 'Marketplace manifest fetch aborted.';
        throw err;
      }
      if (error instanceof FutrynError && error.code === 'POLICY') throw error;
      return undefined;
    }
  }

  const branches = validatedRef ? [validatedRef] : ['main', 'master'];
  for (const branch of branches) {
    const encodedBranch = branch
      .split('/')
      .map(seg => encodeURIComponent(seg))
      .join('/');
    for (const candidate of FAST_MANIFEST_CANDIDATES) {
      if (options?.signal?.aborted) {
        const err = new FutrynError('CANCELLED');
        err.message = 'Marketplace manifest fetch aborted.';
        throw err;
      }
      const url = `https://raw.githubusercontent.com/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/${encodedBranch}/${candidate.rel}`;
      const reqSignal = AbortSignal.any([
        AbortSignal.timeout(FAST_FETCH_TIMEOUT_MS),
        ...(options?.signal ? [options.signal] : []),
      ]);
      let response: Response;
      try {
        response = await effectiveFetch(url, {
          method: 'GET',
          redirect: 'error',
          signal: reqSignal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'cosmew-cli',
          },
        });
      } catch {
        if (options?.signal?.aborted) {
          const err = new FutrynError('CANCELLED');
          err.message = 'Marketplace manifest fetch aborted.';
          throw err;
        }
        // Network/timeout failure: abort fast-path immediately and let caller fall back or report offline.
        return undefined;
      }

      if (response.status === 404) {
        void response.body?.cancel?.().catch(() => {});
        continue;
      }
      if (!response.ok) {
        void response.body?.cancel?.().catch(() => {});
        return undefined;
      }

      let bodyBytes: Buffer;
      try {
        bodyBytes = await readBoundedResponseBytes(response, MAX_MARKETPLACE_MANIFEST_BYTES, reqSignal);
      } catch {
        if (options?.signal?.aborted) {
          const err = new FutrynError('CANCELLED');
          err.message = 'Marketplace manifest fetch aborted.';
          throw err;
        }
        return undefined;
      }

      try {
        const decoded: unknown = JSON.parse(bodyBytes.toString('utf8'));
        const catalog = parseMarketplaceManifestJson(decoded, {
          format: candidate.format,
          manifestRelPath: candidate.rel,
        });
        return {catalog, resolvedRef: branch, sourceUrl: url};
      } catch {
        // Malformed manifest at this path; fall back to full git clone / other paths.
        return undefined;
      }
    }
  }

  return undefined;
}

function readBoundedRegularFileUtf8(filePath: string, maxBytes: number): string | undefined {
  try {
    const before = lstatSync(filePath);
    if (before.isSymbolicLink() || !before.isFile() || before.size > maxBytes) return undefined;
    const fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > maxBytes) {
        return undefined;
      }
      const buffer = Buffer.alloc(maxBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = readSync(fd, buffer, length, buffer.length - length, null);
        if (!read) break;
        length += read;
      }
      if (length > maxBytes) return undefined;
      return buffer.subarray(0, length).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function readOfficialDiskCache(cacheDir: string, now: number): ParsedMarketplaceCatalog | undefined {
  const filePath = join(cacheDir, OFFICIAL_CACHE_FILENAME);
  if (!existsSync(filePath)) return undefined;
  const text = readBoundedRegularFileUtf8(filePath, MAX_MARKETPLACE_MANIFEST_BYTES);
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isPlainObject(parsed) || typeof parsed.fetchedAt !== 'number' || !Number.isFinite(parsed.fetchedAt)) {
      return undefined;
    }
    if (now - parsed.fetchedAt > OFFICIAL_DISK_TTL_MS) return undefined;
    const cat = parsed.catalog;
    if (
      !isPlainObject(cat) ||
      typeof cat.name !== 'string' ||
      !Array.isArray(cat.plugins) ||
      (cat.format !== 'cosmew' && cat.format !== 'claude' && cat.format !== 'codex')
    ) {
      return undefined;
    }
    return cat as unknown as ParsedMarketplaceCatalog;
  } catch {
    return undefined;
  }
}

function writeOfficialDiskCache(cacheDir: string, catalog: ParsedMarketplaceCatalog, fetchedAt: number): void {
  try {
    mkdirSync(cacheDir, {recursive: true, mode: 0o700});
    const filePath = join(cacheDir, OFFICIAL_CACHE_FILENAME);
    const temp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    mkdirSync(dirname(filePath), {recursive: true, mode: 0o700});
    writeFileSync(temp, `${JSON.stringify({fetchedAt, catalog}, null, 2)}\n`, {mode: 0o600});
    renameSync(temp, filePath);
  } catch {
    /* best effort disk cache */
  }
}

export async function loadOfficialMarketplaceCatalogSoft(options: {
  cacheDir: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{catalog?: ParsedMarketplaceCatalog; notice?: string}> {
  const now = Date.now();
  const isCustomFetcher = Boolean(options.fetcher && options.fetcher !== fetch);
  const memKey = options.cacheDir;

  if (!isCustomFetcher) {
    const mem = officialCatalogMemoryCache.get(memKey);
    if (mem && now - mem.fetchedAt < OFFICIAL_MEMORY_TTL_MS) {
      return {catalog: mem.catalog};
    }
  }

  const disk = readOfficialDiskCache(options.cacheDir, now);
  if (disk) {
    if (!isCustomFetcher) {
      officialCatalogMemoryCache.set(memKey, {fetchedAt: now, catalog: disk});
    }
    return {catalog: disk};
  }

  const fast = await fetchMarketplaceManifestFast(OFFICIAL_CLAUDE_MARKETPLACE_REPO, {
    fetcher: options.fetcher,
    signal: options.signal,
  });
  if (!fast) {
    return {
      notice: 'Official Claude marketplace is offline; showing curated catalog.',
    };
  }

  if (!isCustomFetcher) {
    officialCatalogMemoryCache.set(memKey, {fetchedAt: now, catalog: fast.catalog});
  }
  writeOfficialDiskCache(options.cacheDir, fast.catalog, now);
  return {catalog: fast.catalog};
}
