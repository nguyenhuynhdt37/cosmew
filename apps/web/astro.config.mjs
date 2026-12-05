import {defineConfig} from 'astro/config';
import react from '@astrojs/react';
import starlight from '@astrojs/starlight';
import tailwindcss from '@tailwindcss/vite';
import {GITHUB_REPO_URL, getEnvSiteConfig} from './src/lib/site-config.ts';

const {site, base} = getEnvSiteConfig();

export default defineConfig({
  site,
  ...(base ? {base} : {}),
  output: 'static',
  vite: {
    plugins: [tailwindcss()],
  },
  integrations: [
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
      sidebar: [
        {
          label: 'Start Here',
          translations: {vi: 'Bắt đầu'},
          items: [
            {
              slug: 'docs/getting-started',
              label: 'Getting Started',
              translations: {vi: 'Cài đặt & Khởi chạy'},
            },
            {
              slug: 'docs/commands-and-shortcuts',
              label: 'Commands & Shortcuts',
              translations: {vi: 'Lệnh & Phím tắt TUI'},
            },
          ],
        },
        {
          label: 'Architecture & Guides',
          translations: {vi: 'Kiến trúc & Hướng dẫn'},
          items: [
            {
              slug: 'docs/providers-and-auth',
              label: 'Models, Providers & Keyring',
              translations: {vi: 'Model, Provider & Keyring'},
            },
            {
              slug: 'docs/permissions-and-sandbox',
              label: 'Permissions & OS Sandbox',
              translations: {vi: 'Phân quyền & Sandbox OS'},
            },
            {
              slug: 'docs/mcp-and-subagents',
              label: 'MCP Manager & Subagents',
              translations: {vi: 'MCP & Subagents'},
            },
            {
              slug: 'docs/cli-and-automation',
              label: 'Headless CLI, Updates & Deploy',
              translations: {vi: 'CLI Tự động, Cập nhật & Deploy'},
            },
          ],
        },
      ],
    }),
  ],
});
