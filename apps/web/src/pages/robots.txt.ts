import type {APIRoute} from 'astro';
import {getEnvSiteConfig, withBase} from '../lib/site-config';

export const GET: APIRoute = ({site}) => {
  const sitemap = new URL(withBase('/sitemap-index.xml', import.meta.env.BASE_URL), site ?? getEnvSiteConfig().site);
  return new Response(`User-agent: *\nAllow: /\nSitemap: ${sitemap.href}\n`, {
    headers: {'Content-Type': 'text/plain; charset=utf-8'},
  });
};
