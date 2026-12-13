import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {defineConfig} from 'astro/config';
import react from '@astrojs/react';
import starlight from '@astrojs/starlight';
import tailwindcss from '@tailwindcss/vite';
import {GITHUB_REPO_URL, getEnvSiteConfig} from './src/lib/site-config.ts';
import {DOCS_SIDEBAR} from './src/lib/sidebar.ts';

// Treat the repository changelog as build input, then let Astro render it as Markdown.
const releaseNotes = {
  name: 'cosmew-release-notes',
  hooks: {
    'astro:config:setup': async () => {
      const source = new URL('../../CHANGELOG.md', import.meta.url);
      const output = new URL('./.astro/release-notes.md', import.meta.url);
      const markdown = (await readFile(source, 'utf8'))
        .replace(/^# Changelog\s*/, '')
        .replace(/\]\((docs\/[^)]+)\)/g, `](${GITHUB_REPO_URL}/blob/main/$1)`);
      await mkdir(new URL('.', output), {recursive: true});
      await writeFile(output, markdown);
    },
  },
};

const {site, base} = getEnvSiteConfig();

export default defineConfig({
  site,
  ...(base ? {base} : {}),
  output: 'static',
  trailingSlash: 'always',
  vite: {
    plugins: [tailwindcss()],
  },
  integrations: [
    releaseNotes,
    react(),
    starlight({
      title: {
        en: 'Cosmew',
        vi: 'Cosmew',
      },
      description: 'Open-source TypeScript & Bun coding agent harness right in your terminal.',
      favicon: '/favicon.svg',
      logo: {
        src: './src/assets/cosmew-logo.svg',
        alt: 'Cosmew logo',
      },
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: GITHUB_REPO_URL,
        },
      ],
      defaultLocale: 'root',
      locales: {
        root: {
          label: 'English',
          lang: 'en',
        },
        vi: {
          label: 'Tiếng Việt',
          lang: 'vi',
        },
      },
      customCss: ['./src/styles/starlight-custom.css'],
      sidebar: DOCS_SIDEBAR,
      editLink: {baseUrl: `${GITHUB_REPO_URL}/edit/main/apps/web/`},
      components: {
        Head: './src/components/docs/Head.astro',
        Footer: './src/components/docs/Footer.astro',
      },
      routeMiddleware: './src/docs-middleware.ts',
    }),
  ],
});
