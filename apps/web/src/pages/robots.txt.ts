import type {APIRoute} from 'astro';
import {getEnvSiteConfig, withBase} from '../lib/site-config';

export const GET: APIRoute = ({site}) => {
  const base = import.meta.env.BASE_URL;
  const origin = site ?? getEnvSiteConfig().site;
  const sitemap = new URL(withBase('/sitemap.xml', base), origin);
  const sitemapIndex = new URL(withBase('/sitemap-index.xml', base), origin);
  const llms = new URL(withBase('/llms.txt', base), origin);
  return new Response(
    `User-agent: *\nAllow: /\nSitemap: ${sitemap.href}\nSitemap: ${sitemapIndex.href}\n# LLMs: ${llms.href}\n`,
    {
      headers: {'Content-Type': 'text/plain; charset=utf-8'},
    },
  );
};
