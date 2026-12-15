import {FutrynError, PLUGIN_ID_PATTERN, type PluginCatalogItem} from '@cosmew/contracts';
import {assertPublicRemoteGitDns, readBoundedResponseBytes, validateRemoteGitUrl} from '../remote/url-guard';
import {isPlainObject} from '../types';

const GITHUB_SEARCH_TIMEOUT_MS = 8_000;
const MAX_GITHUB_SEARCH_BYTES = 512 * 1024;
const GITHUB_FULL_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function sanitizeOneLine(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = sanitizeOneLine(value, 500);
  if (!cleaned) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

function normalizeGithubRepoPluginName(repoName: string): string {
  const cleaned = repoName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '')
    .slice(0, 64);
  if (cleaned && PLUGIN_ID_PATTERN.test(cleaned)) return cleaned;
  return 'plugin';
}

export async function searchGithubPluginRepositories(
  query: string,
  options: {fetcher?: typeof fetch; signal?: AbortSignal},
): Promise<{items: PluginCatalogItem[]; notice?: string}> {
  const q = query.trim();
  if (q.length < 2) return {items: []};

  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
    `${q} topic:claude-code-plugin OR ${q} topic:cosmew-plugin`,
  )}&per_page=15`;
  validateRemoteGitUrl(url);

  const effectiveFetch = options.fetcher ?? fetch;
  const isCustomFetcher = Boolean(options.fetcher && options.fetcher !== fetch);

  if (!isCustomFetcher) {
    try {
      await assertPublicRemoteGitDns(url, options.signal);
    } catch (error) {
      if (options.signal?.aborted) {
        const err = new FutrynError('CANCELLED');
        err.message = 'GitHub plugin search aborted.';
        throw err;
      }
      if (error instanceof FutrynError && error.code === 'POLICY') throw error;
      return {items: [], notice: 'GitHub search unavailable (DNS lookup failed); showing catalog results.'};
    }
  }

  const reqSignal = AbortSignal.any([
    AbortSignal.timeout(GITHUB_SEARCH_TIMEOUT_MS),
    ...(options.signal ? [options.signal] : []),
  ]);

  let response: Response;
  try {
    response = await effectiveFetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: reqSignal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'cosmew-cli',
      },
    });
  } catch {
    if (options.signal?.aborted) {
      const err = new FutrynError('CANCELLED');
      err.message = 'GitHub plugin search aborted.';
      throw err;
    }
    return {items: [], notice: 'GitHub search unavailable (network error); showing catalog results.'};
  }

  if (response.status === 403 || response.status === 429) {
    void response.body?.cancel?.().catch(() => {});
    return {items: [], notice: 'GitHub search rate limit reached; showing catalog results only.'};
  }
  if (!response.ok) {
    void response.body?.cancel?.().catch(() => {});
    return {items: [], notice: `GitHub search returned HTTP ${response.status}; showing catalog results only.`};
  }

  let bodyBytes: Buffer;
  try {
    bodyBytes = await readBoundedResponseBytes(response, MAX_GITHUB_SEARCH_BYTES, reqSignal);
  } catch {
    if (options.signal?.aborted) {
      const err = new FutrynError('CANCELLED');
      err.message = 'GitHub plugin search aborted.';
      throw err;
    }
    return {items: [], notice: 'GitHub search response could not be read; showing catalog results.'};
  }

  let payload: unknown;
  try {
    payload = JSON.parse(bodyBytes.toString('utf8'));
  } catch {
    return {items: [], notice: 'GitHub search returned malformed JSON; showing catalog results.'};
  }

  if (!isPlainObject(payload) || !Array.isArray(payload.items)) {
    return {items: []};
  }

  const results: PluginCatalogItem[] = [];
  for (const rawRepo of payload.items.slice(0, 15)) {
    if (!isPlainObject(rawRepo)) continue;
    const fullName = typeof rawRepo.full_name === 'string' ? rawRepo.full_name.trim() : '';
    if (!fullName || !GITHUB_FULL_NAME_PATTERN.test(fullName) || fullName.includes('..')) continue;
    const [ownerPart, repoPart] = fullName.split('/') as [string, string];
    const ownerObj = isPlainObject(rawRepo.owner) ? rawRepo.owner : undefined;
    const author = sanitizeOneLine(ownerObj?.login ?? ownerPart, 80) || ownerPart;
    const homepage = sanitizeHttpsUrl(rawRepo.html_url);
    const description = sanitizeOneLine(rawRepo.description, 300) || `GitHub repository ${fullName}`;
    const rawTopics = Array.isArray(rawRepo.topics) ? rawRepo.topics : [];
    const tags = rawTopics
      .filter((t): t is string => typeof t === 'string')
      .map(t => sanitizeOneLine(t, 40))
      .filter(Boolean)
      .slice(0, 8);
    results.push({
      id: fullName.toLowerCase(),
      name: normalizeGithubRepoPluginName(repoPart),
      displayName: fullName,
      description,
      category: 'community',
      author,
      ...(homepage ? {homepage} : {}),
      ...(tags.length > 0 ? {tags} : {}),
      sourceKind: 'github',
      installSpec: fullName,
      sourceSummary: `github:${fullName}`,
      tested: false,
    });
  }

  return {items: results};
}
