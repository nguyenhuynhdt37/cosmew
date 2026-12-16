import type {APIRoute} from 'astro';
import {renderSitemapIndexXml} from '../lib/seo-schema';
import {getEnvSiteConfig} from '../lib/site-config';

export const GET: APIRoute = ({site}) => {
  const siteUrl = site?.href ?? getEnvSiteConfig().site;
  return new Response(renderSitemapIndexXml(siteUrl, import.meta.env.BASE_URL), {
    headers: {'Content-Type': 'application/xml; charset=utf-8'},
  });
};
