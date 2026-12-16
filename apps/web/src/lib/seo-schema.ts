import commands from '../data/commands.json';
import {DOCS_SIDEBAR} from './sidebar';
import {
  GITHUB_REPO_URL,
  INSTALL_METHODS,
  NPM_PACKAGE_URL,
  PUBLIC_BUILTIN_TOOLS_COUNT,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_HOOK_EVENTS_COUNT,
  PUBLIC_IPC_PROTOCOL_VERSION,
  PUBLIC_RELEASE_VERSION,
  PUBLIC_SQLITE_SCHEMA_VERSION,
  getLocaleHref,
  normalizeBasePath,
  normalizeSiteUrl,
  withBase,
  type Locale,
} from './site-config';
import {TOOL_REFERENCE} from './tool-reference';

/** Single question-answer entry used to emit Schema.org FAQPage nodes. */
export interface FaqEntry {
  readonly question: string;
  readonly answer: string;
}

/** Localized URL entry used to render bilingual XML sitemaps with hreflang alternates. */
export interface SitemapEntry {
  readonly loc: string;
  readonly enHref: string;
  readonly viHref: string;
  readonly priority: string;
  readonly changefreq: 'weekly' | 'monthly';
}

/** Input parameters for generating the landing page JSON-LD `@graph`. */
export interface LandingJsonLdInput {
  readonly locale: Locale;
  readonly siteUrl: string;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly description: string;
  readonly imageUrl: string;
  readonly faqs: readonly FaqEntry[];
  readonly featureList?: readonly string[];
}

/** Input parameters for generating a documentation article JSON-LD `@graph`. */
export interface DocsArticleJsonLdInput {
  readonly locale: Locale;
  readonly siteUrl: string;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly description: string;
  readonly imageUrl: string;
  readonly pathname: string;
  readonly basePath?: string;
}

const DEFAULT_FEATURE_LIST: readonly string[] = [
  `${PUBLIC_BUILTIN_TOOLS_COUNT} built-in tools including multi-account generate_image, LSP navigation, and checkpoints`,
  'Explicit permission modes (default, acceptEdits, plan, bypassPermissions) and OS sandboxing',
  'Direct multi-provider APIs and custom OpenAI-compatible gateways with OS keyring secret storage',
  `User-scoped MCP servers, skills, SHA-256 verified plugins, subagents, and ${PUBLIC_HOOK_EVENTS_COUNT} lifecycle hooks`,
];

const START_SECTION_LABELS = new Set(['Start', 'Getting Started', 'Overview']);
const XML_ENTITIES: Record<string, string> = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'};

const toAbsoluteUrl = (siteUrl: string, path: string, basePath = ''): string =>
  new URL(withBase(path, basePath), normalizeSiteUrl(siteUrl)).href;

const toLocalizedAbsoluteUrl = (siteUrl: string, locale: Locale, path: string, basePath = ''): string =>
  new URL(getLocaleHref(locale, path, basePath), normalizeSiteUrl(siteUrl)).href;

const ensureDocPath = (slug: string): string => `/${slug.trim().replace(/^\/+|\/+$/g, '')}/`;

const escapeXml = (value: string): string => value.replace(/[&<>"']/g, ch => XML_ENTITIES[ch] ?? ch);

function inferLandingBasePath(canonicalUrl: string, locale: Locale): string {
  try {
    const pathname = new URL(canonicalUrl).pathname;
    return normalizeBasePath(locale === 'vi' ? pathname.replace(/\/vi\/?$/, '') : pathname);
  } catch {
    return '';
  }
}

const serializeJsonLd = (payload: Record<string, unknown>): string =>
  JSON.stringify(payload).replaceAll('</', '<\\/').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

function siteGraphIds(siteUrl: string, basePath: string) {
  const rootUrl = toAbsoluteUrl(siteUrl, '/', basePath);
  return {
    rootUrl,
    orgId: `${rootUrl}#organization`,
    websiteId: `${rootUrl}#website`,
    softwareId: `${rootUrl}#software`,
  };
}

function buildBreadcrumbNode(id: string, crumbs: ReadonlyArray<readonly [string, string]>): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    '@id': id,
    itemListElement: crumbs.map(([name, item], index) => ({'@type': 'ListItem', position: index + 1, name, item})),
  };
}

function formatSidebarDocs(siteUrl: string, locale: Locale, basePath: string): string[] {
  return DOCS_SIDEBAR.flatMap(section => [
    `### ${locale === 'vi' ? section.translations.vi : section.label}`,
    ...section.items.map(item => {
      const label = locale === 'vi' ? item.translations.vi : item.label;
      return `- [${label}](${toLocalizedAbsoluteUrl(siteUrl, locale, ensureDocPath(item.slug), basePath)})`;
    }),
  ]);
}

/** Builds the landing page Schema.org `@graph` JSON-LD (Organization, WebSite, SoftwareApplication, BreadcrumbList, optional FAQPage). */
export function buildLandingJsonLd(input: LandingJsonLdInput): string {
  const basePath = inferLandingBasePath(input.canonicalUrl, input.locale);
  const {rootUrl, orgId, websiteId, softwareId} = siteGraphIds(input.siteUrl, basePath);
  const logoUrl = toAbsoluteUrl(input.siteUrl, '/icon-512.png', basePath);
  const docsOverviewUrl = toLocalizedAbsoluteUrl(input.siteUrl, input.locale, '/docs/overview/', basePath);
  const featureList =
    input.featureList === undefined
      ? [...DEFAULT_FEATURE_LIST]
      : input.featureList.filter(item => item.trim().length > 0);
  const validFaqs = input.faqs.filter(entry => entry.question.trim().length > 0 && entry.answer.trim().length > 0);

  const graph: Record<string, unknown>[] = [
    {
      '@type': 'Organization',
      '@id': orgId,
      name: 'Cosmew',
      url: rootUrl,
      logo: {'@type': 'ImageObject', url: logoUrl, width: 512, height: 512},
      sameAs: [GITHUB_REPO_URL, NPM_PACKAGE_URL],
    },
    {
      '@type': 'WebSite',
      '@id': websiteId,
      name: 'Cosmew',
      url: rootUrl,
      inLanguage: input.locale,
      publisher: {'@id': orgId},
      potentialAction: {
        '@type': 'SearchAction',
        target: {'@type': 'EntryPoint', urlTemplate: `${docsOverviewUrl}?search={search_term_string}`},
        'query-input': 'required name=search_term_string',
      },
    },
    {
      '@type': 'SoftwareApplication',
      '@id': softwareId,
      name: 'Cosmew',
      headline: input.title,
      description: input.description,
      url: input.canonicalUrl,
      applicationCategory: 'DeveloperApplication',
      applicationSubCategory: 'AI Coding Agent CLI',
      operatingSystem: 'macOS, Linux, Windows',
      softwareVersion: PUBLIC_RELEASE_VERSION,
      license: `${GITHUB_REPO_URL}/blob/main/LICENSE`,
      codeRepository: GITHUB_REPO_URL,
      downloadUrl: NPM_PACKAGE_URL,
      image: input.imageUrl,
      screenshot: input.imageUrl,
      inLanguage: input.locale,
      publisher: {'@id': orgId},
      offers: {'@type': 'Offer', price: '0', priceCurrency: 'USD'},
      ...(featureList.length > 0 ? {featureList} : {}),
    },
    buildBreadcrumbNode(`${input.canonicalUrl}#breadcrumb`, [
      [input.locale === 'vi' ? 'Trang chủ' : 'Home', input.canonicalUrl],
    ]),
  ];

  if (validFaqs.length > 0) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${input.canonicalUrl}#faq`,
      inLanguage: input.locale,
      mainEntity: validFaqs.map(entry => ({
        '@type': 'Question',
        name: entry.question,
        acceptedAnswer: {'@type': 'Answer', text: entry.answer},
      })),
    });
  }

  return serializeJsonLd({'@context': 'https://schema.org', '@graph': graph});
}

/** Builds the documentation article Schema.org `@graph` JSON-LD (TechArticle + 3-level BreadcrumbList). */
export function buildDocsArticleJsonLd(input: DocsArticleJsonLdInput): string {
  const basePath = normalizeBasePath(input.basePath);
  const {orgId, websiteId} = siteGraphIds(input.siteUrl, basePath);
  const homeUrl = toLocalizedAbsoluteUrl(input.siteUrl, input.locale, '/', basePath);
  const docsUrl = toLocalizedAbsoluteUrl(input.siteUrl, input.locale, '/docs/overview/', basePath);
  const pageUrl =
    input.canonicalUrl.trim() || toLocalizedAbsoluteUrl(input.siteUrl, input.locale, input.pathname, basePath);

  const graph: Record<string, unknown>[] = [
    {
      '@type': 'TechArticle',
      '@id': `${pageUrl}#article`,
      headline: input.title,
      description: input.description,
      url: pageUrl,
      image: input.imageUrl,
      inLanguage: input.locale,
      author: {'@id': orgId},
      publisher: {'@id': orgId},
      isPartOf: {'@id': websiteId},
      mainEntityOfPage: {'@type': 'WebPage', '@id': pageUrl},
      about: 'Cosmew CLI Coding Agent',
    },
    buildBreadcrumbNode(`${pageUrl}#breadcrumb`, [
      [input.locale === 'vi' ? 'Trang chủ' : 'Home', homeUrl],
      [input.locale === 'vi' ? 'Tài liệu' : 'Docs', docsUrl],
      [input.title, pageUrl],
    ]),
  ];

  return serializeJsonLd({'@context': 'https://schema.org', '@graph': graph});
}

/** Builds bilingual sitemap entries for EN/VI landing pages and every slug in `DOCS_SIDEBAR`. */
export function buildSitemapEntries(siteUrl: string, basePath = ''): readonly SitemapEntry[] {
  const base = normalizeBasePath(basePath);
  const enHome = toLocalizedAbsoluteUrl(siteUrl, 'en', '/', base);
  const viHome = toLocalizedAbsoluteUrl(siteUrl, 'vi', '/', base);
  const entries: SitemapEntry[] = [
    {loc: enHome, enHref: enHome, viHref: viHome, priority: '1.0', changefreq: 'weekly'},
    {loc: viHome, enHref: enHome, viHref: viHome, priority: '1.0', changefreq: 'weekly'},
  ];

  for (const section of DOCS_SIDEBAR) {
    const isStartGroup = START_SECTION_LABELS.has(section.label);
    const priority = isStartGroup ? '0.85' : '0.75';
    const changefreq: SitemapEntry['changefreq'] = isStartGroup ? 'weekly' : 'monthly';
    for (const item of section.items) {
      const docPath = ensureDocPath(item.slug);
      const enHref = toLocalizedAbsoluteUrl(siteUrl, 'en', docPath, base);
      const viHref = toLocalizedAbsoluteUrl(siteUrl, 'vi', docPath, base);
      entries.push(
        {loc: enHref, enHref, viHref, priority, changefreq},
        {loc: viHref, enHref, viHref, priority, changefreq},
      );
    }
  }

  return entries;
}

/** Renders a standards-compliant XML sitemap with `xhtml:link` hreflang alternates. */
export function renderSitemapXml(entries: readonly SitemapEntry[]): string {
  const urls = entries.map(entry => {
    const loc = escapeXml(entry.loc);
    const enHref = escapeXml(entry.enHref);
    const viHref = escapeXml(entry.viHref);
    return `  <url>
    <loc>${loc}</loc>
    <changefreq>${escapeXml(entry.changefreq)}</changefreq>
    <priority>${escapeXml(entry.priority)}</priority>
    <xhtml:link rel="alternate" hreflang="en" href="${enHref}"/>
    <xhtml:link rel="alternate" hreflang="vi" href="${viHref}"/>
    <xhtml:link rel="alternate" hreflang="x-default" href="${enHref}"/>
  </url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`;
}

/** Renders the root XML sitemap index referencing `sitemap.xml` with optional `basePath`. */
export function renderSitemapIndexXml(siteUrl: string, basePath = ''): string {
  const sitemapHref = escapeXml(toAbsoluteUrl(siteUrl, '/sitemap.xml', basePath));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <sitemap>\n    <loc>${sitemapHref}</loc>\n  </sitemap>\n</sitemapindex>\n`;
}

/** Renders the Markdown `/llms.txt` index with Cosmew capabilities, install methods, tools, commands, and EN/VI docs. */
export function renderLlmsTxt(siteUrl: string, basePath = ''): string {
  const base = normalizeBasePath(basePath);
  const enHome = toLocalizedAbsoluteUrl(siteUrl, 'en', '/', base);
  const viHome = toLocalizedAbsoluteUrl(siteUrl, 'vi', '/', base);
  const sitemapIndex = toAbsoluteUrl(siteUrl, '/sitemap-index.xml', base);
  const toolNames = TOOL_REFERENCE.map(tool => tool[0]).join(', ');
  const keyCommands = ['/permissions', '/sandbox', '/model', '/image-model', '/login', '/mcp', '/hooks', '/extensions']
    .filter(name => commands.some(entry => entry.command === name))
    .join(', ');

  return [
    '# Cosmew',
    '',
    `> Open-source TypeScript & Bun coding agent harness right in your terminal (v${PUBLIC_RELEASE_VERSION}, Contract ${PUBLIC_CONTRACT_VERSION}, SQLite schema v${PUBLIC_SQLITE_SCHEMA_VERSION}, Remote IPC v${PUBLIC_IPC_PROTOCOL_VERSION}).`,
    '',
    '## Overview',
    '',
    '- **Direct Provider APIs**: Connects directly to OpenAI, Anthropic, Google Gemini, xAI, OpenRouter, Amazon Bedrock, Google Vertex AI, Azure OpenAI, DeepSeek, Ollama, and custom gateways in `~/.cosmew/config.toml` (such as 9Router, LiteLLM, or vLLM) without wrapping external agent CLIs.',
    '- **Permissions & OS Sandbox**: Four modes (`default`, `acceptEdits`, `plan`, `bypassPermissions`), SHA-256 repository settings trust, mandatory `ToolDispatcher` pipeline, and optional OS sandboxing via macOS Seatbelt or Linux bubblewrap (`sandbox.enabled` defaults to off; toggle via `/sandbox`).',
    '- **Multi-Account Image Generation**: Built-in `generate_image` tool with deterministic 4-tier candidate ranking across signed-in accounts (Google Gemini/Vertex, OpenAI/Azure, OpenRouter & OpenAI-compatible gateways like 9Router, xAI), managed via `/image-model` (or `/imgmodel` / `cosmew models image`), fail-explicit by default with magic-byte verification and atomic writes.',
    `- **Built-in Tools (${PUBLIC_BUILTIN_TOOLS_COUNT})**: ${toolNames}.`,
    `- **Extensibility & Automation**: ${PUBLIC_HOOK_EVENTS_COUNT} lifecycle hooks, ${commands.length} slash commands (including ${keyCommands}), user-scoped \`~/.cosmew/mcp.json\` with deferred \`tool_search\` & \`mcp_resource\`, skills, SHA-256 verified plugins, subagents, headless \`cosmew exec\`, ACP, and \`cosmew web\`.`,
    '',
    '## Installation',
    '',
    ...INSTALL_METHODS.map(method => `- **${method.label}**: \`${method.command}\``),
    '',
    '## Documentation (English)',
    '',
    `- [Home](${enHome})`,
    ...formatSidebarDocs(siteUrl, 'en', base),
    '',
    '## Documentation (Vietnamese / Tiếng Việt)',
    '',
    `- [Trang chủ](${viHome})`,
    ...formatSidebarDocs(siteUrl, 'vi', base),
    '',
    '## Links',
    '',
    `- Website: ${enHome}`,
    `- Vietnamese: ${viHome}`,
    `- Sitemap: ${sitemapIndex}`,
    `- GitHub: ${GITHUB_REPO_URL}`,
    `- npm: ${NPM_PACKAGE_URL}`,
    '',
  ].join('\n');
}
