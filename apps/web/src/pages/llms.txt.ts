import type {APIRoute} from 'astro';
import {renderLlmsTxt} from '../lib/seo-schema';
import {getEnvSiteConfig} from '../lib/site-config';

export const GET: APIRoute = ({site}) => {
  const siteUrl = site?.href ?? getEnvSiteConfig().site;
  return new Response(renderLlmsTxt(siteUrl, import.meta.env.BASE_URL), {
    headers: {'Content-Type': 'text/plain; charset=utf-8'},
  });
};
