import type {} from '@astrojs/starlight';
import {defineRouteMiddleware} from '@astrojs/starlight/route-data';
import {getLocaleHref, withBase} from './lib/site-config';

export const onRequest = defineRouteMiddleware(context => {
  const route = context.locals.starlightRoute;
  if (!context.site) return;
  const base = import.meta.env.BASE_URL;
  const canonical = (locale: 'en' | 'vi') =>
    new URL(getLocaleHref(locale, context.url.pathname, base), context.site).href;

  // Starlight supplies canonical URLs and alternate links. Use the same base path
  // for shared assets, including deployments under a directory.
  route.head.push(
    {tag: 'link', attrs: {rel: 'manifest', href: withBase('/site.webmanifest', base)}},
    {tag: 'link', attrs: {rel: 'apple-touch-icon', href: withBase('/apple-touch-icon.png', base)}},
    {tag: 'meta', attrs: {property: 'og:image', content: new URL(withBase('/social.png', base), context.site).href}},
    {tag: 'meta', attrs: {property: 'og:image:alt', content: 'Cosmew'}},
    {tag: 'meta', attrs: {name: 'twitter:image', content: new URL(withBase('/social.png', base), context.site).href}},
    {tag: 'meta', attrs: {name: 'twitter:title', content: route.entry.data.title}},
    {tag: 'meta', attrs: {name: 'twitter:description', content: route.entry.data.description ?? 'Cosmew'}},
  );

  // Starlight derives locale paths from the canonical URL. Explicit route
  // alternates keep the configured base before the locale on a subpath mount.
  for (const item of route.head) {
    if (item.tag !== 'link' || item.attrs?.rel !== 'alternate') continue;
    const language = item.attrs.hreflang;
    if (language === 'en' || language === 'vi' || language === 'x-default') {
      item.attrs.href = canonical(language === 'vi' ? 'vi' : 'en');
    }
  }

  if (route.id === '404' || route.id === 'vi/404') {
    route.head.push({tag: 'meta', attrs: {name: 'robots', content: 'noindex'}});
  }
});
