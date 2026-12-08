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
import {FutrynError, PLUGIN_ID_PATTERN, type PluginCatalogItem, type PluginMarketplaceView} from '@cosmew/contracts';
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
} from './plugin-remote';

export const OFFICIAL_CLAUDE_MARKETPLACE_REPO = 'anthropics/claude-plugins-official';
export const OFFICIAL_CLAUDE_MARKETPLACE_NAME = 'claude-plugins-official';
export const OFFICIAL_CLAUDE_MARKETPLACE_URL = `https://github.com/${OFFICIAL_CLAUDE_MARKETPLACE_REPO}.git`;

const FAST_FETCH_TIMEOUT_MS = 10_000;
const GITHUB_SEARCH_TIMEOUT_MS = 8_000;
const MAX_GITHUB_SEARCH_BYTES = 512 * 1024;
const OFFICIAL_MEMORY_TTL_MS = 10 * 60 * 1000;
const OFFICIAL_DISK_TTL_MS = 60 * 60 * 1000;
const OFFICIAL_CACHE_FILENAME = '.official-catalog-cache.json';

const GITHUB_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/;
const GITHUB_FULL_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const FAST_MANIFEST_CANDIDATES: ReadonlyArray<{rel: string; format: 'cosmew' | 'claude' | 'codex'}> = [
  {rel: '.claude-plugin/marketplace.json', format: 'claude'},
  {rel: '.cosmew-plugin/marketplace.json', format: 'cosmew'},
  {rel: '.agents/plugins/marketplace.json', format: 'codex'},
  {rel: 'marketplace.json', format: 'cosmew'},
];

export const CURATED_PLUGINS: readonly PluginCatalogItem[] = [
  // Apps & MCP Integrations (12)
  {
    id: 'github',
    name: 'github',
    displayName: 'GitHub',
    description: 'Manage pull requests, issues, repositories, and GitHub Actions via official MCP tools and skills.',
    category: 'integrations',
    author: 'GitHub',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['git', 'github', 'pr', 'issues', 'code'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `github@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'figma',
    name: 'figma',
    displayName: 'Figma',
    description: 'Inspect Figma frames, design tokens, and components to translate designs directly into code.',
    category: 'design',
    author: 'Figma',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['design', 'ui', 'figma', 'tokens', 'frames'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `figma@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'linear',
    name: 'linear',
    displayName: 'Linear',
    description: 'Search, create, and update Linear issues, cycles, and project roadmaps from your workspace.',
    category: 'integrations',
    author: 'Linear',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['issues', 'linear', 'tracking', 'project'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `linear@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'notion',
    name: 'notion',
    displayName: 'Notion',
    description: 'Query and update Notion pages, databases, and team documentation through MCP.',
    category: 'integrations',
    author: 'Notion',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['docs', 'wiki', 'notion', 'knowledge'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `notion@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'supabase',
    name: 'supabase',
    displayName: 'Supabase',
    description: 'Inspect Postgres schemas, run migrations, manage edge functions, and query Supabase projects.',
    category: 'database',
    author: 'Supabase',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['postgres', 'sql', 'database', 'supabase', 'auth'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `supabase@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'vercel',
    name: 'vercel',
    displayName: 'Vercel',
    description: 'Inspect Vercel deployments, build logs, preview URLs, and project environment settings.',
    category: 'deployment',
    author: 'Vercel',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['deploy', 'vercel', 'nextjs', 'hosting', 'preview'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `vercel@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'cloudflare',
    name: 'cloudflare',
    displayName: 'Cloudflare',
    description: 'Build and troubleshoot Cloudflare Workers, KV, D1, R2, and edge routing configurations.',
    category: 'deployment',
    author: 'Cloudflare',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['workers', 'edge', 'cloudflare', 'dns', 'kv'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `cloudflare@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'sentry',
    name: 'sentry',
    displayName: 'Sentry',
    description: 'Investigate production exceptions, stack traces, performance issues, and release health in Sentry.',
    category: 'monitoring',
    author: 'Sentry',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['errors', 'sentry', 'observability', 'traces', 'monitoring'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `sentry@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'context7',
    name: 'context7',
    displayName: 'Context7',
    description: 'Fetch up-to-date, version-specific library documentation and API references via Context7 MCP.',
    category: 'apps',
    author: 'Upstash',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['docs', 'libraries', 'context7', 'reference'],
    provides: ['MCP'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `context7@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'playwright',
    name: 'playwright',
    displayName: 'Playwright',
    description: 'Automate browsers, inspect rendered DOM trees, take screenshots, and verify end-to-end web flows.',
    category: 'apps',
    author: 'Microsoft',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['browser', 'e2e', 'playwright', 'testing', 'automation'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `playwright@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'slack',
    name: 'slack',
    displayName: 'Slack',
    description: 'Search channels, read engineering threads, and post team updates via Slack MCP.',
    category: 'integrations',
    author: 'Slack',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['chat', 'slack', 'messaging', 'team'],
    provides: ['MCP'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `slack@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'stripe',
    name: 'stripe',
    displayName: 'Stripe',
    description: 'Inspect Stripe API objects, billing workflows, webhooks, and payment integration docs.',
    category: 'integrations',
    author: 'Stripe',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['payments', 'billing', 'stripe', 'webhooks'],
    provides: ['MCP', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `stripe@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },

  // Dev & Workflows (6)
  {
    id: 'frontend-design',
    name: 'frontend-design',
    displayName: 'Frontend Design',
    description: 'High-craft frontend UI design patterns, layout systems, and visual polish skills.',
    category: 'development',
    author: 'Anthropic',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['frontend', 'ui', 'css', 'design', 'web'],
    provides: ['Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `frontend-design@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'code-review',
    name: 'code-review',
    displayName: 'Code Review',
    description: 'Structured multi-pass code review commands and specialized reviewer subagents.',
    category: 'development',
    author: 'Anthropic',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['review', 'pr', 'quality', 'code'],
    provides: ['Commands', 'Agents'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `code-review@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'feature-dev',
    name: 'feature-dev',
    displayName: 'Feature Dev',
    description: 'End-to-end feature development workflow with codebase exploration, architecture, and review agents.',
    category: 'development',
    author: 'Anthropic',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['architecture', 'planning', 'workflow', 'feature'],
    provides: ['Commands', 'Agents'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `feature-dev@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'commit-commands',
    name: 'commit-commands',
    displayName: 'Commit Commands',
    description: 'Streamlined git commit, push, and pull request slash commands for daily development.',
    category: 'productivity',
    author: 'Anthropic',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['git', 'commit', 'pr', 'workflow'],
    provides: ['Commands'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `commit-commands@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'security-guidance',
    name: 'security-guidance',
    displayName: 'Security Guidance',
    description: 'Proactive security guardrails and hooks that catch unsafe code patterns before edits land.',
    category: 'security',
    author: 'Anthropic',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['security', 'owasp', 'audit', 'hooks'],
    provides: ['Hooks', 'Skills'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `security-guidance@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
  {
    id: 'pr-review-toolkit',
    name: 'pr-review-toolkit',
    displayName: 'PR Review Toolkit',
    description: 'Comprehensive pull request review suite covering test coverage, error handling, types, and diffs.',
    category: 'development',
    author: 'Anthropic',
    homepage: 'https://github.com/anthropics/claude-plugins-official',
    tags: ['pr', 'review', 'tests', 'types', 'quality'],
    provides: ['Agents', 'Commands'],
    sourceKind: 'curated',
    marketplace: OFFICIAL_CLAUDE_MARKETPLACE_NAME,
    installSpec: `pr-review-toolkit@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
    sourceSummary: OFFICIAL_CLAUDE_MARKETPLACE_REPO,
    tested: false,
  },
] as const;

interface OfficialCatalogCacheEntry {
  fetchedAt: number;
  catalog: ParsedMarketplaceCatalog;
}

const officialCatalogMemoryCache = new Map<string, OfficialCatalogCacheEntry>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

function formatProvidesLabel(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === 'mcp') return 'MCP';
  if (lower === 'lsp') return 'LSP';
  if (lower === 'skills') return 'Skills';
  if (lower === 'commands') return 'Commands';
  if (lower === 'agents') return 'Agents';
  if (lower === 'hooks') return 'Hooks';
  return raw.trim();
}

function normalizeProvidesList(list: readonly string[] | undefined): string[] | undefined {
  if (!list || list.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const formatted = formatProvidesLabel(item);
    if (!formatted) continue;
    const key = formatted.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(formatted);
  }
  return out.length > 0 ? out : undefined;
}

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

async function loadOfficialMarketplaceCatalogSoft(options: {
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

async function searchGithubPluginRepositories(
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

function mergeCatalogItem(existing: PluginCatalogItem, incoming: PluginCatalogItem): PluginCatalogItem {
  return {
    ...existing,
    displayName: existing.displayName ?? incoming.displayName,
    description: existing.description || incoming.description,
    category: existing.category ?? incoming.category,
    author: existing.author ?? incoming.author,
    version: existing.version ?? incoming.version,
    homepage: existing.homepage ?? incoming.homepage,
    tags: existing.tags?.length ? existing.tags : incoming.tags,
    provides: existing.provides?.length ? existing.provides : incoming.provides,
  };
}

function matchesSearchQuery(item: PluginCatalogItem, queryLower: string, tokens: readonly string[]): boolean {
  if (!queryLower) return true;
  const haystack = [
    item.name,
    item.displayName ?? '',
    item.description,
    item.category ?? '',
    item.author ?? '',
    item.marketplace ?? '',
    ...(item.tags ?? []),
    ...(item.provides ?? []),
  ]
    .join(' ')
    .toLowerCase();
  if (haystack.includes(queryLower)) return true;
  return tokens.every(token => haystack.includes(token));
}

function scoreCatalogItem(
  item: PluginCatalogItem,
  queryLower: string,
  curatedRank: ReadonlyMap<string, number>,
): number {
  const curatedIdx = curatedRank.get(item.name.toLowerCase());
  const isCurated = curatedIdx !== undefined;

  if (!queryLower) {
    if (isCurated) return 10_000 - curatedIdx;
    return item.sourceKind === 'marketplace' ? 500 : 100;
  }

  let score = 0;
  const nameLower = item.name.toLowerCase();
  const displayLower = (item.displayName ?? '').toLowerCase();
  const descLower = item.description.toLowerCase();
  const catLower = (item.category ?? '').toLowerCase();
  const tagsLower = (item.tags ?? []).map(t => t.toLowerCase());

  if (nameLower === queryLower || displayLower === queryLower) score += 120;
  else if (nameLower.startsWith(queryLower) || displayLower.startsWith(queryLower)) score += 70;
  else if (nameLower.includes(queryLower) || displayLower.includes(queryLower)) score += 45;

  if (tagsLower.some(t => t === queryLower || t.includes(queryLower)) || catLower.includes(queryLower)) {
    score += 25;
  }
  if (descLower.includes(queryLower)) score += 10;
  if (isCurated) score += 30 - Math.min(curatedIdx, 20) * 0.5;
  return score;
}

/**
 * Searches and deduplicates plugins across registered marketplaces, the official Claude marketplace
 * (soft-fetched with memory + disk cache and offline graceful fallback), the curated catalog,
 * and optionally public GitHub repositories tagged as plugins.
 */
export async function searchPluginCatalog(options: {
  query: string;
  category?: string;
  marketplace?: string;
  includeGitHub?: boolean;
  registeredMarketplaces: readonly PluginMarketplaceView[];
  installedIds: ReadonlySet<string>;
  cacheDir: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{entries: PluginCatalogItem[]; notices: string[]}> {
  const notices: string[] = [];
  const merged = new Map<string, PluginCatalogItem>();
  const curatedRank = new Map<string, number>();
  CURATED_PLUGINS.forEach((item, idx) => curatedRank.set(item.name.toLowerCase(), idx));

  const putItem = (item: PluginCatalogItem) => {
    const key = item.marketplace
      ? `${item.marketplace.toLowerCase()}::${item.name.toLowerCase()}`
      : `id::${item.id.toLowerCase()}`;
    const existing = merged.get(key);
    if (existing) {
      merged.set(key, mergeCatalogItem(existing, item));
    } else {
      merged.set(key, {...item});
    }
  };

  // 1. Registered marketplaces
  const registeredNames = new Set<string>();
  for (const mkt of options.registeredMarketplaces) {
    registeredNames.add(mkt.name.toLowerCase());
    for (const entry of mkt.plugins) {
      const provides = normalizeProvidesList(entry.provides);
      putItem({
        id: entry.name,
        name: entry.name,
        ...(entry.displayName ? {displayName: entry.displayName} : {}),
        description: entry.description,
        ...(entry.category ? {category: entry.category} : {}),
        ...(entry.author ? {author: entry.author} : {}),
        ...(entry.version ? {version: entry.version} : {}),
        ...(entry.homepage ? {homepage: entry.homepage} : {}),
        ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
        ...(provides ? {provides} : {}),
        sourceKind: 'marketplace',
        marketplace: mkt.name,
        installSpec: `${entry.name}@${mkt.name}`,
        sourceSummary: entry.sourceSummary,
        tested: false,
      });
    }
  }

  // 2. Soft auto-fetch of `anthropics/claude-plugins-official` when not already registered
  const mktFilter = options.marketplace?.trim().toLowerCase();
  const shouldFetchOfficial =
    !registeredNames.has(OFFICIAL_CLAUDE_MARKETPLACE_NAME) &&
    (!mktFilter || mktFilter === OFFICIAL_CLAUDE_MARKETPLACE_NAME);

  if (shouldFetchOfficial) {
    const official = await loadOfficialMarketplaceCatalogSoft({
      cacheDir: options.cacheDir,
      fetcher: options.fetcher,
      signal: options.signal,
    });
    if (official.notice) notices.push(official.notice);
    if (official.catalog) {
      const officialName = official.catalog.name || OFFICIAL_CLAUDE_MARKETPLACE_NAME;
      for (const entry of official.catalog.plugins) {
        const provides = normalizeProvidesList(entry.provides);
        putItem({
          id: entry.name,
          name: entry.name,
          ...(entry.displayName ? {displayName: entry.displayName} : {}),
          description: entry.description,
          ...(entry.category ? {category: entry.category} : {}),
          ...(entry.author ? {author: entry.author} : {}),
          ...(entry.version ? {version: entry.version} : {}),
          ...(entry.homepage ? {homepage: entry.homepage} : {}),
          ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
          ...(provides ? {provides} : {}),
          sourceKind: 'marketplace',
          marketplace: officialName,
          installSpec: `${entry.name}@${OFFICIAL_CLAUDE_MARKETPLACE_REPO}`,
          sourceSummary: entry.sourceSummary || OFFICIAL_CLAUDE_MARKETPLACE_REPO,
          tested: false,
        });
      }
    }
  }

  // 3. Curated catalog (always enriches matching official entries & provides offline fallback)
  for (const curated of CURATED_PLUGINS) {
    putItem(curated);
  }

  // 4. Optional live GitHub repository search (metadata only, never executed)
  const trimmedQuery = options.query.trim();
  if (options.includeGitHub === true && trimmedQuery.length >= 2 && !mktFilter) {
    const gh = await searchGithubPluginRepositories(trimmedQuery, {
      fetcher: options.fetcher,
      signal: options.signal,
    });
    if (gh.notice) notices.push(gh.notice);
    for (const item of gh.items) {
      const alreadyExists = [...merged.values()].some(
        existing =>
          existing.id.toLowerCase() === item.id.toLowerCase() ||
          existing.installSpec.toLowerCase() === item.installSpec.toLowerCase(),
      );
      if (!alreadyExists) {
        putItem(item);
      }
    }
  }

  // Filter, tag installed status, and rank
  const queryLower = trimmedQuery.toLowerCase();
  const queryTokens = queryLower ? queryLower.split(/\s+/).filter(Boolean) : [];
  const catFilter = options.category?.trim().toLowerCase();

  const filtered: PluginCatalogItem[] = [];
  for (const item of merged.values()) {
    if (mktFilter && (item.marketplace ?? '').toLowerCase() !== mktFilter) continue;
    if (catFilter && catFilter !== 'all' && (item.category ?? '').toLowerCase() !== catFilter) continue;
    if (!matchesSearchQuery(item, queryLower, queryTokens)) continue;
    filtered.push({
      ...item,
      installed: options.installedIds.has(item.name) || options.installedIds.has(item.id),
    });
  }

  filtered.sort((a, b) => {
    const scoreDiff = scoreCatalogItem(b, queryLower, curatedRank) - scoreCatalogItem(a, queryLower, curatedRank);
    if (scoreDiff !== 0) return scoreDiff;
    return a.name.localeCompare(b.name);
  });

  return {entries: filtered, notices};
}
