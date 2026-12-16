import {describe, expect, test} from 'bun:test';
import {
  buildDocsArticleJsonLd,
  buildLandingJsonLd,
  buildSitemapEntries,
  renderLlmsTxt,
  renderSitemapIndexXml,
  renderSitemapXml,
} from './seo-schema';
import {DOCS_SIDEBAR} from './sidebar';
import {
  DEFAULT_SITE_URL,
  GITHUB_REPO_URL,
  NPM_PACKAGE_URL,
  PUBLIC_BUILTIN_TOOLS_COUNT,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_HOOK_EVENTS_COUNT,
  PUBLIC_RELEASE_VERSION,
} from './site-config';

interface JsonLdGraph {
  '@context': string;
  '@graph': Array<Record<string, unknown>>;
}

function parseGraph(raw: string): JsonLdGraph {
  return JSON.parse(raw) as JsonLdGraph;
}

describe('buildLandingJsonLd', () => {
  test('emits all 5 @graph nodes for English and Vietnamese landing pages with FAQs', () => {
    const raw = buildLandingJsonLd({
      locale: 'en',
      siteUrl: DEFAULT_SITE_URL,
      canonicalUrl: `${DEFAULT_SITE_URL}/`,
      title: 'Cosmew — Open-source AI coding agent CLI',
      description: 'TypeScript & Bun coding agent harness in your terminal.',
      imageUrl: `${DEFAULT_SITE_URL}/social.png`,
      faqs: [
        {question: 'Is Cosmew open source?', answer: 'Yes, MIT licensed.'},
        {question: 'Does it support MCP?', answer: 'Yes, via ~/.cosmew/mcp.json.'},
      ],
      featureList: ['30 built-in tools', 'OS sandbox support'],
    });

    const parsed = parseGraph(raw);
    expect(parsed['@context']).toBe('https://schema.org');
    expect(parsed['@graph']).toHaveLength(5);

    const types = parsed['@graph'].map(node => node['@type']);
    expect(types).toEqual(['Organization', 'WebSite', 'SoftwareApplication', 'BreadcrumbList', 'FAQPage']);

    const org = parsed['@graph'][0]!;
    expect(org['@id']).toBe(`${DEFAULT_SITE_URL}/#organization`);
    expect(org.name).toBe('Cosmew');
    expect(org.sameAs).toEqual([GITHUB_REPO_URL, NPM_PACKAGE_URL]);

    const website = parsed['@graph'][1]!;
    expect(website['@id']).toBe(`${DEFAULT_SITE_URL}/#website`);
    const searchAction = website.potentialAction as Record<string, unknown>;
    const target = searchAction.target as Record<string, unknown>;
    expect(searchAction['@type']).toBe('SearchAction');
    expect(target.urlTemplate).toBe(`${DEFAULT_SITE_URL}/docs/overview/?search={search_term_string}`);

    const software = parsed['@graph'][2]!;
    expect(software.applicationCategory).toBe('DeveloperApplication');
    expect(software.applicationSubCategory).toBe('AI Coding Agent CLI');
    expect(software.operatingSystem).toBe('macOS, Linux, Windows');
    expect(software.softwareVersion).toBe(PUBLIC_RELEASE_VERSION);
    expect(software.codeRepository).toBe(GITHUB_REPO_URL);
    expect(software.downloadUrl).toBe(NPM_PACKAGE_URL);
    expect(software.offers).toEqual({'@type': 'Offer', price: '0', priceCurrency: 'USD'});
    expect(software.featureList).toEqual(['30 built-in tools', 'OS sandbox support']);

    const faq = parsed['@graph'][4]!;
    const questions = faq.mainEntity as Array<Record<string, unknown>>;
    expect(questions).toHaveLength(2);
    expect(questions[0]?.['@type']).toBe('Question');
    expect(questions[0]?.name).toBe('Is Cosmew open source?');
    expect(questions[0]?.acceptedAnswer).toEqual({'@type': 'Answer', text: 'Yes, MIT licensed.'});
  });

  test('omits FAQPage when faqs array is empty and supports Vietnamese subpath deploys', () => {
    const raw = buildLandingJsonLd({
      locale: 'vi',
      siteUrl: DEFAULT_SITE_URL,
      canonicalUrl: `${DEFAULT_SITE_URL}/cosmew/vi/`,
      title: 'Cosmew Tiếng Việt',
      description: 'Trợ lý lập trình AI mã nguồn mở ngay trong terminal.',
      imageUrl: `${DEFAULT_SITE_URL}/cosmew/social.png`,
      faqs: [],
    });

    const parsed = parseGraph(raw);
    expect(parsed['@graph']).toHaveLength(4);
    expect(parsed['@graph'].some(node => node['@type'] === 'FAQPage')).toBe(false);

    const org = parsed['@graph'][0]!;
    expect(org['@id']).toBe(`${DEFAULT_SITE_URL}/cosmew/#organization`);

    const website = parsed['@graph'][1]!;
    const target = (website.potentialAction as Record<string, unknown>).target as Record<string, unknown>;
    expect(target.urlTemplate).toBe(`${DEFAULT_SITE_URL}/cosmew/vi/docs/overview/?search={search_term_string}`);

    const breadcrumb = parsed['@graph'][3]!;
    const items = breadcrumb.itemListElement as Array<Record<string, unknown>>;
    expect(items[0]?.name).toBe('Trang chủ');
    expect(items[0]?.item).toBe(`${DEFAULT_SITE_URL}/cosmew/vi/`);
  });

  test('safely escapes closing script tags so inline JSON-LD cannot break HTML', () => {
    const raw = buildLandingJsonLd({
      locale: 'en',
      siteUrl: DEFAULT_SITE_URL,
      canonicalUrl: `${DEFAULT_SITE_URL}/`,
      title: 'Cosmew </script><script>alert(1)</script>',
      description: 'Safe </script> escaping test',
      imageUrl: `${DEFAULT_SITE_URL}/social.png`,
      faqs: [{question: 'Can </script> break JSON-LD?', answer: 'Never: </script> is escaped.'}],
    });

    expect(raw).not.toContain('</script>');
    expect(raw).not.toContain('</');
    expect(raw).toContain('<\\/script>');

    const parsed = parseGraph(raw);
    const software = parsed['@graph'][2]!;
    expect(software.description).toBe('Safe </script> escaping test');
  });
});

describe('buildDocsArticleJsonLd', () => {
  test('emits TechArticle and 3-level BreadcrumbList linked to site graph nodes', () => {
    const raw = buildDocsArticleJsonLd({
      locale: 'vi',
      siteUrl: DEFAULT_SITE_URL,
      canonicalUrl: `${DEFAULT_SITE_URL}/cosmew/vi/docs/tools/`,
      title: 'Danh mục công cụ',
      description: 'Tra cứu toàn bộ công cụ tích hợp trong Cosmew.',
      imageUrl: `${DEFAULT_SITE_URL}/cosmew/social.png`,
      pathname: '/cosmew/vi/docs/tools/',
      basePath: '/cosmew',
    });

    const parsed = parseGraph(raw);
    expect(parsed['@context']).toBe('https://schema.org');
    expect(parsed['@graph']).toHaveLength(2);

    const article = parsed['@graph'][0]!;
    expect(article['@type']).toBe('TechArticle');
    expect(article.headline).toBe('Danh mục công cụ');
    expect(article.url).toBe(`${DEFAULT_SITE_URL}/cosmew/vi/docs/tools/`);
    expect(article.inLanguage).toBe('vi');
    expect(article.author).toEqual({'@id': `${DEFAULT_SITE_URL}/cosmew/#organization`});
    expect(article.publisher).toEqual({'@id': `${DEFAULT_SITE_URL}/cosmew/#organization`});
    expect(article.isPartOf).toEqual({'@id': `${DEFAULT_SITE_URL}/cosmew/#website`});
    expect(article.about).toBe('Cosmew CLI Coding Agent');

    const breadcrumb = parsed['@graph'][1]!;
    expect(breadcrumb['@type']).toBe('BreadcrumbList');
    const items = breadcrumb.itemListElement as Array<Record<string, unknown>>;
    expect(items).toEqual([
      {'@type': 'ListItem', position: 1, name: 'Trang chủ', item: `${DEFAULT_SITE_URL}/cosmew/vi/`},
      {'@type': 'ListItem', position: 2, name: 'Tài liệu', item: `${DEFAULT_SITE_URL}/cosmew/vi/docs/overview/`},
      {'@type': 'ListItem', position: 3, name: 'Danh mục công cụ', item: `${DEFAULT_SITE_URL}/cosmew/vi/docs/tools/`},
    ]);
  });
});

describe('sitemap generation', () => {
  test('buildSitemapEntries covers EN + VI home and every DOCS_SIDEBAR slug with priorities', () => {
    const sidebarSlugs = DOCS_SIDEBAR.flatMap(section => section.items.map(item => item.slug));
    const entries = buildSitemapEntries(DEFAULT_SITE_URL);

    expect(entries).toHaveLength(2 + sidebarSlugs.length * 2);
    expect(entries[0]).toEqual({
      loc: `${DEFAULT_SITE_URL}/`,
      enHref: `${DEFAULT_SITE_URL}/`,
      viHref: `${DEFAULT_SITE_URL}/vi/`,
      priority: '1.0',
      changefreq: 'weekly',
    });
    expect(entries[1]).toEqual({
      loc: `${DEFAULT_SITE_URL}/vi/`,
      enHref: `${DEFAULT_SITE_URL}/`,
      viHref: `${DEFAULT_SITE_URL}/vi/`,
      priority: '1.0',
      changefreq: 'weekly',
    });

    const overviewEn = entries.find(entry => entry.loc === `${DEFAULT_SITE_URL}/docs/overview/`);
    const toolsVi = entries.find(entry => entry.loc === `${DEFAULT_SITE_URL}/vi/docs/tools/`);
    expect(overviewEn?.priority).toBe('0.85');
    expect(overviewEn?.changefreq).toBe('weekly');
    expect(toolsVi?.priority).toBe('0.75');
    expect(toolsVi?.changefreq).toBe('monthly');

    const locs = new Set(entries.map(entry => entry.loc));
    for (const slug of sidebarSlugs) {
      expect(locs.has(`${DEFAULT_SITE_URL}/${slug}/`)).toBe(true);
      expect(locs.has(`${DEFAULT_SITE_URL}/vi/${slug}/`)).toBe(true);
    }
    for (const entry of entries) {
      expect(entry.loc.endsWith('/')).toBe(true);
      expect(entry.enHref.endsWith('/')).toBe(true);
      expect(entry.viHref.endsWith('/')).toBe(true);
    }
  });

  test('buildSitemapEntries supports subpath deployment without duplicating basePath', () => {
    const entries = buildSitemapEntries(DEFAULT_SITE_URL, '/cosmew/');
    expect(entries[0]?.loc).toBe(`${DEFAULT_SITE_URL}/cosmew/`);
    expect(entries[1]?.loc).toBe(`${DEFAULT_SITE_URL}/cosmew/vi/`);
    for (const entry of entries) {
      expect(entry.loc.startsWith(`${DEFAULT_SITE_URL}/cosmew/`)).toBe(true);
      expect(entry.loc).not.toContain('/cosmew/cosmew/');
    }
  });

  test('renderSitemapXml produces valid XML with hreflang alternates and XML escaping', () => {
    const xml = renderSitemapXml([
      {
        loc: `${DEFAULT_SITE_URL}/docs/tools/?a=1&b=2`,
        enHref: `${DEFAULT_SITE_URL}/docs/tools/?a=1&b=2`,
        viHref: `${DEFAULT_SITE_URL}/vi/docs/tools/?a=1&b=2`,
        priority: '0.75',
        changefreq: 'monthly',
      },
    ]);

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(xml).toContain(`<loc>${DEFAULT_SITE_URL}/docs/tools/?a=1&amp;b=2</loc>`);
    expect(xml).toContain(
      `<xhtml:link rel="alternate" hreflang="en" href="${DEFAULT_SITE_URL}/docs/tools/?a=1&amp;b=2"/>`,
    );
    expect(xml).toContain(
      `<xhtml:link rel="alternate" hreflang="vi" href="${DEFAULT_SITE_URL}/vi/docs/tools/?a=1&amp;b=2"/>`,
    );
    expect(xml).toContain(
      `<xhtml:link rel="alternate" hreflang="x-default" href="${DEFAULT_SITE_URL}/docs/tools/?a=1&amp;b=2"/>`,
    );
  });

  test('renderSitemapIndexXml points to sitemap.xml for root and subpath deploys', () => {
    const rootIndex = renderSitemapIndexXml(DEFAULT_SITE_URL);
    expect(rootIndex).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(rootIndex).toContain(`<loc>${DEFAULT_SITE_URL}/sitemap.xml</loc>`);

    const subpathIndex = renderSitemapIndexXml(DEFAULT_SITE_URL, '/cosmew');
    expect(subpathIndex).toContain(`<loc>${DEFAULT_SITE_URL}/cosmew/sitemap.xml</loc>`);
  });
});

describe('renderLlmsTxt', () => {
  test('includes accurate Cosmew metadata, image generation, install commands, and bilingual links', () => {
    const txt = renderLlmsTxt(DEFAULT_SITE_URL);

    expect(txt).toContain('# Cosmew');
    expect(txt).toContain(`v${PUBLIC_RELEASE_VERSION}`);
    expect(txt).toContain(`Contract ${PUBLIC_CONTRACT_VERSION}`);
    expect(txt).toContain(`Built-in Tools (${PUBLIC_BUILTIN_TOOLS_COUNT})`);
    expect(txt).toContain(`${PUBLIC_HOOK_EVENTS_COUNT} lifecycle hooks`);
    expect(txt).toContain('generate_image');
    expect(txt).toContain('/image-model');
    expect(txt).toContain('9Router');
    expect(txt).toContain('cosmew.itup.io.vn');
    expect(txt).toContain('npm install -g cosmew');
    expect(txt).toContain('bun add -g cosmew');
    expect(txt).toContain('pnpm add -g cosmew');

    for (const section of DOCS_SIDEBAR) {
      for (const item of section.items) {
        expect(txt).toContain(`${DEFAULT_SITE_URL}/${item.slug}/`);
        expect(txt).toContain(`${DEFAULT_SITE_URL}/vi/${item.slug}/`);
      }
    }

    const subpathTxt = renderLlmsTxt(DEFAULT_SITE_URL, '/cosmew');
    expect(subpathTxt).toContain(`${DEFAULT_SITE_URL}/cosmew/docs/overview/`);
    expect(subpathTxt).toContain(`${DEFAULT_SITE_URL}/cosmew/vi/docs/overview/`);
    expect(subpathTxt).toContain(`${DEFAULT_SITE_URL}/cosmew/sitemap-index.xml`);
  });
});
