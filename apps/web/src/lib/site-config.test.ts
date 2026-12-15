import {describe, expect, test} from 'bun:test';
import {readFileSync, readdirSync} from 'node:fs';
import {DOCS_SIDEBAR} from './sidebar';
import events from '../data/hooks.json';
import commands from '../data/commands.json';
import {TOOL_REFERENCE} from './tool-reference';
import {
  DEFAULT_SITE_URL,
  INSTALL_METHODS,
  PUBLIC_AUTO_COMPACT_PCT,
  PUBLIC_BUILTIN_TOOLS_COUNT,
  PUBLIC_CONTRACT_MINOR,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_HOOK_EVENTS_COUNT,
  PUBLIC_IPC_PROTOCOL_VERSION,
  PUBLIC_RELEASE_VERSION,
  PUBLIC_SQLITE_SCHEMA_VERSION,
  getLocaleHref,
  normalizeBasePath,
  normalizeSiteUrl,
  stripBase,
  withBase,
} from './site-config';

describe('site-config deployment helpers', () => {
  test('normalizeSiteUrl handles defaults, trailing slashes, and invalid URLs', () => {
    expect(normalizeSiteUrl()).toBe(DEFAULT_SITE_URL);
    expect(normalizeSiteUrl('  https://cosmew.fit.hcmus.edu.vn///  ')).toBe('https://cosmew.fit.hcmus.edu.vn');
    expect(normalizeSiteUrl('http://localhost:4321/')).toBe('http://localhost:4321');
    expect(() => normalizeSiteUrl('not-a-valid-url')).toThrow('Invalid PUBLIC_SITE_URL');
    expect(() => normalizeSiteUrl('ftp://cosmew.example.com')).toThrow('Unsupported protocol');
  });

  test('normalizeBasePath cleans leading and trailing slashes for root and subpath mounts', () => {
    expect(normalizeBasePath()).toBe('');
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('  ///  ')).toBe('');
    expect(normalizeBasePath('cosmew')).toBe('/cosmew');
    expect(normalizeBasePath('/~student/cosmew/')).toBe('/~student/cosmew');
  });

  test('withBase and stripBase preserve external links and prefix internal routes safely', () => {
    expect(withBase('/', '')).toBe('/');
    expect(withBase('/docs/getting-started/', '')).toBe('/docs/getting-started/');
    expect(withBase('/', '/cosmew')).toBe('/cosmew/');
    expect(withBase('vi/docs/getting-started/', '/cosmew/')).toBe('/cosmew/vi/docs/getting-started/');
    expect(withBase('https://github.com/nguyenhuynhdt37/cosmew', '/cosmew')).toBe(
      'https://github.com/nguyenhuynhdt37/cosmew',
    );
    expect(stripBase('/cosmew/vi/docs/getting-started/', '/cosmew')).toBe('/vi/docs/getting-started/');
    expect(stripBase('/cosmew', '/cosmew')).toBe('/');
  });

  test('getLocaleHref toggles EN and VI symmetrically under both root and subpath deploys', () => {
    expect(getLocaleHref('vi', '/')).toBe('/vi/');
    expect(getLocaleHref('en', '/vi/')).toBe('/');
    expect(getLocaleHref('vi', '/docs/providers-and-auth/')).toBe('/vi/docs/providers-and-auth/');
    expect(getLocaleHref('en', '/vi/docs/providers-and-auth/')).toBe('/docs/providers-and-auth/');

    expect(getLocaleHref('vi', '/cosmew/', '/cosmew')).toBe('/cosmew/vi/');
    expect(getLocaleHref('en', '/cosmew/vi/', '/cosmew')).toBe('/cosmew/');
    expect(getLocaleHref('vi', '/cosmew/docs/commands-and-shortcuts/', '/cosmew')).toBe(
      '/cosmew/vi/docs/commands-and-shortcuts/',
    );
    expect(getLocaleHref('en', '/cosmew/vi/docs/commands-and-shortcuts/', '/cosmew')).toBe(
      '/cosmew/docs/commands-and-shortcuts/',
    );
  });

  test('install methods match current npm/bun/pnpm/source distribution options', () => {
    expect(INSTALL_METHODS.map(item => item.id)).toEqual(['npm', 'bun', 'pnpm', 'source']);
    for (const method of INSTALL_METHODS) {
      expect(method.command.length).toBeGreaterThan(0);
      expect(method.note.en.length).toBeGreaterThan(10);
      expect(method.note.vi.length).toBeGreaterThan(10);
    }
  });
});

const source = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
const docsRoot = new URL('../content/docs/', import.meta.url);
const docs = (locale: 'en' | 'vi') => new URL(locale === 'vi' ? 'vi/docs/' : 'docs/', docsRoot);

test('public versions and compaction match current runtime sources', () => {
  const cli = JSON.parse(source('apps/cli/package.json'));
  expect(PUBLIC_RELEASE_VERSION).toBe(cli.version);
  expect(source('CHANGELOG.md')).toContain(`## [${PUBLIC_RELEASE_VERSION}]`);
  const contract = source('packages/contracts/src/models/provider.ts').match(/CONTRACT_VERSION = '([^']+)'/)?.[1];
  expect(PUBLIC_CONTRACT_VERSION).toBe(contract!);
  expect(PUBLIC_CONTRACT_MINOR).toBe(Number(contract!.split('.')[1]));
  expect(PUBLIC_SQLITE_SCHEMA_VERSION).toBe(
    Number(source('packages/persistence/src/database.ts').match(/CURRENT_SCHEMA_VERSION = (\d+)/)?.[1]),
  );
  expect(PUBLIC_IPC_PROTOCOL_VERSION).toBe(
    Number(source('packages/sdk/src/remote/protocol.ts').match(/REMOTE_IPC_PROTOCOL_VERSION = (\d+)/)?.[1]),
  );
  expect(PUBLIC_AUTO_COMPACT_PCT).toBe(
    Number(
      source('packages/contracts/src/telemetry/context-budget.ts').match(/CONTEXT_COMPACTION_FRACTION = ([\d.]+)/)?.[1],
    ) * 100,
  );
});

test('hook and slash catalogs match their canonical definitions', () => {
  const hookEvents = source('packages/contracts/src/hooks/events.ts')
    .split('export const HOOK_EVENTS = [')[1]!
    .split('] as const')[0]!;
  expect(events).toEqual([...hookEvents.matchAll(/'([^']+)'/g)].map(match => match[1]!));
  expect(PUBLIC_HOOK_EVENTS_COUNT).toBe(events.length);
  const slashCommands = source('packages/sdk/src/commands/catalog.ts')
    .split('export const SLASH_COMMANDS:')[1]!
    .split('...CLAUDE_UNAVAILABLE_COMMANDS')[0]!;
  expect(commands.map(command => command.command)).toEqual(
    [...slashCommands.matchAll(/command: '([^']+)'/g)].map(match => match[1]!),
  );
  const toolNames = TOOL_REFERENCE.map(tool => tool[0]);
  expect(new Set(toolNames).size).toBe(PUBLIC_BUILTIN_TOOLS_COUNT);
});

test('every documentation slug has English and Vietnamese content and a sidebar entry', () => {
  const slugs = (locale: 'en' | 'vi') =>
    readdirSync(docs(locale), {recursive: true})
      .map(file => file.toString())
      .filter(file => /\.mdx?$/.test(file))
      .map(file => `docs/${file.replace(/\.mdx?$/, '')}`)
      .sort();
  const english = slugs('en');
  const sidebar = DOCS_SIDEBAR.flatMap(section => section.items.map(item => item.slug));
  expect(slugs('vi')).toEqual(english);
  expect(sidebar.sort()).toEqual(english);
});

test('every shell command in the install guide has verified syntax', () => {
  const scripts = JSON.parse(source('package.json')).scripts;
  expect(scripts['build:tui']).toContain('build-tui.ts');
  expect(scripts.cosmew).toContain('apps/cli/src/index.ts');
  expect(source('apps/cli/src/help-text.ts')).toContain('cosmew update | upgrade [--check]');
  expect(source('scripts/stage-npm-packages.ts')).toContain("MAIN_NPM_PACKAGE = 'cosmew'");
  const valid = new Set([
    ...INSTALL_METHODS.flatMap(method => method.command.split(' && ')),
    'cosmew --version',
    'cosmew --help',
    'cosmew update --check',
    'cosmew update',
    'npm uninstall -g cosmew',
    'bun remove -g cosmew',
    'pnpm remove -g cosmew',
    'cd /path/to/your-project',
    'cd /duong-dan/toi/du-an',
    'cosmew',
    'cosmew --inline',
    'cosmew --fullscreen',
    'COSMEW_DISPLAY_MODE=inline cosmew',
  ]);
  for (const locale of ['en', 'vi'] as const) {
    const content = readFileSync(new URL('getting-started.mdx', docs(locale)), 'utf8');
    const shellBlocks = [...content.matchAll(/```sh\n([\s\S]*?)```/g)];
    expect(shellBlocks.length).toBeGreaterThan(0);
    for (const [, block] of shellBlocks) {
      for (const line of block!.split('\n').map(line => line.trim())) {
        if (!line || line.startsWith('#')) continue;
        expect(valid.has(line), `Unknown install example command (${locale}): ${line}`).toBe(true);
      }
    }
  }
});
