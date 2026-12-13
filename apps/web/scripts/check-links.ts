import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {getEnvSiteConfig, stripBase, withBase} from '../src/lib/site-config';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const {site, base} = getEnvSiteConfig();
const origin = new URL(site).origin;
const errors: string[] = [];

function listHtml(directory: string): string[] {
  return readdirSync(directory, {withFileTypes: true}).flatMap(item => {
    const path = join(directory, item.name);
    if (item.isDirectory()) return listHtml(path);
    return item.name.endsWith('.html') ? [path] : [];
  });
}

function unescape(value: string): string {
  return value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'");
}

function getAttributes(html: string) {
  return [...html.matchAll(/<[a-z][\w:-]*\s[^<>]*>/gi)].flatMap(([tag]) => {
    return [...tag.matchAll(/\s(href|src|poster|id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map(
      ([, attr, double, single, unquoted]) => [attr.toLowerCase(), unescape(double ?? single ?? unquoted)] as const,
    );
  });
}

function locate(path: string): string | undefined {
  if (base && path !== base && !path.startsWith(`${base}/`)) return;
  const stripped = stripBase(path, base);
  const candidate = resolve(dist, `.${decodeURIComponent(stripped)}`);
  if (candidate !== resolve(dist) && !candidate.startsWith(dist)) return;

  const options = [candidate, join(candidate, 'index.html'), `${candidate}.html`];
  return options.find(option => existsSync(option) && statSync(option).isFile());
}

const pages = listHtml(dist);
const metadata = new Map(
  pages.map(file => {
    const html = readFileSync(file, 'utf8').replace(/(<(?:script|style)\b[^>]*>)[\s\S]*?<\/(?:script|style)>/gi, '$1');
    const attrs = getAttributes(html);
    return [
      file,
      {
        anchors: new Set(attrs.filter(([attr]) => attr === 'id' || attr === 'name').map(([, value]) => value)),
        links: new Set(attrs.filter(([attr]) => ['href', 'src', 'poster'].includes(attr)).map(([, value]) => value)),
      },
    ];
  }),
);

let checked = 0;
for (const [file, {links}] of metadata) {
  const name = relative(dist, file);
  const route = withBase(`/${name.replace(/(^|\/)index\.html$/, '$1')}`, base);
  for (const link of links) {
    try {
      const url = new URL(link, new URL(route, origin));
      if (url.origin !== origin || !/^https?:$/.test(url.protocol)) continue;
      checked++;
      const target = locate(url.pathname);
      if (!target) errors.push(`${name}: missing ${link}`);
      else if (url.hash && target.endsWith('.html')) {
        const hash = decodeURIComponent(url.hash.slice(1));
        if (hash && !metadata.get(target)?.anchors.has(hash)) errors.push(`${name}: missing anchor ${link}`);
      }
    } catch {
      errors.push(`${name}: invalid URL ${link}`);
    }
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else if (pages.length === 0) {
  console.error('No built HTML pages found. Run the website build first.');
  process.exitCode = 1;
} else {
  console.log(`Checked ${checked} internal links and assets across ${pages.length} HTML files.`);
}
