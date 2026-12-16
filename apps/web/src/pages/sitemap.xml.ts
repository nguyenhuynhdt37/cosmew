import type {APIRoute} from 'astro';
import {buildSitemapEntries, renderSitemapXml} from '../lib/seo-schema';
import {getEnvSiteConfig} from '../lib/site-config';

export const GET: APIRoute = ({site}) => {
  const siteUrl = site?.href ?? getEnvSiteConfig().site;
  const entries = buildSitemapEntries(siteUrl, import.meta.env.BASE_URL);
  return new Response(renderSitemapXml(entries), {
    headers: {'Content-Type': 'application/xml; charset=utf-8'},
  });
};
