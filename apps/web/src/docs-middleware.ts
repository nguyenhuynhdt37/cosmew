import type {} from '@astrojs/starlight';
import {defineRouteMiddleware} from '@astrojs/starlight/route-data';
import {buildDocsArticleJsonLd} from './lib/seo-schema';
import {getLocaleHref, withBase, type Locale} from './lib/site-config';

function upsertHead<T>(head: T[], match: (item: T) => boolean, next: T): void {
  const index = head.findIndex(match);
  if (index >= 0) {
    head[index] = next;
  } else {
    head.push(next);
  }
}

export const onRequest = defineRouteMiddleware(context => {
  const route = context.locals.starlightRoute;
  if (!context.site) return;
  const base = import.meta.env.BASE_URL;
  const locale: Locale = route.lang === 'vi' ? 'vi' : 'en';
  const isNotFound = route.id === '404' || route.id === 'vi/404';
  const canonical = (targetLocale: Locale) =>
    new URL(getLocaleHref(targetLocale, context.url.pathname, base), context.site).href;
  const socialImage = new URL(withBase('/social.png', base), context.site).href;
  const title = route.entry.data.title;
  const description = route.entry.data.description ?? 'Cosmew';
  const ogLocale = locale === 'vi' ? 'vi_VN' : 'en_US';
  const ogLocaleAlternate = locale === 'vi' ? 'en_US' : 'vi_VN';

  // Starlight supplies canonical URLs and alternate links. Use the same base path
  // for shared assets, including deployments under a directory.
  upsertHead(route.head, item => item.tag === 'link' && item.attrs?.rel === 'manifest', {
    tag: 'link',
    attrs: {rel: 'manifest', href: withBase('/site.webmanifest', base)},
  });
  upsertHead(route.head, item => item.tag === 'link' && item.attrs?.rel === 'apple-touch-icon', {
    tag: 'link',
    attrs: {rel: 'apple-touch-icon', href: withBase('/apple-touch-icon.png', base)},
  });
  upsertHead(route.head, item => item.tag === 'link' && item.attrs?.rel === 'sitemap', {
    tag: 'link',
    attrs: {rel: 'sitemap', href: withBase('/sitemap.xml', base)},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.name === 'robots', {
    tag: 'meta',
    attrs: {
      name: 'robots',
      content: isNotFound ? 'noindex' : 'index, follow, max-image-preview:large, max-snippet:-1',
    },
  });
  upsertHead(
    route.head,
    item =>
      item.tag === 'meta' && item.attrs?.name === 'theme-color' && item.attrs?.media === '(prefers-color-scheme: dark)',
    {tag: 'meta', attrs: {name: 'theme-color', content: '#0a0b0e', media: '(prefers-color-scheme: dark)'}},
  );
  upsertHead(
    route.head,
    item =>
      item.tag === 'meta' &&
      item.attrs?.name === 'theme-color' &&
      item.attrs?.media === '(prefers-color-scheme: light)',
    {tag: 'meta', attrs: {name: 'theme-color', content: '#f7f7f5', media: '(prefers-color-scheme: light)'}},
  );
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:site_name', {
    tag: 'meta',
    attrs: {property: 'og:site_name', content: 'Cosmew'},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:type', {
    tag: 'meta',
    attrs: {property: 'og:type', content: 'article'},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:locale', {
    tag: 'meta',
    attrs: {property: 'og:locale', content: ogLocale},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:locale:alternate', {
    tag: 'meta',
    attrs: {property: 'og:locale:alternate', content: ogLocaleAlternate},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:image', {
    tag: 'meta',
    attrs: {property: 'og:image', content: socialImage},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:image:width', {
    tag: 'meta',
    attrs: {property: 'og:image:width', content: '1200'},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:image:height', {
    tag: 'meta',
    attrs: {property: 'og:image:height', content: '630'},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.property === 'og:image:alt', {
    tag: 'meta',
    attrs: {property: 'og:image:alt', content: 'Cosmew'},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.name === 'twitter:card', {
    tag: 'meta',
    attrs: {name: 'twitter:card', content: 'summary_large_image'},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.name === 'twitter:image', {
    tag: 'meta',
    attrs: {name: 'twitter:image', content: socialImage},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.name === 'twitter:title', {
    tag: 'meta',
    attrs: {name: 'twitter:title', content: title},
  });
  upsertHead(route.head, item => item.tag === 'meta' && item.attrs?.name === 'twitter:description', {
    tag: 'meta',
    attrs: {name: 'twitter:description', content: description},
  });

  // Starlight derives locale paths from the canonical URL. Explicit route
  // alternates keep the configured base before the locale on a subpath mount.
  for (const item of route.head) {
    if (item.tag !== 'link' || item.attrs?.rel !== 'alternate') continue;
    const language = item.attrs.hreflang;
    if (language === 'en' || language === 'vi' || language === 'x-default') {
      item.attrs.href = canonical(language === 'vi' ? 'vi' : 'en');
    }
  }

  if (!isNotFound) {
    route.head.push({
      tag: 'script',
      attrs: {type: 'application/ld+json'},
      content: buildDocsArticleJsonLd({
        locale,
        siteUrl: context.site.href,
        canonicalUrl: canonical(locale),
        title,
        description,
        imageUrl: socialImage,
        pathname: context.url.pathname,
        basePath: base,
      }),
    });
  }
});
