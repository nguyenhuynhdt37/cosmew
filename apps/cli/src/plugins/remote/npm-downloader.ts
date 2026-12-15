import {createHash, timingSafeEqual} from 'node:crypto';
import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {failPluginError, isPlainObject, type DownloadedNpmPlugin} from '../types';
import {parseNpmPackageSpec} from './spec-parser';
import {extractTarGzHardened, isInsideCanonicalRoot} from './tar-extractor';
import {assertPublicRemoteGitDns, readBoundedResponseBytes, validateRemoteGitUrl} from './url-guard';

const MAX_HTTPS_REDIRECT_HOPS = 3;
const NPM_METADATA_TIMEOUT_MS = 15_000;
const NPM_TARBALL_TIMEOUT_MS = 30_000;
const MAX_NPM_METADATA_BYTES = 4 * 1024 * 1024;
const MAX_NPM_TARBALL_BYTES = 32 * 1024 * 1024;
const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org';

function verifyTarballIntegrity(tarballBuf: Buffer, rawIntegrity: unknown, packageLabel: string): string {
  const declared = typeof rawIntegrity === 'string' ? rawIntegrity.trim() : '';
  if (!declared) {
    failPluginError('POLICY', `Refused npm package "${packageLabel}": missing required dist.integrity digest.`);
  }
  const tokens = declared.split(/\s+/).filter(Boolean);
  let verifiedSha512: string | undefined;
  let verifiedSha256: string | undefined;

  for (const token of tokens) {
    const match = /^(sha512|sha256)-([A-Za-z0-9+/]+={0,2})$/.exec(token);
    if (!match) {
      if (token.startsWith('sha512-') || token.startsWith('sha256-')) {
        failPluginError('POLICY', `Malformed SRI integrity digest for npm package "${packageLabel}".`);
      }
      continue;
    }
    const algorithm = match[1] as 'sha512' | 'sha256';
    const expectedB64 = match[2]!;
    const expectedLen = algorithm === 'sha512' ? 64 : 32;
    const expectedBuf = Buffer.from(expectedB64, 'base64');
    if (expectedBuf.length !== expectedLen || expectedBuf.toString('base64') !== expectedB64) {
      failPluginError(
        'POLICY',
        `Invalid ${algorithm.toUpperCase()} digest encoding for npm package "${packageLabel}".`,
      );
    }
    const computedBuf = createHash(algorithm).update(tarballBuf).digest();
    if (!timingSafeEqual(computedBuf, expectedBuf)) {
      failPluginError('POLICY', `${algorithm.toUpperCase()} integrity check failed for npm package "${packageLabel}".`);
    }
    if (algorithm === 'sha512' && !verifiedSha512) verifiedSha512 = token;
    if (algorithm === 'sha256' && !verifiedSha256) verifiedSha256 = token;
  }

  const verified = verifiedSha512 ?? verifiedSha256;
  if (!verified) {
    failPluginError(
      'POLICY',
      `Refused npm package "${packageLabel}": dist.integrity must provide a valid sha512- or sha256- SRI digest.`,
    );
  }
  return verified;
}

async function fetchPublicHttps(
  initialUrl: string,
  options: {
    headers: Record<string, string>;
    signal?: AbortSignal;
    fetcher?: typeof fetch;
    requireOrigin?: string;
    label: string;
  },
): Promise<Response> {
  const effectiveFetch = options.fetcher ?? fetch;
  const isCustomFetcher = Boolean(options.fetcher && options.fetcher !== fetch);
  let currentUrl = validateRemoteGitUrl(initialUrl);
  if (options.requireOrigin && new URL(currentUrl).origin !== options.requireOrigin) {
    failPluginError('POLICY', `Refused ${options.label} URL outside ${options.requireOrigin}.`);
  }

  for (let hop = 0; hop <= MAX_HTTPS_REDIRECT_HOPS; hop++) {
    if (options.signal?.aborted) {
      failPluginError('CANCELLED', `${options.label} download aborted.`);
    }
    if (!isCustomFetcher) {
      await assertPublicRemoteGitDns(currentUrl, options.signal);
    }
    let response: Response;
    try {
      response = await effectiveFetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: options.signal,
        headers: options.headers,
      });
    } catch (error) {
      if (options.signal?.aborted) failPluginError('CANCELLED', `${options.label} download aborted.`);
      const msg = error instanceof Error ? error.message : 'network error';
      failPluginError('TRANSPORT', `Failed to fetch ${options.label}: ${msg.slice(0, 200)}`);
    }

    if (response.url && response.url.trim() && response.url !== currentUrl) {
      const validatedFinal = validateRemoteGitUrl(response.url);
      if (options.requireOrigin && new URL(validatedFinal).origin !== options.requireOrigin) {
        void response.body?.cancel?.().catch(() => {});
        failPluginError('POLICY', `Refused ${options.label} redirect outside ${options.requireOrigin}.`);
      }
      if (!isCustomFetcher) {
        await assertPublicRemoteGitDns(validatedFinal, options.signal);
      }
    }

    const isRedirect =
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308;
    if (!isRedirect) {
      return response;
    }

    void response.body?.cancel?.().catch(() => {});
    if (hop >= MAX_HTTPS_REDIRECT_HOPS) {
      failPluginError(
        'POLICY',
        `Too many HTTPS redirects for ${options.label} (maximum ${MAX_HTTPS_REDIRECT_HOPS} hops).`,
      );
    }
    const location = response.headers.get('location')?.trim();
    if (!location) {
      failPluginError('POLICY', `Redirect response for ${options.label} is missing a Location header.`);
    }
    let resolvedNext: string;
    try {
      resolvedNext = new URL(location, currentUrl).href;
    } catch {
      failPluginError('POLICY', `Invalid redirect Location header for ${options.label}.`);
    }
    const validatedNext = validateRemoteGitUrl(resolvedNext);
    if (options.requireOrigin && new URL(validatedNext).origin !== options.requireOrigin) {
      failPluginError('POLICY', `Refused ${options.label} redirect outside ${options.requireOrigin}.`);
    }
    currentUrl = validatedNext;
  }

  failPluginError('POLICY', `Too many HTTPS redirects for ${options.label}.`);
}

/**
 * Downloads an npm plugin package directly from `https://registry.npmjs.org` without invoking `npm`
 * or executing any lifecycle scripts, requires and verifies SRI integrity (SHA-512/SHA-256 fail-closed),
 * parses and validates every tar header in TypeScript (rejecting symlinks/hardlinks/traversal), and
 * extracts safely into a private temporary directory.
 */
export async function downloadNpmPluginHardened(
  rawPackageName: string,
  rawVersion?: string,
  options?: {fetcher?: typeof fetch; signal?: AbortSignal},
): Promise<DownloadedNpmPlugin> {
  const specStr = rawVersion ? `${rawPackageName.trim()}@${rawVersion.trim()}` : rawPackageName.trim();
  const {packageName, version: requestedVersion} = parseNpmPackageSpec(specStr);

  const metadataUrl = `${NPM_REGISTRY_ORIGIN}/${encodeURIComponent(packageName)}`;
  const metaSignal = AbortSignal.any([
    AbortSignal.timeout(NPM_METADATA_TIMEOUT_MS),
    ...(options?.signal ? [options.signal] : []),
  ]);

  const metaResponse = await fetchPublicHttps(metadataUrl, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'cosmew-cli',
    },
    signal: metaSignal,
    fetcher: options?.fetcher,
    requireOrigin: NPM_REGISTRY_ORIGIN,
    label: `npm metadata for "${packageName}"`,
  });

  if (!metaResponse.ok) {
    void metaResponse.body?.cancel?.().catch(() => {});
    if (metaResponse.status === 404) {
      failPluginError('NOT_FOUND', `npm package "${packageName}" not found on registry.npmjs.org.`);
    }
    failPluginError('TRANSPORT', `npm registry returned HTTP ${metaResponse.status} for "${packageName}".`);
  }

  const metaBytes = await readBoundedResponseBytes(metaResponse, MAX_NPM_METADATA_BYTES, metaSignal);
  let metadata: unknown;
  try {
    metadata = JSON.parse(metaBytes.toString('utf8'));
  } catch {
    failPluginError('TRANSPORT', `Invalid JSON metadata received from npm registry for "${packageName}".`);
  }
  if (!isPlainObject(metadata)) {
    failPluginError('TRANSPORT', `Malformed npm registry metadata for "${packageName}".`);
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
      failPluginError('NOT_FOUND', `Version "${requestedVersion}" not found for npm package "${packageName}".`);
    }
  } else {
    const latest = typeof distTags.latest === 'string' ? distTags.latest.trim() : undefined;
    if (!latest || !isPlainObject(versions[latest])) {
      failPluginError('NOT_FOUND', `No latest release found for npm package "${packageName}".`);
    }
    resolvedVersion = latest;
  }

  const versionMeta = versions[resolvedVersion];
  if (!isPlainObject(versionMeta) || !isPlainObject(versionMeta.dist)) {
    failPluginError('TRANSPORT', `npm metadata for "${packageName}@${resolvedVersion}" is missing distribution info.`);
  }
  const dist = versionMeta.dist;
  const rawTarballUrl = typeof dist.tarball === 'string' ? dist.tarball.trim() : '';
  let parsedTarball: URL;
  try {
    parsedTarball = new URL(rawTarballUrl);
  } catch {
    failPluginError('POLICY', `Invalid tarball URL in npm metadata for "${packageName}@${resolvedVersion}".`);
  }
  if (
    parsedTarball.protocol !== 'https:' ||
    parsedTarball.origin !== NPM_REGISTRY_ORIGIN ||
    parsedTarball.username ||
    parsedTarball.password
  ) {
    failPluginError(
      'POLICY',
      `Refused npm tarball URL outside ${NPM_REGISTRY_ORIGIN} for "${packageName}@${resolvedVersion}".`,
    );
  }

  const tarballSignal = AbortSignal.any([
    AbortSignal.timeout(NPM_TARBALL_TIMEOUT_MS),
    ...(options?.signal ? [options.signal] : []),
  ]);

  const tarballResponse = await fetchPublicHttps(parsedTarball.href, {
    headers: {'User-Agent': 'cosmew-cli'},
    signal: tarballSignal,
    fetcher: options?.fetcher,
    label: `npm tarball for "${packageName}@${resolvedVersion}"`,
  });

  if (!tarballResponse.ok) {
    void tarballResponse.body?.cancel?.().catch(() => {});
    failPluginError('TRANSPORT', `Failed to download npm tarball (HTTP ${tarballResponse.status}).`);
  }

  const tarballBuf = await readBoundedResponseBytes(tarballResponse, MAX_NPM_TARBALL_BYTES, tarballSignal);
  const verifiedIntegrity = verifyTarballIntegrity(tarballBuf, dist.integrity, `${packageName}@${resolvedVersion}`);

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
    const extractDir = join(tempRoot, 'extract');
    mkdirSync(extractDir, {recursive: true, mode: 0o700});
    extractTarGzHardened(tarballBuf, extractDir, options?.signal);

    const canonicalExtract = realpathSync(extractDir);
    let packageDir = join(canonicalExtract, 'package');
    if (!existsSync(packageDir)) {
      const children = readdirSync(canonicalExtract, {withFileTypes: true}).filter(
        entry => !entry.name.startsWith('.') && entry.isDirectory(),
      );
      if (children.length === 1) {
        packageDir = join(canonicalExtract, children[0]!.name);
      } else {
        failPluginError(
          'INVALID_INPUT',
          `Extracted npm package "${packageName}@${resolvedVersion}" is missing a package/ directory.`,
        );
      }
    }

    const pkgStat = lstatSync(packageDir);
    if (pkgStat.isSymbolicLink() || !pkgStat.isDirectory()) {
      failPluginError(
        'POLICY',
        `Extracted npm package root for "${packageName}@${resolvedVersion}" must be a real directory.`,
      );
    }
    const canonicalPkg = realpathSync(packageDir);
    if (!isInsideCanonicalRoot(canonicalExtract, canonicalPkg)) {
      failPluginError('POLICY', `Extracted npm package root escapes extraction boundary.`);
    }

    return {
      dir: canonicalPkg,
      packageName,
      version: resolvedVersion,
      integrity: verifiedIntegrity,
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
